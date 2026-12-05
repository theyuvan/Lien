/**
 * @lien/pay-by-name
 *
 * An agent that sells over x402 tells its customers where to pay in its 402 response (`payTo`).
 * A seller with an open Lien loan could point that at a fresh wallet and skip repaying. This
 * package closes that hole on the paying side: before paying a seller you know by ENS name, it
 * resolves the name and refuses the payment unless `payTo` is the address the name commits to.
 *
 *  1. `lien.repay` text record (set by Lien while a loan is open; only Lien can edit it): JSON with
 *     the split account the seller must be paid through.
 *  2. Otherwise the name's Hedera address record (ENSIP-11, coin type 0x80000000 | chainId).
 *  3. Neither set: nothing to enforce; the payment goes ahead (`ok: true, enforced: false`).
 *
 * Works with any x402 client: `payByName` does an unpaid request first, checks every offered
 * requirement, and only then calls your paying fetch (e.g. @x402/fetch's wrapFetchWithPayment).
 */
import { createPublicClient, decodeFunctionResult, encodeFunctionData, http, parseAbi, toHex, type Address, type Hex, type PublicClient } from "viem";
import { namehash, normalize } from "viem/ens";
import { sepolia } from "viem/chains";

export interface RepayRule {
  v: number;
  lender: string; // Lien's Hedera account
  payTo: string; // Hedera id of the seller's split (0.0.x)
  payToEvm: string; // its EVM address
  shareBps: number;
  loan: string;
  due?: number;
  status?: string;
}

export interface NameCommitment {
  name: string;
  /** EVM address from the Hedera address record, lower-case, or null */
  hederaAddress: string | null;
  /** the lien.repay rule, or null when the name has no open Lien loan */
  rule: RepayRule | null;
}

export interface CheckResult {
  ok: boolean;
  /** true when the name commits to an address (so the check meant something) */
  enforced: boolean;
  payTo: string;
  expected: string[];
  reason: string;
  commitment: NameCommitment;
}

export interface Options {
  /** RPC of the chain ENS lives on (default: Sepolia public RPC) */
  ensRpcUrl?: string;
  /** ENS Universal Resolver (default: the ENSv2 one on Sepolia) */
  universalResolver?: Address;
  /** Hedera mirror node, to turn 0.0.x ids into EVM addresses (default: testnet) */
  mirrorUrl?: string;
  /** Hedera EVM chain id for the ENSIP-11 coin type (296 testnet, 295 mainnet) */
  hederaChainId?: number;
  client?: PublicClient;
  fetch?: typeof fetch;
}

const DEFAULTS = {
  ensRpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe" as Address,
  mirrorUrl: "https://testnet.mirrornode.hedera.com",
  hederaChainId: 296,
};

const urAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const recAbi = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);

export const coinTypeForChain = (chainId: number) => BigInt((0x80000000 | chainId) >>> 0);

export function dnsEncode(name: string): Hex {
  const bytes: number[] = [];
  for (const label of name.split(".")) {
    const b = new TextEncoder().encode(label);
    bytes.push(b.length, ...b);
  }
  bytes.push(0);
  return toHex(Uint8Array.from(bytes));
}

export function parseRule(text: string | null | undefined): RepayRule | null {
  if (!text) return null;
  try {
    const r = JSON.parse(text) as RepayRule;
    return typeof r.payTo === "string" && typeof r.payToEvm === "string" ? r : null;
  } catch {
    return null;
  }
}

/** Reads what an ENS name commits a payer to: its lien.repay rule and its Hedera address. */
export async function resolveCommitment(name: string, opts: Options = {}): Promise<NameCommitment> {
  const o = { ...DEFAULTS, ...opts };
  const client = opts.client ?? createPublicClient({ chain: sepolia, transport: http(o.ensRpcUrl) });
  const n = normalize(name);
  const node = namehash(n);
  const call = async (data: Hex) => {
    try {
      const [out] = await client.readContract({ address: o.universalResolver, abi: urAbi, functionName: "resolve", args: [dnsEncode(n), data] });
      return out;
    } catch {
      return null; // no resolver / no record
    }
  };
  const [textOut, addrOut] = await Promise.all([
    call(encodeFunctionData({ abi: recAbi, functionName: "text", args: [node, "lien.repay"] })),
    call(encodeFunctionData({ abi: recAbi, functionName: "addr", args: [node, coinTypeForChain(o.hederaChainId)] })),
  ]);
  const text = textOut ? decodeFunctionResult({ abi: recAbi, functionName: "text", data: textOut }) : null;
  const addr = addrOut ? decodeFunctionResult({ abi: recAbi, functionName: "addr", data: addrOut }) : null;
  return { name: n, rule: parseRule(text), hederaAddress: addr && addr !== "0x" ? addr.toLowerCase() : null };
}

/** 0.0.x (account or contract) or 0x… → lower-case EVM address, via the mirror node. */
export async function toEvm(payTo: string, opts: Options = {}): Promise<string | null> {
  if (/^0x[0-9a-fA-F]{40}$/.test(payTo)) return payTo.toLowerCase();
  if (!/^\d+\.\d+\.\d+$/.test(payTo)) return null;
  const f = opts.fetch ?? fetch;
  const base = opts.mirrorUrl ?? DEFAULTS.mirrorUrl;
  for (const kind of ["contracts", "accounts"]) {
    const res = await f(`${base}/api/v1/${kind}/${payTo}`).catch(() => null);
    if (res?.ok) {
      const body = (await res.json()) as { evm_address?: string | null };
      if (body.evm_address) return body.evm_address.toLowerCase();
    }
  }
  // long-zero form: 0.0.N ↔ 0x000…N
  const num = BigInt(payTo.split(".")[2]);
  return `0x${num.toString(16).padStart(40, "0")}`;
}

/** Is `payTo` the address this name commits to? */
export async function checkPayTo(name: string, payTo: string, opts: Options = {}): Promise<CheckResult> {
  const commitment = await resolveCommitment(name, opts);
  const expected = commitment.rule ? [commitment.rule.payTo, commitment.rule.payToEvm] : commitment.hederaAddress ? [commitment.hederaAddress] : [];
  if (!expected.length) {
    return { ok: true, enforced: false, payTo, expected, reason: `${commitment.name} has no lien.repay rule or Hedera address record; nothing to enforce`, commitment };
  }
  const want = new Set(expected.map((e) => e.toLowerCase()));
  const evm = await toEvm(payTo, opts);
  const ok = want.has(payTo.toLowerCase()) || (evm !== null && want.has(evm));
  const source = commitment.rule ? `lien.repay (loan ${commitment.rule.loan}, ${commitment.rule.shareBps / 100}% to ${commitment.rule.lender})` : "its Hedera address record (ENSIP-11)";
  return {
    ok,
    enforced: true,
    payTo,
    expected,
    reason: ok ? `payTo matches ${source}` : `payTo ${payTo} is not the address ${commitment.name} commits to through ${source}`,
    commitment,
  };
}

export class PayByNameRefused extends Error {
  constructor(readonly result: CheckResult) {
    super(`pay-by-name refused: ${result.reason}`);
  }
}

interface Accept {
  payTo: string;
  network?: string;
  scheme?: string;
}

/** Reads the payment requirements from a 402 (x402 v2 PAYMENT-REQUIRED header, or v1 JSON body). */
export async function requirementsOf(res: Response): Promise<Accept[]> {
  const header = res.headers.get("PAYMENT-REQUIRED");
  if (header) {
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header), (ch) => ch.charCodeAt(0)))) as { accepts?: Accept[] };
    return json.accepts ?? [];
  }
  const body = (await res.clone().json().catch(() => ({}))) as { accepts?: Accept[] };
  return body.accepts ?? [];
}

/**
 * Pays `url` (sold by the agent named `name`) with your x402 paying fetch, but only if every
 * payment option the seller offers on Hedera pays the address the name commits to.
 */
export async function payByName(
  name: string,
  url: string,
  payingFetch: (input: string, init?: RequestInit) => Promise<Response>,
  init?: RequestInit,
  opts: Options = {},
): Promise<Response> {
  const f = opts.fetch ?? fetch;
  const probe = await f(url, init);
  if (probe.status !== 402) return probe; // free, or an error: nothing to pay
  const accepts = (await requirementsOf(probe)).filter((a) => !a.network || a.network.startsWith("hedera:"));
  if (!accepts.length) throw new Error("seller offers no Hedera payment option");
  for (const a of accepts) {
    const r = await checkPayTo(name, a.payTo, opts);
    if (!r.ok) throw new PayByNameRefused(r);
  }
  return payingFetch(url, init);
}
