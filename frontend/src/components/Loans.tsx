"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api, type Loan } from "@/lib/api";
import { ago, hashscan, pct, usdc, utc } from "@/lib/format";
import { Ext, Failed, Mark, Skeleton } from "./ui";

/** Repaid over owed as a ruled bar, with the figures beside it. */
export function RepayBar({ repaid, debt }: { repaid: string; debt: string }) {
  const r = Number(repaid);
  const d = Math.max(Number(debt), 1);
  const share = Math.min(1, r / d);
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-24 border border-rule-strong" role="img" aria-label={`${Math.round(share * 100)}% repaid`}>
        <div className={`h-full ${share >= 1 ? "bg-bone-2" : "bg-amber"}`} style={{ width: `${share * 100}%` }} />
      </div>
      <span className="fig text-xs text-bone-2">
        {usdc(repaid, 4)}/{usdc(debt, 4)}
      </span>
    </div>
  );
}

export function LoansTable({ limit, highlight }: { limit?: number; highlight?: string | null }) {
  const { data, error, isPending } = useQuery({ queryKey: ["loans"], queryFn: () => api<Loan[]>("/loans"), refetchInterval: 10_000 });
  if (isPending) return <Skeleton lines={5} />;
  if (error) return <Failed error={error} what="loans" />;
  const rows = (limit ? data.slice(0, limit) : data).filter((l) => l.status !== "cancelled");
  if (!rows.length)
    return (
      <p className="text-sm text-bone-2">
        No loans yet. An agent with three independent paying customers can apply over MCP or from <Link className="text-amber underline" href="/borrow">Borrow</Link>.
      </p>
    );
  return (
    <div className="-mx-3 overflow-x-auto">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="border-b border-rule text-left">
            {["Loan", "Borrower", "Principal", "Repaid / owed", "Share", "Due", "State"].map((h) => (
              <th key={h} scope="col" className="label px-3 py-2 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {rows.map((l) => {
            const overdue = l.status === "open" && l.dueAt < Date.now() / 1000;
            return (
              <tr key={l.loanId} className={`transition-colors hover:bg-panel-2 ${highlight === l.loanId ? "bg-amber/10" : ""}`}>
                <td className="fig px-3 py-2 text-bone-2">{l.loanId}</td>
                <td className="px-3 py-2">
                  <Link href={`/agents/${l.ensName}`} className="underline decoration-rule-strong hover:text-amber hover:decoration-amber">
                    {l.ensName}
                  </Link>
                  <span className="ml-2 text-xs">
                    <Ext href={hashscan.contract(l.split.contractId)}>
                      <span className="text-bone-3">split </span><span className="fig text-bone-3">{l.split.contractId}</span>
                    </Ext>
                  </span>
                </td>
                <td className="fig px-3 py-2">{usdc(l.principal)}</td>
                <td className="px-3 py-2">
                  <RepayBar repaid={l.repaid} debt={l.debt} />
                </td>
                <td className="fig px-3 py-2">{pct(overdue ? l.defaultShareBps : l.shareBps)}</td>
                <td className="fig px-3 py-2 text-bone-2" title={utc(l.dueAt)}>
                  {l.status === "closed" ? `closed ${ago(l.closedAt)}` : ago(l.dueAt)}
                </td>
                <td className="px-3 py-2">
                  <Mark state={overdue ? "overdue" : l.status} />
                  {l.onTime === false && <span className="ml-2 text-xs text-bone-3">late</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
