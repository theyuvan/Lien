"use client";

import { Page } from "@/components/Shell";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api, type Graph } from "@/lib/api";
import { ago, hashscan } from "@/lib/format";
import { CreditMap } from "@/components/CreditMap";
import { Ext, Failed, Panel, Skeleton } from "@/components/ui";

export default function MapPage() {
  const { data, error, isPending } = useQuery({ queryKey: ["graph"], queryFn: () => api<Graph>("/graph"), refetchInterval: 60_000 });
  const flagged = data?.nodes.filter((n) => n.flagged) ?? [];
  const payers = data?.nodes.filter((n) => n.kind === "payer") ?? [];
  return (
    <Page wide title="Credit map" intro="Who paid whom, traced two hops back on the Hedera mirror node. Lien lends only against revenue from customers the borrower did not fund.">
      <div className="mosaic">
        <Panel title="Credit map: who paid whom, traced on the mirror node" span={9} pad={false} aside={data && <span className="fig">updated {ago(data.updatedAt)}</span>}>
          {isPending ? (
            <div className="p-3">
              <p className="mb-3 text-sm text-bone-2">Walking every payer's funding two hops back on the mirror node. The first build takes about twenty seconds.</p>
              <Skeleton lines={8} />
            </div>
          ) : error ? (
            <div className="p-3">
              <Failed error={error} what="the credit map" />
            </div>
          ) : (
            <CreditMap graph={data} />
          )}
        </Panel>
        <Panel title={`Thrown out (${flagged.length} of ${payers.length} payers)`} span={3}>
          <p className="mb-3 text-sm text-bone-2">
            Lien counts only revenue from independent customers. A payer is thrown out when its money came from the borrower, from an account that also funded the borrower, or from a batch of accounts created together just before paying.
          </p>
          {flagged.length ? (
            <ul className="divide-y divide-rule">
              {flagged.map((n) => (
                <li key={n.id} className="py-2 text-sm">
                  <Ext href={hashscan.account(n.id)}>
                    <span className="fig text-red">{n.id}</span>
                  </Ext>
                  <p className="mt-0.5 text-xs text-bone-3">{n.reason}</p>
                </li>
              ))}
            </ul>
          ) : (
            !isPending && <p className="text-sm text-bone-3">No self-funded payers right now.</p>
          )}
          <p className="mt-3 text-xs text-bone-3">
            Borrowers can list other accounts they run under ENSIP-28; Lien checks those too. <Link className="underline hover:text-amber" href="/agents">ENS fleet</Link>
          </p>
        </Panel>
      </div>
    </Page>
  );
}
