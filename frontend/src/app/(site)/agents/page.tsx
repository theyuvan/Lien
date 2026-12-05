"use client";

import Link from "next/link";
import { Page } from "@/components/Shell";
import { useQuery } from "@tanstack/react-query";
import { api, topicLatest, type Identity, type LienConfig } from "@/lib/api";
import { ago, ensApp, etherscan } from "@/lib/format";
import { LEDGER_TOPIC, ledgerLine } from "@/components/Feeds";
import { Ext, Failed, Hash, Mark, Panel, Rows, Skeleton, Tier } from "@/components/ui";

/** What each record key is, in one line, keyed by its standard. */
function explain(key: string): [string, string] {
  if (key === "agent-context") return ["ENSIP-26", "what Lien does and how to use it"];
  if (key.startsWith("agent-endpoint")) return ["ENSIP-26", "where agents reach Lien"];
  if (key.startsWith("agent-registration")) return ["ENSIP-25", "links lien.eth to its ERC-8004 entry"];
  if (key === "payment-preference") return ["ENSIP-31", "pay Lien in USDC on Hedera (ERC-7930)"];
  if (key.startsWith("addr(")) return ["ENSIP-11", "Lien's Hedera address (coin type 0x80000128)"];
  if (key.startsWith("lien.fleet")) return ["fleet", "where the borrower subtree lives"];
  return ["", ""];
}

function LienName() {
  const { data, error, isPending } = useQuery({ queryKey: ["identity"], queryFn: () => api<Identity>("/identity"), refetchInterval: 60_000 });
  if (isPending) return <Skeleton lines={8} />;
  if (error) return <Failed error={error} what="lien.eth" />;
  return (
    <div className="-mx-3 overflow-x-auto">
      <table className="w-full min-w-[640px] table-fixed text-sm">
        <colgroup>
          <col className="w-[34%]" />
          <col className="w-[11%]" />
          <col />
        </colgroup>
        <thead>
          <tr className="border-b border-rule text-left">
            {["Record", "Standard", "Value"].map((h) => (
              <th key={h} scope="col" className="label px-3 py-2 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {Object.entries(data.records).map(([k, v]) => {
            const [std, what] = explain(k);
            return (
              <tr key={k}>
                <td className="fig px-3 py-2 align-top text-bone-2">
                  <span className="break-words">{k.length > 40 ? `${k.slice(0, 26)}…${k.slice(-12)}` : k}</span>
                  <span className="mt-0.5 block font-sans text-xs text-bone-3">{what}</span>
                </td>
                <td className="px-3 py-2 align-top text-xs text-ink-2">{std}</td>
                <td className="fig px-3 py-2 align-top text-xs">
                  {v === null ? <span className="text-red">not set</span> : <span className="line-clamp-3 break-all text-bone">{v}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Erc8004() {
  const { data } = useQuery({ queryKey: ["identity"], queryFn: () => api<Identity>("/identity"), refetchInterval: 60_000 });
  const { data: cfg } = useQuery({ queryKey: ["config"], queryFn: () => api<LienConfig>("/config"), staleTime: Infinity });
  if (!data) return <Skeleton />;
  return (
    <Rows
      rows={[
        ["name", <Ext key="n" href={ensApp(data.name)}>{data.name}</Ext>],
        ["owner", <Hash key="o" value={data.owner} href={data.owner ? etherscan.address(data.owner) : undefined} />],
        ["resolver", <Hash key="r" value={data.resolver} href={data.resolver ? etherscan.address(data.resolver) : undefined} />],
        ["ERC-8004 agent", data.erc8004 ? <span key="a" className="fig">#{data.erc8004.agentId}</span> : <span className="text-red">not registered</span>],
        ["registry", cfg ? <Hash key="g" value={cfg.sepolia.erc8004Registry} href={etherscan.address(cfg.sepolia.erc8004Registry)} /> : "—"],
        ["agent URI", <span key="u" className="fig break-all text-xs text-bone-2">{data.erc8004?.uri ?? "—"}</span>],
      ]}
    />
  );
}

function FleetTable() {
  const { data, error, isPending } = useQuery({ queryKey: ["identity"], queryFn: () => api<Identity>("/identity"), refetchInterval: 60_000 });
  if (isPending) return <Skeleton lines={5} />;
  if (error) return <Failed error={error} what="the fleet" />;
  return (
    <div className="-mx-3 overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr className="border-b border-rule text-left">
            {["Credit name", "Borrower", "Tier", "State", "On time / late", "Pays to (Hedera)"].map((h) => (
              <th key={h} scope="col" className="label px-3 py-2 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {data.fleet.names.map((f) => (
            <tr key={f.name} className={f.resolves ? "" : "opacity-60"}>
              <td className="px-3 py-2">
                <Ext href={ensApp(f.name)}>
                  <span className="fig">{f.name}</span>
                </Ext>
              </td>
              <td className="px-3 py-2">
                <Link href={`/agents/${f.borrower}`} className="underline decoration-rule-strong hover:text-amber">
                  {f.borrower}
                </Link>
              </td>
              <td className="px-3 py-2">
                <Tier tier={f.tier} />
              </td>
              <td className="px-3 py-2">{f.resolves ? <Mark state={f.status ?? "active"} /> : <Mark state="pruned" />}</td>
              <td className="fig px-3 py-2 text-bone-2">
                {f.onTime ?? "0"} / {f.late ?? "0"}
              </td>
              <td className="px-3 py-2">
                <Hash value={f.payTo} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FleetEvents() {
  const { data, isPending } = useQuery({ queryKey: ["topic", LEDGER_TOPIC, 100], queryFn: () => topicLatest(LEDGER_TOPIC, 100), refetchInterval: 15_000 });
  if (isPending) return <Skeleton />;
  const events = (data ?? []).filter((m) => typeof m.json?.kind === "string" && m.json.kind.startsWith("fleet.")).slice(0, 12);
  if (!events.length) return <p className="text-sm text-bone-3">No fleet events yet.</p>;
  return (
    <ol className="divide-y divide-rule">
      {events.map((m) => {
        const l = ledgerLine(m);
        return (
          <li key={m.seq} className="grid grid-cols-[6rem_1fr_auto] items-baseline gap-3 py-1.5 text-sm">
            <span className={`text-[13px] ${l.tone === "fail" ? "font-semibold text-stop" : "text-ink-2"}`}>{l.verb}</span>
            <span className="min-w-0">{l.body}</span>
            <span className="flex items-center gap-3 text-xs">
              {l.proof}
              <span className="fig text-bone-3">{ago(m.ts)}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Permissions() {
  const { data } = useQuery({ queryKey: ["identity"], queryFn: () => api<Identity>("/identity"), refetchInterval: 60_000 });
  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="mb-1 font-medium">Lien&rsquo;s fleet key can write only these records</h3>
        <p className="mb-2 text-bone-2">
          A separate hot key runs the subtree. ENSv2 Enhanced Access Control grants it one role per record on the fleet resolver, plus register and unregister on the subregistry. It cannot touch lien.eth itself.
        </p>
        <div className="flex flex-wrap gap-1">
          {(data?.fleet.agentKeys ?? []).map((k) => (
            <span key={k} className="fig border border-rule-strong px-1.5 py-0.5 text-xs text-bone-2">
              {k}
            </span>
          ))}
        </div>
        {data?.fleet.agent && (
          <p className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-bone-3">
            <span>key <Hash value={data.fleet.agent} href={etherscan.address(data.fleet.agent)} /></span>
            <span>resolver <Hash value={data.fleet.resolver} href={data.fleet.resolver ? etherscan.address(data.fleet.resolver) : undefined} /></span>
          </p>
        )}
      </div>
      <div>
        <h3 className="mb-1 font-medium">While a name is locked, its borrower keeps these records</h3>
        <p className="mb-2 text-bone-2">
          The vault deploys a resolver for each loan and delegates the agent&rsquo;s profile back to it record by record. The Hedera address, payment preference and the vault&rsquo;s lien.* records stay with the vault until the loan is repaid.
        </p>
        <div className="flex flex-wrap gap-1">
          {["agent-context", "agent-endpoint[mcp]", "agent-endpoint[a2a]", "agent-endpoint[web]", "description", "url", "avatar", "addr(60)", "contenthash"].map((k) => (
            <span key={k} className="fig border border-rule-strong px-1.5 py-0.5 text-xs text-bone-2">
              {k}
            </span>
          ))}
          {["addr(0x80000128)", "payment-preference", "lien.status", "lien.loan"].map((k) => (
            <span key={k} className="fig border border-red/50 px-1.5 py-0.5 text-xs text-red line-through decoration-red/60">
              {k}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function FleetPage() {
  return (
    <Page
      wide
      title="Agents"
      intro="Every agent that has registered with Lien gets a credit name under lien.eth, with its tier and loan status in ENS records anyone can read. On this testnet deployment the borrowers are Lien's demo fleet: real agents run by the Lien team, each selling a paid service over x402."
    >
      <div className="mosaic">
        <Panel title="Agents and their credit names" span={12} aside={<span>added on registration, removed on default, restored on repayment</span>}>
          <FleetTable />
        </Panel>
        <Panel title="lien.eth: Lien's own records, read through the ENS Universal Resolver" span={8}>
          <LienName />
        </Panel>
        <Panel title="Lien's on-chain identity" span={4}>
          <Erc8004 />
        </Panel>
        <Panel title="Who can edit what while a name is locked" span={8}>
          <Permissions />
        </Panel>
        <Panel title="Recent name changes" span={4}>
          <FleetEvents />
        </Panel>
      </div>
    </Page>
  );
}
