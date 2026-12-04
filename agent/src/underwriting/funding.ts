/**
 * Self-funding detection (funding-graph walk).
 *
 * For each payer of the split, walk its incoming transfers backwards: breadth-first, at most
 * `maxHops` hops, at most `maxEdges` funders per account. A payer is flagged when the walk reaches
 *  - the borrower or any account the borrower lists under ENSIP-28 ("funded by borrower"), or
 *  - an account that funded the borrower ("shares a funder with the borrower").
 * Payers created and funded together just before they started paying are flagged as a timing
 * cluster. Flagged payers' money doesn't count toward revenue.
 *
 * The graph source is injected so the walk can be unit-tested without a network.
 */

export interface FundingEdge {
  funder: string;
  ts: number; // unix seconds of the funding transfer
}

export interface FundingGraphSource {
  /** Accounts that sent value (HBAR or tokens) to `account`, oldest first. */
  funders(account: string): Promise<FundingEdge[]>;
  /** Account creation time (unix seconds), or null if unknown. */
  createdAt(account: string): Promise<number | null>;
}

export interface PayerActivity {
  payer: string;
  firstPaidTs: number;
}

export interface SelfFundingOptions {
  borrowerAccounts: string[]; // borrower + ENSIP-28 verified accounts (+ the split itself)
  ignoreFunders?: string[]; // public faucets / exchanges that fund everyone
  maxHops?: number;
  maxEdges?: number;
  clusterWindowSec?: number; // payers created within this window of each other
  clusterLeadSec?: number; // ...and paying within this long after creation
}

export type FlagReason =
  | { kind: "funded-by-borrower"; via: string[] }
  | { kind: "common-funder"; funder: string; via: string[] }
  | { kind: "timing-cluster"; funder: string; members: string[] };

export interface SelfFundingResult {
  flagged: Map<string, FlagReason>;
  clean: Set<string>;
  borrowerFunders: string[];
}

export async function detectSelfFunding(
  payers: PayerActivity[],
  src: FundingGraphSource,
  opts: SelfFundingOptions,
): Promise<SelfFundingResult> {
  const maxHops = opts.maxHops ?? 2;
  const maxEdges = opts.maxEdges ?? 20;
  const ignore = new Set(opts.ignoreFunders ?? []);
  const own = new Set(opts.borrowerAccounts);

  // Who funded the borrower's own accounts (one hop back).
  const borrowerFunders = new Set<string>();
  for (const acct of own) {
    for (const e of (await src.funders(acct)).slice(0, maxEdges)) {
      if (!own.has(e.funder) && !ignore.has(e.funder)) borrowerFunders.add(e.funder);
    }
  }

  const flagged = new Map<string, FlagReason>();
  const firstFunder = new Map<string, FundingEdge | undefined>();

  for (const { payer } of payers) {
    if (own.has(payer)) {
      flagged.set(payer, { kind: "funded-by-borrower", via: [payer] });
      continue;
    }
    // BFS backwards over funders, tracking the path for the explanation.
    const seen = new Set<string>([payer]);
    let frontier: { acct: string; path: string[] }[] = [{ acct: payer, path: [payer] }];
    let reason: FlagReason | undefined;
    for (let hop = 1; hop <= maxHops && !reason && frontier.length; hop++) {
      const next: typeof frontier = [];
      for (const { acct, path } of frontier) {
        const edges = (await src.funders(acct)).slice(0, maxEdges);
        if (acct === payer) firstFunder.set(payer, edges.find((e) => !ignore.has(e.funder)));
        for (const { funder } of edges) {
          if (ignore.has(funder) || seen.has(funder)) continue;
          seen.add(funder);
          const via = [...path, funder];
          if (own.has(funder)) {
            reason = { kind: "funded-by-borrower", via };
            break;
          }
          if (borrowerFunders.has(funder)) {
            reason = { kind: "common-funder", funder, via };
            break;
          }
          next.push({ acct: funder, path: via });
        }
        if (reason) break;
      }
      frontier = next;
    }
    if (reason) flagged.set(payer, reason);
  }

  // Timing clusters: same first funder, created close together, paying soon after creation.
  const windowSec = opts.clusterWindowSec ?? 15 * 60;
  const leadSec = opts.clusterLeadSec ?? 2 * 3600;
  const byFunder = new Map<string, { payer: string; created: number }[]>();
  for (const { payer, firstPaidTs } of payers) {
    if (flagged.has(payer)) continue;
    const f = firstFunder.get(payer);
    if (!f) continue;
    const created = (await src.createdAt(payer)) ?? f.ts;
    if (firstPaidTs - created > leadSec) continue;
    const list = byFunder.get(f.funder) ?? [];
    list.push({ payer, created });
    byFunder.set(f.funder, list);
  }
  for (const [funder, list] of byFunder) {
    list.sort((a, b) => a.created - b.created);
    const members = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].created - list[i].created <= windowSec; j++) {
        members.add(list[i].payer);
        members.add(list[j].payer);
      }
    }
    if (members.size >= 2) {
      const m = [...members];
      for (const p of m) flagged.set(p, { kind: "timing-cluster", funder, members: m });
    }
  }

  const clean = new Set(payers.map((p) => p.payer).filter((p) => !flagged.has(p)));
  return { flagged, clean, borrowerFunders: [...borrowerFunders] };
}

export function describeFlag(payer: string, r: FlagReason): string {
  switch (r.kind) {
    case "funded-by-borrower":
      return `${payer} was funded by the borrower (${r.via.join(" <- ")})`;
    case "common-funder":
      return `${payer} shares funder ${r.funder} with the borrower (${r.via.join(" <- ")})`;
    case "timing-cluster":
      return `${payer} is one of ${r.members.length} payers created together by ${r.funder} just before paying`;
  }
}
