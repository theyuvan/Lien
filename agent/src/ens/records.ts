import {
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  parseAbi,
  verifyTypedData,
  type Address,
  type Hex,
} from "viem";
import { namehash, normalize } from "viem/ens";
import { config, HEDERA_CHAIN_ID } from "../config.js";
import { sepoliaClients, ensAddresses } from "./client.js";
import { dnsEncode, evmCoinType, labelhash } from "../util/ids.js";
import { log } from "../log.js";

const urAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const profileAbi = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);
export const resolverWriteAbi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function multicall(bytes[] data) returns (bytes[])",
]);
const registryAbi = parseAbi([
  "function getResolver(string label) view returns (address)",
  "function getSubregistry(string label) view returns (address)",
]);

/** ENSIP-28 consent type; its type hash must equal the one in the spec (checked in tests). */
export const ENSIP28_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

/** Reads ENS records through the ENSv2 Universal Resolver on Sepolia. */
export class EnsRecords {
  private c = sepoliaClients();
  private ur = ensAddresses().universalResolver;

  private async resolve(name: string, call: Hex): Promise<Hex | null> {
    try {
      const [result] = await this.c.public.readContract({ address: this.ur, abi: urAbi, functionName: "resolve", args: [dnsEncode(name), call] });
      return result;
    } catch (e) {
      log.warn(`ENS resolve failed for ${name}`, (e as Error).message.split("\n")[0]);
      return null;
    }
  }

  async text(name: string, key: string): Promise<string | null> {
    const node = namehash(normalize(name));
    const out = await this.resolve(name, encodeFunctionData({ abi: profileAbi, functionName: "text", args: [node, key] }));
    if (!out) return null;
    const v = decodeFunctionResult({ abi: profileAbi, functionName: "text", data: out });
    return v || null;
  }

  async data(name: string, key: string): Promise<Hex | null> {
    const node = namehash(normalize(name));
    const out = await this.resolve(name, encodeFunctionData({ abi: profileAbi, functionName: "data", args: [node, key] }));
    if (!out) return null;
    const v = decodeFunctionResult({ abi: profileAbi, functionName: "data", data: out });
    return v && v !== "0x" ? v : null;
  }

  async addr(name: string, coinType: bigint): Promise<Hex | null> {
    const node = namehash(normalize(name));
    const out = await this.resolve(name, encodeFunctionData({ abi: profileAbi, functionName: "addr", args: [node, coinType] }));
    if (!out) return null;
    const v = decodeFunctionResult({ abi: profileAbi, functionName: "addr", data: out });
    return v && v !== "0x" ? v : null;
  }

  /** The Hedera payment address a payer would use for this name (ENSIP-11, chain 296/295). */
  async hederaPaymentAddress(name: string): Promise<Address | null> {
    const raw = await this.addr(name, evmCoinType(HEDERA_CHAIN_ID()));
    return raw && raw.length === 42 ? getAddress(raw) : null;
  }

  /**
   * ENSIP-28: accounts the name says it operates on `chainId`, keeping only those whose consent
   * signature verifies. Lien treats all of them as the borrower's own when looking for self-funding.
   */
  async ownedAccounts(name: string, chainId = HEDERA_CHAIN_ID()): Promise<{ verified: Address[]; rejected: Address[] }> {
    const list = await this.data(name, `accounts[${chainId}]`);
    if (!list) return { verified: [], rejected: [] };
    const words = (list.length - 2) / 64;
    const accounts = Array.from({ length: words }, (_, i) => getAddress("0x" + list.slice(2 + i * 64 + 24, 2 + (i + 1) * 64)));
    const node = namehash(normalize(name));
    const now = Math.floor(Date.now() / 1000);
    const verified: Address[] = [];
    const rejected: Address[] = [];
    for (const account of accounts) {
      const proof = await this.data(name, `accounts[${chainId}][${account.toLowerCase()}]`);
      let ok = false;
      if (proof) {
        try {
          const [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], proof);
          const exp = Number(expiresAt);
          if (exp > now && exp <= now + 2 * 365 * 86400 && signature !== "0x") {
            ok = await verifyTypedData({
              address: account,
              domain: { name: "ENS Name Owned Accounts", version: "1", chainId: this.c.chain.id },
              types: ENSIP28_TYPES,
              primaryType: "Consent",
              message: { node, accountChainId: BigInt(chainId), account, expiresAt },
              signature,
            });
          }
        } catch {
          ok = false;
        }
      }
      (ok ? verified : rejected).push(account);
    }
    return { verified, rejected };
  }

  /** Everything Lien looks at on a borrower's name. */
  async profile(name: string) {
    const [agentContext, mcp, hedera, paymentPreference, lienStatus, owned] = await Promise.all([
      this.text(name, "agent-context"),
      this.text(name, "agent-endpoint[mcp]"),
      this.hederaPaymentAddress(name),
      this.data(name, "payment-preference"),
      this.text(name, "lien.status"),
      this.ownedAccounts(name),
    ]);
    return { name, agentContext, mcp, hederaPaymentAddress: hedera, paymentPreference, lienStatus, ownedAccounts: owned };
  }

  async ownerOf(name: string): Promise<Address | null> {
    const label = name.split(".")[0];
    const reg = config().ENS_ETH_REGISTRY as Address;
    if (!reg) return null;
    const stateAbi = parseAbi(["function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))"]);
    const s = await this.c.public.readContract({ address: reg, abi: stateAbi, functionName: "getState", args: [labelhash(label)] });
    return s.latestOwner === "0x0000000000000000000000000000000000000000" ? null : s.latestOwner;
  }

  async resolverOf(name: string): Promise<Address | null> {
    const parts = name.split(".");
    if (parts.length !== 2 || parts[1] !== "eth") throw new Error("only <label>.eth names are supported here");
    const reg = config().ENS_ETH_REGISTRY as Address;
    const r = await this.c.public.readContract({ address: reg, abi: registryAbi, functionName: "getResolver", args: [parts[0]] });
    return r === "0x0000000000000000000000000000000000000000" ? null : r;
  }
}

/** Writes a batch of records on a PermissionedResolver Lien controls (for lien.eth and its subnames). */
export async function writeRecords(
  resolver: Address,
  name: string,
  records: { texts?: Record<string, string>; data?: Record<string, Hex>; addrs?: Record<string, Hex> },
) {
  const { wallet, public: pub } = sepoliaClients();
  const dns = dnsEncode(name);
  const calls: Hex[] = [];
  for (const [k, v] of Object.entries(records.texts ?? {})) calls.push(encodeFunctionData({ abi: resolverWriteAbi, functionName: "setText", args: [dns, k, v] }));
  for (const [k, v] of Object.entries(records.data ?? {})) calls.push(encodeFunctionData({ abi: resolverWriteAbi, functionName: "setData", args: [dns, k, v] }));
  for (const [k, v] of Object.entries(records.addrs ?? {})) calls.push(encodeFunctionData({ abi: resolverWriteAbi, functionName: "setAddress", args: [dns, BigInt(k), v] }));
  if (calls.length === 0) return null;
  const hash = await wallet.writeContract({ address: resolver, abi: resolverWriteAbi, functionName: "multicall", args: [calls] });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`record write reverted: ${hash}`);
  return { hash, gasCostWei: receipt.gasUsed * receipt.effectiveGasPrice };
}
