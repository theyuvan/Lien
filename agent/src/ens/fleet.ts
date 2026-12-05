import { createWalletClient, encodeFunctionData, getAddress, http, parseAbi, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createSubname, deleteSubname } from "@ensdomains/ensjs/wallet/v2";
import { config, HEDERA_CHAIN_ID } from "../config.js";
import { sepoliaClients } from "./client.js";
import { identity } from "./identity.js";
import { resolverWriteAbi } from "./records.js";
import { dnsEncode, evmCoinType, labelhash } from "../util/ids.js";

/**
 * Lien's borrower fleet as an ENSv2 subtree: <borrower>.lien.eth.
 *
 *  - spawn:  a borrower that registers gets a subname that resolves to its Hedera payment
 *            contract (ENSIP-11) and carries its public credit record (lien.tier, lien.score...)
 *  - prune:  a borrower with an overdue loan loses its subname (unregistered)
 *  - regrow: once it repays, the subname comes back with its new tier
 *
 * All of it is done by Lien's hot "fleet agent" key, which holds only:
 *  - REGISTRAR + UNREGISTER + SET_RESOLVER on the lien.eth subregistry, and
 *  - per-record (setter-scoped) roles for exactly FLEET_TEXT_KEYS and the Hedera address, on the
 *    fleet resolver, which serves only the subtree and never lien.eth itself.
 * The owner key of lien.eth stays out of the running server's fleet work.
 */

/** Text records the fleet agent may write on subnames (and nothing else). */
export const FLEET_TEXT_KEYS = [
  "lien.status",
  "lien.tier",
  "lien.score",
  "lien.borrower",
  "lien.payto",
  "lien.loans.ontime",
  "lien.loans.late",
  "lien.loans.defaults",
  "lien.report",
  "description",
] as const;

const subregistryAbi = parseAbi([
  "function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))",
]);

export interface FleetRecord {
  borrowerName: string;
  borrowerEvm: Address;
  splitEvm: Address;
  splitContractId: string;
  tier: string;
  points: number;
  onTime: number;
  late: number;
  defaults: number;
  status: "active" | "repaid";
  /** what the agent does, copied from its own name's `description` record */
  about?: string;
}

export const fleetName = (borrowerName: string) => `${borrowerName.split(".")[0]}.${config().LIEN_ENS_NAME}`;

function agentWallet() {
  const key = config().ENS_AGENT_PRIVATE_KEY;
  if (!key) return null;
  const { chain } = sepoliaClients();
  return createWalletClient({
    chain,
    transport: http(config().SEPOLIA_RPC_URL, { timeout: 60_000 }),
    account: privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex),
  });
}

export class Fleet {
  private pub = sepoliaClients().public;
  private wallet = agentWallet();
  private id = identity();

  get enabled() {
    return Boolean(this.wallet && this.id?.subregistry && this.id?.fleetResolver);
  }

  async exists(borrowerName: string): Promise<boolean> {
    const s = await this.pub.readContract({
      address: this.id!.subregistry!,
      abi: subregistryAbi,
      functionName: "getState",
      args: [labelhash(borrowerName.split(".")[0])],
    });
    return s.latestOwner !== zeroAddress;
  }

  /** Creates the subname if missing (spawn / regrow) and writes the credit record. */
  async upsert(r: FleetRecord): Promise<{ spawned: boolean; tx: Hex }> {
    if (!this.enabled) throw new Error("fleet not set up: run `npm run setup:fleet`");
    const label = r.borrowerName.split(".")[0];
    let spawned = false;
    if (!(await this.exists(r.borrowerName))) {
      // Owned by the borrower with no roles: it is the borrower's credit name, but only Lien writes it.
      const hash = await createSubname(this.wallet!, {
        registryAddress: this.id!.subregistry!,
        label,
        owner: getAddress(r.borrowerEvm),
        subregistryAddress: zeroAddress,
        resolverAddress: this.id!.fleetResolver!,
        roleBitmap: 0n,
        expires: BigInt(Math.floor(Date.now() / 1000) + 365 * 86400),
      });
      await this.pub.waitForTransactionReceipt({ hash });
      spawned = true;
    }
    const name = fleetName(r.borrowerName);
    const dns = dnsEncode(name);
    const texts: Record<(typeof FLEET_TEXT_KEYS)[number], string> = {
      "lien.status": r.status,
      "lien.tier": r.tier,
      "lien.score": String(r.points),
      "lien.borrower": r.borrowerName,
      "lien.payto": r.splitContractId,
      "lien.loans.ontime": String(r.onTime),
      "lien.loans.late": String(r.late),
      "lien.loans.defaults": String(r.defaults),
      "lien.report": `${config().PUBLIC_URL}/score/${r.borrowerName}/report`,
      description: `${r.about ? `${r.about.replace(/\s+$/, "")} ` : ""}Lien credit record for ${r.borrowerName}: tier ${r.tier}. Pays to its Lien split on Hedera.`,
    };
    const calls: Hex[] = Object.entries(texts).map(([k, v]) =>
      encodeFunctionData({ abi: resolverWriteAbi, functionName: "setText", args: [dns, k, v] }),
    );
    // The subname resolves to the borrower's Hedera payment contract, so agents can pay it by name.
    calls.push(encodeFunctionData({ abi: resolverWriteAbi, functionName: "setAddress", args: [dns, evmCoinType(HEDERA_CHAIN_ID()), r.splitEvm] }));
    const tx = await this.wallet!.writeContract({ address: this.id!.fleetResolver!, abi: resolverWriteAbi, functionName: "multicall", args: [calls] });
    const receipt = await this.pub.waitForTransactionReceipt({ hash: tx });
    if (receipt.status !== "success") throw new Error(`fleet record write reverted: ${tx}`);
    return { spawned, tx };
  }

  /** Removes the subname (prune). Returns null if it was already gone. */
  async prune(borrowerName: string): Promise<Hex | null> {
    if (!this.enabled) throw new Error("fleet not set up: run `npm run setup:fleet`");
    if (!(await this.exists(borrowerName))) return null;
    const hash = await deleteSubname(this.wallet!, { registryAddress: this.id!.subregistry!, label: borrowerName.split(".")[0] });
    const receipt = await this.pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`prune reverted: ${hash}`);
    return hash;
  }
}
