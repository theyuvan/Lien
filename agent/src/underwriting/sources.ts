import { config } from "../config.js";
import { Mirror, isSystemAccount, tsSec, type MirrorTransaction } from "../hedera/mirror.js";
import type { FundingEdge, FundingGraphSource } from "./funding.js";
import type { Payment } from "./revenue.js";

/** Accounts that sent value to `account` in a transaction (HBAR or any token). */
function sendersTo(tx: MirrorTransaction, account: string): string[] {
  const all = [...(tx.transfers ?? []), ...(tx.token_transfers ?? [])];
  if (!all.some((t) => t.account === account && t.amount > 0)) return [];
  return [...new Set(all.filter((t) => t.amount < 0 && t.account !== account && !isSystemAccount(t.account)).map((t) => t.account))];
}

/** Funding graph backed by the mirror node, memoised per run. */
export class MirrorFundingSource implements FundingGraphSource {
  private mirror = new Mirror();
  private cache = new Map<string, FundingEdge[]>();
  private created = new Map<string, number | null>();

  async funders(account: string): Promise<FundingEdge[]> {
    const hit = this.cache.get(account);
    if (hit) return hit;
    const txs = await this.mirror.transactions(account, { order: "asc", limit: 50, maxPages: 2 });
    const edges: FundingEdge[] = [];
    const seen = new Set<string>();
    for (const tx of txs) {
      for (const funder of sendersTo(tx, account)) {
        if (seen.has(funder)) continue;
        seen.add(funder);
        edges.push({ funder, ts: tsSec(tx.consensus_timestamp) });
      }
    }
    this.cache.set(account, edges);
    return edges;
  }

  async createdAt(account: string): Promise<number | null> {
    if (this.created.has(account)) return this.created.get(account)!;
    const a = await this.mirror.accountOrNull(account);
    const v = a?.created_timestamp ? tsSec(a.created_timestamp) : null;
    this.created.set(account, v);
    return v;
  }
}

/**
 * USDC payments into a split. The x402 facilitator pays the network fee, but the token debit
 * comes from the customer's own account, so the payer is the account whose USDC went down.
 */
export async function splitPayments(splitContractId: string, sinceSec: number): Promise<Payment[]> {
  const mirror = new Mirror();
  const usdcId = config().USDC_TOKEN_ID;
  const txs = await mirror.transactions(splitContractId, { sinceSec, order: "asc", maxPages: 20 });
  const out: Payment[] = [];
  for (const tx of txs) {
    const tt = (tx.token_transfers ?? []).filter((t) => t.token_id === usdcId);
    const inbound = tt.find((t) => t.account === splitContractId && t.amount > 0);
    if (!inbound) continue;
    const payers = tt.filter((t) => t.amount < 0);
    // Attribute to the largest debit (one payer per x402 transfer in practice).
    const payer = payers.sort((a, b) => a.amount - b.amount)[0]?.account;
    if (!payer) continue;
    out.push({ payer, amount: BigInt(inbound.amount), ts: tsSec(tx.consensus_timestamp), txId: tx.transaction_id });
  }
  return out;
}

/** Resolves an EVM address (alias) to its Hedera account id via the mirror node. */
export async function accountIdOf(evmOrId: string): Promise<string | null> {
  const a = await new Mirror().accountOrNull(evmOrId);
  return a?.account ?? null;
}
