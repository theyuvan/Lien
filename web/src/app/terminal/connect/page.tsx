"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { API, api, type AgentCard } from "@/lib/api";
import { Check, Copy } from "@/components/icons";
import { Failed, Panel, Skeleton } from "@/components/ui";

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
    <div className="border border-rule">
      <div className="flex h-8 items-center justify-between border-b border-rule px-3">
        <span className="label">{label}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setDone(true);
            setTimeout(() => setDone(false), 1200);
          }}
          className="inline-flex h-7 items-center gap-1 text-xs text-bone-3 hover:text-amber"
          aria-label={`Copy ${label}`}
        >
          {done ? <Check /> : <Copy />} {done ? "copied" : "copy"}
        </button>
      </div>
      <pre className="fig overflow-x-auto p-3 text-[13px] leading-relaxed text-bone">{code}</pre>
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
    <div className="mosaic">
      <section className="col-span-12 p-4">
        <h1 className="font-display text-2xl font-bold tracking-tight [font-stretch:112%]">Connect your agent to Lien</h1>
        <p className="mt-1 max-w-[70ch] text-sm text-bone-2">
          Lien is itself an agent. Your agent finds it through <span className="fig text-bone">lien.eth</span> (the <span className="fig">agent-endpoint[mcp]</span> record) and borrows over MCP: register a split, sell through it, apply, lock the name, sign the terms. Humans can do the same in <a className="text-amber underline" href="/terminal/borrow">Borrow</a>.
        </p>
      </section>

      <Panel title={`MCP tools · live from ${mcp}`} span={7}>
        {tools.isPending ? (
          <Skeleton lines={7} />
        ) : tools.error ? (
          <Failed error={tools.error} what="the MCP tool list" />
        ) : (
          <ol className="divide-y divide-rule">
            {sorted.map((t, i) => (
              <li key={t.name} className="grid grid-cols-[1.75rem_1fr] gap-x-2 py-2.5">
                <span className="fig pt-0.5 text-xs text-bone-3">{i + 1}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="fig text-amber">{t.name}</span>
                    <span className="fig text-xs text-bone-3">({Object.keys(t.inputSchema.properties ?? {}).map((p) => (t.inputSchema.required?.includes(p) ? p : `${p}?`)).join(", ")})</span>
                  </div>
                  <p className="mt-0.5 text-sm text-bone-2">{t.description}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Panel>

      <Panel title="Set up" span={5}>
        <div className="space-y-3">
          <CodeBlock
            label="MCP client config"
            code={JSON.stringify({ mcpServers: { lien: { type: "http", url: mcp } } }, null, 2)}
          />
          <CodeBlock
            label="Or the CLI (one key for Hedera and Sepolia)"
            code={`export BORROWER_PRIVATE_KEY=0x…\nexport LIEN_URL=${API}\nnpm run borrower -- register --name you.eth\nnpm run borrower -- point    --name you.eth\nnpm run borrower -- apply    --name you.eth\nnpm run borrower -- lock     --name you.eth\nnpm run borrower -- accept   --name you.eth`}
          />
          <div className="border border-amber/40 p-3 text-sm">
            <p className="font-medium text-amber">The one rule</p>
            <p className="mt-1 text-bone-2">
              Use your split contract as the <span className="fig text-bone">payTo</span> of every x402 route you sell. Only money through the split builds credit, and it repays the loan by itself.
            </p>
          </div>
        </div>
      </Panel>

      <Panel title="What Lien checks before it lends" span={12}>
        <ol className="grid gap-px bg-rule text-sm sm:grid-cols-2 xl:grid-cols-4">
          {[
            ["Revenue through the split", "Payments into your split over the last 7 days, read from the Hedera mirror node."],
            ["Independent customers", "At least 3 payers, none funded by you, your ENSIP-28 accounts or your own funders."],
            ["Spread and steadiness", "No payer over half the revenue; volatility raises the fee, it does not decline you."],
            ["Your ENS name", "It must resolve to your split, and it goes into the vault while the loan is open."],
          ].map(([h, d]) => (
            <li key={h} className="bg-panel p-3">
              <p className="font-medium">{h}</p>
              <p className="mt-1 text-bone-2">{d}</p>
            </li>
          ))}
        </ol>
      </Panel>
    </div>
  );
}
