/** USDC has 6 decimals on Hedera. All money in code is bigint micro-USDC. */
export const USDC_DECIMALS = 6;
const SCALE = 10n ** BigInt(USDC_DECIMALS);

export function usdc(display: number | string): bigint {
  const s = typeof display === "number" ? display.toFixed(USDC_DECIMALS) : display;
  const [whole, frac = ""] = s.split(".");
  const sign = whole.startsWith("-") ? -1n : 1n;
  const w = BigInt(whole.replace("-", "") || "0");
  const f = BigInt((frac + "000000").slice(0, USDC_DECIMALS));
  return sign * (w * SCALE + f);
}

export function fmtUsdc(micro: bigint): string {
  const neg = micro < 0n;
  const a = neg ? -micro : micro;
  const s = `${a / SCALE}.${(a % SCALE).toString().padStart(USDC_DECIMALS, "0")}`;
  return (neg ? "-" : "") + s.replace(/\.?0+$/, "");
}

export function toDisplay(micro: bigint): number {
  return Number(micro) / Number(SCALE);
}

/** min/max for bigint */
export const bmin = (a: bigint, b: bigint) => (a < b ? a : b);
export const bmax = (a: bigint, b: bigint) => (a > b ? a : b);

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
