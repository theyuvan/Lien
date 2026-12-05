"use client";

import Link from "next/link";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api, type Books } from "@/lib/api";
import { hashscan, usdc } from "@/lib/format";
import { Page } from "@/components/Shell";
import { TrackMap } from "@/components/TrackMap";
import { LoansTable } from "@/components/Loans";
import { DecisionFeed, DECISIONS_TOPIC, LedgerFeed, LEDGER_TOPIC, TopicLink } from "@/components/Feeds";
import { Ext, Failed, Skeleton } from "@/components/ui";

function Loans() {
  const loan = useSearchParams().get("loan");
  return <LoansTable highlight={loan} />;
}

function Capital() {
  const { data, error, isPending } = useQuery({ queryKey: ["books"], queryFn: () => api<Books>("/books"), refetchInterval: 30_000 });
  const pool = useQuery({ queryKey: ["pool"], queryFn: () => api<{ enabled: boolean; juniorUsdc?: string; seniorUsdc?: string }>("/pool"), staleTime: 30_000 });
  const account = process.env.NEXT_PUBLIC_LIEN_ACCOUNT ?? "0.0.7098247";
  if (isPending) return <Skeleton lines={2} />;
  if (error) return <Failed error={error} what="Lien's capital" />;
  const t = data.treasury;
  return (
    <p className="text-ink-2">
      Right now Lien holds <span className="fig text-ink">{t ? usdc(t.usdc, 2) : "—"}</span> USDC and <span className="fig text-ink">{t ? (Number(t.hbarTinybar) / 1e8).toFixed(1) : "—"}</span> HBAR in{" "}
      <Ext href={hashscan.account(account)}>
        <span className="fig">{account}</span>
      </Ext>
      {pool.data?.enabled ? (
        <>
          , plus <span className="fig text-ink">{pool.data.juniorUsdc}</span> USDC of its own as first-loss capital in the Lien Pool (lenders add <span className="fig text-ink">{pool.data.seniorUsdc}</span>)
        </>
      ) : null}
      .{" "}
      {t?.paused ? <span className="text-stop">New loans are paused: {t.reasons.join("; ")}.</span> : <span>New loans are open.</span>}{" "}
      <span className="text-ink-3">Treasury lines in the ledger are hourly snapshots.</span>
    </p>
  );
}

/** The compact terminal: two live HCS feeds, side by side. */
function Feeds() {
  return (
    <div className="grid gap-px overflow-hidden rounded-[2px] border border-rule bg-rule lg:grid-cols-2">
      <div className="bg-[#0e1012]">
        <div className="flex items-center justify-between border-b border-rule px-4 py-2.5 text-sm">
          <span className="flex items-center gap-2 font-semibold">
            <span className="aspect h-2 w-2 rounded-full bg-lit" aria-hidden />
            Ledger: money in and out
          </span>
          <TopicLink topic={LEDGER_TOPIC} />
        </div>
        <div className="max-h-[440px] overflow-y-auto px-4 py-1">
          <LedgerFeed limit={30} />
        </div>
      </div>
      <div className="bg-[#0e1012]">
        <div className="flex items-center justify-between border-b border-rule px-4 py-2.5 text-sm">
          <span className="font-semibold">Credit decisions, with reasons</span>
          <TopicLink topic={DECISIONS_TOPIC} />
        </div>
        <div className="max-h-[440px] overflow-y-auto px-4 py-1">
          <DecisionFeed limit={20} />
        </div>
      </div>
    </div>
  );
}

export default function LivePage() {
  return (
    <Page
      wide
      title="Lien at work"
      intro="What Lien's agent is doing right now: the latest loan on its route, every loan, and each action as it lands on Hedera."
      actions={
        <Link href="/live/map" className="inline-flex h-10 items-center rounded-[2px] border border-rule-strong px-4 text-[15px] font-semibold hover:border-ink-2">
          Credit map
        </Link>
      }
    >
      <TrackMap />
      <div className="mt-6">
        <Capital />
      </div>

      <section className="mt-14" aria-labelledby="loans-title">
        <h2 id="loans-title" className="mb-4 text-[24px] font-bold">
          Loans
        </h2>
        <div className="rounded-[2px] border border-rule px-4 py-2">
          <Suspense fallback={<Skeleton lines={6} />}>
            <Loans />
          </Suspense>
        </div>
      </section>

      <section className="mt-14" aria-labelledby="feeds-title">
        <h2 id="feeds-title" className="mb-1 text-[24px] font-bold">
          As it happens
        </h2>
        <p className="mb-4 text-ink-2">Straight from Lien&rsquo;s two public Hedera topics. New lines appear within seconds.</p>
        <Feeds />
      </section>
    </Page>
  );
}
