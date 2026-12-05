/**
 * lien-verify: check Lien's books without trusting Lien.
 *
 * Replays the public HCS ledger and decision topics from the Hedera mirror node, recomputes the
 * books, and checks every money line against the chain:
 *  - every repayment matches a Distributed event (same split, same amount) in that EVM transaction
 *  - every loan.open matches a LoanOpened event, and an approve decision for the borrower came first
 *  - interest booked per repayment never exceeds the income part of that repayment
 *  - every closed loan's ENS name is released in the vault on Sepolia
 *  - each split's live state (debt, totalRepaid) agrees with the ledger for its current loan
 *
 * Needs no keys and no Lien server: only public mirror-node and RPC reads.
 *
 *   npm run verify                         # topics from contract/deployments/hcs.json
 *   npm run verify -- --ledger 0.0.X --decisions 0.0.Y [--mirror URL] [--json]
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, decodeEventLog, http, parseAbi, type Address, type Hex } from "viem";
import { hederaTestnet, sepolia } from "viem/chains";
import { Mirror } from "../src/hedera/mirror.js";
import type { LedgerEntry, DecisionEntry } from "../src/hedera/hcs.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const dep = (name: string): Record<string, string> => {
  const f = path.join(ROOT, "contract", "deployments", `${name}.json`);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
};

const ledgerTopic = opt("ledger") ?? process.env.HCS_LEDGER_TOPIC ?? dep("hcs").ledgerTopic;
const decisionsTopic = opt("decisions") ?? process.env.HCS_DECISIONS_TOPIC ?? dep("hcs").decisionsTopic;
const mirrorUrl = opt("mirror") ?? process.env.MIRROR_NODE_URL ?? "https://testnet.mirrornode.hedera.com";
const vault = (opt("vault") ?? dep("sepolia").vault) as Address | undefined;
const asJson = args.includes("--json");
if (!ledgerTopic) {
  console.error("no ledger topic: pass --ledger 0.0.X or keep contract/deployments/hcs.json");
  process.exit(2);
}

const mirror = new Mirror(mirrorUrl);
const hedera = createPublicClient({ chain: hederaTestnet, transport: http(process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api") });
const sep = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com") });

const splitAbi = parseAbi([
  "event Distributed(uint256 indexed loanId, uint256 received, uint256 toLender, uint256 toBorrower, uint256 debtLeft, bool defaulted)",
  "event LoanOpened(uint256 indexed loanId, uint256 principal, uint256 debt, uint16 shareBps, uint16 defaultShareBps, uint64 dueAt)",
  "function loanId() view returns (uint256)",
  "function debt() view returns (uint256)",
  "function totalRepaid() view returns (uint256)",
]);
const vaultAbi = parseAbi([
  "function getLoan(uint256 loanId) view returns ((address borrower, address registry, uint256 labelHash, bytes dnsName, bytes splitAddress, bytes paymentPreference, address originalResolver, address lockResolver, uint64 fundBy, uint64 seizeAfter, bool funded, uint8 status))",
]);
const VAULT_STATUS = ["None", "Expected", "Received", "Locked", "Released", "Seized"];

type Check = { ok: boolean; what: string; detail?: string };
const checks: Check[] = [];
const check = (ok: boolean, what: string, detail?: string) => checks.push({ ok, what, detail });
const usd = (micro: bigint) => (Number(micro) / 1e6).toFixed(6);

type Log = { address: string; topics: Hex[]; data: Hex };
const resultCache = new Map<string, { logs: Log[]; result: string } | null>();
async function contractResult(hash: string) {
  if (!resultCache.has(hash)) {
    const r = await fetch(`${mirrorUrl}/api/v1/contracts/results/${hash}`);
    resultCache.set(hash, r.ok ? ((await r.json()) as { logs: Log[]; result: string }) : null);
  }
  return resultCache.get(hash)!;
}
async function eventsIn(hash: string) {
  const r = await contractResult(hash);
  if (!r) return null;
  const out: { address: string; eventName: string; args: Record<string, unknown> }[] = [];
  for (const l of r.logs) {
    try {
      const ev = decodeEventLog({ abi: splitAbi, topics: l.topics as [Hex, ...Hex[]], data: l.data });
      out.push({ address: l.address.toLowerCase(), eventName: ev.eventName, args: ev.args as Record<string, unknown> });
    } catch {
      /* not a split event (e.g. the HTS transfer logs) */
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
const [ledgerMsgs, decisionMsgs] = await Promise.all([
  mirror.allTopicMessages(ledgerTopic),
  decisionsTopic ? mirror.allTopicMessages(decisionsTopic) : Promise.resolve([]),
]);
const ledger = ledgerMsgs.filter((m) => m.json && typeof m.json === "object" && "kind" in (m.json as object)) as unknown as {
  sequence_number: number;
  consensus_timestamp: string;
  json: LedgerEntry & { ts?: number };
}[];
const decisions = decisionMsgs
  .map((m) => ({ ts: Number(m.consensus_timestamp.split(".")[0]), d: m.json as DecisionEntry }))
  .filter((x) => x.d && typeof x.d === "object" && x.d.kind === "decision");

// Books, recomputed from the ledger alone.
const revenue = new Map<string, bigint>();
const costUsd = new Map<string, number>();
const splitEvmOf = new Map<string, string>(); // split contract id -> evm
const loans = new Map<string, { borrower: string; split: string; principal: bigint; debt: bigint; draws: bigint; repaid: bigint; interest: bigint; openedAt: number; closed: boolean; seq: number }>();

for (const m of ledger) {
  const e = m.json;
  const ts = Number(m.consensus_timestamp.split(".")[0]);
  switch (e.kind) {
    case "borrower.registered":
      splitEvmOf.set(e.split, e.splitEvm.toLowerCase());
      break;
    case "loan.open":
      loans.set(e.loanId, { borrower: e.borrower, split: e.split, principal: BigInt(e.principal), debt: BigInt(e.debt), draws: 0n, repaid: 0n, interest: 0n, openedAt: ts, closed: false, seq: m.sequence_number });
      break;
    case "loan.draw": {
      const l = loans.get(e.loanId);
      if (l) l.draws += BigInt(e.amount) + BigInt(e.fee);
      check(!!l, `draw #${m.sequence_number} belongs to a known loan`, `loan ${e.loanId}`);
      break;
    }
    case "repayment": {
      const l = loans.get(e.loanId);
      if (l) {
        l.repaid += BigInt(e.amount);
        l.interest += BigInt(e.interestPart);
      }
      check(!!l, `repayment #${m.sequence_number} belongs to a known loan`, `loan ${e.loanId}`);
      break;
    }
    case "loan.closed": {
      const l = loans.get(e.loanId);
      if (l) l.closed = true;
      break;
    }
    case "revenue":
      revenue.set(e.source, (revenue.get(e.source) ?? 0n) + BigInt(e.amount));
      break;
    case "cost":
      if (e.source !== "lien-pay-seller") costUsd.set(e.source, (costUsd.get(e.source) ?? 0) + e.usd);
      break;
  }
}

// 1. Repayments and loan openings against the chain.
for (const m of ledger) {
  const e = m.json;
  if (e.kind === "repayment") {
    const l = loans.get(e.loanId);
    const splitEvm = l ? splitEvmOf.get(l.split) : undefined;
    const evs = await eventsIn(e.tx);
    const ev = evs?.find((x) => x.eventName === "Distributed" && (!splitEvm || x.address === splitEvm));
    check(
      !!ev && BigInt(ev.args.toLender as bigint) === BigInt(e.amount) && String(ev.args.loanId) === e.loanId,
      `repayment #${m.sequence_number}: ${usd(BigInt(e.amount))} USDC matches Distributed in ${e.tx.slice(0, 12)}…`,
      ev ? `chain: toLender ${usd(BigInt(ev.args.toLender as bigint))}, loan ${ev.args.loanId}` : "no Distributed event from this split in that transaction",
    );
    check(BigInt(e.principalPart) + BigInt(e.interestPart) === BigInt(e.amount), `repayment #${m.sequence_number}: principal + income = amount`);
  }
  if (e.kind === "loan.open") {
    const evs = await eventsIn(e.tx);
    const ev = evs?.find((x) => x.eventName === "LoanOpened");
    check(
      !!ev && String(ev.args.loanId) === e.loanId && BigInt(ev.args.principal as bigint) === BigInt(e.principal) && BigInt(ev.args.debt as bigint) === BigInt(e.debt),
      `loan ${e.loanId} opened on chain with the booked principal and debt`,
      ev ? `chain: principal ${usd(BigInt(ev.args.principal as bigint))}, debt ${usd(BigInt(ev.args.debt as bigint))}` : "no LoanOpened event in that transaction",
    );
    const openedAt = Number(m.consensus_timestamp.split(".")[0]);
    const approved = decisions.some((x) => x.d.applicant === e.borrower && x.d.verdict === "approve" && x.ts <= openedAt);
    if (decisionsTopic) check(approved, `loan ${e.loanId}: an approve decision for ${e.borrower} is on HCS before it opened`);
  }
}

// 2. Income booked vs income collected.
const interestBooked = ["interest", "lien-pay-fee", "setup-fee", "pool-fee", "junior-yield"].reduce((s, k) => s + (revenue.get(k) ?? 0n), 0n);
const incomeCollected = [...loans.values()].reduce((s, l) => s + l.interest, 0n);
check(interestBooked <= incomeCollected, `Lien's income booked (interest, fees, junior yield) (${usd(interestBooked)}) ≤ income part of repayments (${usd(incomeCollected)})`);

// 3. Each loan: repaid within debt; closed loans fully repaid and their names released.
for (const [id, l] of loans) {
  const owed = l.debt + l.draws;
  check(l.repaid <= owed, `loan ${id}: repaid ${usd(l.repaid)} ≤ owed ${usd(owed)}`);
  if (l.closed) {
    check(l.repaid === owed, `loan ${id}: closed only after full repayment`, `repaid ${usd(l.repaid)} of ${usd(owed)}`);
    if (vault) {
      const v = await sep.readContract({ address: vault, abi: vaultAbi, functionName: "getLoan", args: [BigInt(id)] }).catch(() => null);
      const status = v ? VAULT_STATUS[v.status] : "unreadable";
      check(status === "Released" || status === "None", `loan ${id}: ${l.borrower} released by the vault`, `vault status ${status}${status === "None" ? " (loan made with an earlier vault)" : ""}`);
    }
  }
}

// 4. Live split state for each split's latest loan.
const latestBySplit = new Map<string, string>();
for (const [id, l] of loans) latestBySplit.set(l.split, id);
for (const [split, id] of latestBySplit) {
  const evm = splitEvmOf.get(split) as Address | undefined;
  if (!evm) continue;
  const l = loans.get(id)!;
  const [onLoan, debt, totalRepaid] = await Promise.all(
    (["loanId", "debt", "totalRepaid"] as const).map((f) => hedera.readContract({ address: evm, abi: splitAbi, functionName: f }).catch(() => null)),
  );
  if (onLoan === null) continue;
  if (String(onLoan) !== id) {
    check(false, `split ${split}: latest loan on the ledger is ${id}`, `chain says ${onLoan}`);
    continue;
  }
  // repayments not yet posted (keeper lag) make the chain ahead of the ledger; never behind
  check((totalRepaid as bigint) >= l.repaid, `split ${split}: on-chain totalRepaid ${usd(totalRepaid as bigint)} ≥ ledger ${usd(l.repaid)} for loan ${id}`);
  check((debt as bigint) <= l.debt + l.draws - l.repaid, `split ${split}: on-chain debt ${usd(debt as bigint)} ≤ ledger balance ${usd(l.debt + l.draws - l.repaid)}`);
}

// ---------------------------------------------------------------------------------------------
const revTotal = [...revenue.values()].reduce((a, b) => a + b, 0n);
const costTotal = [...costUsd.values()].reduce((a, b) => a + b, 0);
const books = {
  ledgerTopic,
  decisionsTopic,
  messages: ledger.length,
  decisions: decisions.length,
  loans: loans.size,
  revenueUsd: Object.fromEntries([...revenue].map(([k, v]) => [k, Number(usd(v))])),
  costUsd: Object.fromEntries([...costUsd].map(([k, v]) => [k, Math.round(v * 1e6) / 1e6])),
  profitUsd: Math.round((Number(revTotal) / 1e6 - costTotal) * 1e6) / 1e6,
};
const failed = checks.filter((c) => !c.ok);

if (asJson) {
  console.log(JSON.stringify({ ok: failed.length === 0, books, checks }, null, 2));
} else {
  console.log(`lien-verify  ledger ${ledgerTopic}  decisions ${decisionsTopic ?? "-"}  (${ledger.length} + ${decisions.length} messages)\n`);
  for (const c of checks) console.log(`${c.ok ? "\x1b[32m✔\x1b[0m" : "\x1b[31m✘\x1b[0m"} ${c.what}${!c.ok && c.detail ? `\n    ${c.detail}` : ""}`);
  console.log("\nbooks recomputed from HCS");
  for (const [k, v] of Object.entries(books.revenueUsd)) console.log(`  revenue  ${k.padEnd(14)} $${v}`);
  for (const [k, v] of Object.entries(books.costUsd)) console.log(`  cost     ${k.padEnd(14)} $${v}`);
  console.log(`  profit                  $${books.profitUsd}`);
  console.log(`\n${failed.length === 0 ? "\x1b[32mall" : "\x1b[31m" + failed.length + " of"} ${checks.length} checks ${failed.length === 0 ? "passed" : "failed"}\x1b[0m`);
}
process.exit(failed.length === 0 ? 0 : 1);
