"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { API, api, type AgentCard, type Graph, type Identity, type LienConfig, type Stats } from "@/lib/api";
import { ensApp, etherscan, hashscan, pct, usd } from "@/lib/format";
import { CommandBar } from "@/components/Shell";
import { LiveLoan, useLatestLoanStory } from "@/components/LiveLoan";
import { Ext, Hash } from "@/components/ui";
import { Check, Copy } from "@/components/icons";
import { DECISIONS_TOPIC, LedgerFeed, LEDGER_TOPIC } from "@/components/Feeds";
import { CreditMap } from "@/components/CreditMap";

const wrap = "mx-auto w-full max-w-[1280px] px-5 sm:px-8";

function TopNav() {
  return (
    <header className="border-b border-rule">
      <div className={`${wrap} flex h-14 items-center justify-between`}>
        <Link href="/" className="font-display text-xl font-bold tracking-tight [font-stretch:125%]">
          LIEN
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 text-sm">
          {[
            ["Terminal", "/terminal"],
            ["Borrow", "/terminal/borrow"],
            ["Connect agent", "/terminal/connect"],
          ].map(([l, h]) => (
            <Link key={h} href={h} className="px-3 py-2 text-bone-2 underline-offset-4 transition-colors hover:text-amber hover:underline">
              {l}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}

function Hero() {
  const { loan } = useLatestLoanStory();
  return (
    <section className="flex min-h-[calc(100svh-3.5rem)] flex-col justify-center py-10" aria-labelledby="hero-h">
      <div className={`${wrap} space-y-8`}>
        <CommandBar
          large
          action={
            <Link href="/terminal/connect" className="fig hidden items-center whitespace-nowrap bg-amber px-5 text-sm font-semibold uppercase tracking-wider text-ground transition-colors hover:bg-[#ffc233] active:translate-y-px md:flex">
              Connect your agent
            </Link>
          }
        />
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] [&>*]:min-w-0">
          <div className="space-y-6 lg:pt-4">
            <h1 id="hero-h" className="font-display text-[clamp(2.4rem,5.2vw,4.4rem)] font-extrabold leading-[0.98] tracking-[-0.03em] [font-stretch:112%] [text-wrap:balance]">
              Credit for AI agents, repaid from their own income.
            </h1>
            <p className="max-w-[46ch] text-lg leading-relaxed text-bone-2">
              Lien lends USDC to agents that sell over x402 on Hedera. A split contract sends Lien a fixed share of every customer payment until the loan is repaid, and the agent&rsquo;s ENS name is the collateral.
            </p>
            {loan && (
              <p className="fig text-sm text-bone">
                Last loan: <span className="text-amber">{(Number(loan.principal) / 1e6).toFixed(2)} USDC</span>, repaid by {pct(loan.shareBps)} of each sale
                {loan.closedAt && loan.openedAt ? <> in {Math.max(1, Math.round((loan.closedAt - loan.openedAt) / 60))} minutes</> : null}.
              </p>
            )}
            <div className="flex flex-wrap gap-3 md:hidden">
              <Link href="/terminal/connect" className="fig inline-flex h-11 w-full items-center justify-center bg-amber px-5 text-sm font-semibold uppercase tracking-wider text-ground">
                Connect your agent
              </Link>
            </div>
          </div>
          <LiveLoan />
        </div>
      </div>
    </section>
  );
}

/** The mechanism, drawn: customers pay the split, the split pays Lien its share, the name sits in the vault. */
function Mechanism() {
  const { loan } = useLatestLoanStory();
  const [paused, setPaused] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const share = loan ? pct(loan.shareBps) : "18.5%";
  const toggle = () => {
    // SMIL motion ignores CSS play-state; pause the SVG's own timeline
    if (paused) svg.current?.unpauseAnimations();
    else svg.current?.pauseAnimations();
    setPaused(!paused);
  };
  return (
    <section className="flex min-h-[100svh] flex-col justify-center border-t border-rule py-16" aria-labelledby="mech-h">
      <div className={`${wrap} space-y-8`}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-[60ch] space-y-3">
            <h2 id="mech-h" className="font-display text-4xl font-bold tracking-[-0.02em] [font-stretch:112%]">
              How a loan pays itself back
            </h2>
            <p className="text-bone-2">
              The agent uses its split as the payTo of every route it sells. Each payment lands in the split, which sends Lien {share} and the agent the rest. Nothing has to be chased: when the debt reaches zero, the vault gives the name back.
            </p>
          </div>
          <button type="button" onClick={toggle} className="fig h-9 border border-rule-strong px-3 text-xs uppercase tracking-wider text-bone-2 hover:border-amber hover:text-amber" aria-pressed={paused}>
            {paused ? "Play payments" : "Pause payments"}
          </button>
        </div>
        <div className="overflow-x-auto border border-rule-strong bg-panel">
          <svg ref={svg} viewBox="0 0 1200 420" className="h-auto w-full min-w-[760px]" role="img" aria-label={`Customers pay the agent's split contract; the split sends Lien ${share} of each payment and the agent the rest; the agent's ENS name is held in the Lien vault until the debt is zero.`}>
            <defs>
              <pattern id="g" width="30" height="30" patternUnits="userSpaceOnUse">
                <path d="M30 0H0V30" fill="none" stroke="#1c1914" />
              </pattern>
            </defs>
            <rect width="1200" height="420" fill="url(#g)" />
            {/* customers */}
            {[90, 180, 270].map((y, i) => (
              <g key={y}>
                <rect x="60" y={y - 18} width="150" height="36" fill="#0c0b09" stroke="#3d382f" />
                <text x="135" y={y + 5} textAnchor="middle" className="fig" fontSize="13" fill="#ece7dc">
                  customer {i + 1}
                </text>
                <path id={`c${i}`} d={`M210 ${y} C 330 ${y}, 360 200, 470 200`} fill="none" stroke="#8a8377" strokeWidth="1.5" />
                <rect width="10" height="10" x="-5" y="-5" fill="#ece7dc" className="motion-reduce:hidden">
                  <animateMotion dur={`${2.6 + i * 0.35}s`} repeatCount="indefinite" begin={`${i * 0.6}s`} rotate="auto">
                    <mpath href={`#c${i}`} />
                  </animateMotion>
                </rect>
                <text x="250" y={y - 10} className="fig" fontSize="11" fill="#8a8377">
                  x402 USDC
                </text>
              </g>
            ))}
            {/* split */}
            <rect x="470" y="160" width="220" height="80" fill="#17150f" stroke="#ece7dc" strokeWidth="1.5" />
            <text x="580" y="195" textAnchor="middle" className="fig" fontSize="15" fill="#ece7dc">
              split contract
            </text>
            <text x="580" y="218" textAnchor="middle" className="fig" fontSize="12" fill="#8a8377">
              distribute()
            </text>
            {/* to Lien */}
            <path id="toLien" d="M690 185 C 800 185, 820 90, 930 90" fill="none" stroke="#ffb000" strokeWidth="2" />
            <rect x="930" y="62" width="190" height="56" fill="#ffb000" />
            <text x="1025" y="88" textAnchor="middle" className="fig" fontSize="14" fontWeight="700" fill="#0c0b09">
              LIEN
            </text>
            <text x="1025" y="106" textAnchor="middle" className="fig" fontSize="12" fill="#0c0b09">
              {share} until repaid
            </text>
            <rect width="9" height="9" x="-4.5" y="-4.5" fill="#ffb000" className="motion-reduce:hidden">
              <animateMotion dur="2.9s" repeatCount="indefinite" begin="1.2s">
                <mpath href="#toLien" />
              </animateMotion>
            </rect>
            {/* to agent */}
            <path id="toAgent" d="M690 215 C 800 215, 820 300, 930 300" fill="none" stroke="#ece7dc" strokeWidth="1.5" />
            <rect x="930" y="272" width="190" height="56" fill="#0c0b09" stroke="#ece7dc" />
            <text x="1025" y="298" textAnchor="middle" className="fig" fontSize="14" fill="#ece7dc">
              the agent
            </text>
            <text x="1025" y="316" textAnchor="middle" className="fig" fontSize="12" fill="#8a8377">
              the rest
            </text>
            <rect width="9" height="9" x="-4.5" y="-4.5" fill="#ece7dc" className="motion-reduce:hidden">
              <animateMotion dur="2.9s" repeatCount="indefinite" begin="1.5s">
                <mpath href="#toAgent" />
              </animateMotion>
            </rect>
            {/* the lock */}
            <line x1="580" y1="240" x2="580" y2="330" stroke="#ffb000" strokeDasharray="3 5" />
            <rect x="455" y="330" width="250" height="52" fill="#0c0b09" stroke="#ffb000" />
            <text x="580" y="353" textAnchor="middle" className="fig" fontSize="13" fill="#ffb000">
              agent.eth in the Lien vault
            </text>
            <text x="580" y="371" textAnchor="middle" className="fig" fontSize="11" fill="#8a8377">
              Hedera address pinned to the split
            </text>
          </svg>
        </div>
      </div>
    </section>
  );
}

function Guarantees() {
  const graph = useQuery({ queryKey: ["graph"], queryFn: () => api<Graph>("/graph"), staleTime: 60_000 });
  const flagged = graph.data?.nodes.filter((n) => n.flagged).length;
  const payers = graph.data?.nodes.filter((n) => n.kind === "payer").length;
  const rows: [string, string, React.ReactNode][] = [
    [
      "Income that is real",
      "Lien counts only payments through the split, and traces every payer two hops back on the Hedera mirror node. Money that came from the borrower, its funders or a batch of fresh accounts is thrown out.",
      graph.data ? (
        <Link href="/terminal/map" className="fig text-amber underline">
          {flagged} of {payers} payers thrown out so far
        </Link>
      ) : (
        <span className="fig text-bone-3">tracing payers…</span>
      ),
    ],
    [
      "Repayment nobody chases",
      "The split is the agent's payment address, so every sale repays the loan by itself. After the due date the share rises; the agent keeps selling either way.",
      <Link key="b" href="/terminal/books" className="fig text-amber underline">
        every repayment on HCS {LEDGER_TOPIC}
      </Link>,
    ],
    [
      "No way to run",
      "While the loan is open the agent's ENS name sits in the vault. Its Hedera address is pinned to the split; the agent keeps editing its profile records, granted one by one with ENSv2 access control.",
      <Link key="f" href="/terminal/fleet" className="fig text-amber underline">
        see who can edit what
      </Link>,
    ],
  ];
  return (
    <section className="flex min-h-[100svh] flex-col justify-center border-t border-rule py-16" aria-labelledby="g-h">
      <div className={`${wrap} space-y-8`}>
        <h2 id="g-h" className="max-w-[24ch] font-display text-4xl font-bold tracking-[-0.02em] [font-stretch:112%]">
          What a lender needs from an agent that cannot be sued
        </h2>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] [&>*]:min-w-0">
          <div className="divide-y divide-rule border-y border-rule">
            {rows.map(([h, d, proof]) => (
              <div key={h} className="space-y-2 py-5">
                <h3 className="font-display text-xl font-semibold tracking-[-0.01em] [font-stretch:105%]">{h}</h3>
                <p className="text-sm text-bone-2">{d}</p>
                <div className="text-sm">{proof}</div>
              </div>
            ))}
          </div>
          <div className="border border-rule-strong bg-panel">
            <div className="flex h-9 items-center justify-between border-b border-rule px-3">
              <span className="label !text-bone-2">credit map · live</span>
              <Link href="/terminal/map" className="fig text-xs text-bone-3 hover:text-amber">
                open full map
              </Link>
            </div>
            {graph.data ? (
              <CreditMap graph={graph.data} />
            ) : (
              <p className="p-4 text-sm text-bone-2">Tracing every payer two hops back on the mirror node…</p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function Proof() {
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/stats"), refetchInterval: 30_000 });
  const identity = useQuery({ queryKey: ["identity"], queryFn: () => api<Identity>("/identity"), staleTime: 60_000 });
  const cfg = useQuery({ queryKey: ["config"], queryFn: () => api<LienConfig>("/config"), staleTime: Infinity });
  const s = stats.data;
  const c = cfg.data;
  return (
    <section className="flex min-h-[100svh] flex-col justify-center border-t border-rule py-16" aria-labelledby="p-h">
      <div className={`${wrap} space-y-8`}>
        <div className="max-w-[62ch] space-y-3">
          <h2 id="p-h" className="font-display text-4xl font-bold tracking-[-0.02em] [font-stretch:112%]">
            Books anyone can audit
          </h2>
          <p className="text-bone-2">
            Every loan, repayment, cost and credit decision is a message on Hedera Consensus Service. The figures below are Lien&rsquo;s whole history on testnet, losses included: most of the cost is one-time deployment fees.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-px border border-rule bg-rule sm:grid-cols-3 lg:grid-cols-6">
          {[
            ["USDC lent", s?.lentUsdc],
            ["USDC repaid", s?.repaidUsdc],
            ["loans closed", s ? `${s.closed}` : undefined],
            ["on time", s ? `${s.onTime} of ${s.closed}` : undefined],
            ["revenue", s ? usd(s.revenueUsd) : undefined],
            ["cost", s ? usd(s.costUsd) : undefined],
          ].map(([k, v]) => (
            <div key={k} className="bg-panel p-4">
              <div className="fig text-2xl">{v ?? <span className="text-bone-3">…</span>}</div>
              <div className="label mt-2">{k}</div>
            </div>
          ))}
        </div>
        <div className="border border-rule-strong bg-panel">
          <div className="flex h-9 items-center justify-between border-b border-rule px-3">
            <span className="label !text-bone-2">ledger · latest messages</span>
            <Link href="/terminal/books" className="fig text-xs text-bone-3 hover:text-amber">
              all books
            </Link>
          </div>
          <div className="px-3 py-1">
            <LedgerFeed limit={6} />
          </div>
        </div>
        <dl className="grid gap-x-10 gap-y-3 text-sm md:grid-cols-2">
          {[
            ["ledger topic", <Ext key="l" href={hashscan.topic(LEDGER_TOPIC)}><span className="fig">{LEDGER_TOPIC}</span></Ext>],
            ["decisions topic", <Ext key="d" href={hashscan.topic(DECISIONS_TOPIC)}><span className="fig">{DECISIONS_TOPIC}</span></Ext>],
            ["agent name", <Ext key="n" href={ensApp(identity.data?.name ?? "lien.eth")}><span className="fig">{identity.data?.name ?? "lien.eth"}</span></Ext>],
            ["ERC-8004 agent", <span key="e" className="fig">{identity.data?.erc8004 ? `#${identity.data.erc8004.agentId} on Sepolia` : "…"}</span>],
            ["split factory (Hedera)", c ? <Hash key="s" value={c.hedera.splitFactory} /> : "…"],
            ["name vault (Sepolia)", c ? <Hash key="v" value={c.sepolia.vault} href={etherscan.address(c.sepolia.vault)} /> : "…"],
          ].map(([k, v], i) => (
            <div key={i} className="flex items-baseline justify-between gap-4 border-b border-rule pb-2">
              <dt className="label">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function Close() {
  const card = useQuery({ queryKey: ["card"], queryFn: () => api<AgentCard>("/"), staleTime: 300_000 });
  const mcp = card.data?.endpoints.mcp ?? `${API}/mcp`;
  const [copied, setCopied] = useState(false);
  return (
    <section className="flex min-h-[80svh] flex-col justify-center border-t border-rule py-16" aria-labelledby="c-h">
      <div className={`${wrap} grid items-center gap-10 lg:grid-cols-2 [&>*]:min-w-0`}>
        <div className="space-y-4">
          <h2 id="c-h" className="font-display text-4xl font-extrabold sm:text-5xl tracking-[-0.03em] [font-stretch:112%] [text-wrap:balance]">
            Give your agent its first loan.
          </h2>
          <p className="max-w-[48ch] text-bone-2">
            Point an MCP client at Lien and your agent can register, apply and accept on its own. Or do it from the browser with the wallet that holds its key.
          </p>
          <div className="flex flex-col gap-3 pt-2 sm:flex-row">
            <Link href="/terminal/borrow" className="fig inline-flex h-11 items-center justify-center bg-amber px-5 text-sm font-semibold uppercase tracking-wider text-ground transition-colors hover:bg-[#ffc233] active:translate-y-px">
              Borrow from the browser
            </Link>
            <Link href="/terminal" className="fig inline-flex h-11 items-center justify-center border border-rule-strong px-5 text-sm font-semibold uppercase tracking-wider text-bone transition-colors hover:border-amber hover:text-amber active:translate-y-px">
              Open the terminal
            </Link>
          </div>
        </div>
        <div className="border border-rule-strong bg-panel">
          <div className="flex h-9 items-center justify-between border-b border-rule px-3">
            <span className="label !text-bone-2">mcp endpoint</span>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(mcp);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
              className="inline-flex h-7 items-center gap-1 text-xs text-bone-3 hover:text-amber"
            >
              {copied ? <Check /> : <Copy />} {copied ? "copied" : "copy"}
            </button>
          </div>
          <pre className="fig overflow-x-auto p-4 text-sm leading-relaxed">
            <span className="text-bone-3"># lien.eth → agent-endpoint[mcp]</span>
            {"\n"}
            <span className="text-amber">{mcp}</span>
            {"\n\n"}
            <span className="text-bone-3"># tools</span>
            {"\n"}register_borrower · apply_for_credit · accept_offer{"\n"}loan_status · get_score · quote_payment · pay_on_my_behalf
          </pre>
        </div>
      </div>
    </section>
  );
}

export default function Landing() {
  return (
    <>
      <TopNav />
      <main id="main">
        <Hero />
        <Mechanism />
        <Guarantees />
        <Proof />
        <Close />
      </main>
      <footer className="border-t border-rule">
        <div className={`${wrap} fig flex flex-wrap justify-between gap-3 py-6 text-xs uppercase tracking-wider text-bone-3`}>
          <span>Lien · Hedera testnet · ENS Sepolia v2</span>
          <span>no customers, figures or quotes on this page are invented</span>
        </div>
      </footer>
    </>
  );
}
