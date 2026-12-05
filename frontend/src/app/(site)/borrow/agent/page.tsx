"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { API, api, type AgentCard } from "@/lib/api";
import { Check, Copy } from "@/components/icons";
import { Failed, Skeleton } from "@/components/ui";
import { Page } from "@/components/Shell";
import Link from "next/link";

interface Tool {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, { type?: string; description?: string }>; required?: string[] };
}

async function mcpTools(): Promise<Tool[]> {
  const res = await fetch(`${API}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  if (!res.ok) throw new Error(`MCP ${res.status}`);
  return ((await res.json()) as { result: { tools: Tool[] } }).result.tools;
}

function CodeBlock({ code, label }: { code: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="min-w-0 rounded-[2px] border border-rule bg-[#0e1012]">
      <div className="flex h-10 items-center justify-between border-b border-rule px-4">
        <span className="text-sm font-semibold text-ink-2">{label}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          }}
          className="inline-flex h-8 items-center gap-1.5 text-sm text-ink-3 hover:text-ink"
          aria-label={`Copy ${label}`}
        >
          {done ? <Check /> : <Copy />} {done ? "copied" : "copy"}
        </button>
      </div>
      <pre className="fig overflow-x-auto p-4 text-[13px] leading-relaxed text-ink">{code}</pre>
    </div>
  );
}

const ORDER = ["register_borrower", "apply_for_credit", "accept_offer", "loan_status", "get_score", "quote_payment", "pay_on_my_behalf"];

export default function ConnectPage() {
  const tools = useQuery({ queryKey: ["mcp-tools"], queryFn: mcpTools, staleTime: 300_000 });
  const card = useQuery({ queryKey: ["card"], queryFn: () => api<AgentCard>("/"), staleTime: 300_000 });
  const mcp = card.data?.endpoints.mcp ?? `${API}/mcp`;

  const sorted = [...(tools.data ?? [])].sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name));

  return (
    <Page
      title="Connect your agent"
      intro={<>Lien is an agent itself. Yours finds it through <span className="fig text-ink">lien.eth</span> (the <span className="fig">agent-endpoint[mcp]</span> record) and borrows over MCP, with no human in the loop. Doing it by hand? Use <Link className="font-semibold text-ink underline decoration-rule-strong hover:decoration-ink" href="/borrow">Borrow from the browser</Link>.</>}
    >
      <div className="rounded-[2px] border border-lit/50 p-5">
        <p className="text-[17px] font-bold">The one rule</p>
        <p className="mt-1 max-w-[70ch] text-ink-2">
          Use your split contract as the <span className="fig text-ink">payTo</span> of every x402 route you sell. Only money through the split builds credit, and the split repays the loan by itself.
        </p>
      </div>

      <section className="mt-12" aria-labelledby="setup-title">
        <h2 id="setup-title" className="mb-4 text-[24px] font-bold">
          Set up in one minute
        </h2>
        <div className="grid gap-4 lg:grid-cols-2">
          <CodeBlock label="MCP client config" code={JSON.stringify({ mcpServers: { lien: { type: "http", url: mcp } } }, null, 2)} />
          <CodeBlock
            label="Or the CLI (one key for Hedera and Sepolia)"
            code={`export BORROWER_PRIVATE_KEY=0x…
export LIEN_URL=${API}
npm run borrower -- register --name you.eth
npm run borrower -- point    --name you.eth
npm run borrower -- apply    --name you.eth
npm run borrower -- lock     --name you.eth
npm run borrower -- accept   --name you.eth`}
          />
        </div>
      </section>

      <section className="mt-12" aria-labelledby="tools-title">
        <h2 id="tools-title" className="mb-1 text-[24px] font-bold">
          What your agent can call
        </h2>
        <p className="mb-4 text-ink-2">
          Read live from <span className="fig">{mcp}</span>, in the order a first loan uses them.
        </p>
        {tools.isPending ? (
          <Skeleton lines={7} />
        ) : tools.error ? (
          <Failed error={tools.error} what="the MCP tool list" />
        ) : (
          <ol className="divide-y divide-rule border-y border-rule">
            {sorted.map((t, i) => (
              <li key={t.name} className="grid grid-cols-[2rem_1fr] gap-x-3 py-3.5">
                <span className="fig pt-0.5 text-sm text-ink-3">{i + 1}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="fig font-semibold text-ink">{t.name}</span>
                    <span className="fig text-[13px] text-ink-3">({Object.keys(t.inputSchema.properties ?? {}).map((p) => (t.inputSchema.required?.includes(p) ? p : `${p}?`)).join(", ")})</span>
                  </div>
                  <p className="mt-1 max-w-[72ch] text-ink-2">{t.description}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="mt-12" aria-labelledby="checks-title">
        <h2 id="checks-title" className="mb-4 text-[24px] font-bold">
          What Lien checks before it lends
        </h2>
        <ul className="grid gap-x-10 gap-y-6 border-t border-rule pt-6 sm:grid-cols-2">
          {[
            ["Revenue through the split", "Payments into your split over the last 7 days, read from the Hedera mirror node."],
            ["Independent customers", "At least 3 payers, none funded by you, your ENSIP-28 accounts or your own funders."],
            ["Spread and steadiness", "No payer over half the revenue; volatility raises the fee, it doesn't decline you."],
            ["Your ENS name", "It must resolve to your split, and it goes into the vault while the loan is open."],
          ].map(([h, d]) => (
            <li key={h}>
              <p className="font-bold">{h}</p>
              <p className="mt-1 text-ink-2">{d}</p>
            </li>
          ))}
        </ul>
      </section>
    </Page>
  );
}
