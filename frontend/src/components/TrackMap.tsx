"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ago, hashscan, pct, usdc } from "@/lib/format";
import { Ext } from "./ui";
import { useLatestLoanStory } from "./LiveLoan";

type Aspect = "done" | "current" | "waiting" | "stop";

interface Station {
  id: string;
  name: string;
  /** what happened here, in a few words */
  note?: ReactNode;
  proof?: ReactNode;
  ts?: number;
  /** loan day this happened on: 0 before the money moved */
  day?: number;
  aspect: Aspect;
}

interface PoolInfo {
  enabled: boolean;
  totalUsdc?: string;
  utilisation?: string;
}

// geometry of the diagram, in viewBox units (1200 x 280)
const Y_BORROW = 70;
const Y_MAIN = 150;
const Y_LEND = 230;
const X = { register: 110, apply: 300, lock: 490, junction: 640, deposit: 300, fund: 700, repay: 900, release: 1100 };

/** The stations of the latest real loan, read from Lien's HCS records and live status. */
function useRoute(ensName?: string) {
  const story = useLatestLoanStory(ensName);
  const pool = useQuery({ queryKey: ["pool"], queryFn: () => api<PoolInfo>("/pool"), staleTime: 60_000 });
  const { loan, lines } = story;
  const find = (verb: string) => lines.find((l) => l.verb === verb);
  const repays = lines.filter((l) => l.verb === "repay");
  const overdue = !!loan && loan.status === "open" && loan.dueAt < Date.now() / 1000;
  const closed = !!loan && (loan.status === "closed" || loan.status === "repaid");

  const reg = find("register");
  const dec = find("decide");
  const lock = find("lock");
  const fund = find("disburse");
  const rel = find("release");
  const lastRepay = repays[repays.length - 1];

  const account = process.env.NEXT_PUBLIC_LIEN_ACCOUNT ?? "0.0.7098247";
  const dayOf = (ts?: number) => (ts === undefined || !loan?.openedAt ? undefined : ts < loan.openedAt ? 0 : Math.max(1, Math.ceil((ts - loan.openedAt) / 86400)));
  const raw: Omit<Station, "aspect">[] = [
    { id: "register", name: "Register", note: "gets a payment split", proof: reg?.proof, ts: reg?.ts },
    { id: "apply", name: "Apply", note: "revenue checked, terms set", proof: dec?.proof, ts: dec?.ts },
    { id: "lock", name: "Lock name", note: "ENS name into the vault", proof: lock?.proof, ts: lock?.ts },
    { id: "fund", name: "Fund", note: loan ? <><span className="fig">{usdc(loan.principal, 4)}</span> USDC sent</> : "USDC sent", proof: fund?.proof, ts: fund?.ts },
    { id: "repay", name: "Repay", note: loan ? <><span className="fig">{pct(loan.shareBps)}</span> of each sale</> : "share of each sale", proof: lastRepay?.proof, ts: lastRepay?.ts },
    { id: "release", name: "Release", note: "name returned", proof: rel?.proof, ts: rel?.ts },
  ];
  const reached = [!!reg || !!loan, !!dec || !!loan, !!lock || !!loan, !!fund || !!loan?.openedAt, repays.length > 0, !!rel || closed];
  // the current station is the first one not reached; when all are reached the loan is done
  const firstOpen = reached.findIndex((r) => !r);
  const stations: Station[] = raw.map((s, i) => ({
    ...s,
    day: dayOf(s.ts),
    aspect: overdue && s.id === "repay" ? "stop" : reached[i] ? (i === firstOpen - 1 && firstOpen !== -1 ? "current" : "done") : "waiting",
  }));
  if (loan && loan.status === "open" && !overdue) {
    // while repaying, the repay section is the live one
    const r = stations.find((s) => s.id === "repay")!;
    r.aspect = "current";
  }
  const deposit: Station = {
    id: "deposit",
    name: pool.data?.enabled ? "Lien Pool" : "Lien capital",
    note: pool.data?.enabled ? <><span className="fig">{pool.data.totalUsdc}</span> USDC, {pool.data.utilisation} lent</> : "pool opens to lenders soon",
    proof: <Ext href={hashscan.account(account)}>hashscan</Ext>,
    aspect: reached[3] ? "done" : "waiting",
  };
  return { ...story, stations, deposit, overdue, closed };
}

const color = (a: Aspect) => (a === "stop" ? "var(--stop)" : a === "waiting" ? "var(--track)" : "var(--lit)");

function Seg({ d, aspect, i }: { d: string; aspect: Aspect; i: number }) {
  return (
    <path
      d={d}
      stroke={color(aspect)}
      strokeWidth={9}
      fill="none"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className={aspect === "waiting" ? undefined : "relay"}
      style={aspect === "waiting" ? undefined : { animationDelay: `${120 + i * 180}ms` }}
    />
  );
}

function Signal({ x, y, aspect }: { x: number; y: number; aspect: Aspect }) {
  return (
    <g>
      <rect x={x - 11} y={y - 11} width={22} height={22} fill="var(--ground)" stroke={aspect === "waiting" ? "var(--track)" : color(aspect)} strokeWidth={3} />
      {aspect !== "waiting" && <rect x={x - 5} y={y - 5} width={10} height={10} fill={color(aspect)} className={aspect === "current" ? "aspect" : undefined} />}
    </g>
  );
}

/** A station's plate, placed over the diagram at its x position. */
/** proof link, loan day, then how long ago: the day count leads, relative time trails */
function Meta({ s, term, className, compact = false }: { s: Station; term: number | null; className: string; compact?: boolean }) {
  if (!s.proof && !s.ts) return null;
  const when = s.ts ? ago(s.ts) : undefined;
  return (
    <p className={className}>
      {s.proof}
      {term && s.day !== undefined ? <span className="fig shrink-0 text-ink-2" title={`day ${s.day} of the ${term}-day term${when ? `, ${when}` : ""}`}>D{s.day}/{term}</span> : null}
      {when && !compact ? <span className="fig shrink-0">{when}</span> : null}
    </p>
  );
}

function Plate({ s, x, place, term }: { s: Station; x: number; place: "above" | "below"; term: number | null }) {
  const left = `${(x / 1200) * 100}%`;
  const style = place === "above" ? { left, bottom: `${((280 - Y_BORROW + 22) / 280) * 100}%` } : { left, top: `${((Y_MAIN + 24) / 280) * 100}%` };
  return (
    <div className="absolute w-[170px] -translate-x-1/2 text-center" style={style}>
      <p className={`text-[15px] font-bold leading-tight ${s.aspect === "waiting" ? "text-ink-3" : s.aspect === "stop" ? "text-stop" : "text-ink"}`}>{s.name}</p>
      <p className="mt-0.5 text-[13px] leading-snug text-ink-2">{s.note}</p>
      <Meta s={s} term={term} compact className="mt-0.5 flex items-center justify-center gap-2 whitespace-nowrap text-[12px] text-ink-3" />
    </div>
  );
}

function Diagram({ stations, deposit, term }: { stations: Station[]; deposit: Station; term: number | null }) {
  const at = (id: string) => stations.find((s) => s.id === id)!;
  const segs: [string, Aspect][] = [
    [`M20 ${Y_BORROW} H${X.register}`, at("register").aspect],
    [`M${X.register} ${Y_BORROW} H${X.apply}`, at("apply").aspect],
    [`M${X.apply} ${Y_BORROW} H${X.lock}`, at("lock").aspect],
    [`M${X.lock} ${Y_BORROW} H${X.junction - 80} L${X.junction} ${Y_MAIN} H${X.fund}`, at("fund").aspect],
    [`M20 ${Y_LEND} H${X.junction - 80} L${X.junction} ${Y_MAIN}`, deposit.aspect],
    [`M${X.fund} ${Y_MAIN} H${X.repay}`, at("repay").aspect],
    [`M${X.repay} ${Y_MAIN} H${X.release}`, at("release").aspect],
    [`M${X.release} ${Y_MAIN} H1180`, at("release").aspect],
  ];
  return (
    <div className="relative hidden aspect-[1200/280] w-full xl:block">
      <svg viewBox="0 0 1200 280" className="absolute inset-0 h-full w-full" role="img" aria-label="Route of the latest loan: register, apply, lock name, fund, repay, release">
        {/* unlit track underneath, so every line reads even before it lights */}
        {segs.map(([d], i) => (
          <path key={`u${i}`} d={d} stroke="var(--track)" strokeWidth={9} fill="none" strokeLinecap="square" />
        ))}
        {segs.map(([d, a], i) => (a === "waiting" ? null : <Seg key={i} d={d} aspect={a} i={i} />))}
        <text x="20" y={Y_BORROW + 34} fill="var(--ink-3)" fontSize="15" fontWeight="600">Borrower line</text>
        <text x="20" y={Y_LEND + 32} fill="var(--ink-3)" fontSize="15" fontWeight="600">Lender line</text>
        <Signal x={X.register} y={Y_BORROW} aspect={at("register").aspect} />
        <Signal x={X.apply} y={Y_BORROW} aspect={at("apply").aspect} />
        <Signal x={X.lock} y={Y_BORROW} aspect={at("lock").aspect} />
        <Signal x={X.deposit} y={Y_LEND} aspect={deposit.aspect} />
        <Signal x={X.fund} y={Y_MAIN} aspect={at("fund").aspect} />
        <Signal x={X.repay} y={Y_MAIN} aspect={at("repay").aspect} />
        <Signal x={X.release} y={Y_MAIN} aspect={at("release").aspect} />
      </svg>
      <Plate s={at("register")} x={X.register} place="above" term={term} />
      <Plate s={at("apply")} x={X.apply} place="above" term={term} />
      <Plate s={at("lock")} x={X.lock} place="above" term={term} />
      <Plate s={at("fund")} x={X.fund} place="below" term={term} />
      <Plate s={at("repay")} x={X.repay} place="below" term={term} />
      <Plate s={at("release")} x={X.release} place="below" term={term} />
      <div className="absolute w-[190px] -translate-x-1/2 text-center" style={{ left: `${((X.deposit + 120) / 1200) * 100}%`, bottom: `${((280 - Y_LEND + 16) / 280) * 100}%` }}>
        <p className={`text-[15px] font-bold leading-tight ${deposit.aspect === "waiting" ? "text-ink-3" : "text-ink"}`}>{deposit.name}</p>
        <p className="text-[13px] text-ink-2">{deposit.note}</p>
        <p className="mt-0.5 text-[12px] text-ink-3">{deposit.proof}</p>
      </div>
    </div>
  );
}

/** Phones: the same route as a vertical line. */
function Vertical({ stations, deposit, term }: { stations: Station[]; deposit: Station; term: number | null }) {
  const all = [...stations.slice(0, 3), deposit, ...stations.slice(3)];
  return (
    <ol className="xl:hidden">
      {all.map((s, i) => (
        <li key={s.id} className="grid grid-cols-[28px_1fr] gap-3">
          <div className="flex flex-col items-center">
            <span className={`mt-1 h-4 w-4 border-[3px] ${s.aspect === "waiting" ? "border-track" : s.aspect === "stop" ? "border-stop bg-stop" : `border-lit bg-lit ${s.aspect === "current" ? "aspect" : ""}`}`} />
            {i < all.length - 1 && <span className={`w-[5px] flex-1 ${all[i + 1].aspect === "waiting" ? "bg-track" : "bg-lit"}`} />}
          </div>
          <div className="pb-5">
            <p className={`font-bold ${s.aspect === "waiting" ? "text-ink-3" : "text-ink"}`}>{s.name}</p>
            <p className="text-sm text-ink-2">{s.note}</p>
            <Meta s={s} term={term} className="mt-0.5 flex items-center gap-2 text-xs text-ink-3" />
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The signature: the latest real loan, lit along its route. */
export function TrackMap({ caption = true, ensName }: { caption?: boolean; ensName?: string }) {
  const { loan, stations, deposit, pending, error, overdue, closed } = useRoute(ensName);
  const termDays = loan?.openedAt ? Math.max(1, Math.round((loan.dueAt - loan.openedAt) / 86400)) : null;
  const day = loan?.openedAt ? Math.min(termDays ?? 0, Math.max(1, Math.ceil(((loan.closedAt ?? Date.now() / 1000) - loan.openedAt) / 86400))) : null;
  return (
    <figure data-ui="track-map" className="w-full">
      {pending ? (
        <div className="flex aspect-[1200/280] w-full items-center justify-center border border-rule text-ink-3" aria-busy="true">
          Reading the latest loan from Hedera…
        </div>
      ) : error || !loan ? (
        <div className="flex aspect-[1200/280] w-full items-center justify-center border border-rule p-6 text-center text-ink-2">
          {error ? "The Lien API is not reachable right now, so the route can't light up." : ensName ? `${ensName} has not taken a loan yet.` : "No loan yet. The first agent to borrow lights this route."}
        </div>
      ) : (
        <>
          <Diagram stations={stations} deposit={deposit} term={termDays} />
          <Vertical stations={stations} deposit={deposit} term={termDays} />
        </>
      )}
      {caption && loan && (
        <figcaption className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-rule pt-4 text-sm text-ink-2">
          <span>
            {ensName ? "Loan of" : "Latest loan"}{" "}
            <Link href={`/agents/${loan.ensName}`} className="font-semibold text-ink underline decoration-rule-strong hover:decoration-ink">
              {loan.ensName}
            </Link>
          </span>
          <span className="fig">#{loan.loanId}</span>
          <span>
            <span className="fig text-ink">{usdc(loan.repaid, 4)}</span> of <span className="fig text-ink">{usdc(loan.debt, 4)}</span> USDC repaid
          </span>
          {termDays && day && (
            <span>
              day <span className="fig text-ink">{day}</span> of <span className="fig text-ink">{termDays}</span>
            </span>
          )}
          <span className={overdue ? "text-stop" : closed ? "text-ink" : "text-lit"}>{overdue ? "Overdue" : closed ? "Closed, name returned" : "Repaying"}</span>
          <span className="text-ink-3 sm:ml-auto">D1/14 on a station is the loan day it happened. Each station links to its record.</span>
        </figcaption>
      )}
    </figure>
  );
}
