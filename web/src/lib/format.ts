import { NETWORK } from "./api";

/** micro-USDC string → "0.2776" (trailing zeros trimmed, at least 2 decimals) */
export function usdc(micro: string | number | bigint | null | undefined, digits = 6): string {
  if (micro === null || micro === undefined) return "—";
  const n = Number(micro) / 1e6;
  const s = n.toFixed(digits).replace(/0+$/, "");
  const [w, f = ""] = s.split(".");
  return `${w}.${f.padEnd(2, "0")}`;
}

export const usd = (n: number, digits = 4) => `$${n.toFixed(digits)}`;

export const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;

export function short(s: string | null | undefined, head = 6, tail = 4): string {
  if (!s) return "—";
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

export function ago(sec: number | null | undefined): string {
  if (!sec) return "—";
  const d = Math.floor(Date.now() / 1000) - sec;
  if (d < 0) {
    const f = -d;
    if (f < 3600) return `in ${Math.ceil(f / 60)}m`;
    if (f < 86400) return `in ${Math.ceil(f / 3600)}h`;
    return `in ${Math.ceil(f / 86400)}d`;
  }
  if (d < 60) return `${d}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

export function utc(sec: number | null | undefined): string {
  if (!sec) return "—";
  return new Date(sec * 1000).toISOString().replace("T", " ").slice(0, 16) + "Z";
}

// ---------------------------------------------------------------------------------------------
// explorer links
// ---------------------------------------------------------------------------------------------

export const hashscan = {
  account: (id: string) => `https://hashscan.io/${NETWORK}/account/${id}`,
  contract: (id: string) => `https://hashscan.io/${NETWORK}/contract/${id}`,
  topic: (id: string) => `https://hashscan.io/${NETWORK}/topic/${id}`,
  /** consensus timestamp "1796388206.636883104" */
  tx: (ts: string) => `https://hashscan.io/${NETWORK}/transaction/${ts}`,
  /** a Hedera EVM transaction hash */
  evmTx: (hash: string) => `https://hashscan.io/${NETWORK}/tx/${hash}`,
  token: (id: string) => `https://hashscan.io/${NETWORK}/token/${id}`,
};

export const etherscan = {
  tx: (hash: string) => `https://sepolia.etherscan.io/tx/${hash}`,
  address: (a: string) => `https://sepolia.etherscan.io/address/${a}`,
};

export const ensApp = (name: string) => `https://sepolia.app.ens.domains/${name}`;

/** A ledger `tx` field is either a Hedera EVM hash (0x…) or a Hedera tx id (0.0.x@s.n). */
export function hederaTxLink(tx: string): string {
  if (tx.startsWith("0x")) return hashscan.evmTx(tx);
  const [acct, ts] = tx.split("@");
  return ts ? `https://hashscan.io/${NETWORK}/transaction/${acct}-${ts.replace(".", "-")}` : hashscan.account(tx);
}

/**
 * Decision reasons already on HCS from before the API wrote USDC amounts carry raw micro-USDC
 * ("R7 1500000 from 3 payers", "limit = min(359746, …)"). Render those readably; newer reasons
 * pass through unchanged.
 */
export function prettyReason(r: string): string {
  return r
    .replace(/^R7 (\d+) from (\d+) payers, HHI ([\d.]+), CV ([\d.]+)$/, (_m, r7, n, hhi, cv) => `${usdc(r7, 4)} USDC clean revenue in 7 days from ${n} payers (HHI ${hhi}, volatility ${cv})`)
    .replace(/^limit = min\((\d+), /, (_m, lmax) => `limit = min(${usdc(lmax, 4)}, `)
    .replace(/R7/g, "revenue");
}
