import { clamp, fmtUsdc } from "../util/units.js";
import type { RevenueStats } from "./revenue.js";

/**
 * Deterministic credit rules. Every number is a starting value to tune on testnet.
 *
 *   L = min(Lmax, factor × R7 × (1 − HHI)) × tierMultiplier
 *   r = rBase + β × CV + u(U)            (flat fee for the loan term, in bps of principal)
 *   s = clamp(L × (1 + r) / (dailyRevenue × T), sMin, sMax)
 */

export interface Policy {
  maxLoan: bigint; // micro-USDC
  minPayers: number;
  maxHhi: number;
  limitFactor: number;
  baseRateBps: number;
  volRateBps: number;
  targetRepayDays: number;
  minShareBps: number;
  maxShareBps: number;
  defaultShareBps: number;
  termDays: number;
  capitalShare: number; // at most this share of free capital in one loan
}

export interface Treasury {
  freeUsdc: bigint; // available to lend
  outstanding: bigint; // principal currently lent out
  paused: boolean;
}

export interface Terms {
  principal: bigint;
  rateBps: number;
  interest: bigint;
  debt: bigint;
  shareBps: number;
  defaultShareBps: number;
  termDays: number;
}

export type RuleDecision = { ok: true; terms: Terms; reasons: string[] } | { ok: false; reasons: string[] };

/** Kinked utilisation curve used by lending pools: gentle to the kink, then steep. Returns bps. */
export function utilisationRateBps(u: number, kink = 0.8, slope1 = 200, slope2 = 3000): number {
  const x = clamp(u, 0, 1);
  if (x <= kink) return Math.round((slope1 * x) / kink);
  return Math.round(slope1 + (slope2 * (x - kink)) / (1 - kink));
}

export function utilisation(t: Treasury): number {
  const total = t.freeUsdc + t.outstanding;
  return total === 0n ? 1 : Number(t.outstanding) / Number(total);
}

export const TIER_MULTIPLIER: Record<string, number> = { A: 1.25, B: 1.1, C: 1, D: 0.8 };

export function ruleTerms(stats: RevenueStats, treasury: Treasury, policy: Policy, tier = "C"): RuleDecision {
  const reasons: string[] = [];
  if (treasury.paused) return { ok: false, reasons: ["lending is paused (treasury below floor or owner freeze)"] };
  if (stats.payers < policy.minPayers) reasons.push(`only ${stats.payers} independent payers (need ${policy.minPayers})`);
  if (stats.hhi > policy.maxHhi) reasons.push(`revenue too concentrated: HHI ${stats.hhi.toFixed(2)} > ${policy.maxHhi}`);
  if (stats.r7 === 0n) reasons.push("no clean revenue in the last 7 days");
  if (reasons.length) return { ok: false, reasons };

  const lmax = minBig(policy.maxLoan, BigInt(Math.floor(Number(treasury.freeUsdc) * policy.capitalShare)));
  const fromRevenue = BigInt(Math.floor(policy.limitFactor * Number(stats.r7) * (1 - stats.hhi) * (TIER_MULTIPLIER[tier] ?? 1)));
  const principal = roundCents(minBig(lmax, fromRevenue));
  if (principal < 100_000n) return { ok: false, reasons: [`limit ${fmtUsdc(principal)} USDC is below the 0.10 USDC minimum`] };

  const u = utilisation({ ...treasury, freeUsdc: treasury.freeUsdc - principal, outstanding: treasury.outstanding + principal });
  const rateBps = Math.round(policy.baseRateBps + policy.volRateBps * stats.cv + utilisationRateBps(u));
  const interest = (principal * BigInt(rateBps) + 9_999n) / 10_000n; // round up
  const debt = principal + interest;

  const perDay = Math.max(stats.dailyMean, 1);
  const shareBps = Math.round(clamp((Number(debt) / (perDay * policy.targetRepayDays)) * 10_000, policy.minShareBps, policy.maxShareBps));
  const defaultShareBps = Math.max(policy.defaultShareBps, shareBps);

  reasons.push(
    `${fmtUsdc(stats.r7)} USDC clean revenue in 7 days from ${stats.payers} payers (HHI ${stats.hhi.toFixed(2)}, volatility ${stats.cv.toFixed(2)})`,
    `limit ${fmtUsdc(principal)} USDC = min(${fmtUsdc(lmax)}, ${policy.limitFactor} × revenue × (1 − HHI) × tier ${tier})`,
    `rate ${rateBps} bps = base ${policy.baseRateBps} + vol + utilisation ${(u * 100).toFixed(0)}%`,
  );
  return { ok: true, terms: { principal, rateBps, interest, debt, shareBps, defaultShareBps, termDays: policy.termDays }, reasons };
}

/** The LLM can tighten terms, never loosen them: take the stricter value on every field. */
export function stricter(rule: Terms, llm: { maxPrincipal: bigint; minRateBps: number; minShareBps: number }, policy: Policy): Terms {
  const principal = roundCents(minBig(rule.principal, llm.maxPrincipal));
  const rateBps = Math.max(rule.rateBps, llm.minRateBps);
  const interest = (principal * BigInt(rateBps) + 9_999n) / 10_000n;
  const shareBps = Math.min(policy.maxShareBps, Math.max(rule.shareBps, llm.minShareBps));
  return { ...rule, principal, rateBps, interest, debt: principal + interest, shareBps, defaultShareBps: Math.max(rule.defaultShareBps, shareBps) };
}

const minBig = (a: bigint, b: bigint) => (a < b ? a : b);
const roundCents = (x: bigint) => (x / 10_000n) * 10_000n;
