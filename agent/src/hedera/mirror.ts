import { config } from "../config.js";

/** Typed slice of the Hedera mirror node REST API (read-only, free, live). */

export interface MirrorTransfer {
  account: string;
  amount: number;
  is_approval?: boolean;
}
export interface MirrorTokenTransfer extends MirrorTransfer {
  token_id: string;
}
export interface MirrorTransaction {
  transaction_id: string;
  consensus_timestamp: string;
  name: string;
  result: string;
  charged_tx_fee: number;
  memo_base64?: string;
  transfers?: MirrorTransfer[];
  token_transfers?: MirrorTokenTransfer[];
  entity_id?: string | null;
}
export interface MirrorAccount {
  account: string;
  evm_address: string | null;
  alias: string | null;
  created_timestamp: string | null;
  balance: { balance: number; tokens: { token_id: string; balance: number }[] };
  key?: { _type: string; key: string } | null;
}

/** System accounts (fee collection, node rewards, staking) are never treated as funders. */
export function isSystemAccount(id: string): boolean {
  const n = Number(id.split(".")[2]);
  return n < 1000 || id === "0.0.800" || id === "0.0.801" || id === "0.0.98";
}

export class Mirror {
  constructor(private base = config().MIRROR_NODE_URL) {}

  private async get<T>(pathOrUrl: string): Promise<T> {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${this.base}${pathOrUrl}`;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, { headers: { accept: "application/json" } });
      if (res.ok) return (await res.json()) as T;
      if (res.status === 404) throw new MirrorNotFound(url);
      if (attempt >= 3 || res.status < 500) throw new Error(`mirror ${res.status} ${url}`);
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }

  async account(idOrEvm: string): Promise<MirrorAccount> {
    return this.get<MirrorAccount>(`/api/v1/accounts/${idOrEvm}`);
  }

  async accountOrNull(idOrEvm: string): Promise<MirrorAccount | null> {
    try {
      return await this.account(idOrEvm);
    } catch (e) {
      if (e instanceof MirrorNotFound) return null;
      throw e;
    }
  }

  async contractId(evmAddress: string): Promise<string> {
    const c = await this.get<{ contract_id: string }>(`/api/v1/contracts/${evmAddress}`);
    return c.contract_id;
  }

  /** All transactions touching an account, oldest first, since `sinceSec` (unix seconds). */
  async transactions(
    accountId: string,
    opts: { sinceSec?: number; untilSec?: number; type?: string; maxPages?: number; order?: "asc" | "desc"; limit?: number } = {},
  ): Promise<MirrorTransaction[]> {
    // The mirror node returns nothing for order=asc without a timestamp lower bound, so without
    // `sinceSec` we read newest-first and reverse at the end.
    const wantAsc = (opts.order ?? "asc") === "asc";
    const reverseAtEnd = wantAsc && !opts.sinceSec;
    const order = reverseAtEnd ? "desc" : (opts.order ?? "asc");
    const q = new URLSearchParams({ "account.id": accountId, order, limit: String(opts.limit ?? 100) });
    if (opts.type) q.set("transactiontype", opts.type);
    const ts: string[] = [];
    if (opts.sinceSec) ts.push(`gte:${opts.sinceSec}.000000000`);
    if (opts.untilSec) ts.push(`lt:${opts.untilSec}.000000000`);
    let url: string | null = `/api/v1/transactions?${q.toString()}${ts.map((t) => `&timestamp=${t}`).join("")}`;
    const out: MirrorTransaction[] = [];
    for (let page = 0; url && page < (opts.maxPages ?? 10); page++) {
      const body: { transactions: MirrorTransaction[]; links?: { next?: string | null } } = await this.get(url);
      out.push(...body.transactions.filter((t) => t.result === "SUCCESS"));
      url = body.links?.next ?? null;
    }
    return reverseAtEnd ? out.reverse() : out;
  }

  async tokenBalance(accountId: string, tokenId: string): Promise<bigint> {
    const body = await this.get<{ balances: { account: string; balance: number }[] }>(
      `/api/v1/tokens/${tokenId}/balances?account.id=${accountId}`,
    );
    return BigInt(body.balances[0]?.balance ?? 0);
  }

  async hbarBalanceTinybar(accountId: string): Promise<bigint> {
    const a = await this.account(accountId);
    return BigInt(a.balance.balance);
  }

  /** Cents per HBAR from the network exchange rate. */
  async usdPerHbar(): Promise<number> {
    const r = await this.get<{ current_rate: { cent_equivalent: number; hbar_equivalent: number } }>("/api/v1/network/exchangerate");
    return r.current_rate.cent_equivalent / r.current_rate.hbar_equivalent / 100;
  }

  private async rawTopicMessages(topicId: string, opts: { sinceSeq?: number; limit?: number } = {}) {
    const q = new URLSearchParams({ order: "asc", limit: String(opts.limit ?? 100) });
    if (opts.sinceSeq) q.set("sequencenumber", `gt:${opts.sinceSeq}`);
    const body = await this.get<{ messages: RawTopicMessage[] }>(`/api/v1/topics/${topicId}/messages?${q.toString()}`);
    return body.messages;
  }

  /** One page of a topic, with chunked messages joined (a message split across pages is left out). */
  async topicMessages(topicId: string, opts: { sinceSeq?: number; limit?: number } = {}) {
    return joinChunks(await this.rawTopicMessages(topicId, opts));
  }

  /** Every message on a topic, oldest first, with chunked messages joined. */
  async allTopicMessages(topicId: string) {
    const raw: RawTopicMessage[] = [];
    for (let since = 0; ; ) {
      const page = await this.rawTopicMessages(topicId, { sinceSeq: since, limit: 100 });
      raw.push(...page);
      if (page.length < 100) return joinChunks(raw);
      since = page[page.length - 1].sequence_number;
    }
  }
}

export class MirrorNotFound extends Error {}

interface RawTopicMessage {
  sequence_number: number;
  consensus_timestamp: string;
  message: string;
  chunk_info?: { initial_transaction_id: { account_id: string; transaction_valid_start: string; nonce?: number }; number: number; total: number } | null;
}

/**
 * HCS splits a message over 1 KB into chunks. Joins them into one message that carries the last
 * chunk's sequence number and timestamp (the moment the whole message was on the topic).
 */
export function joinChunks(raw: RawTopicMessage[]) {
  const pending = new Map<string, Buffer[]>();
  const out: (Omit<RawTopicMessage, "chunk_info"> & { json: unknown })[] = [];
  for (const m of raw) {
    const ci = m.chunk_info;
    let bytes = Buffer.from(m.message, "base64");
    if (ci && ci.total > 1) {
      const key = `${ci.initial_transaction_id.account_id}@${ci.initial_transaction_id.transaction_valid_start}/${ci.initial_transaction_id.nonce ?? 0}`;
      const parts = pending.get(key) ?? [];
      parts[ci.number - 1] = bytes;
      pending.set(key, parts);
      if (parts.filter(Boolean).length < ci.total) continue;
      pending.delete(key);
      bytes = Buffer.concat(parts);
    }
    out.push({ sequence_number: m.sequence_number, consensus_timestamp: m.consensus_timestamp, message: bytes.toString("base64"), json: safeJson(bytes.toString("utf8")) });
  }
  return out;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** consensus_timestamp "1712345678.123456789" → unix seconds (float). */
export const tsSec = (ts: string) => Number(ts.split(".")[0]) + Number("0." + (ts.split(".")[1] ?? "0"));

export const hashscanTx = (txId: string) => {
  const net = config().HEDERA_NETWORK;
  return `https://hashscan.io/${net}/transaction/${txId}`;
};
export const hashscanTopic = (topicId: string) => `https://hashscan.io/${config().HEDERA_NETWORK}/topic/${topicId}`;
