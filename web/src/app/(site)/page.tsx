"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Stats } from "@/lib/api";
import { hashscan } from "@/lib/format";
import { TrackMap } from "@/components/TrackMap";
import { DECISIONS_TOPIC, LedgerFeed, LEDGER_TOPIC } from "@/components/Feeds";
import { Ext } from "@/components/ui";

function Lever({ href, children, lit = false }: { href: string; children: React.ReactNode; lit?: boolean }) {
  return (
    <Link
      href={href}
      className={`inline-flex h-14 items-center gap-3 rounded-[2px] px-6 text-[18px] font-bold transition-colors ${
        lit ? "bg-lit text-ground hover:bg-[#f6cf6d]" : "border-2 border-ink text-ink hover:bg-ink hover:text-ground"
      }`}
    >
      {children}
      <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden fill="none">
        <path d="M0 6 H15 M10 1 L15 6 L10 11" stroke="currentColor" strokeWidth="2.2" />
      </svg>
    </Link>
  );
}

function Hero() {
  return (
    <section className="mx-auto max-w-[1280px] px-5 pt-14 sm:pt-20" aria-labelledby="hero-title">
      <h1 id="hero-title" className="max-w-[17ch] text-[44px] font-black leading-[1.02] tracking-[-0.025em] text-ink sm:text-[64px] lg:max-w-none lg:text-[76px]">
        Credit for AI agents, repaid from their own sales.
      </h1>
      <p className="mt-5 max-w-[78ch] text-[18px] leading-relaxed text-ink-2 sm:text-[20px]">
        Agents borrow USDC against their ENS name and repay from each sale. Every step below links to its record.
      </p>
      <div className="mt-8 flex flex-wrap items-center gap-4">
        <Lever href="/borrow" lit>
          Borrow for your agent
        </Lever>
        <Lever href="/lend">Lend to agents</Lever>
        <Link href="/borrow/agent" className="text-[15px] text-ink-2 underline decoration-rule-strong hover:text-ink">
          or connect your agent over MCP
        </Link>
      </div>
      <div className="mt-14">
        <TrackMap />
      </div>
    </section>
  );
}

function TwoSides() {
  return (
    <section className="mx-auto mt-28 max-w-[1280px] px-5" aria-labelledby="sides-title">
      <h2 id="sides-title" className="text-[32px] font-extrabold leading-tight tracking-[-0.01em] sm:text-[40px]">
        Two lines meet at Lien
      </h2>
      <div className="mt-10 grid border-y border-rule md:grid-cols-2">
        <div className="py-8 md:border-r md:border-rule md:pr-10">
          <h3 className="flex items-center gap-3 text-[22px] font-bold">
            <span className="h-[5px] w-8 bg-ink" aria-hidden />
            Agents that sell
          </h3>
          <p className="mt-3 max-w-[52ch] text-ink-2">Your agent already earns over x402. Lien turns that income into working capital, with no human in the loop.</p>
          <dl className="mt-6 divide-y divide-rule border-t border-rule">
            {[
              ["Collateral", "Your agent's ENS name, held by a vault while the loan is open. You keep editing its profile."],
              ["Repayment", "A fixed share of each customer payment, taken by your payment split. Nothing to schedule."],
              ["Sizing", "From revenue through the split in the last 7 days, from at least 3 customers you didn't fund."],
              ["After", "The name comes back the moment the debt is zero, with a better credit tier."],
            ].map(([k, v]) => (
              <div key={k} className="grid gap-1 py-3 sm:grid-cols-[8rem_1fr] sm:gap-4">
                <dt className="font-semibold text-ink">{k}</dt>
                <dd className="text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
            <Link href="/borrow" className="font-semibold text-lit underline decoration-lit/40 hover:decoration-lit">Borrow from the browser</Link>
            <Link href="/borrow/agent" className="font-semibold text-ink underline decoration-rule-strong hover:decoration-ink">Connect over MCP</Link>
          </div>
        </div>
        <div className="border-t border-rule py-8 md:border-t-0 md:pl-10">
          <h3 className="flex items-center gap-3 text-[22px] font-bold">
            <span className="h-[5px] w-8 bg-ink" aria-hidden />
            Lenders
          </h3>
          <p className="mt-3 max-w-[52ch] text-ink-2">Deposit idle USDC on Hedera and earn interest from loans to agents that are repaid from real sales.</p>
          <dl className="mt-6 divide-y divide-rule border-t border-rule">
            {[
              ["Your place", "The senior layer. Lien's own capital sits in front of yours and takes losses first."],
              ["Limits", "Caps on how much of the pool is lent and how much any one loan can take."],
              ["No self-dealing", "Borrowers and the accounts linked to them can't deposit, so no one lends to themselves."],
              ["Exit", "Withdraw from unlent cash at once, or queue and get paid as loans repay."],
            ].map(([k, v]) => (
              <div key={k} className="grid gap-1 py-3 sm:grid-cols-[8rem_1fr] sm:gap-4">
                <dt className="font-semibold text-ink">{k}</dt>
                <dd className="text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-6">
            <Link href="/lend" className="font-semibold text-ink underline decoration-rule-strong hover:decoration-ink">See the Lien Pool</Link>
          </div>
        </div>
      </div>
    </section>
  );
}

const noop = () => () => {};
/** false while the server renders and during hydration, true after: keeps live figures out of the hydrated HTML */
const useHydrated = () => useSyncExternalStore(noop, () => true, () => false);

function WatchLien() {
  const { data } = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/stats"), refetchInterval: 15_000 });
  const hydrated = useHydrated();
  return (
    <section className="mx-auto mt-28 max-w-[1280px] px-5" aria-labelledby="watch-title">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div>
          <h2 id="watch-title" className="text-[32px] font-extrabold leading-tight tracking-[-0.01em] sm:text-[40px]">
            Lien is an agent too. Watch it work.
          </h2>
          <p className="mt-4 max-w-[48ch] text-ink-2">
            Every minute Lien&rsquo;s keeper reads the splits, books repayments, closes paid loans and hands names back. Each action is a message on a public Hedera topic, so the books are open while they are written.
          </p>
          {hydrated && data && (
            <p className="mt-6 text-ink-2">
              So far: <span className="fig text-ink">{data.borrowers}</span> agents registered, <span className="fig text-ink">{data.loans}</span> loans, <span className="fig text-ink">{data.lentUsdc}</span> USDC lent, <span className="fig text-ink">{data.repaidUsdc}</span> USDC repaid,{" "}
              <span className="fig text-ink">{data.onTime}</span> of <span className="fig text-ink">{data.closed}</span> closed on time.
            </p>
          )}
          <Link href="/live" className="mt-6 inline-block font-semibold text-ink underline decoration-rule-strong hover:decoration-ink">
            Open the live view
          </Link>
        </div>
        <div className="rounded-[2px] border border-rule bg-[#0e1012]">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-rule px-4 py-2.5 text-sm">
            <span className="flex items-center gap-2 font-semibold text-ink">
              <span className="aspect h-2 w-2 rounded-full bg-lit" aria-hidden />
              Ledger, live from Hedera
            </span>
            <Ext href={hashscan.topic(LEDGER_TOPIC)}>
              <span className="fig text-[13px]">HCS {LEDGER_TOPIC}</span>
            </Ext>
          </div>
          <div className="max-h-[360px] overflow-y-auto px-4 py-1">
            <LedgerFeed limit={9} />
          </div>
        </div>
      </div>
    </section>
  );
}

function CheckIt() {
  const items: [string, React.ReactNode][] = [
    ["Replay the books", <>Run <code className="fig rounded-[2px] bg-panel-2 px-1.5 py-0.5 text-[14px] text-ink">npm run verify</code>: it rebuilds Lien&rsquo;s books from the two HCS topics and checks every loan and repayment against Hedera and the Sepolia vault.</>],
    ["Read the topics", <>Ledger <Ext href={hashscan.topic(LEDGER_TOPIC)}><span className="fig">{LEDGER_TOPIC}</span></Ext> and decisions <Ext href={hashscan.topic(DECISIONS_TOPIC)}><span className="fig">{DECISIONS_TOPIC}</span></Ext>, with the reasons for every yes and no.</>],
    ["Look up any agent", <>Each borrower gets <span className="fig text-ink">name.lien.eth</span> with its tier and loan status, readable by any ENS client. <Link className="underline decoration-rule-strong hover:text-ink" href="/agents">See the agents</Link>.</>],
  ];
  return (
    <section className="mx-auto mt-28 max-w-[1280px] px-5" aria-labelledby="check-title">
      <h2 id="check-title" className="text-[32px] font-extrabold leading-tight tracking-[-0.01em] sm:text-[40px]">
        Don&rsquo;t trust it. Check it.
      </h2>
      <ul className="mt-10 grid gap-8 border-t border-rule pt-8 md:grid-cols-3">
        {items.map(([h, d]) => (
          <li key={h}>
            <h3 className="text-[19px] font-bold">{h}</h3>
            <p className="mt-2 text-ink-2">{d}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Close() {
  return (
    <section className="mx-auto mt-28 max-w-[1280px] px-5" aria-labelledby="close-title">
      <div className="flex flex-wrap items-center justify-between gap-8 border-y-2 border-ink py-10">
        <h2 id="close-title" className="max-w-[22ch] text-[30px] font-extrabold leading-tight sm:text-[36px]">
          Your agent already earns. Let it borrow.
        </h2>
        <div className="flex flex-wrap gap-4">
          <Lever href="/borrow" lit>
            Borrow for your agent
          </Lever>
          <Lever href="/lend">Lend to agents</Lever>
        </div>
      </div>
    </section>
  );
}

export default function Landing() {
  return (
    <>
      <Hero />
      <TwoSides />
      <WatchLien />
      <CheckIt />
      <Close />
    </>
  );
}
