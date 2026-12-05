"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { topicLatest, type TopicMessage } from "@/lib/api";
import { ago, hashscan, prettyReason, usd, usdc } from "@/lib/format";
import { Ext, Failed, HederaTx, Mark, SepoliaTx, Skeleton } from "./ui";

export const LEDGER_TOPIC = process.env.NEXT_PUBLIC_HCS_LEDGER ?? "0.0.11727293";
export const DECISIONS_TOPIC = process.env.NEXT_PUBLIC_HCS_DECISIONS ?? "0.0.11727294";

const NameLink = ({ name }: { name: string }) => (
  <Link href={`/agents/${name}`} className="text-bone underline decoration-rule-strong hover:text-amber hover:decoration-amber">
    {name}
  </Link>
);

/** One ledger entry as a terminal line: verb, subject, figures, proof. */
export function ledgerLine(m: TopicMessage): { verb: string; tone: "live" | "rest" | "fail"; body: ReactNode; proof: ReactNode } {
  const e = m.json ?? {};
  switch (e.kind) {
    case "borrower.registered":
      return { verb: "register", tone: "rest", body: <>
        <NameLink name={e.borrower} /> got split <Ext href={hashscan.contract(e.split)}><span className="fig">{e.split}</span></Ext>
      </>, proof: null };
    case "loan.open":
      return { verb: "disburse", tone: "live", body: <>
        <span className="fig">{usdc(e.principal)}</span> USDC to <NameLink name={e.borrower} />, repay <span className="fig">{usdc(e.debt)}</span> at <span className="fig">{(e.shareBps / 100).toFixed(2)}%</span> of each payment
      </>, proof: <HederaTx tx={e.tx} /> };
    case "loan.draw":
      return { verb: "lien pay", tone: "live", body: <>
        paid seller <span className="fig">{e.seller}</span> <span className="fig">{usdc(e.amount)}</span> + fee <span className="fig">{usdc(e.fee)}</span>
      </>, proof: <HederaTx tx={e.tx} /> };
    case "repayment":
      return { verb: "repay", tone: "rest", body: <>
        <span className="fig">{usdc(e.amount)}</span> USDC from split, interest <span className="fig">{usdc(e.interestPart)}</span>, left <span className="fig">{usdc(e.debtLeft)}</span>
      </>, proof: <HederaTx tx={e.tx} /> };
    case "revenue":
      return { verb: "revenue", tone: "rest", body: <>
        {e.source} <span className="fig">{usdc(e.amount)}</span> USDC{e.payer ? <> from <span className="fig">{e.payer}</span></> : null}
      </>, proof: null };
    case "cost":
      return { verb: "cost", tone: "rest", body: <>
        {e.source} <span className="fig">{usd(e.usd, e.usd < 0.01 ? 6 : 4)}</span>{e.note ? <span className="text-bone-3">, {e.note}</span> : null}
      </>, proof: null };
    case "loan.closed":
      return { verb: "release", tone: "live", body: <>
        loan <span className="fig">{e.loanId}</span> repaid in full (<span className="fig">{usdc(e.totalRepaid)}</span>), name returned
      </>, proof: <SepoliaTx hash={e.releaseTx} /> };
    case "loan.default":
      return { verb: "overdue", tone: "fail", body: <>
        loan <span className="fig">{e.loanId}</span> past due, <span className="fig">{usdc(e.debtLeft)}</span> left; split takes the default share
      </>, proof: null };
    case "repay-rule": {
      // the lien.repay ENS record: who an x402 buyer must pay while the loan is open
      let rule: { payTo?: string; shareBps?: number } = {};
      try { rule = JSON.parse(e.rule); } catch { /* older or malformed rule: show the name only */ }
      return { verb: "repay rule", tone: "rest", body: <>
        <NameLink name={e.name} /> now tells buyers to pay split{rule.payTo ? <> <span className="fig">{rule.payTo}</span></> : null}{rule.shareBps ? <>, <span className="fig">{(rule.shareBps / 100).toFixed(2)}%</span> to Lien</> : null} (ENS record lien.repay)
      </>, proof: e.tx ? <SepoliaTx hash={e.tx} /> : null };
    }
    case "treasury":
      return { verb: "treasury", tone: e.paused ? "fail" : "rest", body: <>
        <span className="text-bone-3">hourly snapshot: </span>
        <span className="fig">{usdc(e.usdc)}</span> USDC, <span className="fig">{(Number(e.hbar) / 1e8).toFixed(2)}</span> HBAR, utilisation <span className="fig">{Math.round(e.utilisation * 100)}%</span>{e.paused ? ", paused" : ""}
      </>, proof: null };
    case "fleet.spawn":
    case "fleet.regrow":
    case "fleet.update":
    case "fleet.prune":
      return { verb: e.kind.replace("fleet.", "fleet "), tone: e.kind === "fleet.prune" ? "fail" : "rest", body: <>
        <span className="fig">{e.name}</span>{e.tier ? <> tier <span className="fig">{e.tier}</span></> : null}{e.reason ? <span className="text-bone-3">, {e.reason}</span> : null}
      </>, proof: e.tx ? <SepoliaTx hash={e.tx} /> : null };
    default:
      // never dump raw JSON: unknown kinds show their name and loan, if any
      return { verb: String(e.kind ?? "note").replace(/[.-]/g, " "), tone: "rest", body: <span className="text-bone-2">{e.loanId ? <>loan <span className="fig">{e.loanId}</span></> : m.json ? "recorded" : m.text.slice(0, 140)}</span>, proof: null };
  }
}

function decisionLine(m: TopicMessage): { verb: string; tone: "live" | "rest" | "fail"; body: ReactNode; proof: ReactNode } {
  const e = m.json;
  if (!e || e.kind !== "decision") {
    // Hedera Agent Kit's HcsAuditTrailHook writes plain text
    const tool = m.text.match(/tool (\w+)/)?.[1];
    return { verb: "agent kit", tone: "rest", body: <span className="text-bone-2">ran <span className="fig">{tool ?? "a tool"}</span> under the loan-cap policy</span>, proof: null };
  }
  const tone = e.verdict === "approve" ? "live" : e.verdict === "decline" ? "fail" : "rest";
  return {
    verb: e.verdict === "pending-owner" ? "to owner" : e.verdict,
    tone,
    body: (
      <>
        <NameLink name={e.applicant} />
        {e.terms ? <>, limit <span className="fig">{usdc(e.terms.limit)}</span> at <span className="fig">{(e.terms.shareBps / 100).toFixed(2)}%</span></> : null}
        <span className="block truncate text-bone-3" title={(e.reasons ?? []).map(prettyReason).join("\n")}>{prettyReason((e.reasons ?? [])[0] ?? "")}</span>
      </>
    ),
    proof: null,
  };
}

function Feed({ topic, render, limit, title }: { topic: string; render: typeof ledgerLine; limit: number; title: string }) {
  const { data, error, isPending } = useQuery({ queryKey: ["topic", topic, limit], queryFn: () => topicLatest(topic, limit), refetchInterval: 8_000 });
  const seen = useRef<number>(0);
  const newest = data?.[0]?.seq ?? 0;
  const prev = seen.current;
  useEffect(() => {
    if (newest) seen.current = newest;
  }, [newest]);

  if (isPending) return <Skeleton lines={6} />;
  if (error) return <Failed error={error} what={title} />;
  if (!data.length) return <p className="text-sm text-bone-2">No messages on this topic yet. The first loan writes here.</p>;
  return (
    <ol className="divide-y divide-rule" aria-live="polite">
      {data.map((m) => {
        const l = render(m);
        const fresh = prev > 0 && m.seq > prev;
        return (
          <li key={m.seq} className={`grid grid-cols-[3.2rem_1fr] items-baseline gap-x-3 gap-y-0.5 py-1.5 text-sm sm:grid-cols-[3.2rem_6.5rem_1fr_auto] ${fresh ? "arrive" : ""}`}>
            <span className="fig text-xs text-bone-3">#{m.seq}</span>
            <span className={`text-[13px] ${l.tone === "live" ? "font-semibold text-ink" : l.tone === "fail" ? "font-semibold text-stop" : "text-ink-2"}`}>{l.verb}</span>
            <span className="col-start-2 min-w-0 sm:col-start-auto">{l.body}</span>
            <span className="col-start-2 flex items-center gap-3 text-xs sm:col-start-auto">
              {l.proof}
              <span className="fig text-bone-3" title={new Date(m.ts * 1000).toISOString()}>{ago(m.ts)}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export const LedgerFeed = ({ limit = 25 }: { limit?: number }) => <Feed topic={LEDGER_TOPIC} render={ledgerLine} limit={limit} title="the HCS ledger" />;
export const DecisionFeed = ({ limit = 15 }: { limit?: number }) => <Feed topic={DECISIONS_TOPIC} render={decisionLine} limit={limit} title="the HCS decision log" />;

export const TopicLink = ({ topic }: { topic: string }) => (
  <Ext href={hashscan.topic(topic)}>
    <span className="fig">HCS {topic}</span>
  </Ext>
);

export { Mark };
