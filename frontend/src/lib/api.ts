/** Typed client for the Lien API (agent/ service) and the Hedera mirror node. */

export const API = (process.env.NEXT_PUBLIC_LIEN_API ?? "http://localhost:8402").replace(/\/$/, "");
export const MIRROR = (process.env.NEXT_PUBLIC_MIRROR ?? "https://testnet.mirrornode.hedera.com").replace(/\/$/, "");
export const NETWORK = process.env.NEXT_PUBLIC_HEDERA_NETWORK ?? "testnet";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init?.token) headers.authorization = `Bearer ${init.token}`;
  const res = await fetch(`${API}${path}`, { ...init, headers: { ...headers, ...(init?.headers as Record<string, string>) } });
  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) throw new ApiError((body as { error?: string } | null)?.error ?? `HTTP ${res.status}`, res.status);
  return body as T;
}

export const post = <T>(path: string, body: unknown, token?: string) => api<T>(path, { method: "POST", body: JSON.stringify(body), token });

// ---------------------------------------------------------------------------------------------
// shapes
// ---------------------------------------------------------------------------------------------

export interface Stats {
  borrowers: number;
  loans: number;
  open: number;
  closed: number;
  onTime: number;
  late: number;
  lentUsdc: string;
  repaidUsdc: string;
  revenueUsd: number;
  costUsd: number;
  frozen: boolean;
}

export interface Borrower {
  ensName: string;
  evm: string;
  hederaAccount: string;
  split: { evm: string; contractId: string };
  since: number;
  tier: string;
  points: number;
  onTime: number;
  late: number;
  defaults: number;
  fleetName: string;
  fleetState: string;
  loans: number;
  latestLoan: { loanId: string; status: string; principal: string; repaid: string; dueAt: number } | null;
}

export interface Loan {
  loanId: string;
  ensName: string;
  borrowerEvm: string;
  split: { evm: string; contractId: string };
  principal: string;
  interest: string;
  debt: string;
  repaid: string;
  shareBps: number;
  defaultShareBps: number;
  dueAt: number;
  status: "awaiting-lock" | "open" | "repaid" | "closed" | "defaulted" | "cancelled";
  openedAt: number | null;
  closedAt: number | null;
  onTime: boolean | null;
}

export interface Application {
  id: string;
  ensName: string;
  status: "offered" | "declined" | "pending-owner" | "accepted" | "expired";
  loanId: string | null;
  at: number;
  terms: { principal: string; rateBps: number; interest: string; debt: string; shareBps: number; defaultShareBps: number; termDays: number } | null;
  reasons: string[];
  evidence: Record<string, unknown>;
}

export interface Books {
  revenueUsd: number;
  costUsd: number;
  profitUsd: number;
  bySource: { kind: string; source: string; usd: number; n: number }[];
  ledger: string | null;
  decisions: string | null;
  treasury: { usdc: string; hbarTinybar: string; utilisation: number; paused: boolean; reasons: string[] } | null;
}

export interface Status {
  loanId: string;
  ensName: string;
  status: string;
  principalUsdc: string;
  debtLeftUsdc: string;
  repaidUsdc: string;
  currentShare: string;
  dueAt: number;
  overdue: boolean;
  waitingToSplitUsdc: string;
  payTo: string;
  vault: { status: string; lockResolver: string } | null;
}

export interface GraphNode {
  id: string;
  kind: "lien" | "borrower" | "payer" | "funder";
  label: string;
  tier?: string;
  flagged?: boolean;
  reason?: string;
}
export interface GraphLink {
  source: string;
  target: string;
  kind: "payment" | "funding" | "loan";
  amount?: string;
  count?: number;
}
export interface Graph {
  updatedAt: number;
  nodes: GraphNode[];
  links: GraphLink[];
}

export interface Identity {
  name: string;
  owner: string | null;
  resolver: string | null;
  records: Record<string, string | null>;
  erc8004: { agentId: string; owner: string; uri: string } | null;
  fleet: {
    subregistry: string | null;
    resolver: string | null;
    agent: string | null;
    agentKeys: string[];
    names: { name: string; borrower: string; resolves: boolean; tier: string | null; status: string | null; payTo: string | null; onTime: string | null; late: string | null }[];
  };
}

export interface NameView {
  name: string;
  owner: string | null;
  resolver: string | null;
  hederaPaymentAddress: string | null;
  lienStatus: string | null;
  lienLoan: string | null;
  mcp: string | null;
  agentContext: string | null;
  /** the ENS `description` text record: what this agent does */
  description?: string | null;
  lockedByVault: boolean;
}

export interface LienConfig {
  lienEnsName: string;
  hedera: { network: string; chainId: number; rpcUrl: string; mirrorNode: string; lienAccount: string; usdcTokenId: string; usdcEvm: string; splitFactory: string };
  sepolia: { chainId: number; vault: string; ethRegistry: string; verifiableFactory: string; permissionedResolverImpl: string; universalResolver: string; erc8004Registry: string };
  hcs: { ledgerTopic: string; decisionsTopic: string };
  erc8004AgentId: string;
  hederaCoinType: string;
  paymentPreference: string;
  policy: { maxLoanUsdc: number; approvalLimitUsdc: number; minPayers: number; maxHhi: number; termDays: number; lienPayFeeBps: number; reportPriceUsdc: number };
}

export interface AgentCard {
  name: string;
  description: string;
  endpoints: { mcp: string; http: string };
  account: string;
  ledgerTopic: string | null;
  decisionsTopic: string | null;
  erc8004: { registry: string; agentId: string; chainId: number } | null;
}

/** One HCS message, decoded. Ledger entries are JSON; Agent Kit audit lines are plain text. */
export interface TopicMessage {
  seq: number;
  ts: number;
  json: Record<string, any> | null;
  text: string;
}

/** Latest messages on an HCS topic, newest first, straight from the mirror node. */
export async function topicLatest(topicId: string, limit = 50): Promise<TopicMessage[]> {
  const res = await fetch(`${MIRROR}/api/v1/topics/${topicId}/messages?order=desc&limit=${limit}`);
  if (!res.ok) throw new ApiError(`mirror ${res.status}`, res.status);
  const body = (await res.json()) as {
    messages: { sequence_number: number; consensus_timestamp: string; message: string; chunk_info?: { initial_transaction_id: { account_id: string; transaction_valid_start: string; nonce?: number }; number: number; total: number } | null }[];
  };
  // HCS splits messages over 1 KB into chunks: join them (oldest first), keeping the last chunk's place
  const parts = new Map<string, string[]>();
  const joined: { sequence_number: number; consensus_timestamp: string; text: string }[] = [];
  for (const m of [...body.messages].reverse()) {
    const ci = m.chunk_info;
    if (ci && ci.total > 1) {
      const key = `${ci.initial_transaction_id.account_id}@${ci.initial_transaction_id.transaction_valid_start}/${ci.initial_transaction_id.nonce ?? 0}`;
      const p = parts.get(key) ?? [];
      p[ci.number - 1] = decodeBase64(m.message);
      parts.set(key, p);
      if (p.filter((x) => x !== undefined).length < ci.total) continue;
      parts.delete(key);
      joined.push({ sequence_number: m.sequence_number, consensus_timestamp: m.consensus_timestamp, text: p.join("") });
    } else joined.push({ sequence_number: m.sequence_number, consensus_timestamp: m.consensus_timestamp, text: decodeBase64(m.message) });
  }
  return joined.reverse().map((m) => {
    const text = m.text;
    let json: Record<string, any> | null = null;
    try {
      const parsed = JSON.parse(text);
      json = typeof parsed === "object" && parsed ? parsed : null;
    } catch {
      json = null;
    }
    return { seq: m.sequence_number, ts: Number(m.consensus_timestamp.split(".")[0]), json, text };
  });
}

function decodeBase64(b64: string): string {
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Mirror: does this EVM address already have a Hedera account? */
export async function hederaAccountOf(evm: string): Promise<{ account: string; hbar: number; usdc: number } | null> {
  const res = await fetch(`${MIRROR}/api/v1/accounts/${evm}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new ApiError(`mirror ${res.status}`, res.status);
  const a = (await res.json()) as { account: string; balance: { balance: number; tokens: { token_id: string; balance: number }[] } };
  const usdc = a.balance.tokens.find((t) => t.token_id === (process.env.NEXT_PUBLIC_USDC ?? "0.0.429274"))?.balance ?? 0;
  return { account: a.account, hbar: a.balance.balance / 1e8, usdc: usdc / 1e6 };
}
