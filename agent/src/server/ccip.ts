import type { Express } from "express";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  encodePacked,
  getAddress,
  hexToBytes,
  isAddress,
  keccak256,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config, HEDERA_CHAIN_ID } from "../config.js";
import type { Lien } from "../lien.js";
import { evmCoinType } from "../util/ids.js";
import { log } from "../log.js";

/**
 * CCIP-Read (EIP-3668) gateway for LienLiveResolver: `<borrower>.loan.lien.eth` resolves its live
 * loan straight from Hedera. The answer is signed with Lien's Sepolia key; the resolver on Sepolia
 * only accepts answers from that key, so a client trusts the gateway exactly as far as it trusts
 * Lien's signature (the same trust as LoanClosed, and every number is checkable on HashScan).
 *
 *   GET /ccip/:sender/:data.json  ->  { data: abi.encode(bytes result, uint64 expires, bytes sig) }
 */

const resolverAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes)"]);
const recordAbi = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function addr(bytes32 node) view returns (address)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);

const addrAbi = parseAbi(["function addr(bytes32 node) view returns (address)"]);
const addrCoinAbi = parseAbi(["function addr(bytes32 node, uint256 coinType) view returns (bytes)"]);

export const LIVE_TEXT_KEYS = [
  "lien.status",
  "lien.debt",
  "lien.repaid",
  "lien.share",
  "lien.due",
  "lien.guardian",
  "lien.borrower",
  "lien.payto",
  "description",
  "url",
] as const;

const TTL_SEC = 300;

/** DNS wire format -> dotted name. */
export function dnsDecode(name: Hex): string {
  const b = hexToBytes(name);
  const labels: string[] = [];
  for (let i = 0; i < b.length && b[i] !== 0; i += b[i] + 1) labels.push(new TextDecoder().decode(b.slice(i + 1, i + 1 + b[i])));
  return labels.join(".");
}

export const liveName = (borrowerName: string) => `${borrowerName.split(".")[0]}.loan.${config().LIEN_ENS_NAME}`;

/** Live records for one name under loan.<lien>. Null fields resolve as empty. */
async function liveRecords(lien: Lien, name: string): Promise<{ texts: Record<string, string>; hedera: Address | null }> {
  if (name === `pool.${config().LIEN_ENS_NAME}`) return poolRecords(lien);
  const root = `loan.${config().LIEN_ENS_NAME}`;
  if (name === root) {
    return {
      texts: { description: `Live Lien loans, read from Hedera through CCIP-Read. Try <borrower>.${root}.`, url: config().PUBLIC_URL },
      hedera: null,
    };
  }
  if (!name.endsWith(`.${root}`)) return { texts: {}, hedera: null };
  const label = name.slice(0, -root.length - 1);
  const b = lien.store.borrowers().find((x) => x.ens_name.split(".")[0] === label);
  if (!b) return { texts: {}, hedera: null };
  const loan = lien.store.loansFor(b.evm)[0];
  const texts: Record<string, string> = {
    "lien.borrower": b.ens_name,
    "lien.payto": b.split_contract_id,
    url: `${config().PUBLIC_URL}/status/${b.ens_name}`,
  };
  if (!loan) return { texts: { ...texts, "lien.status": "no-loan", description: `${b.ens_name} has no Lien loan.` }, hedera: getAddress(b.split_evm) };
  const s = await lien.status({ loanId: loan.loan_id });
  Object.assign(texts, {
    "lien.status": s.overdue ? "overdue" : s.status,
    "lien.debt": s.debtLeftUsdc,
    "lien.repaid": s.repaidUsdc,
    "lien.share": s.currentShare,
    "lien.due": String(s.dueAt),
    "lien.guardian": s.guardian,
    description: `${b.ens_name}: loan ${s.loanId} ${s.overdue ? "overdue" : s.status}, ${s.debtLeftUsdc} USDC left, ${s.currentShare} of each payment to Lien. Live from Hedera.`,
  });
  return { texts, hedera: getAddress(b.split_evm) };
}

/** pool.lien.eth: live pool numbers and where lender agents reach Lien (ENSIP-26). */
async function poolRecords(lien: Lien): Promise<{ texts: Record<string, string>; hedera: Address | null }> {
  const c = config();
  const info = await lien.poolInfo();
  const texts: Record<string, string> = {
    "agent-endpoint[mcp]": `${c.PUBLIC_URL}/mcp`,
    "agent-context": "Lien Pool: deposit idle USDC on Hedera and earn interest from loans to AI agents. Senior layer, behind Lien's first-loss capital. Call the pool_info MCP tool for terms.",
    url: `${c.PUBLIC_URL}/pool`,
  };
  if (!info.enabled || !info.pool) return { texts: { ...texts, description: info.note ?? "", "lien.pool.status": "not-deployed" }, hedera: null };
  const apy = (info.seniorApyEstimate ?? "").split(" ")[0];
  Object.assign(texts, {
    description: `Lien Pool: ${info.totalUsdc} USDC, ${info.utilisation} lent, senior APY ${apy}. Live from Hedera.`,
    "lien.pool.status": "open",
    "lien.pool.tvl": info.totalUsdc,
    "lien.pool.junior": info.juniorUsdc,
    "lien.pool.senior": info.seniorUsdc,
    "lien.pool.utilisation": info.utilisation,
    "lien.pool.apy": apy,
    "lien.pool.fee": info.lienFee,
    "lien.pool.shareprice": info.seniorSharePriceUsdc,
  });
  return { texts, hedera: getAddress(info.pool) };
}

/** Answers one resolve(name, data) call. Returns the ABI-encoded result of the inner record call. */
export async function answer(lien: Lien, name: string, data: Hex): Promise<Hex> {
  const call = decodeFunctionData({ abi: recordAbi, data });
  const rec = await liveRecords(lien, name.toLowerCase());
  if (call.functionName === "text") {
    const key = call.args[1];
    return encodeFunctionResult({ abi: recordAbi, functionName: "text", result: rec.texts[key] ?? "" });
  }
  // one ABI per overload, so the answer is encoded with the right return type
  if (call.args.length === 1) return encodeFunctionResult({ abi: addrAbi, functionName: "addr", result: "0x0000000000000000000000000000000000000000" });
  const coin = call.args[1] as bigint;
  const hedera = coin === evmCoinType(HEDERA_CHAIN_ID()) || coin === evmCoinType(295) ? rec.hedera : null;
  return encodeFunctionResult({ abi: addrCoinAbi, functionName: "addr", result: hedera ?? "0x" });
}

/** Full gateway response for a CCIP-Read request to `sender` (the LienLiveResolver). */
export async function gatewayResponse(lien: Lien, sender: Address, request: Hex, now = Math.floor(Date.now() / 1000)): Promise<Hex> {
  const { args } = decodeFunctionData({ abi: resolverAbi, data: request });
  const result = await answer(lien, dnsDecode(args[0]), args[1]);
  const expires = BigInt(now + TTL_SEC);
  const digest = keccak256(encodePacked(["bytes2", "address", "uint64", "bytes32", "bytes32"], ["0x1900", sender, expires, keccak256(request), keccak256(result)]));
  const key = config().SEPOLIA_PRIVATE_KEY;
  const sig = await privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex).sign({ hash: digest });
  return encodeAbiParameters([{ type: "bytes" }, { type: "uint64" }, { type: "bytes" }], [result, expires, sig]);
}

export function mountCcip(app: Express, lien: Lien) {
  app.get("/ccip/:sender/:data", async (req, res) => {
    const sender = String(req.params.sender);
    const data = String(req.params.data).replace(/\.json$/, "") as Hex;
    if (!isAddress(sender) || !/^0x[0-9a-fA-F]*$/.test(data)) return void res.status(400).json({ message: "bad request" });
    try {
      res.json({ data: await gatewayResponse(lien, getAddress(sender), data) });
    } catch (e) {
      log.warn("ccip gateway failed", (e as Error).message);
      res.status(404).json({ message: (e as Error).message.split("\n")[0] });
    }
  });
}
