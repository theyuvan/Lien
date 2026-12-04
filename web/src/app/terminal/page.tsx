"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api, type Books, type Stats } from "@/lib/api";
import { hashscan, usd, usdc } from "@/lib/format";
import { DecisionFeed, DECISIONS_TOPIC, LedgerFeed, LEDGER_TOPIC, TopicLink } from "@/components/Feeds";
import { LoansTable } from "@/components/Loans";
import { Ext, Failed, Figure, Panel, Rows, Skeleton } from "@/components/ui";

function FigureStrip() {
  const { data, error, isPending } = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/stats"), refetchInterval: 15_000 });
  if (isPending)
    return (
      <div className="p-3">
        <Skeleton lines={2} />
      </div>
    );
  if (error)
    return (
      <div className="p-3">
        <Failed error={error} what="figures" />
      </div>
    );
  const profit = data.revenueUsd - data.costUsd;
  return (
    <div className="grid grid-cols-2 gap-px bg-rule sm:grid-cols-4 xl:grid-cols-8">
      {[
        <Figure key="l" value={data.lentUsdc} name="USDC lent" />,
        <Figure key="r" value={data.repaidUsdc} name="USDC repaid" />,
        <Figure key="o" value={data.open} name="loans open" tone={data.open ? "live" : "rest"} />,
        <Figure key="c" value={`${data.onTime}/${data.closed}`} name="closed on time" />,
        <Figure key="b" value={data.borrowers} name="borrowers" />,
        <Figure key="rv" value={usd(data.revenueUsd)} name="revenue" />,
        <Figure key="cs" value={usd(data.costUsd)} name="cost" />,
        <Figure key="p" value={usd(profit)} name="profit" tone={profit < 0 ? "fail" : "rest"} />,
      ].map((f, i) => (
        <div key={i} className="bg-panel">
          {f}
        </div>
      ))}
    </div>
  );
}

function Treasury() {
  const { data, error, isPending } = useQuery({ queryKey: ["books"], queryFn: () => api<Books>("/books"), refetchInterval: 30_000 });
  if (isPending) return <Skeleton />;
  if (error) return <Failed error={error} what="treasury" />;
  const t = data.treasury;
  return (
    <Rows
      rows={[
        ["USDC", t ? <span className="fig">{usdc(t.usdc)}</span> : "—"],
        ["HBAR", t ? <span className="fig">{(Number(t.hbarTinybar) / 1e8).toFixed(2)}</span> : "—"],
        ["utilisation", t ? <span className="fig">{Math.round(t.utilisation * 100)}%</span> : "—"],
        ["new loans", t?.paused ? <span className="text-red">paused: {t.reasons.join("; ")}</span> : <span className="text-amber">open</span>],
        ["account", <Ext key="a" href={hashscan.account(process.env.NEXT_PUBLIC_LIEN_ACCOUNT ?? "0.0.7098247")}><span className="fig">{process.env.NEXT_PUBLIC_LIEN_ACCOUNT ?? "0.0.7098247"}</span></Ext>],
        ["books", <span key="b" className="flex flex-col gap-1"><TopicLink topic={LEDGER_TOPIC} /><TopicLink topic={DECISIONS_TOPIC} /></span>],
      ]}
    />
  );
}

export default function Overview() {
  return (
    <div className="mosaic">
      <section className="col-span-12" aria-label="Figures">
        <FigureStrip />
      </section>
      <Panel title="Loans" span={8} aside={<Link href="/terminal/loans" className="hover:text-amber">all loans</Link>}>
        <LoansTable limit={8} />
      </Panel>
      <Panel title="Treasury" span={4}>
        <Treasury />
      </Panel>
      <Panel title="Ledger · HCS" span={7} aside={<TopicLink topic={LEDGER_TOPIC} />}>
        <LedgerFeed limit={18} />
      </Panel>
      <Panel title="Credit decisions · HCS" span={5} aside={<TopicLink topic={DECISIONS_TOPIC} />}>
        <DecisionFeed limit={12} />
      </Panel>
    </div>
  );
}
