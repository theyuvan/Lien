"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, topicLatest, type LienConfig, type Loan, type Status } from "@/lib/api";
import { ago, etherscan, hashscan, pct, prettyReason, usdc } from "@/lib/format";
import { DECISIONS_TOPIC, LEDGER_TOPIC } from "./Feeds";
import { Ext, HederaTx, SepoliaTx, Skeleton } from "./ui";

interface Line {
  verb: string;
  body: ReactNode;
  proof?: ReactNode;
  ts?: number;
  live?: boolean;
}

/**
 * The most recent real loan, told as terminal lines from Lien's own records: the HCS ledger,
 * the decision log and the loan's live status. Every line that moved money links to its tx.
 */
export function useLatestLoanStory(ensName?: string) {
  const loans = useQuery({ queryKey: ["loans"], queryFn: () => api<Loan[]>("/loans"), refetchInterval: 15_000 });
  const ledger = useQuery({ queryKey: ["topic", LEDGER_TOPIC, 100], queryFn: () => topicLatest(LEDGER_TOPIC, 100), refetchInterval: 15_000 });
  const decisions = useQuery({ queryKey: ["topic", DECISIONS_TOPIC, 50], queryFn: () => topicLatest(DECISIONS_TOPIC, 50), refetchInterval: 15_000 });
  const cfg = useQuery({ queryKey: ["config"], queryFn: () => api<LienConfig>("/config"), staleTime: Infinity });
  const loan = [...(loans.data ?? [])].filter((l) => l.openedAt && (!ensName || l.ensName === ensName)).sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))[0];
  const status = useQuery({ queryKey: ["status", loan?.loanId], enabled: !!loan, queryFn: () => api<Status>(`/loans/${loan!.loanId}`), refetchInterval: 15_000 });

  // draw as soon as the loans and the ledger are in; the decision and vault lines fill in after
  const pending = loans.isPending || ledger.isPending;
  if (!loan || pending) return { loan: loan ?? null, lines: [] as Line[], pending, error: loans.error ?? ledger.error };
  const entries = [...(ledger.data ?? [])].reverse();
  const lines: Line[] = [];
  const reg = entries.find((m) => m.json?.kind === "borrower.registered" && m.json.borrower === loan.ensName);
  if (reg)
    lines.push({
      verb: "register",
      ts: reg.ts,
      body: <>{loan.ensName} gets split <Ext href={hashscan.contract(reg.json!.split)}><span className="fig">{reg.json!.split}</span></Ext>, its x402 payTo</>,
      proof: <Ext href={hashscan.contract(reg.json!.split)}>hashscan</Ext>,
    });
  const decision = [...(decisions.data ?? [])].reverse().filter((m) => m.json?.kind === "decision" && m.json.applicant === loan.ensName && m.json.verdict === "approve" && m.ts <= (loan.openedAt ?? Infinity)).pop();
  if (decision)
    lines.push({
      verb: "decide",
      ts: decision.ts,
      body: <>approved: {prettyReason((decision.json!.reasons as string[])[0])}</>,
      proof: <Ext href={hashscan.topic(DECISIONS_TOPIC)}>hashscan</Ext>,
    });
  lines.push({
    verb: "lock",
    ts: loan.openedAt ?? undefined,
    body: <>{loan.ensName} moves into the vault; its Hedera address is pinned to the split</>,
    proof: cfg.data?.sepolia.vault ? <Ext href={etherscan.address(cfg.data.sepolia.vault)}>etherscan</Ext> : status.data?.vault ? <span className="text-xs text-ink-3">vault {status.data.vault.status.toLowerCase()}</span> : undefined,
  });
  for (const m of entries) {
    const e = m.json;
    if (!e || e.loanId !== loan.loanId) continue;
    if (e.kind === "loan.open")
      lines.push({ verb: "disburse", ts: m.ts, body: <><span className="fig">{usdc(e.principal)}</span> USDC to {loan.ensName}; repay <span className="fig">{usdc(e.debt)}</span> at <span className="fig">{pct(e.shareBps)}</span> of each sale</>, proof: <HederaTx tx={e.tx} label="hashscan" /> });
    if (e.kind === "repayment")
      lines.push({ verb: "repay", ts: m.ts, body: <>split sends Lien <span className="fig">{usdc(e.amount)}</span> USDC from customer payments; <span className="fig">{usdc(e.debtLeft)}</span> left</>, proof: <HederaTx tx={e.tx} label="hashscan" /> });
    if (e.kind === "loan.closed")
      lines.push({ verb: "release", ts: m.ts, body: <>debt zero; Lien signs LoanClosed and the vault returns {loan.ensName}</>, proof: <SepoliaTx hash={e.releaseTx} label="etherscan" /> });
  }
  if (loan.status === "open")
    lines.push({ verb: "repaying", body: <><span className="fig">{usdc(loan.repaid)}</span> of <span className="fig">{usdc(loan.debt)}</span> repaid so far</> });
  // amber marks one line only: where the loan stands now
  if (lines.length) lines[lines.length - 1].live = true;
  return { loan, lines, pending: false as boolean, error: null };
}

export function LiveLoan() {
  const { loan, lines, pending, error } = useLatestLoanStory();
  return (
    <div data-ui="latest-loan" className="border border-rule-strong bg-panel">
      <div className="flex h-9 items-center justify-between border-b border-rule px-3">
        <span className="label !text-bone-2">
          latest loan<span className="hidden sm:inline">{loan ? ` #${loan.loanId}` : ""}</span>
        </span>
        {loan && (
          <Link href={`/agents/${loan.ensName}`} className="fig text-xs text-bone-3 hover:text-amber">
            {loan.ensName}
          </Link>
        )}
      </div>
      <div className="p-3">
        {pending ? (
          <Skeleton lines={6} />
        ) : error || !loan ? (
          <p className="text-sm text-bone-2">The terminal is waiting for its first loan. {error ? "(Lien API unreachable)" : ""}</p>
        ) : (
          <ol className="space-y-0">
            {lines.map((l, i) => (
              <li key={i} className="typein grid grid-cols-[5.5rem_1fr] gap-x-3 border-b border-rule py-2 text-sm last:border-b-0 sm:grid-cols-[5.5rem_1fr_auto]" style={{ animationDelay: `${80 + i * 140}ms` }}>
                <span className={`pt-px text-[13px] ${l.live ? "font-semibold text-ink" : "text-ink-2"}`}>{l.verb}</span>
                <span className="min-w-0 text-bone">{l.body}</span>
                <span className="col-start-2 flex items-center gap-3 text-xs sm:col-start-auto">
                  {l.proof}
                  {l.ts ? <span className="fig text-bone-3">{ago(l.ts)}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
