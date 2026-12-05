import { hcs, type LedgerEntry } from "./hedera/hcs.js";
import type { Store } from "./store.js";
import { toDisplay } from "./util/units.js";
import { log } from "./log.js";

/**
 * Lien's books: every revenue and cost line goes to the HCS ledger topic first (public,
 * viewable on HashScan), then into the local cache for quick totals. USDC is booked at $1.
 */
export class Books {
  constructor(private store: Store) {}

  async post(entry: LedgerEntry) {
    try {
      return await hcs.ledger(entry);
    } catch (e) {
      log.error(`HCS ledger post failed (${entry.kind})`, e);
      return { seq: "", txId: "" };
    }
  }

  async revenue(source: "interest" | "lien-pay-fee" | "report" | "setup-fee" | "pool-fee" | "junior-yield", amount: bigint, ref: string, payer?: string) {
    if (amount <= 0n) return;
    const { seq } = await this.post({ kind: "revenue", source, amount: amount.toString(), ref, payer });
    this.store.book("revenue", source, amount, toDisplay(amount), ref, seq);
  }

  async cost(
    source: "x402-data" | "inference" | "hedera-fees" | "hedera-gas" | "sepolia-gas" | "lien-pay-seller",
    amount: bigint,
    usd: number,
    ref: string,
    note?: string,
  ) {
    if (usd <= 0) return;
    const { seq } = await this.post({ kind: "cost", source, amount: amount.toString(), usd: Math.round(usd * 1e6) / 1e6, ref, note });
    // Lien Pay seller payments are lent money, not Lien's own cost; they're recorded for audit only.
    if (source !== "lien-pay-seller") this.store.book("cost", source, amount, usd, ref, seq);
  }
}
