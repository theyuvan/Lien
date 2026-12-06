import { randomUUID } from "node:crypto";
import { getAddress, isAddress, keccak256, toBytes, verifyTypedData, type Address, type Hex } from "viem";
import { config, HEDERA_CHAIN_ID } from "./config.js";
import { Store, type LoanRow } from "./store.js";
import { Books } from "./books.js";
import { hcs } from "./hedera/hcs.js";
import { SplitService, termsTypedData, drawTypedData } from "./hedera/split.js";
import { LienKit } from "./hedera/agentKit.js";
import { PoolService, seniorApy } from "./hedera/pool.js";
import { Mirror } from "./hedera/mirror.js";
import { VaultService } from "./ens/vault.js";
import { EnsRecords } from "./ens/records.js";
import { TreasuryService } from "./treasury.js";
import { detectSelfFunding, describeFlag } from "./underwriting/funding.js";
import { revenueStats } from "./underwriting/revenue.js";
import { ruleTerms, stricter, type Policy, type Terms } from "./underwriting/terms.js";
import { creditMemo, memoLimits } from "./underwriting/memo.js";
import { scorePoints, tierOf, type History } from "./underwriting/score.js";
import { MirrorFundingSource, splitPayments, accountIdOf } from "./underwriting/sources.js";
import { lienPayingFetch, quote, usdcRequirement, settlementOf } from "./x402/client.js";
import { erc7930, entityToEvm } from "./util/ids.js";
import { usdc, fmtUsdc } from "./util/units.js";
import { log } from "./log.js";
import { checkPayTo } from "../packages/pay-by-name/src/index.js";

export class LienError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const jsonSafe = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
const now = () => Math.floor(Date.now() / 1000);

export function policyFromConfig(): Policy {
  const c = config();
  return {
    maxLoan: usdc(c.MAX_LOAN_USDC),
    minPayers: c.MIN_PAYERS,
    maxHhi: c.MAX_HHI,
    limitFactor: c.LIMIT_FACTOR,
    baseRateBps: c.BASE_RATE_BPS,
    volRateBps: c.VOL_RATE_BPS,
    targetRepayDays: c.TARGET_REPAY_DAYS,
    minShareBps: c.MIN_SHARE_BPS,
    maxShareBps: c.MAX_SHARE_BPS,
    defaultShareBps: c.DEFAULT_SHARE_BPS,
    termDays: c.LOAN_TERM_DAYS,
    capitalShare: 0.25,
  };
}

export class Lien {
  readonly books: Books;
  readonly splits = new SplitService();
  readonly vault = new VaultService();
  readonly ens = new EnsRecords();
  readonly treasury: TreasuryService;
  /** Lien Pool, when deployed: loans are funded from it instead of Lien's own account. */
  readonly pool = PoolService.fromConfig();
  readonly kit: LienKit;
  private mirror = new Mirror();

  constructor(readonly store: Store) {
    this.books = new Books(store);
    this.treasury = new TreasuryService(store, this.pool);
    this.kit = new LienKit(() => store.frozen);
  }

  // ---------------------------------------------------------------------------------------------
  // 1. Registration: the borrower gets a split to route its income through
  // ---------------------------------------------------------------------------------------------

  /**
   * The same secp256k1 key controls the borrower's Hedera account (ECDSA alias) and its Sepolia
   * wallet, so one EVM address ties the ENS name, the split and the vault together.
   */
  async registerBorrower(input: { ensName: string; evmAddress: string }) {
    if (!isAddress(input.evmAddress)) throw new LienError("evmAddress must be a 0x address");
    const evm = getAddress(input.evmAddress);
    const name = input.ensName.toLowerCase();
    if (!/^[a-z0-9-]+\.eth$/.test(name)) throw new LienError("ensName must be a <label>.eth name on Sepolia");

    const owner = await this.ens.ownerOf(name);
    if (!owner || getAddress(owner) !== evm) throw new LienError(`${name} is not owned by ${evm} on Sepolia (owner: ${owner ?? "none"})`, 403);
    const hederaAccount = await accountIdOf(evm);
    if (!hederaAccount) throw new LienError(`no Hedera account with EVM alias ${evm}; create one with this ECDSA key first`, 404);

    const split = await this.splits.createSplit(evm);
    const createdAt = now();
    this.store.upsertBorrower({ evm, ens_name: name, hedera_account: hederaAccount, split_evm: split.address, split_contract_id: split.contractId, created_at: createdAt });
    // HCS is the source of truth: a new server rebuilds its borrower list from these entries.
    await this.books.post({ kind: "borrower.registered", borrower: name, evm, hederaAccount, split: split.contractId, splitEvm: split.address, at: createdAt });
    this.store.set(`hcs-registered:${evm.toLowerCase()}`, "1");
    log.info(`registered ${name}`, { evm, hederaAccount, split: split.contractId });

    const usdcEvm = entityToEvm(config().USDC_TOKEN_ID);
    return {
      ensName: name,
      hederaAccount,
      split: { evm: split.address, contractId: split.contractId, tx: split.tx },
      payTo: split.contractId,
      next: [
        `Use ${split.contractId} as payTo for every x402 route you sell. Only revenue through the split counts as credit history.`,
        `Set your ENS address record for coin type ${(0x80000000 | HEDERA_CHAIN_ID()) >>> 0} (Hedera, ENSIP-11) to ${split.address}.`,
        `Optionally set payment-preference (ENSIP-31) to ${erc7930(HEDERA_CHAIN_ID(), usdcEvm)} (USDC on Hedera).`,
        "List any other accounts you operate under ENSIP-28 accounts[296] with consent proofs; Lien checks them for self-funding.",
        "After a few days of customer payments, call apply_for_credit.",
      ],
    };
  }

  // ---------------------------------------------------------------------------------------------
  // 2. Underwriting
  // ---------------------------------------------------------------------------------------------

  history(evm: string): History & { points: number; tier: string } {
    const loans = this.store.loansFor(evm);
    const b = this.store.borrower(evm);
    const h: History = {
      onTime: loans.filter((l) => l.status === "closed" && l.on_time === 1).length,
      late: loans.filter((l) => l.status === "closed" && l.on_time === 0).length,
      defaults: loans.filter((l) => l.status === "defaulted").length,
      daysActive: b ? (now() - b.created_at) / 86400 : 0,
    };
    const points = scorePoints(h);
    return { ...h, points, tier: tierOf(points) };
  }

  async apply(input: { ensName: string }) {
    const c = config();
    const b = this.store.borrowerByName(input.ensName);
    if (!b) throw new LienError("unknown borrower: call register_borrower first", 404);
    const open = this.store.loansFor(b.evm).find((l) => l.status === "open" || l.status === "awaiting-lock");
    if (open) throw new LienError(`loan ${open.loan_id} is still ${open.status}`, 409);

    const applicationId = randomUUID();
    const t0 = now();

    // Evidence: payments into the split, funding graph, ENS profile, treasury, history.
    const [payments, profile, treasury] = await Promise.all([
      splitPayments(b.split_contract_id, t0 - 7 * 86400),
      this.ens.profile(b.ens_name),
      this.treasury.snapshot(),
    ]);
    const ownedIds: string[] = [];
    for (const a of profile.ownedAccounts.verified) {
      const id = await accountIdOf(a);
      if (id) ownedIds.push(id);
    }
    const firstPaid = new Map<string, number>();
    for (const p of payments) if (!firstPaid.has(p.payer)) firstPaid.set(p.payer, p.ts);
    const funding = await detectSelfFunding(
      [...firstPaid].map(([payer, firstPaidTs]) => ({ payer, firstPaidTs })),
      new MirrorFundingSource(),
      { borrowerAccounts: [b.hedera_account, b.split_contract_id, ...ownedIds], ignoreFunders: [c.LIEN_ACCOUNT_ID, ...ignoreFunders()] },
    );
    const stats = revenueStats(payments, funding.clean, t0);
    const hist = this.history(b.evm);
    const paidInput = await this.buyPaidInput(b.hedera_account, applicationId);

    const flags = [...funding.flagged].map(([p, r]) => describeFlag(p, r));
    const nameChecks: string[] = [];
    if (profile.hederaPaymentAddress && getAddress(profile.hederaPaymentAddress) !== getAddress(b.split_evm)) {
      nameChecks.push(`ENS Hedera address ${profile.hederaPaymentAddress} does not point at the split, so customers paying by name bypass it`);
    }
    if (profile.ownedAccounts.rejected.length) nameChecks.push(`ENSIP-28 accounts without valid consent ignored: ${profile.ownedAccounts.rejected.join(", ")}`);

    // Hard stops, checked before any terms: too little history (sybil names), or lending to itself
    // through the pool (the borrower, its ENSIP-28 accounts or its funders hold pool shares).
    const hardStops: string[] = [];
    const cleanTs = payments.filter((p) => funding.clean.has(p.payer)).map((p) => p.ts);
    const spanDays = cleanTs.length ? (Math.max(...cleanTs) - Math.min(...cleanTs)) / 86400 : 0;
    if (c.MIN_HISTORY_DAYS > 0 && spanDays < c.MIN_HISTORY_DAYS) hardStops.push(`clean revenue spans ${spanDays.toFixed(1)} days; Lien needs ${c.MIN_HISTORY_DAYS}`);
    if (this.pool) {
      const funderEvms = await Promise.all(funding.borrowerFunders.map((id) => this.mirror.accountOrNull(id).then((a) => a?.evm_address ?? null).catch(() => null)));
      const linked = [b.evm, ...profile.ownedAccounts.verified, ...funderEvms.filter((x): x is string => !!x)].map((a) => getAddress(a));
      const held = await this.pool.sharesHeldBy([...new Set(linked)]);
      if (held.length) hardStops.push(`wash lending: ${held.map((h) => h.address).join(", ")} (the borrower or an account linked to it) holds Lien Pool shares`);
    }

    const evidence = {
      applicant: b.ens_name,
      revenue: { r7: stats.r7, payers: stats.payers, hhi: stats.hhi, cv: stats.cv, daily: stats.daily, excludedSelfFunded: stats.excluded },
      selfFunding: {
        method: "every payer's incoming transfers traced back 2 hops on the Hedera mirror node; borrower, its ENSIP-28 accounts and its funders checked; timing clusters checked",
        payersTraced: firstPaid.size,
        independentPayers: funding.clean.size,
        flagged: flags,
        borrowerFunders: funding.borrowerFunders,
      },
      ens: { agentContext: profile.agentContext?.slice(0, 500), mcp: profile.mcp, hederaPaymentAddress: profile.hederaPaymentAddress, ensip28Accounts: profile.ownedAccounts.verified, checks: nameChecks },
      history: hist,
      treasury: { free: treasury.freeUsdc, outstanding: treasury.outstanding, utilisation: treasury.utilisation, paused: treasury.paused },
      externalSignal: paidInput,
    };

    // Rules first, then the LLM may only tighten.
    // A first loan is small whatever the revenue says, so fresh names can't take much and vanish.
    const policy = policyFromConfig();
    const firstLoan = !this.store.loansFor(b.evm).some((l) => l.opened_at !== null);
    if (firstLoan && usdc(c.FIRST_LOAN_MAX_USDC) < policy.maxLoan) policy.maxLoan = usdc(c.FIRST_LOAN_MAX_USDC);
    const rules = hardStops.length ? { ok: false as const, reasons: hardStops } : ruleTerms(stats, treasury, policy, hist.tier);
    let reasons = [...rules.reasons, ...flags.slice(0, 5), ...nameChecks];
    let terms: Terms | undefined;
    let memoText: string | undefined;
    let verdict: "approve" | "decline" | "pending-owner" = "decline";

    if (rules.ok) {
      const llm = await creditMemo({ ...evidence, proposedTerms: rules.terms, policy: { maxShareBps: c.MAX_SHARE_BPS } });
      if ("error" in llm) {
        reasons.push(`credit memo unavailable (${llm.error}); declining to be safe`);
      } else {
        await this.books.cost("inference", 0n, llm.costUsd, `memo:${applicationId}`, llm.model);
        memoText = llm.memo.memo;
        reasons.push(...llm.memo.risks.map((r) => `LLM: ${r}`));
        if (llm.memo.verdict === "decline") {
          reasons.push("LLM declined");
        } else {
          terms = stricter(rules.terms, memoLimits(llm.memo), policy);
          verdict = terms.principal > usdc(c.APPROVAL_LIMIT_USDC) ? "pending-owner" : "approve";
          if (terms.principal < 100_000n) {
            verdict = "decline";
            terms = undefined;
            reasons.push("LLM limit below minimum loan");
          }
        }
      }
    }

    reasons = [...new Set(reasons)];
    const decision = await hcs.decision({
      kind: "decision",
      applicationId,
      applicant: b.ens_name,
      verdict,
      terms: terms && { limit: terms.principal.toString(), rateBps: terms.rateBps, shareBps: terms.shareBps, termDays: terms.termDays },
      inputs: jsonSafe({ r7: stats.r7, payers: stats.payers, hhi: stats.hhi, cv: stats.cv, flagged: flags.length, tier: hist.tier, utilisation: treasury.utilisation }),
      inputsHash: keccak256(toBytes(JSON.stringify(jsonSafe(evidence)))),
      policyHash: keccak256(toBytes(JSON.stringify(jsonSafe(policy)))),
      reasons: reasons.slice(0, 12),
      memo: memoText,
    }).catch((e) => {
      log.error("HCS decision post failed", e);
      return { seq: "", txId: "" };
    });

    this.store.insertApplication({
      id: applicationId,
      borrower_evm: b.evm,
      ens_name: b.ens_name,
      status: verdict === "approve" ? "offered" : verdict === "pending-owner" ? "pending-owner" : "declined",
      loan_id: null,
      terms_json: terms ? JSON.stringify(jsonSafe(terms)) : null,
      evidence_json: JSON.stringify(jsonSafe(evidence)),
      reasons_json: JSON.stringify(reasons),
      created_at: t0,
    });

    const base = { applicationId, verdict, reasons, memo: memoText, decisionTx: decision.txId, evidence: jsonSafe(evidence) };
    if (verdict !== "approve" || !terms) return base;
    return { ...base, offer: await this.makeOffer(applicationId) };
  }

  /** Paid input: Lien buys an external signal (e.g. another team's risk check) over x402. */
  private async buyPaidInput(account: string, ref: string): Promise<unknown> {
    const c = config();
    if (!c.PAID_INPUT_URL) return null;
    const url = c.PAID_INPUT_URL.replace("{account}", encodeURIComponent(account));
    try {
      const res = await lienPayingFetch(usdc(c.PAID_INPUT_MAX_USDC))(url);
      const settled = settlementOf(res);
      const body = await res.json().catch(() => null);
      if (settled?.transaction) {
        const q = await quote(url).catch(() => ({ requirements: [] }));
        const amt = BigInt(usdcRequirement(q.requirements)?.amount ?? "0");
        await this.books.cost("x402-data", amt, Number(amt) / 1e6, settled.transaction, url);
      }
      return body;
    } catch (e) {
      log.warn("paid input failed", (e as Error).message);
      return { error: "paid input unavailable" };
    }
  }

  // ---------------------------------------------------------------------------------------------
  // 3. Offer → lock → accept
  // ---------------------------------------------------------------------------------------------

  private async makeOffer(applicationId: string) {
    const c = config();
    const app = this.store.application(applicationId)!;
    const b = this.store.borrower(app.borrower_evm)!;
    const t = JSON.parse(app.terms_json!) as Record<string, string | number>;
    const terms: Terms = {
      principal: BigInt(t.principal),
      rateBps: Number(t.rateBps),
      interest: BigInt(t.interest),
      debt: BigInt(t.debt),
      shareBps: Number(t.shareBps),
      defaultShareBps: Number(t.defaultShareBps),
      termDays: Number(t.termDays),
    };
    // First loan only: a setup fee that pays back the gas Lien spent deploying this borrower's split.
    const firstLoan = !this.store.loansFor(b.evm).some((l) => l.opened_at !== null);
    const setupFee = firstLoan ? usdc(c.SETUP_FEE_USDC) : 0n;
    if (setupFee > 0n) {
      // the share was sized to clear the debt in the target days: resize it for the larger debt
      const before = terms.debt;
      terms.interest += setupFee;
      terms.debt += setupFee;
      terms.shareBps = Math.min(terms.defaultShareBps, Math.ceil((terms.shareBps * Number(terms.debt)) / Number(before)));
    }
    // Guardian step-up the borrower signs for now: used only if its income drops mid-loan.
    const stepShareBps = Math.min(terms.defaultShareBps, Math.max(terms.shareBps, Math.round(terms.shareBps * c.GUARDIAN_STEP_FACTOR)));
    const loanId = this.store.nextLoanId();
    this.store.set(`setup-fee:${loanId}`, setupFee.toString());
    const dueAt = now() + Math.floor(terms.termDays * 86400);
    const deadline = now() + 6 * 3600; // borrower has 6h to lock the name and sign
    const fundBy = deadline + 3600;
    const seizeAfter = dueAt + c.SEIZE_GRACE_DAYS * 86400;

    const pref = erc7930(HEDERA_CHAIN_ID(), entityToEvm(c.USDC_TOKEN_ID));
    const lock = await this.vault.expectLock({
      loanId,
      borrower: getAddress(b.evm),
      ensName: b.ens_name,
      splitEvm: getAddress(b.split_evm),
      paymentPreference: pref,
      fundBy,
      seizeAfter,
    });

    const loan: LoanRow = {
      loan_id: loanId.toString(),
      application_id: applicationId,
      borrower_evm: b.evm,
      ens_name: b.ens_name,
      split_evm: b.split_evm,
      split_contract_id: b.split_contract_id,
      principal: terms.principal.toString(),
      interest: terms.interest.toString(),
      debt: terms.debt.toString(),
      share_bps: terms.shareBps,
      default_share_bps: terms.defaultShareBps,
      step_share_bps: stepShareBps,
      guardian: "ok",
      due_at: dueAt,
      deadline,
      status: "awaiting-lock",
      repaid_total: "0",
      drawn_total: "0",
      fees_total: "0",
      opened_at: null,
      closed_at: null,
      on_time: null,
    };
    this.store.insertLoan(loan);
    this.store.setApplication(applicationId, { status: "offered", loan_id: loan.loan_id });

    const typed = termsTypedData(getAddress(b.split_evm), {
      loanId,
      principal: terms.principal,
      debt: terms.debt,
      shareBps: terms.shareBps,
      stepShareBps,
      defaultShareBps: terms.defaultShareBps,
      dueAt: BigInt(dueAt),
      deadline: BigInt(deadline),
    });
    return {
      loanId: loan.loan_id,
      principalUsdc: fmtUsdc(terms.principal),
      interestUsdc: fmtUsdc(terms.interest),
      setupFeeUsdc: fmtUsdc(setupFee),
      repayUsdc: fmtUsdc(terms.debt),
      shareOfEachPayment: `${terms.shareBps / 100}%`,
      shareIfIncomeDrops: `${stepShareBps / 100}% (guardian step-up, only while your income is below half of what this loan was based on)`,
      shareAfterDueDate: `${terms.defaultShareBps / 100}%`,
      dueAt,
      offerExpiresAt: deadline,
      vault: this.vault.vaultAddress,
      expectLockTx: lock.hash,
      steps: [
        `On Sepolia, transfer ${b.ens_name} to the vault ${this.vault.vaultAddress}: registry.safeTransferFrom(you, vault, tokenId, 1, abi.encode(uint256 ${loan.loan_id})). Revoke any roles you granted others on the name first.`,
        "Sign the EIP-712 Terms below with the same key (it is checked on Hedera by the split).",
        "Call accept_offer with the applicationId and the signature.",
      ],
      termsTypedData: jsonSafe(typed),
    };
  }

  async accept(input: { applicationId: string; termsSignature: Hex }) {
    const app = this.store.application(input.applicationId);
    if (!app || !app.loan_id) throw new LienError("no offer with that id", 404);
    const loan = this.store.loan(app.loan_id)!;
    if (loan.status !== "awaiting-lock") throw new LienError(`loan is ${loan.status}`, 409);
    if (now() > loan.deadline) throw new LienError("offer expired", 410);
    const loanId = BigInt(loan.loan_id);

    const typed = termsTypedData(getAddress(loan.split_evm), {
      loanId,
      principal: BigInt(loan.principal),
      debt: BigInt(loan.debt),
      shareBps: loan.share_bps,
      stepShareBps: loan.step_share_bps,
      defaultShareBps: loan.default_share_bps,
      dueAt: BigInt(loan.due_at),
      deadline: BigInt(loan.deadline),
    });
    const sigOk = await verifyTypedData({ ...typed, address: getAddress(loan.borrower_evm), signature: input.termsSignature });
    if (!sigOk) throw new LienError("signature does not match the offered terms and borrower", 401);

    // The name must be in the vault before any money moves.
    let v = await this.vault.getLoan(loanId);
    if (v.statusName === "Expected") throw new LienError(`transfer ${loan.ens_name} to the vault first (data = abi.encode(${loan.loan_id}))`, 409);
    if (v.statusName === "Received") {
      await this.vault.activate(loanId, loan.ens_name);
      // a load-balanced RPC can answer from a node that hasn't seen the activate block yet
      for (let i = 0; i < 10; i++) {
        v = await this.vault.getLoan(loanId);
        if (v.statusName === "Locked") break;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (v.statusName !== "Locked") throw new LienError(`vault status is ${v.statusName}`, 409);

    // Income that reached the split before the loan is the borrower's: pass it through untaxed first.
    const pending = await this.mirror.tokenBalance(loan.split_contract_id, config().USDC_TOKEN_ID).catch(() => 0n);
    if (pending > 0n) await this.splits.distribute(getAddress(loan.split_evm));

    // Money moves through Agent Kit (policy-capped allowance), then the split opens atomically.
    if (this.pool) {
      // Pool-funded: draw the principal from the pool into Lien's account first (the pool enforces
      // its utilisation, per-loan and junior-layer limits on chain).
      const poolTx = await this.pool.borrow(loan.loan_id, BigInt(loan.principal));
      await this.books.post({ kind: "pool.borrow", loanId: loan.loan_id, amount: loan.principal, tx: poolTx });
    }
    await this.kit.approveLoanAllowance(loan.split_contract_id, BigInt(loan.principal), `Lien loan ${loan.loan_id}`);
    const tx = await this.splits.openLoan(getAddress(loan.split_evm), typed.message, input.termsSignature);
    await this.vault.markFunded(loanId);

    this.store.setLoan(loan.loan_id, { status: "open", opened_at: now() });
    if (this.pool) {
      // While it borrows, the borrower and its ENSIP-28 accounts can't deposit into the pool.
      const ev = JSON.parse(app.evidence_json) as { ens?: { ensip28Accounts?: string[] } };
      void this.pool.block([getAddress(loan.borrower_evm), ...(ev.ens?.ensip28Accounts ?? []).map((a) => getAddress(a))]);
    }
    this.store.setApplication(app.id, { status: "accepted" });
    await this.books.post({
      kind: "loan.open",
      loanId: loan.loan_id,
      borrower: loan.ens_name,
      split: loan.split_contract_id,
      principal: loan.principal,
      debt: loan.debt,
      shareBps: loan.share_bps,
      defaultShareBps: loan.default_share_bps,
      stepShareBps: loan.step_share_bps,
      dueAt: loan.due_at,
      tx,
    });
    log.info(`loan ${loan.loan_id} open for ${loan.ens_name}`, { principal: fmtUsdc(BigInt(loan.principal)), tx });
    return { loanId: loan.loan_id, status: "open", disbursedUsdc: fmtUsdc(BigInt(loan.principal)), tx, lockResolver: v.lockResolver };
  }

  /** Owner console: approve a loan above the auto-approval limit. */
  async ownerApprove(applicationId: string) {
    const app = this.store.application(applicationId);
    if (!app || app.status !== "pending-owner") throw new LienError("no pending application with that id", 404);
    const offer = await this.makeOffer(applicationId);
    await hcs.decision({ kind: "decision", applicationId, applicant: app.ens_name, verdict: "approve", inputs: { by: "owner" }, reasons: ["approved by owner"] }).catch(() => undefined);
    return offer;
  }

  async ownerDecline(applicationId: string, reason = "declined by owner") {
    const app = this.store.application(applicationId);
    if (!app || app.status !== "pending-owner") throw new LienError("no pending application with that id", 404);
    this.store.setApplication(applicationId, { status: "declined" });
    await hcs.decision({ kind: "decision", applicationId, applicant: app.ens_name, verdict: "decline", inputs: { by: "owner" }, reasons: [reason] }).catch(() => undefined);
    return { applicationId, status: "declined" };
  }

  // ---------------------------------------------------------------------------------------------
  // 4. Lien Pay: Lien pays an x402 seller, the borrower's debt grows by price + fee
  // ---------------------------------------------------------------------------------------------

  /** Pay-by-name check other agents can call before paying a seller they know by ENS name. */
  async checkPayTo(input: { name: string; payTo: string }) {
    const c = config();
    return checkPayTo(input.name, input.payTo, { ensRpcUrl: c.SEPOLIA_RPC_URL, universalResolver: c.ENS_UNIVERSAL_RESOLVER as Address, mirrorUrl: c.MIRROR_NODE_URL, hederaChainId: HEDERA_CHAIN_ID() });
  }

  async quotePayment(input: { ensName: string; url: string; method?: string; body?: string; headers?: Record<string, string>; sellerName?: string }) {
    const c = config();
    const b = this.store.borrowerByName(input.ensName);
    if (!b) throw new LienError("unknown borrower", 404);
    const loan = this.store.loansFor(b.evm).find((l) => l.status === "open");
    if (!loan) throw new LienError("Lien Pay needs an open loan (it extends that loan's debt)", 409);
    if (loan.guardian === "watch") throw new LienError("Lien Pay is paused for this loan while your income is below what it was underwritten on (guardian)", 402);
    const method = (input.method ?? "GET").toUpperCase();
    const q = await quote(input.url, { method, body: input.body, headers: input.headers });
    if (q.status !== 402) throw new LienError(`seller did not ask for payment (HTTP ${q.status})`);
    const req = usdcRequirement(q.requirements);
    if (!req) throw new LienError("seller does not accept USDC on Hedera");
    // Lien honours other lenders' liens too: paying a named seller anywhere but where its name commits is refused.
    if (input.sellerName) {
      const r = await this.checkPayTo({ name: input.sellerName, payTo: req.payTo });
      if (!r.ok) throw new LienError(`pay-by-name: ${r.reason}`, 409);
    }
    const amount = BigInt(req.amount);
    const fee = (amount * BigInt(c.LIEN_PAY_FEE_BPS) + 9_999n) / 10_000n;
    // Lien Pay line: total draws may not exceed the loan's principal.
    if (BigInt(loan.drawn_total) + amount + fee > BigInt(loan.principal)) throw new LienError("Lien Pay line for this loan is used up", 402);

    const split = await this.splits.read(getAddress(loan.split_evm));
    const id = randomUUID();
    const ref = keccak256(toBytes(`lien-pay:${id}`));
    const deadline = now() + 900;
    this.store.insertQuote({
      id,
      loan_id: loan.loan_id,
      url: input.url,
      method,
      body: input.body ?? null,
      headers_json: input.headers ? JSON.stringify(input.headers) : null,
      amount: amount.toString(),
      fee: fee.toString(),
      seller: req.payTo,
      ref,
      nonce: split.drawNonce.toString(),
      deadline,
      status: "quoted",
      result_json: null,
    });
    const typed = drawTypedData(getAddress(loan.split_evm), { loanId: BigInt(loan.loan_id), amount: amount + fee, ref, nonce: split.drawNonce, deadline: BigInt(deadline) });
    return {
      quoteId: id,
      seller: req.payTo,
      priceUsdc: fmtUsdc(amount),
      feeUsdc: fmtUsdc(fee),
      addsToDebtUsdc: fmtUsdc(amount + fee),
      expiresAt: deadline,
      drawTypedData: jsonSafe(typed),
      next: "Sign drawTypedData and call pay_on_my_behalf with quoteId and the signature.",
    };
  }

  async payOnBehalf(input: { quoteId: string; drawSignature: Hex }) {
    const q = this.store.quote(input.quoteId);
    if (!q || q.status !== "quoted") throw new LienError("unknown or used quote", 404);
    if (now() > q.deadline) throw new LienError("quote expired", 410);
    const loan = this.store.loan(q.loan_id)!;
    const amount = BigInt(q.amount);
    const fee = BigInt(q.fee);
    const typed = drawTypedData(getAddress(loan.split_evm), { loanId: BigInt(loan.loan_id), amount: amount + fee, ref: q.ref as Hex, nonce: BigInt(q.nonce), deadline: BigInt(q.deadline) });
    if (!(await verifyTypedData({ ...typed, address: getAddress(loan.borrower_evm), signature: input.drawSignature }))) {
      throw new LienError("draw signature invalid", 401);
    }
    if (this.store.frozen) throw new LienError("lending is frozen", 503);

    // Record the debt on chain first (the borrower's signature authorises it), then pay.
    const drawTx = await this.splits.drawDebt(getAddress(loan.split_evm), amount + fee, q.ref as Hex, BigInt(q.deadline), input.drawSignature);
    const res = await lienPayingFetch(amount)(q.url, {
      method: q.method,
      body: q.body ?? undefined,
      headers: q.headers_json ? JSON.parse(q.headers_json) : undefined,
    });
    const settled = settlementOf(res);
    const text = await res.text();
    const status = res.ok ? "paid" : "failed";
    this.store.setQuote(q.id, { status, result_json: JSON.stringify({ status: res.status, settlement: settled }) });
    this.store.setLoan(loan.loan_id, {
      drawn_total: (BigInt(loan.drawn_total) + amount + fee).toString(),
      fees_total: (BigInt(loan.fees_total) + fee).toString(),
    });
    await this.books.post({ kind: "loan.draw", loanId: loan.loan_id, amount: amount.toString(), fee: fee.toString(), seller: q.seller, ref: q.ref, tx: settled?.transaction ?? drawTx });
    await this.books.cost("lien-pay-seller", amount, Number(amount) / 1e6, settled?.transaction ?? drawTx, `paid ${q.seller} for ${loan.ens_name}`);
    if (!res.ok) log.warn(`Lien Pay seller returned ${res.status}; debt was drawn`, { quote: q.id });
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { quoteId: q.id, sellerStatus: res.status, settlement: settled, drawTx, debtAddedUsdc: fmtUsdc(amount + fee), response: body };
  }

  /**
   * The repayment rule written on the borrower's name as `lien.repay` while the loan is open.
   * Pay-by-name clients read it and refuse to pay anywhere but `payTo`.
   */
  repayRule(loan: LoanRow): string {
    const share = now() > loan.due_at ? loan.default_share_bps : loan.guardian === "watch" ? loan.step_share_bps : loan.share_bps;
    return JSON.stringify({
      v: 1,
      lender: config().LIEN_ACCOUNT_ID,
      payTo: loan.split_contract_id,
      payToEvm: loan.split_evm.toLowerCase(),
      shareBps: share,
      loan: loan.loan_id,
      due: loan.due_at,
      status: `${config().PUBLIC_URL}/status/${loan.ens_name}`,
    });
  }

  /** Lien Pool for lender agents: what it holds, how much is lent, the fee and how to deposit. */
  async poolInfo() {
    const c = config();
    if (!this.pool) return { enabled: false, note: "Lien lends from its own account; the pool is not deployed yet." };
    const p = await this.pool.state();
    const senior30d = seniorInterestLog(this.store).reduce((s, x) => s + BigInt(x.amount), 0n);
    return {
      enabled: true,
      pool: p.address,
      network: c.HEDERA_NETWORK,
      asset: c.USDC_TOKEN_ID,
      totalUsdc: fmtUsdc(p.totalAssets),
      juniorUsdc: fmtUsdc(p.junior),
      seniorUsdc: fmtUsdc(p.senior),
      lentUsdc: fmtUsdc(p.lent),
      idleUsdc: fmtUsdc(p.idle),
      utilisation: `${p.utilisationBps / 100}%`,
      lienFee: `${p.feeBps / 100}% of interest`,
      juniorPremium: `${p.juniorPremiumBps / 100}% of senior interest goes to the first-loss layer`,
      limits: { maxUtilisation: `${p.maxUtilBps / 100}%`, maxPerLoan: `${p.maxLoanBps / 100}%`, minJunior: `${p.minJuniorBps / 100}%` },
      seniorSharePriceUsdc: fmtUsdc(p.sharePrice),
      seniorApyEstimate: `${(seniorApy(p, senior30d) * 100).toFixed(2)}% (last 30 days of interest, annualised; not a promise)`,
      seniorLossesUsdc: fmtUsdc(p.seniorLosses),
      withdrawalsQueued: p.queue,
      senior30dInterestUsdc: fmtUsdc(senior30d),
      howToDeposit: [
        `Approve the pool ${p.address} for USDC (${c.USDC_TOKEN_ID}) from your Hedera ECDSA account.`,
        "Call deposit(assets, receiver): you get lsUSDC shares; your money is the senior layer, behind Lien's first-loss capital.",
        "requestWithdraw(shares) pays at once from unlent cash, otherwise queues and is paid as loans repay.",
        "Accounts that borrow from Lien (or are linked to a borrower) can't deposit.",
      ],
    };
  }

  /** Owner: write off a defaulted loan's unpaid principal in the pool (junior layer absorbs it first). */
  async writeOff(loanId: string) {
    const loan = this.store.loan(loanId);
    if (!loan) throw new LienError("no loan", 404);
    if (!this.pool) throw new LienError("no pool: losses stay on Lien's own books", 409);
    const owed = BigInt(loan.principal) - (BigInt(loan.repaid_total) * BigInt(loan.principal)) / (BigInt(loan.debt) + BigInt(loan.drawn_total) || 1n);
    if (owed <= 0n) throw new LienError("nothing left to write off", 409);
    const tx = await this.pool.writeOff(loanId, owed);
    this.store.setLoan(loanId, { status: "defaulted" });
    await this.books.post({ kind: "pool.writeoff", loanId, principal: owed.toString(), tx });
    return { loanId, writtenOffUsdc: fmtUsdc(owed), tx };
  }

  // ---------------------------------------------------------------------------------------------
  // 5. Status and score
  // ---------------------------------------------------------------------------------------------

  async status(input: { ensName?: string; loanId?: string }) {
    const loan = input.loanId
      ? this.store.loan(input.loanId)
      : (() => {
          const b = input.ensName ? this.store.borrowerByName(input.ensName) : undefined;
          return b ? this.store.loansFor(b.evm)[0] : undefined;
        })();
    if (!loan) throw new LienError("no loan found", 404);
    const split = await this.splits.read(getAddress(loan.split_evm));
    const vault = await this.vault.getLoan(BigInt(loan.loan_id)).catch(() => null);
    const pending = await this.mirror.tokenBalance(loan.split_contract_id, config().USDC_TOKEN_ID).catch(() => 0n);
    return {
      loanId: loan.loan_id,
      ensName: loan.ens_name,
      status: loan.status,
      principalUsdc: fmtUsdc(BigInt(loan.principal)),
      debtLeftUsdc: fmtUsdc(split.debt),
      repaidUsdc: fmtUsdc(split.totalRepaid),
      currentShare: `${(split.debt === 0n ? 0 : now() > split.dueAt ? split.defaultShareBps : split.shareBps) / 100}%`,
      guardian: loan.guardian,
      stepShare: `${loan.step_share_bps / 100}%`,
      dueAt: loan.due_at,
      overdue: split.debt > 0n && now() > split.dueAt,
      waitingToSplitUsdc: fmtUsdc(pending),
      payTo: loan.split_contract_id,
      vault: vault ? { status: vault.statusName, lockResolver: vault.lockResolver } : null,
    };
  }

  score(ensName: string) {
    const b = this.store.borrowerByName(ensName);
    if (!b) return { ensName, tier: "D", points: 0, known: false };
    const h = this.history(b.evm);
    return { ensName: b.ens_name, tier: h.tier, points: h.points, known: true, onTime: h.onTime, late: h.late, defaults: h.defaults };
  }

  /** Full report, sold over x402. */
  report(ensName: string) {
    const b = this.store.borrowerByName(ensName);
    if (!b) throw new LienError("unknown name", 404);
    const loans = this.store.loansFor(b.evm).map((l) => ({
      loanId: l.loan_id,
      status: l.status,
      principalUsdc: fmtUsdc(BigInt(l.principal)),
      repaidUsdc: fmtUsdc(BigInt(l.repaid_total)),
      openedAt: l.opened_at,
      closedAt: l.closed_at,
      dueAt: l.due_at,
      onTime: l.on_time === null ? null : l.on_time === 1,
    }));
    const apps = this.store
      .applications()
      .filter((a) => a.borrower_evm.toLowerCase() === b.evm.toLowerCase())
      .map((a) => ({ id: a.id, status: a.status, at: a.created_at, reasons: JSON.parse(a.reasons_json) as string[] }));
    return { ...this.score(ensName), hederaAccount: b.hedera_account, payTo: b.split_contract_id, since: b.created_at, loans, applications: apps, ledgerTopic: config().HCS_LEDGER_TOPIC, decisionsTopic: config().HCS_DECISIONS_TOPIC };
  }
}

/** Interest paid to the pool's senior layer over the last 30 days (kept in the kv cache). */
export function seniorInterestLog(store: Store, add?: bigint): { ts: number; amount: string }[] {
  const since = now() - 30 * 86400;
  const log30 = (JSON.parse(store.get("pool-senior-log") ?? "[]") as { ts: number; amount: string }[]).filter((x) => x.ts >= since);
  if (add !== undefined && add > 0n) {
    log30.push({ ts: now(), amount: add.toString() });
    store.set("pool-senior-log", JSON.stringify(log30));
  }
  return log30;
}

function ignoreFunders(): string[] {
  return (process.env.PUBLIC_FUNDERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}
