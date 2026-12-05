/**
 * End-to-end run of Lien on Hedera testnet + Sepolia with a brand-new cast, driven through the same
 * CLIs a user runs. Prints every step's output, explorer links for every transaction, live ENS
 * read-backs and which sponsor feature each step uses. Needs the Lien server running (npm start).
 *
 *   npm run e2e
 *   PERSONA=research E2E_FLEET=1 npm run e2e      one demo-fleet agent (see scripts/demo/personas.ts)
 *   E2E_LEAVE_OPEN=1                               stop mid-repayment, leaving the loan open
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import * as path from "node:path";
import { createPublicClient, http, keccak256, parseAbi, stringToHex, type Address } from "viem";
import { sepolia } from "viem/chains";
import { ROOT, config } from "../src/config.js";
import { EnsRecords } from "../src/ens/records.js";
import { identity } from "../src/ens/identity.js";
import { erc7930, evmCoinType } from "../src/util/ids.js";
import { persona } from "./demo/personas.js";

const c = config();
const LIEN = c.PUBLIC_URL.replace(/\/$/, "").includes("localhost") ? `http://localhost:${c.PORT}` : c.PUBLIC_URL;
const MIRROR = c.MIRROR_NODE_URL;
const NET = c.HEDERA_NETWORK;
const RUN = new Date().toISOString().replace(/[:.]/g, "-");
const ACTORS = path.join(ROOT, "data", `e2e-actors-${RUN}.json`);
const SHOP_PORT = 8501;
const ens = new EnsRecords();
const sep = createPublicClient({ chain: sepolia, transport: http(c.SEPOLIA_RPC_URL) });
const started = Math.floor(Date.now() / 1000);
const P = persona();
/** fleet mode: one demo-fleet agent; skips the cheater and the record-delegation demo to save gas */
const FLEET = process.env.E2E_FLEET === "1";
const LEAVE_OPEN = process.env.E2E_LEAVE_OPEN === "1";
// buy enough to show about 1.5 USDC of sales from 3 customers, whatever the price
const ROUND = Math.max(3, Math.round(500_000 / Number(P.priceMicro)));

// ---------------------------------------------------------------------------------------------
// output helpers
// ---------------------------------------------------------------------------------------------
const B = (s: string) => `\x1b[1m${s}\x1b[0m`;
const DIM = (s: string) => `\x1b[2m${s}\x1b[0m`;
const TAG = (s: string) => `\x1b[36m[${s}]\x1b[0m`;
let stepNo = 0;
function step(title: string, features: string[]) {
  stepNo++;
  console.log(`\n${B(`━━━ ${stepNo}. ${title}`)}`);
  console.log("    " + features.map(TAG).join(" "));
}
const line = (s = "") => console.log("    " + s);
const kv = (k: string, v: unknown) => line(`${k.padEnd(26)} ${v}`);

const etherscan = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const etherscanAddr = (a: string) => `https://sepolia.etherscan.io/address/${a}`;
const hashscanAcct = (id: string) => `https://hashscan.io/${NET}/account/${id}`;
const hashscanContract = (id: string) => `https://hashscan.io/${NET}/contract/${id}`;
const hashscanTopic = (id: string) => `https://hashscan.io/${NET}/topic/${id}`;
const ensApp = (n: string) => `https://sepolia.app.ens.domains/${n}`;

/** HashScan link for a Hedera tx id (0.0.x@s.n) or an EVM tx hash on Hedera, via its consensus timestamp. */
async function hashscanTx(idOrHash: string): Promise<string> {
  for (let i = 0; i < 10; i++) {
    try {
      if (idOrHash.startsWith("0x")) {
        const r = await fetch(`${MIRROR}/api/v1/contracts/results/${idOrHash}`);
        if (r.ok) return `https://hashscan.io/${NET}/transaction/${((await r.json()) as { timestamp: string }).timestamp}`;
      } else {
        const [acct, ts] = idOrHash.split("@");
        const id = `${acct}-${ts.replace(".", "-")}`;
        const r = await fetch(`${MIRROR}/api/v1/transactions/${id}`);
        if (r.ok) {
          const t = ((await r.json()) as { transactions: { consensus_timestamp: string }[] }).transactions[0];
          if (t) return `https://hashscan.io/${NET}/transaction/${t.consensus_timestamp}`;
        }
      }
    } catch {
      /* retry */
    }
    await sleep(2000);
  }
  return `(not yet indexed: ${idOrHash})`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(label: string, fn: () => Promise<T | null | undefined | false>, timeoutSec = 300): Promise<T> {
  const t0 = Date.now();
  process.stdout.write(`    ${DIM(`waiting: ${label} `)}`);
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) {
      console.log(DIM(`(${Math.round((Date.now() - t0) / 1000)}s)`));
      return v as T;
    }
    if (Date.now() - t0 > timeoutSec * 1000) throw new Error(`timed out waiting for ${label}`);
    process.stdout.write(DIM("."));
    await sleep(5000);
  }
}

/** Runs one of the project CLIs and returns its stdout (also echoed, dimmed). */
function cli(script: string, args: string[] = [], env: Record<string, string> = {}, echo = true): string {
  const out = execFileSync("npx", ["tsx", script, ...args], {
    cwd: path.join(ROOT, "agent"),
    env: { ...process.env, DEMO_ACTORS_FILE: ACTORS, ...env },
    encoding: "utf8",
    shell: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (echo) for (const l of out.trim().split("\n")) console.log(DIM("    │ " + l));
  return out;
}
const jsonOf = (out: string) => JSON.parse(out.slice(out.indexOf("{")));
const api = async (p: string) => (await fetch(`${LIEN}${p}`)).json() as Promise<any>;
const usdcOf = async (acct: string) => {
  const r = (await (await fetch(`${MIRROR}/api/v1/accounts/${acct}/tokens?token.id=${c.USDC_TOKEN_ID}`)).json()) as { tokens: { balance: number }[] };
  return (r.tokens[0]?.balance ?? 0) / 1e6;
};
/** HCS messages on a topic after the sequence number captured at the start of this run. */
async function ledgerSince(topic: "ledger" | "decisions", _unused?: number) {
  return (await api(`/ledger/${topic}?since=${startSeq[topic]}`)) as { sequence_number: number; json: any }[];
}
async function lastSeq(topic: "ledger" | "decisions") {
  let since = 0;
  for (;;) {
    const page = (await api(`/ledger/${topic}?since=${since}`)) as { sequence_number: number }[];
    if (!page.length) return since;
    since = page[page.length - 1].sequence_number;
    if (page.length < 100) return since;
  }
}

let shop: ChildProcess | undefined;
function stopShop() {
  if (!shop?.pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(shop.pid), "/T", "/F"], { stdio: "ignore" });
    else shop.kill();
  } catch {
    /* already gone */
  }
  shop = undefined;
}
process.on("exit", stopShop);

// ---------------------------------------------------------------------------------------------
console.log(B(`\nLien end-to-end run ${RUN}`));
console.log(DIM(`Lien API ${LIEN}   Hedera ${NET}   ENS Sepolia (ENSv2)   actors ${path.relative(ROOT, ACTORS)}`));
if (!(await api("/health").catch(() => null))?.ok) throw new Error(`Lien is not running at ${LIEN}: start it with npm start`);
const startSeq = { ledger: await lastSeq("ledger"), decisions: await lastSeq("decisions") };

// 1 -------------------------------------------------------------------------------------------
step("Lien's own identity: lien.eth, ERC-8004, HCS books", ["ENSv2 Universal Resolver", "ENSIP-26", "ENSIP-25", "ENSIP-31", "ENSIP-11", "ERC-8004", "Hedera HCS"]);
const id = identity()!;
const lienName = c.LIEN_ENS_NAME;
kv("lien.eth", ensApp(lienName));
kv("owner", await ens.ownerOf(lienName));
kv("resolver (PermissionedResolver)", id.resolver);
kv("agent-endpoint[mcp]", await ens.text(lienName, "agent-endpoint[mcp]"));
kv("agent-context", ((await ens.text(lienName, "agent-context")) ?? "").split("\n")[0] + " …");
const regKey = `agent-registration[${erc7930(11155111, c.ERC8004_REGISTRY as Address)}][${c.ERC8004_AGENT_ID}]`;
kv("ENSIP-25 link", `${regKey} = ${await ens.text(lienName, regKey)}`);
kv("ENSIP-31 payment-preference", await ens.data(lienName, "payment-preference"));
kv("ENSIP-11 Hedera address", await ens.addr(lienName, evmCoinType(296)));
kv("fleet subregistry", `${await ens.text(lienName, "lien.fleet.registry")}  (agent ${await ens.text(lienName, "lien.fleet.agent")})`);
const ercAbi = parseAbi(["function ownerOf(uint256) view returns (address)", "function tokenURI(uint256) view returns (string)"]);
kv("ERC-8004 agent", `#${c.ERC8004_AGENT_ID} owner ${await sep.readContract({ address: c.ERC8004_REGISTRY as Address, abi: ercAbi, functionName: "ownerOf", args: [BigInt(c.ERC8004_AGENT_ID)] })}`);
kv("ERC-8004 agentURI", await sep.readContract({ address: c.ERC8004_REGISTRY as Address, abi: ercAbi, functionName: "tokenURI", args: [BigInt(c.ERC8004_AGENT_ID)] }));
kv("HCS ledger topic", hashscanTopic(c.HCS_LEDGER_TOPIC));
kv("HCS decisions topic", hashscanTopic(c.HCS_DECISIONS_TOPIC));
kv("Lien account", `${hashscanAcct(c.LIEN_ACCOUNT_ID)}  USDC ${await usdcOf(c.LIEN_ACCOUNT_ID)}`);

// 2 -------------------------------------------------------------------------------------------
step("Fresh cast: shop agent, 3 customers, cheater (Hedera accounts + ENSv2 names)", ["Hedera accounts (ECDSA alias)", "HTS USDC", "ENSv2 ETHRegistrar commit/register"]);
const setupOut = cli("scripts/demo/setup.ts", [], { CUSTOMER_USDC: process.env.E2E_CUSTOMER_USDC ?? "1.5", CHEATER_USDC: process.env.E2E_CHEATER_USDC ?? "1.2", CUSTOMERS: "3", SKIP_CHEATER: FLEET ? "1" : "0" }, false);
for (const l of setupOut.split("\n").filter((l) => /^(shop|customer|cheater)|register .*: 0x/.test(l))) {
  const m = l.match(/(register [^:]+): (0x[0-9a-f]{64})/);
  line(m ? `${m[1]}  ${etherscan(m[2])}` : l.trim());
}
const actors = JSON.parse((await import("node:fs")).readFileSync(ACTORS, "utf8")) as { role: string; accountId: string; evm: string; ensName?: string }[];
const S = actors.find((a) => a.role === "shop")!;
const X = actors.find((a) => a.role === "cheater");
for (const a of actors) kv(`${a.role} ${a.accountId}`, `${hashscanAcct(a.accountId)}${a.ensName ? `  ${a.ensName}` : ""}`);

// 3 -------------------------------------------------------------------------------------------
step(`${S.ensName} registers with Lien: gets its payment split`, ["Hedera smart contract (LienSplitFactory)", "HIP-206 token association", "Hedera HCS"]);
const reg = jsonOf(cli("scripts/borrower-cli.ts", ["register"]));
kv("split contract (x402 payTo)", `${reg.split.contractId}  ${hashscanContract(reg.split.contractId)}`);
kv("createSplit tx", await hashscanTx(reg.split.tx));
kv("split associated with USDC", ((await (await fetch(`${MIRROR}/api/v1/accounts/${reg.split.contractId}/tokens?token.id=${c.USDC_TOKEN_ID}`)).json()) as any).tokens.length > 0);

// 4 -------------------------------------------------------------------------------------------
step(`${S.ensName} points its ENS name at the split`, ["ENSv2 VerifiableFactory", "ENSv2 PermissionedResolver", "ENSIP-11"]);
const pointOut = cli("scripts/borrower-cli.ts", ["point"]);
for (const h of pointOut.match(/0x[0-9a-f]{64}/g) ?? []) line(etherscan(h));
kv("resolves: Hedera address", `${await ens.hederaPaymentAddress(S.ensName!)}  (= split ${reg.split.evm})`);
const descOut = cli("scripts/borrower-cli.ts", ["profile", "--key", "description", "--value", P.description], {}, false);
kv("description record", `${P.description}  ${descOut.match(/0x[0-9a-f]{64}/)?.[0] ? etherscan(descOut.match(/0x[0-9a-f]{64}/)![0]) : descOut.trim()}`);

// 5 -------------------------------------------------------------------------------------------
step(`${S.ensName} opens for business (GET ${P.path}); 3 customers buy ${ROUND * 3} times over x402`, ["x402 (Hedera exact scheme)", "x402.org facilitator", "HTS USDC"]);
shop = spawn("npx", ["tsx", "scripts/demo/shop-agent.ts"], { cwd: path.join(ROOT, "agent"), env: { ...process.env, DEMO_ACTORS_FILE: ACTORS, SHOP_PORT: String(SHOP_PORT), PERSONA: process.env.PERSONA ?? "forecast" }, shell: true });
const SHOP_URL = `http://localhost:${SHOP_PORT}${P.path}`;
await waitFor("shop answering 402", async () => (await fetch(SHOP_URL)).status === 402, 60);
const buy1 = cli("scripts/demo/customer.ts", [], { COUNT: String(ROUND), SHOP_URL }, false);
const txs1 = [...buy1.matchAll(/tx (0\.0\.\d+@\d+\.\d+)/g)].map((m) => m[1]);
kv("payments settled", `${txs1.length} (each a USDC transfer customer -> split, fee paid by the facilitator)`);
for (const t of txs1.slice(0, 3)) line(await hashscanTx(t));
line(DIM(`… and ${txs1.length - 3} more`));
// No loan yet, so Lien doesn't pay gas for this split: the shop sweeps its own income (100% to it).
const sweepOut = cli("scripts/borrower-cli.ts", ["sweep"]);
kv("shop sweeps its split", sweepOut.match(/tx (0x[0-9a-f]{64})/)?.[1] ?? sweepOut.trim());
await waitFor("split emptied to the shop", async () => (await usdcOf(reg.split.contractId)) === 0);
kv("shop USDC", await usdcOf(S.accountId));

// 6 -------------------------------------------------------------------------------------------
step("Fleet: keeper spawns the shop's subname under lien.eth", ["ENSv2 subregistry (UserRegistry)", "EAC per-record roles (fleet hot key)", "ENSIP-11"]);
const sub = `${S.ensName!.split(".")[0]}.${lienName}`;
await waitFor(`${sub} to exist`, async () => (await ens.text(sub, "lien.tier")) !== null);
kv(sub, ensApp(sub));
kv("pays to (Hedera addr)", await ens.hederaPaymentAddress(sub));
kv("lien.tier / status", `${await ens.text(sub, "lien.tier")} / ${await ens.text(sub, "lien.status")}`);

// 7 -------------------------------------------------------------------------------------------
step("Shop applies for credit", ["Hedera mirror node (live data)", "funding-graph self-funding check", "Gemini credit memo", "Hedera HCS decision log", "LienVault.expectLock (Sepolia)"]);
const applyOut = jsonOf(cli("scripts/borrower-cli.ts", ["apply"], {}, false));
kv("verdict", B(applyOut.verdict));
for (const r of applyOut.reasons) line("· " + r);
if (applyOut.memo) line(`memo: ${applyOut.memo}`);
if (applyOut.verdict !== "approve") throw new Error("shop was not approved; see reasons above");
const offer = applyOut.offer;
kv("offer", `${offer.principalUsdc} USDC, fee ${offer.interestUsdc}, repay ${offer.repayUsdc}, ${offer.shareOfEachPayment} of each sale`);
kv("vault.expectLock tx", etherscan(offer.expectLockTx));

// 8 -------------------------------------------------------------------------------------------
step("Shop moves its name into the vault (the collateral)", ["ENSv2 PermissionedRegistry ERC-1155 transfer", "LienVault"]);
const lockOut = cli("scripts/borrower-cli.ts", ["lock"]);
for (const h of lockOut.match(/0x[0-9a-f]{64}/g) ?? []) kv("safeTransferFrom tx", etherscan(h));
kv("name owner now", `${await ens.ownerOf(S.ensName!)}  (vault ${c.LIEN_VAULT})`);

// 9 -------------------------------------------------------------------------------------------
step("Shop signs the terms; Lien disburses", ["EIP-712", "LienVault.activate (VerifiableFactory resolver)", "Hedera Agent Kit + LoanCapPolicy", "LienSplit.openLoan (HTS transferFrom)", "Hedera HCS"]);
const acc = jsonOf(cli("scripts/borrower-cli.ts", ["accept"]));
kv("openLoan tx (USDC moves here)", await hashscanTx(acc.tx));
kv("lock resolver", `${acc.lockResolver}  ${etherscanAddr(acc.lockResolver)}`);
kv("vault status", (await api(`/status/${S.ensName}`)).vault.status);
kv("name resolves (Hedera)", `${await ens.hederaPaymentAddress(S.ensName!)}  lien.status=${await ens.text(S.ensName!, "lien.status")}`);
const audit = (await ledgerSince("decisions", started)).find((m) => typeof m.json === "string" ? m.json.includes("approve_token_allowance") : JSON.stringify(m.json).includes("approve_token_allowance"));
if (audit) line(`Agent Kit audit on HCS (#${audit.sequence_number}): ${String(typeof audit.json === "string" ? audit.json : JSON.stringify(audit.json)).replace(/\s+/g, " ").slice(0, 140)}…`);
kv("shop USDC after loan", await usdcOf(S.accountId));

// 10 ------------------------------------------------------------------------------------------
const lr = parseAbi(["function roles(uint256 resource, address account) view returns (uint256)"]);
if (!FLEET) {
step("While locked: per-record delegation (Enhanced Access Control)", ["ENSv2 EAC grantSetterRoles", "ENSIP-26"]);
for (const [k, v] of [["agent-endpoint[mcp]", "https://shop.example/mcp"], ["lien.status", "released"], ["com.twitter", "shop"]]) {
  const out = cli("scripts/borrower-cli.ts", ["profile", "--key", k, "--value", v], {}, false);
  const h = out.match(/0x[0-9a-f]{64}/g)?.pop();
  line(/DENIED/.test(out) ? `DENIED   ${k.padEnd(22)} (not delegated to the shop)` : `ALLOWED  ${k.padEnd(22)} ${h ? etherscan(h) : ""}`);
}
kv("roles(keccak('agent-endpoint[mcp]'))", await sep.readContract({ address: acc.lockResolver, abi: lr, functionName: "roles", args: [BigInt(keccak256(stringToHex("agent-endpoint[mcp]"))), S.evm as Address] }));
kv("roles(keccak('lien.status'))", await sep.readContract({ address: acc.lockResolver, abi: lr, functionName: "roles", args: [BigInt(keccak256(stringToHex("lien.status"))), S.evm as Address] }));
kv("agent-endpoint[mcp] resolves", await ens.text(S.ensName!, "agent-endpoint[mcp]"));
}

// 11 ------------------------------------------------------------------------------------------
step(LEAVE_OPEN ? "More sales start repaying the loan (left open for the live view)" : "More sales repay the loan automatically", ["x402", "LienSplit.distribute()", "Hedera HCS ledger"]);
let closed: any = null;
for (let round = 1; round <= (LEAVE_OPEN ? 1 : 6) && !closed; round++) {
  const before = Number((await api(`/status/${S.ensName}`)).repaidUsdc ?? 0);
  const buy = cli("scripts/demo/customer.ts", [], { COUNT: String(Math.ceil(ROUND / 2)), SHOP_URL }, false);
  kv(`round ${round}: payments settled`, [...buy.matchAll(/tx (0\.0\.\d+@\d+\.\d+)/g)].length);
  // wait for the keeper to book this round's repayment (or close the loan), then buy again if needed
  const s = await waitFor("keeper: repayment booked", async () => {
    const st = await api(`/status/${S.ensName}`);
    return st.status === "closed" || Number(st.repaidUsdc) > before ? st : null;
  }, 240).catch(() => null);
  if (s) kv(`round ${round}: repaid`, `${s.repaidUsdc} USDC, ${s.debtLeftUsdc ?? 0} left`);
  if (s?.status === "closed") closed = s;
}
if (LEAVE_OPEN) {
  const s = await api(`/status/${S.ensName}`);
  kv("loan", `${s.status}, repaid ${s.repaidUsdc} USDC, ${s.debtLeftUsdc} left, vault ${s.vault?.status}`);
  // the name now resolves through the vault's lock resolver: put its description there too
  const d = cli("scripts/borrower-cli.ts", ["profile", "--key", "description", "--value", P.description], {}, false);
  kv("description on the lock resolver", /DENIED/.test(d) ? "not delegated" : "set");
  stopShop();
  console.log(B(`
✔ ${S.ensName} is borrowing and repaying; loan left open (${Math.round(Date.now() / 1000 - started)}s)
`));
  process.exit(0);
}
if (!closed) closed = await waitFor("keeper: repayment, LoanClosed signature, name released", async () => {
  const s = await api(`/status/${S.ensName}`);
  return s.status === "closed" ? s : null;
}, 420);
kv("loan", `${closed.status}, repaid ${closed.repaidUsdc} USDC, vault ${closed.vault.status}`);
for (const m of await ledgerSince("ledger", started)) {
  const e = m.json;
  if (e.kind === "repayment") kv(`HCS #${m.sequence_number} repayment`, `${Number(e.amount) / 1e6} USDC (interest ${Number(e.interestPart) / 1e6})  ${await hashscanTx(e.tx)}`);
  if (e.kind === "revenue") kv(`HCS #${m.sequence_number} revenue`, `${e.source} ${Number(e.amount) / 1e6} USDC`);
  if (e.kind === "loan.closed") kv(`HCS #${m.sequence_number} loan.closed`, `release tx ${etherscan(e.releaseTx)}`);
}

// 12 ------------------------------------------------------------------------------------------
step("After release: name back with the shop, fleet record updated", ["ENSv2 registry", "EAC revoke", "fleet subtree"]);
kv("name owner", `${await ens.ownerOf(S.ensName!)}  (shop ${S.evm})`);
kv("resolver restored", await ens.resolverOf(S.ensName!));
kv("per-record grant revoked", `roles = ${await sep.readContract({ address: acc.lockResolver, abi: lr, functionName: "roles", args: [BigInt(keccak256(stringToHex("agent-endpoint[mcp]"))), S.evm as Address] })}`);
await waitFor(`${sub} updated to repaid`, async () => (await ens.text(sub, "lien.status")) === "repaid", 180);
kv(sub, `tier ${await ens.text(sub, "lien.tier")}, on-time ${await ens.text(sub, "lien.loans.ontime")}, status ${await ens.text(sub, "lien.status")}`);

// 13 ------------------------------------------------------------------------------------------
if (X) {
step(`Cheater ${X.ensName} fakes revenue and applies`, ["funding-graph walk on the mirror node", "Hedera HCS decision log"]);
const xreg = jsonOf(cli("scripts/borrower-cli.ts", ["register", "--as", "cheater"], {}, false));
kv("cheater split", xreg.split.contractId);
const fakes = cli("scripts/demo/cheater.ts", [], { FAKES: "3", FAKE_PAYMENT_MICRO: "300000" }, false);
for (const l of fakes.split("\n").filter((l) => l.includes("fake customer"))) line(l.trim());
await sleep(6000);
const xapp = jsonOf(cli("scripts/borrower-cli.ts", ["apply", "--as", "cheater"], {}, false));
kv("verdict", B(xapp.verdict));
for (const r of xapp.reasons) line("· " + r);
}

// 14 ------------------------------------------------------------------------------------------
step("Lien's books and decisions from this run (all on HCS)", ["Hedera HCS", "mirror node"]);
for (const m of await ledgerSince("ledger", started)) {
  const e = m.json;
  const brief = e.kind === "cost" ? `${e.source} $${e.usd}` : e.kind === "revenue" ? `${e.source} ${Number(e.amount) / 1e6} USDC` : e.kind.startsWith("fleet") ? `${e.name}${e.tier ? ` tier ${e.tier}` : ""}` : e.kind === "borrower.registered" ? `${e.borrower} -> ${e.split}` : e.loanId ? `loan ${e.loanId}` : "";
  line(`ledger #${String(m.sequence_number).padEnd(4)} ${e.kind.padEnd(20)} ${brief}`);
}
for (const m of await ledgerSince("decisions", started)) {
  const e = m.json;
  line(`decision #${String(m.sequence_number).padEnd(3)} ${typeof e === "string" ? "Agent Kit audit: " + e.replace(/\s+/g, " ").slice(0, 70) : `${e.applicant} -> ${e.verdict}`}`);
}
const books = await api("/books");
kv("revenue / cost (all time)", `$${books.revenueUsd.toFixed(4)} / $${books.costUsd.toFixed(4)}`);
kv("ledger", hashscanTopic(c.HCS_LEDGER_TOPIC));
kv("decisions", hashscanTopic(c.HCS_DECISIONS_TOPIC));

stopShop();
console.log(B(`\n✔ end-to-end run complete (${Math.round(Date.now() / 1000 - started)}s)\n`));
process.exit(0);
