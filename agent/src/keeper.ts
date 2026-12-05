import { getAddress } from "viem";
import { config } from "./config.js";
import { seniorInterestLog, type Lien } from "./lien.js";
import { Mirror } from "./hedera/mirror.js";
import { Fleet, fleetName, type FleetRecord } from "./ens/fleet.js";
import { fmtUsdc, usdc } from "./util/units.js";
import type { LoanRow } from "./store.js";
import { splitPayments } from "./underwriting/sources.js";
import { log } from "./log.js";

const now = () => Math.floor(Date.now() / 1000);

/**
 * Runs every KEEPER_INTERVAL_SEC:
 *  - calls distribute() on every split holding USDC, books the repayment and Lien's interest
 *  - closes repaid loans: signs LoanClosed, releases the name, updates the ENS credit tier
 *  - marks overdue loans (the split switches to the default share by itself)
 *  - cancels offers whose borrower never locked the name
 * Every hour it books Hedera network fees as a cost and posts a treasury snapshot.
 */
export class Keeper {
  private mirror = new Mirror();
  private fleet = new Fleet();
  private running = false;
  private timer?: NodeJS.Timeout;

  constructor(private lien: Lien) {}

  start() {
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.tick();
      } catch (e) {
        log.error("keeper tick failed", e);
      } finally {
        this.running = false;
      }
    };
    void tick();
    this.timer = setInterval(tick, config().KEEPER_INTERVAL_SEC * 1000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    // Loans repaid on chain whose name release failed earlier: retry.
    for (const l of this.lien.store.loans("repaid")) await this.close(l.loan_id);
    await this.collect();
    await this.settlePool().catch((e) => log.error("pool settlement failed; will retry", e));
    await this.guardian().catch((e) => log.error("guardian failed", e));
    await this.syncRepayRules().catch((e) => log.error("lien.repay sync failed", e));
    await this.expireOffers();
    await this.reconcileFleet().catch((e) => log.error("fleet reconcile failed", e));
    await this.hourly();
  }

  /**
   * The fleet's evolutionary loop. Each borrower's subname should exist while it is in good
   * standing (with its current tier) and be pruned while a loan is overdue. Repaying regrows it.
   */
  private async reconcileFleet() {
    if (!this.fleet.enabled) return;
    const { store, books } = this.lien;
    for (const b of store.borrowers()) {
      const loans = store.loansFor(b.evm);
      const overdue = loans.find(
        (l) => l.status === "open" && now() > l.due_at && BigInt(l.repaid_total) < BigInt(l.debt) + BigInt(l.drawn_total),
      );
      const state = store.get(`fleet:${b.ens_name}`); // "present" | "pruned" | undefined
      const name = fleetName(b.ens_name);
      if (overdue) {
        if (state === "pruned") continue;
        const tx = await this.fleet.prune(b.ens_name);
        store.set(`fleet:${b.ens_name}`, "pruned");
        await books.post({ kind: "fleet.prune", name, borrower: b.ens_name, reason: `loan ${overdue.loan_id} overdue`, tx: tx ?? "" });
        log.warn(`fleet: pruned ${name} (loan ${overdue.loan_id} overdue)`);
        continue;
      }
      const h = this.lien.history(b.evm);
      // the agent's own description; while its name sits in the vault it may not resolve, so keep the last one seen
      const seen = await this.lien.ens.text(b.ens_name, "description").catch(() => null);
      if (seen) store.set(`about:${b.ens_name}`, seen.slice(0, 200));
      const about = store.get(`about:${b.ens_name}`) ?? undefined;
      const record: FleetRecord = {
        borrowerName: b.ens_name,
        borrowerEvm: b.evm as `0x${string}`,
        splitEvm: b.split_evm as `0x${string}`,
        splitContractId: b.split_contract_id,
        tier: h.tier,
        points: h.points,
        onTime: h.onTime,
        late: h.late,
        defaults: h.defaults,
        status: loans.some((l) => l.status === "open") ? "active" : loans.some((l) => l.status === "closed") ? "repaid" : "active",
        about,
      };
      const fingerprint = JSON.stringify({ ...record, points: undefined, daysActive: undefined });
      if (state === "present" && store.get(`fleet-record:${b.ens_name}`) === fingerprint) continue;
      const { spawned, tx } = await this.fleet.upsert(record);
      const kind = !spawned ? "fleet.update" : state === "pruned" ? "fleet.regrow" : "fleet.spawn";
      store.set(`fleet:${b.ens_name}`, "present");
      store.set(`fleet-record:${b.ens_name}`, fingerprint);
      await books.post({ kind, name, borrower: b.ens_name, tier: record.tier, tx });
      log.info(`fleet: ${kind.split(".")[1]} ${name} (tier ${record.tier})`);
    }
  }

  /**
   * Lien pays the gas for every distribute() it calls, so it only calls it when there is a loan to
   * collect and enough has arrived to be worth it. With no open loan the split owes Lien nothing:
   * the borrower sweeps its own income (distribute() is open to anyone; `npm run borrower -- sweep`).
   */
  private shouldDistribute(loan: LoanRow, balance: bigint): string | null {
    const c = config();
    const owed = BigInt(loan.debt) + BigInt(loan.drawn_total) - BigInt(loan.repaid_total);
    const last = Number(this.lien.store.get(`distributed:${loan.loan_id}`) ?? loan.opened_at ?? 0);
    if (now() > loan.due_at) return "overdue";
    if (balance >= usdc(c.MIN_DISTRIBUTE_USDC)) return "threshold";
    if ((balance * BigInt(loan.share_bps)) / 10_000n >= owed) return "clears the loan";
    if (now() - last >= c.DISTRIBUTE_MAX_WAIT_SEC) return "max wait";
    return null;
  }

  private async collect() {
    const { store, splits, books } = this.lien;
    const usdcId = config().USDC_TOKEN_ID;
    for (const b of store.borrowers()) {
      const loan = store.loansFor(b.evm).find((l) => l.status === "open");
      if (!loan) continue;
      const balance = await this.mirror.tokenBalance(b.split_contract_id, usdcId).catch(() => 0n);
      const why = balance > 0n ? this.shouldDistribute(loan, balance) : null;
      if (why) {
        const { tx, event, repaid } = await splits.distribute(getAddress(b.split_evm));
        store.set(`distributed:${loan.loan_id}`, String(now()));
        const toLender = event?.toLender ?? 0n;
        if (toLender > 0n) {
          // Split each repayment pro rata between principal and Lien's income (interest + Lien Pay fees).
          const totalDebt = BigInt(loan.debt) + BigInt(loan.drawn_total);
          const income = BigInt(loan.interest) + BigInt(loan.fees_total);
          const incomePart = (toLender * income) / totalDebt;
          const feePart = income === 0n ? 0n : (incomePart * BigInt(loan.fees_total)) / income;
          const interestPart = incomePart - feePart;
          const repaidTotal = BigInt(loan.repaid_total) + toLender;
          store.setLoan(loan.loan_id, { repaid_total: repaidTotal.toString() });
          await books.post({
            kind: "repayment",
            loanId: loan.loan_id,
            amount: toLender.toString(),
            principalPart: (toLender - incomePart).toString(),
            interestPart: incomePart.toString(),
            debtLeft: (event?.debtLeft ?? 0n).toString(),
            tx,
          });
          await books.revenue("lien-pay-fee", feePart, tx, b.ens_name);
          // The first loan's setup fee is Lien's (it paid for the split), never the pool's.
          const setupFee = BigInt(store.get(`setup-fee:${loan.loan_id}`) ?? "0");
          const setupPart = BigInt(loan.interest) === 0n ? 0n : (interestPart * setupFee) / BigInt(loan.interest);
          await books.revenue("setup-fee", setupPart, tx, b.ens_name);
          if (this.lien.pool) {
            // Pool-funded: its share of this repayment is owed back to it (Lien Pay draws were Lien's own money).
            const principal = BigInt(loan.principal);
            const drawn = BigInt(loan.drawn_total) - BigInt(loan.fees_total);
            const principalPart = toLender - incomePart;
            this.addPoolOwed(loan.loan_id, (principalPart * principal) / (principal + drawn), interestPart - setupPart);
          } else {
            await books.revenue("interest", interestPart - setupPart, tx, b.ens_name);
          }
          log.info(`repayment ${fmtUsdc(toLender)} USDC on loan ${loan.loan_id} (${why})`, { debtLeft: fmtUsdc(event?.debtLeft ?? 0n) });
        }
        if (repaid) {
          await this.close(loan.loan_id);
          continue;
        }
      }
      if (balance === 0n || !why) {
        // Debt may already be zero (e.g. repaid in a distribute someone else called).
        const s = await splits.read(getAddress(loan.split_evm));
        if (s.debt === 0n && s.loanId.toString() === loan.loan_id) {
          await this.close(loan.loan_id);
          continue;
        }
      }
      if (now() > loan.due_at && store.get(`overdue:${loan.loan_id}`) !== "1") {
        const s = await splits.read(getAddress(loan.split_evm));
        if (s.debt > 0n) {
          store.set(`overdue:${loan.loan_id}`, "1");
          await books.post({ kind: "loan.default", loanId: loan.loan_id, debtLeft: s.debt.toString() });
          log.warn(`loan ${loan.loan_id} is overdue; split now takes ${s.defaultShareBps / 100}%`);
        }
      }
    }
  }

  /**
   * Guardian mode: Lien keeps watching income after it lends. If the split's recent income falls
   * below GUARDIAN_DROP of the daily income the loan was underwritten on, it switches the split to
   * the step-up share the borrower signed for and pauses Lien Pay draws; when income recovers, it
   * steps back down. Every change goes to HCS with the numbers behind it.
   */
  private async guardian() {
    const c = config();
    const { store, splits, books } = this.lien;
    if (now() - Number(store.get("guardian_checked") ?? 0) < 600) return;
    store.set("guardian_checked", String(now()));
    const windowSec = c.GUARDIAN_WINDOW_DAYS * 86400;
    for (const loan of store.loans("open")) {
      if (now() > loan.due_at || !loan.opened_at || now() - loan.opened_at < windowSec) continue;
      if (loan.step_share_bps <= loan.share_bps) continue; // nothing pre-agreed to step to
      const app = store.application(loan.application_id);
      const r7 = app ? BigInt((JSON.parse(app.evidence_json) as { revenue?: { r7?: string } }).revenue?.r7 ?? "0") : 0n;
      if (r7 === 0n) continue;
      const baselineDaily = r7 / 7n;
      const payments = await splitPayments(loan.split_contract_id, now() - windowSec);
      const recentDaily = payments.reduce((s, p) => s + p.amount, 0n) / BigInt(c.GUARDIAN_WINDOW_DAYS);
      const low = Number(recentDaily) < Number(baselineDaily) * c.GUARDIAN_DROP;
      const next = low ? "watch" : "ok";
      if (next === loan.guardian) continue;
      const tx = await splits.setStepped(getAddress(loan.split_evm), low);
      store.setLoan(loan.loan_id, { guardian: next });
      const shareBps = low ? loan.step_share_bps : loan.share_bps;
      await books.post({ kind: "guardian", loanId: loan.loan_id, action: low ? "step-up" : "step-down", shareBps, recentDaily: recentDaily.toString(), baselineDaily: baselineDaily.toString(), tx });
      log.warn(`guardian: loan ${loan.loan_id} ${low ? "stepped up" : "stepped down"} to ${shareBps / 100}%`, { recentDaily: fmtUsdc(recentDaily), baselineDaily: fmtUsdc(baselineDaily) });
    }
  }

  /** Keeps `lien.repay` on every locked name equal to the loan's current rule (retries on failure). */
  private async syncRepayRules() {
    const { store, vault, books } = this.lien;
    if (!(await vault.supportsRepayRule())) return;
    for (const loan of store.loans("open")) {
      const rule = this.lien.repayRule(loan);
      if (store.get(`repay-rule:${loan.loan_id}`) === rule) continue;
      const v = await vault.getLoan(BigInt(loan.loan_id));
      if (v.statusName !== "Locked") continue;
      const tx = await vault.setRepayRule(v.lockResolver, v.dnsName, rule);
      store.set(`repay-rule:${loan.loan_id}`, rule);
      await books.post({ kind: "repay-rule", loanId: loan.loan_id, name: loan.ens_name, rule, tx });
      log.info(`lien.repay set on ${loan.ens_name}`, { rule });
    }
  }

  private addPoolOwed(loanId: string, principal: bigint, interest: bigint) {
    const { store } = this.lien;
    const [p, i] = (store.get(`pool-owed:${loanId}`) ?? "0,0").split(",").map(BigInt);
    store.set(`pool-owed:${loanId}`, `${p + principal},${i + interest}`);
  }

  /**
   * Pays the pool what it is owed: principal + interest; the pool lets Lien keep its fee and
   * shares the rest between the junior layer (Lien's capital) and the senior layer (lenders).
   * Only Lien's fee and its junior yield are booked as revenue; senior interest belongs to lenders.
   */
  private async settlePool() {
    const { store, books, pool } = this.lien;
    if (!pool) return;
    for (const loan of store.loans()) {
      const owed = store.get(`pool-owed:${loan.loan_id}`);
      if (!owed || owed === "0,0") continue;
      const [principal, interest] = owed.split(",").map(BigInt);
      const r = await pool.repay(loan.loan_id, principal, interest);
      store.set(`pool-owed:${loan.loan_id}`, "0,0");
      await books.post({ kind: "pool.repay", loanId: loan.loan_id, principal: principal.toString(), interest: interest.toString(), fee: r.fee.toString(), toJunior: r.toJunior.toString(), toSenior: r.toSenior.toString(), tx: r.tx });
      await books.revenue("pool-fee", r.fee, r.tx, loan.ens_name);
      await books.revenue("junior-yield", r.toJunior, r.tx, loan.ens_name);
      seniorInterestLog(store, r.toSenior);
      log.info(`pool repaid for loan ${loan.loan_id}`, { principal: fmtUsdc(principal), interest: fmtUsdc(interest), lenders: fmtUsdc(r.toSenior) });
    }
  }

  private async close(loanId: string) {
    const { store, vault, books } = this.lien;
    const loan = store.loan(loanId)!;
    if (loan.status === "closed") return;
    if (loan.status !== "repaid") {
      store.setLoan(loanId, { status: "repaid", closed_at: now(), on_time: now() <= loan.due_at ? 1 : 0 });
    }
    const onTime = store.loan(loanId)!.on_time;
    let releaseTx: string | undefined;
    try {
      releaseTx = (await vault.release(BigInt(loanId))).hash;
    } catch (e) {
      log.error(`release of ${loan.ens_name} failed; will retry`, e);
      return;
    }
    store.setLoan(loanId, { status: "closed" });
    await books.post({ kind: "loan.closed", loanId, totalRepaid: loan.repaid_total, releaseTx });
    const score = this.lien.score(loan.ens_name);
    log.info(`loan ${loanId} closed; ${loan.ens_name} released`, { onTime: !!onTime, tier: score.tier });
    // the fleet reconcile in this tick regrows / updates <borrower>.lien.eth with the new tier
  }

  private async expireOffers() {
    const { store } = this.lien;
    for (const l of store.loans("awaiting-lock")) {
      if (now() > l.deadline + 3600) {
        store.setLoan(l.loan_id, { status: "cancelled" });
        store.setApplication(l.application_id, { status: "expired" });
        log.info(`offer for loan ${l.loan_id} expired`);
      }
    }
  }

  private async hourly() {
    const { store, books } = this.lien;
    const last = Number(store.get("fees_checkpoint") ?? "0");
    const t = now();
    if (t - last < 3600) return;
    const c = config();
    const since = last || t - 3600;
    // Network fees Lien paid. Two kinds:
    //  - native transactions Lien submits itself (HCS, allowances): the id starts with Lien's account
    //  - EVM calls through the JSON-RPC relay: the relay submits them (its id), but the gas is
    //    debited from Lien's account, so it shows as Lien's negative HBAR transfer in that tx.
    const txs = await this.mirror.transactions(c.LIEN_ACCOUNT_ID, { sinceSec: since, untilSec: t, maxPages: 20 });
    const own = txs.filter((x) => x.transaction_id.startsWith(`${c.LIEN_ACCOUNT_ID}-`));
    const native = own.reduce((s, x) => s + BigInt(x.charged_tx_fee), 0n);
    const evm = txs
      .filter((x) => x.name === "ETHEREUMTRANSACTION" && !x.transaction_id.startsWith(`${c.LIEN_ACCOUNT_ID}-`))
      .reduce((s, x) => s - BigInt(Math.min(0, x.transfers?.find((tr) => tr.account === c.LIEN_ACCOUNT_ID)?.amount ?? 0)), 0n);
    const usdPerHbar = native + evm > 0n ? await this.mirror.usdPerHbar() : 0;
    if (native > 0n) await books.cost("hedera-fees", native, (Number(native) / 1e8) * usdPerHbar, `fees:${since}-${t}`, `${own.length} native transactions`);
    if (evm > 0n) await books.cost("hedera-gas", evm, (Number(evm) / 1e8) * usdPerHbar, `gas:${since}-${t}`, "EVM gas: splits, loans, distribute()");
    const snap = await this.lien.treasury.snapshot();
    await books.post({ kind: "treasury", usdc: snap.usdcBalance.toString(), hbar: snap.hbarTinybar.toString(), utilisation: Math.round(snap.utilisation * 1000) / 1000, paused: snap.paused });
    if (this.lien.pool) {
      const p = await this.lien.pool.state();
      await books.post({ kind: "pool", total: p.totalAssets.toString(), junior: p.junior.toString(), senior: p.senior.toString(), lent: p.lent.toString(), utilisationBps: p.utilisationBps, queue: p.queue, sharePrice: p.sharePrice.toString() });
    }
    store.set("fees_checkpoint", String(t));
  }
}
