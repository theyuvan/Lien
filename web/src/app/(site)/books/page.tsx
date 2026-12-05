"use client";

import { Page } from "@/components/Shell";
import { useQuery } from "@tanstack/react-query";
import { api, type Books } from "@/lib/api";
import { usd } from "@/lib/format";
import { DecisionFeed, DECISIONS_TOPIC, LedgerFeed, LEDGER_TOPIC, TopicLink } from "@/components/Feeds";
import { Failed, Panel, Skeleton } from "@/components/ui";

const SOURCE: Record<string, string> = {
  interest: "Interest on loans",
  "lien-pay-fee": "Lien Pay fees",
  report: "Credit reports sold over x402",
  inference: "LLM credit memos",
  "x402-data": "Paid data over x402",
  "hedera-fees": "Hedera network fees",
  "sepolia-gas": "Sepolia gas",
};

function ProfitAndLoss() {
  const { data, error, isPending } = useQuery({ queryKey: ["books"], queryFn: () => api<Books>("/books"), refetchInterval: 30_000 });
  if (isPending) return <Skeleton lines={6} />;
  if (error) return <Failed error={error} what="books" />;
  const rev = data.bySource.filter((b) => b.kind === "revenue");
  const cost = data.bySource.filter((b) => b.kind === "cost");
  const Section = ({ title, items, total }: { title: string; items: typeof rev; total: number }) => (
    <table className="w-full text-sm">
      <caption className="label pb-1 text-left">{title}</caption>
      <tbody className="divide-y divide-rule">
        {items.length ? (
          items.map((b) => (
            <tr key={b.source}>
              <td className="py-1.5">{SOURCE[b.source] ?? b.source}</td>
              <td className="fig py-1.5 text-right text-bone-3">{b.n}×</td>
              <td className="fig py-1.5 text-right">{usd(b.usd, b.usd < 0.01 ? 6 : 4)}</td>
            </tr>
          ))
        ) : (
          <tr>
            <td className="py-1.5 text-bone-3">none yet</td>
          </tr>
        )}
        <tr className="border-t border-rule-strong">
          <td className="py-1.5 font-medium">Total</td>
          <td />
          <td className="fig py-1.5 text-right font-medium">{usd(total)}</td>
        </tr>
      </tbody>
    </table>
  );
  return (
    <div className="space-y-5">
      <Section title="Revenue" items={rev} total={data.revenueUsd} />
      <Section title="Costs" items={cost} total={data.costUsd} />
      <div className="flex items-baseline justify-between border-t border-rule-strong pt-2">
        <span className="label">profit (loss)</span>
        <span className={`fig text-xl ${data.profitUsd < 0 ? "text-red" : "text-ink"}`}>{usd(data.profitUsd)}</span>
      </div>
      <p className="text-xs leading-relaxed text-bone-3">
        Every line above is a message on the ledger topic. Most cost so far is one-time Hedera fees from deploying contracts and creating test accounts; each loan itself earns more than its memo costs.
      </p>
    </div>
  );
}

export default function BooksPage() {
  return (
    <Page wide title="Public books" intro="Lien's profit and loss, every money movement and every credit decision, rebuilt from its two Hedera topics. Nothing here is typed in by hand.">
      <div className="mosaic">
        <Panel title="Profit and loss" span={4}>
          <ProfitAndLoss />
        </Panel>
        <Panel title="Ledger: loans, repayments, revenue, costs" span={8} aside={<TopicLink topic={LEDGER_TOPIC} />}>
          <LedgerFeed limit={60} />
        </Panel>
        <Panel title="Decision log: every credit decision with its reasons" span={12} aside={<TopicLink topic={DECISIONS_TOPIC} />}>
          <DecisionFeed limit={40} />
        </Panel>
      </div>
    </Page>
  );
}
