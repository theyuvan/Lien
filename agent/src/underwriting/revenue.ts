/** Clean revenue statistics over a trailing window (default 7 days). */

export interface Payment {
  payer: string;
  amount: bigint; // micro-USDC
  ts: number; // unix seconds
  txId?: string;
}

export interface RevenueStats {
  windowDays: number;
  r7: bigint; // clean revenue in the window
  payers: number; // N: independent (clean) payers
  hhi: number; // concentration: sum of squared revenue shares, 0..1
  dailyMean: number; // micro-USDC per day
  cv: number; // day-to-day volatility (std / mean)
  daily: bigint[]; // oldest day first
  byPayer: Record<string, bigint>;
  excluded: bigint; // revenue thrown out as self-funded
}

export function revenueStats(payments: Payment[], clean: Set<string>, nowSec: number, windowDays = 7): RevenueStats {
  const start = nowSec - windowDays * 86400;
  const inWindow = payments.filter((p) => p.ts >= start && p.ts <= nowSec);
  const daily: bigint[] = Array.from({ length: windowDays }, () => 0n);
  const byPayer: Record<string, bigint> = {};
  let r7 = 0n;
  let excluded = 0n;
  for (const p of inWindow) {
    if (!clean.has(p.payer)) {
      excluded += p.amount;
      continue;
    }
    r7 += p.amount;
    byPayer[p.payer] = (byPayer[p.payer] ?? 0n) + p.amount;
    const day = Math.min(windowDays - 1, Math.floor((p.ts - start) / 86400));
    daily[day] += p.amount;
  }
  const total = Number(r7);
  const hhi = total === 0 ? 1 : Object.values(byPayer).reduce((s, v) => s + (Number(v) / total) ** 2, 0);
  const vals = daily.map(Number);
  const mean = vals.reduce((a, b) => a + b, 0) / windowDays;
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / windowDays;
  const cv = mean === 0 ? 0 : Math.sqrt(variance) / mean;
  return { windowDays, r7, payers: Object.keys(byPayer).length, hhi, dailyMean: mean, cv, daily, byPayer, excluded };
}
