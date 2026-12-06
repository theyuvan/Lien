"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Stats } from "@/lib/api";
import { Ext } from "@/components/ui";

const APP = "https://lien-lemon.vercel.app";
const REPO = "https://github.com/theyuvan/Ethglobal";
const hs = (ts: string) => `https://hashscan.io/testnet/transaction/${ts}`;
const es = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const pad = (n: number) => String(n).padStart(2, "0");

/* ------------------------------------------------------------------------------------------------
 * Building blocks
 * ----------------------------------------------------------------------------------------------*/

function Head({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <h2 className="text-[48px] font-black leading-[0.95] tracking-[-0.03em] text-ink sm:text-[72px] lg:text-[84px]">{title}</h2>
      {sub && <p className="mt-4 max-w-[58ch] text-[17px] font-extrabold uppercase leading-snug tracking-[0.01em] text-ink sm:text-[21px]">{sub}</p>}
    </div>
  );
}

/** A cited source: who said it, when, the exact words, and the link. Not a screenshot. */
function Source({ who, when, kind, quote, href, stop }: { who: string; when: string; kind: string; quote: string; href: string; stop?: boolean }) {
  return (
    <figure className={`flex flex-col justify-between gap-3 border bg-panel p-4 ${stop ? "border-stop/50" : "border-rule"}`}>
      <blockquote className="text-[18px] font-semibold leading-snug text-ink sm:text-[19px]">“{quote}”</blockquote>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-2.5 text-[13px] text-ink-3">
        <span className="flex flex-wrap gap-x-3">
          <span className="text-ink-2">{who}</span>
          <span>{kind}</span>
          <span>{when}</span>
        </span>
        <Ext href={href} className="text-[13px]">
          Source
        </Ext>
      </figcaption>
    </figure>
  );
}

function Stat({ value, label }: { value: ReactNode; label: ReactNode }) {
  return (
    <div className="border-t border-rule pt-3">
      <div className="fig text-[30px] font-semibold leading-none text-ink sm:text-[38px]">{value}</div>
      <div className="mt-2 text-[14px] leading-snug text-ink-2">{label}</div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Architecture: the system map from the repo, simplified. One route lights at a time and a signal
 * travels it in steps, through the parts that do the work.
 * ----------------------------------------------------------------------------------------------*/

type Pt = [number, number];
type NodeId =
  | "customers" | "borrower" | "lenders"
  | "api" | "web" | "ccip"
  | "sources" | "funding" | "rules" | "memo"
  | "workflow" | "keeper" | "replay" | "state"
  | "split" | "pool" | "mirror" | "hcs"
  | "vault" | "subtree" | "records";

const GROUPS: { name: string; x: number; y: number; w: number; h: number }[] = [
  { name: "Agents", x: 0, y: 26, w: 180, h: 452 },
  { name: "Agent and web access", x: 225, y: 26, w: 220, h: 214 },
  { name: "Credit assessment", x: 225, y: 262, w: 220, h: 216 },
  { name: "Loan operations", x: 490, y: 26, w: 220, h: 452 },
  { name: "Hedera settlement", x: 755, y: 26, w: 245, h: 214 },
  { name: "ENS identity, Sepolia", x: 755, y: 262, w: 245, h: 216 },
];

const NODES: Record<NodeId, { x: number; y: number; w: number; h: number; name: string; sub: string; round?: boolean }> = {
  customers: { x: 10, y: 70, w: 160, h: 50, name: "Customers", sub: "pay for sales", round: true },
  borrower: { x: 10, y: 214, w: 160, h: 50, name: "Borrowing agent", sub: "sells over x402", round: true },
  lenders: { x: 10, y: 358, w: 160, h: 50, name: "Outside lenders", sub: "deposit USDC", round: true },
  api: { x: 235, y: 58, w: 200, h: 40, name: "Agent API + MCP", sub: "api.ts, mcp.ts" },
  web: { x: 235, y: 110, w: 200, h: 40, name: "Lien web app", sub: "views.ts" },
  ccip: { x: 235, y: 162, w: 200, h: 40, name: "Live ENS reads", sub: "ccip.ts" },
  sources: { x: 235, y: 292, w: 200, h: 38, name: "Revenue sources", sub: "sources.ts" },
  funding: { x: 235, y: 338, w: 200, h: 38, name: "Funding checks", sub: "funding.ts" },
  rules: { x: 235, y: 384, w: 200, h: 38, name: "Underwriting rules", sub: "terms.ts" },
  memo: { x: 235, y: 430, w: 200, h: 38, name: "LLM credit memo", sub: "memo.ts" },
  workflow: { x: 500, y: 58, w: 200, h: 50, name: "Lien workflow", sub: "lien.ts" },
  keeper: { x: 500, y: 158, w: 200, h: 50, name: "Loan keeper", sub: "keeper.ts" },
  replay: { x: 500, y: 258, w: 200, h: 50, name: "Book replay", sub: "rebuild.ts" },
  state: { x: 500, y: 358, w: 200, h: 50, name: "Loan state", sub: "store.ts" },
  split: { x: 765, y: 58, w: 225, h: 38, name: "Revenue split", sub: "LienSplit" },
  pool: { x: 765, y: 104, w: 225, h: 38, name: "Lending pool", sub: "LienPool" },
  mirror: { x: 765, y: 150, w: 225, h: 38, name: "Mirror node", sub: "payment history" },
  hcs: { x: 765, y: 196, w: 225, h: 38, name: "HCS ledger", sub: "decisions, loans, books" },
  vault: { x: 765, y: 300, w: 225, h: 40, name: "Name vault", sub: "LienVault" },
  subtree: { x: 765, y: 350, w: 225, h: 40, name: "Credit subtree", sub: "agent.lien.eth" },
  records: { x: 765, y: 400, w: 225, h: 40, name: "ENS records", sub: "ENSIP-25, 26, 31" },
};

const STEPS: { title: string; say: string; paths: Pt[][]; nodes: NodeId[] }[] = [
  {
    title: "Register",
    say: "The borrowing agent registers over MCP. The Agent API hands it to Lien's workflow.",
    paths: [[[170, 239], [202, 239], [202, 78], [467, 78], [467, 83], [500, 83]]],
    nodes: ["borrower", "api", "workflow"],
  },
  {
    title: "Set up",
    say: "Lien deploys the agent's revenue split on Hedera and spawns its name in the lien.eth credit subtree.",
    paths: [
      [[700, 77], [765, 77]],
      [[700, 100], [744, 100], [744, 370], [765, 370]],
    ],
    nodes: ["workflow", "split", "subtree", "records"],
  },
  {
    title: "Sell",
    say: "Customers pay the agent's split over x402. Every sale settles on Hedera.",
    paths: [[[90, 70], [90, 12], [877, 12], [877, 58]]],
    nodes: ["customers", "split"],
  },
  {
    title: "Underwrite",
    say: "Lien reads the sales from the mirror node, then checks the revenue sources and who funded each payer.",
    paths: [[[765, 169], [722, 169], [722, 100], [480, 100], [480, 357], [435, 357]]],
    nodes: ["mirror", "workflow", "sources", "funding"],
  },
  {
    title: "Decide",
    say: "Rules set the terms and the LLM memo can only tighten them. The decision is posted to the HCS ledger.",
    paths: [[[435, 403], [474, 403], [474, 92], [738, 92], [738, 215], [765, 215]]],
    nodes: ["rules", "memo", "workflow", "hcs"],
  },
  {
    title: "Lock",
    say: "The agent moves its ENS name into the Name vault. Its pay address now points at the split.",
    paths: [[[170, 250], [190, 250], [190, 488], [1015, 488], [1015, 320], [990, 320]]],
    nodes: ["borrower", "vault"],
  },
  {
    title: "Fund",
    say: "Outside lenders fund the Lending pool behind Lien's own capital. The pool sends the loan in USDC.",
    paths: [[[170, 395], [186, 395], [186, 494], [1008, 494], [1008, 128], [750, 128], [750, 6], [196, 6], [196, 239], [170, 239]]],
    nodes: ["lenders", "pool", "borrower"],
  },
  {
    title: "Repay",
    say: "Each sale splits on its own: Lien's share repays the pool and the rest goes to the agent. The keeper tracks every payment.",
    paths: [[[90, 70], [90, 12], [877, 12], [877, 104]]],
    nodes: ["customers", "split", "pool", "keeper"],
  },
  {
    title: "Release",
    say: "At zero debt Lien signs the release and the vault hands the name back.",
    paths: [[[700, 104], [748, 104], [748, 320], [1015, 320], [1015, 488], [190, 488], [190, 250], [170, 250]]],
    nodes: ["workflow", "vault", "borrower"],
  },
  {
    title: "Replay",
    say: "Every decision and dollar is on HCS. Lien rebuilds its state from the public books, and anyone can replay them.",
    paths: [[[765, 215], [735, 215], [735, 283], [600, 283], [600, 358]]],
    nodes: ["hcs", "replay", "state", "web"],
  },
];

const TRAVEL = 12; // frames for the signal to cross
const HOLD = 22; // frames it rests at the far end
const PER = TRAVEL + HOLD;
const TICK = 80; // ms per frame: the signal moves in steps, never eases

const lengthOf = (pts: Pt[]) => pts.slice(1).reduce((s, p, k) => s + Math.hypot(p[0] - pts[k][0], p[1] - pts[k][1]), 0);
/** The part of a route the signal has covered so far, ending at the signal itself. */
function covered(pts: Pt[], f: number): Pt[] {
  let left = lengthOf(pts) * f;
  const out: Pt[] = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = pts[k - 1];
    const [bx, by] = pts[k];
    const seg = Math.hypot(bx - ax, by - ay);
    if (left >= seg) {
      out.push(pts[k]);
      left -= seg;
    } else {
      const r = seg ? left / seg : 0;
      out.push([ax + (bx - ax) * r, ay + (by - ay) * r]);
      break;
    }
  }
  return out;
}
const svgPts = (pts: Pt[]) => pts.map((p) => p.join(",")).join(" ");

const subscribeMotion = (cb: () => void) => {
  const m = window.matchMedia("(prefers-reduced-motion: reduce)");
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

function Flow() {
  const reduced = useSyncExternalStore(subscribeMotion, () => window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => false);
  const [tick, setTick] = useState(0);
  const [paused, setPaused] = useState(false);
  const running = !paused && !reduced;
  const total = STEPS.length * PER;

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setTick((t) => (t + 1) % total), TICK);
    return () => window.clearInterval(id);
  }, [running, total]);

  const cur = Math.floor(tick / PER);
  const f = reduced ? 1 : Math.min(1, (tick % PER) / TRAVEL);
  const step = STEPS[cur];
  const arrived = f >= 1;
  const active = new Set<NodeId>(step.nodes);

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-x-auto">
        <svg viewBox="0 0 1030 500" className="mx-auto block max-h-[54dvh] w-full min-w-[860px]" role="img" aria-label="Lien's architecture: agents, access, credit assessment, loan operations, Hedera settlement and ENS identity">
          {GROUPS.map((g) => (
            <g key={g.name}>
              <rect x={g.x} y={g.y} width={g.w} height={g.h} fill="var(--panel)" stroke="var(--rule)" />
              <text x={g.x + 10} y={g.y + 18} fill="var(--ink-3)" fontSize={12} fontWeight={600} letterSpacing="0.06em">
                {g.name.toUpperCase()}
              </text>
            </g>
          ))}
          {step.paths.map((p, j) => {
            const done = covered(p, f);
            const [hx, hy] = done[done.length - 1];
            return (
              <g key={`${cur}-${j}`}>
                <polyline points={svgPts(done)} fill="none" stroke="var(--lit)" strokeWidth={3} strokeLinecap="square" strokeLinejoin="miter" />
                {!arrived && <rect x={hx - 6} y={hy - 6} width={12} height={12} fill="var(--lit)" />}
              </g>
            );
          })}
          {(Object.keys(NODES) as NodeId[]).map((id) => {
            const n = NODES[id];
            const on = active.has(id);
            return (
              <g key={id} onClick={() => setTick(Math.max(0, STEPS.findIndex((s) => s.nodes.includes(id))) * PER)} className="cursor-pointer">
                <rect
                  x={n.x}
                  y={n.y}
                  width={n.w}
                  height={n.h}
                  rx={n.round ? n.h / 2 : 2}
                  fill={on ? "var(--panel-2)" : "var(--ground)"}
                  stroke={on ? (arrived ? "var(--lit)" : "var(--ink-2)") : "var(--rule-strong)"}
                  strokeWidth={on ? 2 : 1}
                />
                <text x={n.x + n.w / 2} y={n.y + n.h / 2 - 2} textAnchor="middle" fill={on ? "var(--ink)" : "var(--ink-2)"} fontSize={14} fontWeight={700}>
                  {n.name}
                </text>
                <text x={n.x + n.w / 2} y={n.y + n.h / 2 + 13} textAnchor="middle" fill="var(--ink-3)" fontSize={11} fontFamily="var(--font-figures)">
                  {n.sub}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-rule pt-3">
        <span className="fig text-[14px] text-ink-3">
          {pad(cur + 1)} / {pad(STEPS.length)}
        </span>
        <p className="order-last min-w-0 basis-full text-[16px] leading-snug text-ink-2 sm:order-none sm:flex-1 sm:basis-auto sm:text-[17px]" aria-live="polite">
          <span className="font-bold text-ink">{step.title}.</span> {step.say}
        </p>
        <button
          type="button"
          onClick={() => setTick((t) => ((Math.floor(t / PER) + STEPS.length - 1) % STEPS.length) * PER)}
          aria-label="Previous step"
          className="h-9 rounded-[2px] border border-rule-strong px-3 text-[14px] text-ink hover:border-ink-2"
        >
          ←
        </button>
        {!reduced && (
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="h-9 w-[4.5rem] rounded-[2px] border border-rule-strong px-3 text-[14px] text-ink hover:border-ink-2"
          >
            {paused ? "Play" : "Pause"}
          </button>
        )}
        <button
          type="button"
          onClick={() => setTick((t) => ((Math.floor(t / PER) + 1) % STEPS.length) * PER)}
          aria-label="Next step"
          className="h-9 rounded-[2px] border border-rule-strong px-3 text-[14px] text-ink hover:border-ink-2"
        >
          →
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Slides
 * ----------------------------------------------------------------------------------------------*/

function Intro() {
  return (
    <div className="flex flex-col">
      <p className="text-[26px] font-extrabold leading-none tracking-[-0.01em] text-ink sm:text-[40px]">Borrow. Sell. Repay.</p>
      <h1 className="mt-6 flex items-center gap-5 sm:mt-8 sm:gap-8">
        <svg viewBox="0 0 26 18" aria-hidden fill="none" strokeLinecap="square" className="h-[56px] w-auto shrink-0 sm:h-[96px] lg:h-[120px]">
          <path d="M2 4 H9 L14 9 H24" stroke="var(--ink)" strokeWidth="2.4" />
          <path d="M2 14 H9 L14 9" stroke="var(--lit)" strokeWidth="2.4" />
        </svg>
        <span className="text-[88px] font-black leading-[0.85] tracking-[-0.03em] text-ink sm:text-[150px] lg:text-[190px]">Lien</span>
      </h1>
      <p className="mt-8 max-w-[46ch] text-[18px] leading-relaxed text-ink-2 sm:mt-10 sm:text-[21px]">
        Credit for AI agents: Lien lends USDC to agents on Hedera, every sale repays a share of the loan, and the
        borrower&apos;s ENS name is the collateral.
      </p>
      <div className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-3 sm:mt-14">
        <span className="text-[17px] text-ink-2 sm:text-[20px]">Built on</span>
        <span className="bg-ink px-4 py-2 text-[20px] font-extrabold leading-none text-ground sm:px-5 sm:py-3 sm:text-[28px]">Hedera</span>
        <span className="text-[18px] text-ink-3" aria-hidden>
          ×
        </span>
        <span className="border border-ink px-4 py-2 text-[20px] font-extrabold leading-none text-ink sm:px-5 sm:py-3 sm:text-[28px]">ENSv2</span>
      </div>
    </div>
  );
}

function Problem() {
  return (
    <div className="flex flex-col gap-6">
      <Head title="Problem" sub="Agents have customers, but nobody can lend to them safely." />
      <div className="grid gap-px border border-rule bg-rule lg:grid-cols-2">
        <div className="flex flex-col gap-3 bg-ground p-5">
          <div className="text-[20px] font-bold text-ink">1. No credit file</div>
          <p className="text-[15px] leading-relaxed text-ink-2">
            An agent pays for inference, data and compute before its customers pay it. No bank account, no court that can chase it, and it can move its income to a new wallet any time. So it prepays for everything, or stops.
          </p>
          <Source
            quote="No bank account. No FICO score. No credit history."
            who="Finbold"
            kind="opinion"
            when="6 May 2026"
            href="https://finbold.com/fico-was-built-in-1989-ai-agents-need-a-score-for-2026/"
          />
          <Source
            quote="Instead of prepaying for every API call and compute job"
            who="FF News on Bank of Bots"
            kind="press release"
            when="1 Apr 2026"
            href="https://ffnews.com/news/bank-of-bots-emerges-from-stealth-to-launch-the-first-financial-infrastructure-built-for-ai-agents-and-issue-the-worlds-first-loan-to-an-ai-agent"
          />
        </div>
        <div className="flex flex-col gap-3 bg-ground p-5">
          <div className="text-[20px] font-bold text-ink">2. Revenue that can be faked</div>
          <p className="text-[15px] leading-relaxed text-ink-2">
            Two agents can pay each other in circles (A → B → A). A lender that trusts raw sales lends against money no customer ever paid.
          </p>
          <Source
            stop
            quote="approximately 50% of x402 transactions are artificial"
            who="Forkast, citing Artemis Analytics"
            kind="news"
            when="10 Jul 2026"
            href="https://forkast.news/half-of-x402s-transaction-volume-is-artificial-the-infrastructure-layer-keeps-building-anyway/"
          />
          <Source
            stop
            quote="adjusted x402 volume comes to roughly $19 million, not the hundreds of millions implied"
            who="Startup Fortune, citing Visa and Artemis"
            kind="news"
            when="14 Oct 2026"
            href="https://startupfortune.com/ai-agents-have-moved-over-200-million-payments-on-x402-but-half-may-be-fake/"
          />
        </div>
      </div>
    </div>
  );
}

function Solution() {
  const { data: s } = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/stats"), refetchInterval: 15_000 });
  const rows: [string, string][] = [
    ["Is the income real?", "Lien counts only payments into the agent's split, read from the Hedera mirror node, and throws out payers the borrower funded, within 2 hops or through a shared funder."],
    ["How does it get repaid?", "Customers pay the split. It sends Lien a fixed share of every sale until the debt is zero, and the rest to the agent."],
    ["What stops it from running?", "Its ENSv2 name sits in a vault with its payment address pinned to the split. Run, and it loses the name its customers know."],
  ];
  return (
    <div className="flex flex-col gap-6">
      <Head title="Solution" sub="Lien builds credit into the way agents get paid." />
      <p className="text-[16px] text-ink-2">It answers the three questions every lender asks:</p>
      <ol className="flex flex-col gap-4">
        {rows.map(([q, how], k) => (
          <li key={q} className="grid grid-cols-[2.25rem_1fr] gap-x-3 sm:grid-cols-[3rem_1fr]">
            <span className="text-[26px] font-black leading-none text-ink sm:text-[32px]">{k + 1}.</span>
            <div>
              <div className="text-[21px] font-bold leading-tight text-ink sm:text-[26px]">{q}</div>
              <p className="mt-1 max-w-[95ch] text-[15px] leading-relaxed text-ink-2 sm:text-[16px]">{how}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="text-[28px] font-black leading-tight tracking-[-0.02em] text-ink sm:text-[40px]">Sales repay the loan. Run, and lose the name.</p>
      <p className="max-w-[100ch] text-[14px] leading-relaxed text-ink-3">
        What we&apos;ve built: live on Hedera testnet and Sepolia, with <span className="fig text-ink-2">{s ? s.loans : "…"}</span> loans funded,{" "}
        <span className="fig text-ink-2">{s ? s.onTime + s.late : "…"}</span> repaid in full and every cheater declined.{" "}
        <span className="fig text-ink-2">npm run verify</span> re-checks the books with no keys: 103 of 103. Research agent{" "}
        <span className="fig text-ink-2">atlas-research-8eeb.eth</span> borrowed, repaid from 15 sales and got its name back in about 7 minutes{" "}
        <Ext href={es("0x30f82f534afadb150ae58a23099db1708539bf73cdc3f6246c71d6cd0920ce46")} className="text-[14px]">
          release tx
        </Ext>
      </p>
    </div>
  );
}

function Architecture() {
  return (
    <div className="flex flex-col gap-5">
      <Head title="Architecture" sub="Money on Hedera, identity on ENSv2, one agent in between." />
      <Flow />
    </div>
  );
}

function WhyHedera() {
  const items: [string, string][] = [
    ["HTS USDC", "Loans and repayments move as native USDC, final in seconds for a fraction of a cent. Repaying a few cents per sale only works on fees like these."],
    ["Consensus Service", "Lien's books are two public HCS topics: every decision, loan, repayment, revenue and cost line, in order and timestamped."],
    ["Mirror node", "The underwriting data: every payment into an agent's split, walked backwards to catch agents that pay themselves."],
    ["Smart contracts", "LienSplit repays from each sale; LienPool puts Lien's own capital in front of lenders. Both run on Hedera's EVM against native USDC."],
    ["Hedera Agent Kit", "Lien's own transfers go through policies it can't get around: a per-loan cap and a freeze switch."],
    ["x402 on Hedera", "How agents get paid, how Lien buys data per application, and how other agents buy Lien's credit reports."],
  ];
  return (
    <div className="flex flex-col gap-7">
      <Head title="Why Hedera" sub="Lending a few cents at a time needs cheap, fast money and books anyone can read." />
      <div className="grid gap-px border border-rule bg-rule md:grid-cols-2 lg:grid-cols-3">
        {items.map(([t, d]) => (
          <div key={t} className="bg-panel p-5">
            <div className="text-[18px] font-bold text-ink">{t}</div>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function Ens() {
  return (
    <div className="flex flex-col gap-6">
      <Head title="Why ENS" sub="The agent's name is its identity, its collateral and its credit record." />
      <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
        <div className="flex flex-col gap-3">
          <p className="text-[15px] leading-relaxed text-ink-2">Every agent gets a credit name under lien.eth. It grows, is pruned and grows back with the agent&apos;s credit.</p>
          <div className="fig overflow-x-auto whitespace-pre border border-rule bg-panel p-5 text-[14px] leading-7 text-ink-2">
            <div className="text-ink">lien.eth</div>
            <div>├── atlas-research-8eeb.lien.eth  <span className="font-sans text-ink-3">tier C, repaid on time</span></div>
            <div>├── quant-signals-c762.lien.eth   <span className="font-sans text-ink-3">tier C, repaid on time</span></div>
            <div>├── lingo-translate-aee6.lien.eth <span className="font-sans text-ink-3">tier C, repaid on time</span></div>
            <div>├── pixel-forge-be8f.lien.eth     <span className="font-sans text-lit">repaying now</span></div>
            <div>└── lienshop-471e.lien.eth        <span className="font-sans text-ink-3">pruned when overdue, regrown on repay</span></div>
          </div>
        </div>
        <ul className="space-y-3 text-[15px] leading-relaxed text-ink-2">
          <li>
            <span className="font-semibold text-ink">Collateral.</span> The agent&apos;s ENSv2 name moves into LienVault. A lock resolver pins its Hedera pay address to the split; the agent keeps editing its own profile through per-record roles.
          </li>
          <li>
            <span className="font-semibold text-ink">Credit subtree.</span> Spawn on register, prune on overdue, regrow on repayment. Proof:{" "}
            <Ext href={es("0x0f6b272f12e475ac7be948e9d47a8d53e21c74a6001b04f481f16d914adbafa9")}>prune</Ext>{" "}
            <Ext href={es("0xfe46b74663e9df96de25dc2cfe1ab6e56e812172bcdf01a38dd88f8a92b9a866")}>regrow</Ext>
          </li>
          <li>
            <span className="font-semibold text-ink">Least privilege.</span> The fleet key can only register, unregister and write ten named records on the subtree.
          </li>
          <li>
            <span className="font-semibold text-ink">Agent identity.</span> lien.eth publishes its MCP endpoint (ENSIP-26), its ERC-8004 link (ENSIP-25) and its payment preference (ENSIP-31).
          </li>
          <li>
            <span className="font-semibold text-ink">Live records.</span> pool.lien.eth answers from Hedera over CCIP-Read, with no gas per update.
          </li>
        </ul>
      </div>
    </div>
  );
}

function Market() {
  return (
    <div className="flex flex-col gap-7">
      <Head title="Market opportunity" sub="Agents earn and spend on-chain, and none of them has a credit file." />
      <div className="grid gap-8 sm:grid-cols-3">
        <Stat value="$52.6B" label="AI agents market by 2030, from $7.84B in 2025 (MarketsandMarkets, Apr 2025)" />
        <Stat value="100M+" label="x402 agent payments on Base in about three quarters (Chainalysis, Jun 2026)" />
        <Stat value="23%" label="of AI product costs go to inference at scaling-stage companies (ICONIQ via SaaStr)" />
      </div>
      <div className="grid gap-px border border-rule bg-rule md:grid-cols-3">
        {[
          ["Who borrows", "Agents that sell over x402: research, trading signals, translation, images, data. Credit covers inference and data until sales come in."],
          ["Who lends", "Lender agents and treasuries that want yield on USDC, with Lien's own money taking losses first."],
          ["What Lien earns", "Interest, setup fees, 20% of pool interest, and paid credit reports any agent can buy."],
        ].map(([t, d]) => (
          <div key={t} className="bg-panel p-5">
            <div className="text-[17px] font-bold text-ink">{t}</div>
            <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{d}</p>
          </div>
        ))}
      </div>
      <p className="text-[13px] text-ink-3">
        Sources:{" "}
        <Ext href="https://www.prnewswire.co.uk/news-releases/ai-agents-market-worth-52-62-billion-by-2030---exclusive-report-by-marketsandmarkets-302435498.html" className="text-[13px]">
          MarketsandMarkets
        </Ext>{" "}
        <Ext href="https://www.chainalysis.com/blog/x402-agentic-payments-adoption/" className="text-[13px]">
          Chainalysis
        </Ext>{" "}
        <Ext href="https://saastr.com/inference-costs-average-23-of-revenue-at-ai-b2b-companies-how-will-you-pay-for-it" className="text-[13px]">
          SaaStr
        </Ext>
        . Market figures are vendor forecasts.
      </p>
    </div>
  );
}

function Demo() {
  return (
    <div className="flex flex-col items-center gap-7 border-t border-rule-strong pt-14 text-center sm:pt-20">
      <h2 className="text-[96px] font-black leading-[0.85] tracking-[-0.03em] text-ink sm:text-[150px] lg:text-[180px]">Demo</h2>
      <a
        href={APP}
        target="_blank"
        rel="noreferrer"
        className="inline-flex h-14 items-center gap-3 rounded-[2px] bg-lit px-7 text-[19px] font-bold text-ground hover:bg-[#f6cf6d] active:bg-lit-2"
      >
        lien-lemon.vercel.app
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="square">
          <path d="M4 12h15M13 6l6 6-6 6" />
        </svg>
      </a>
      <p className="text-[15px] text-ink-3">Live on Hedera testnet and Sepolia: watch a loan open and repay itself from sales.</p>
      <div className="flex flex-wrap justify-center gap-x-6 gap-y-2 text-[15px]">
        <Link href="/live" className="text-ink underline decoration-rule-strong hover:text-lit hover:decoration-lit">
          Live view
        </Link>
        <Link href="/agents" className="text-ink underline decoration-rule-strong hover:text-lit hover:decoration-lit">
          Agents
        </Link>
        <Link href="/books" className="text-ink underline decoration-rule-strong hover:text-lit hover:decoration-lit">
          Books
        </Link>
        <Ext href={REPO} className="text-[15px]">
          Code
        </Ext>
        <Ext href={hs("1796482195.703526104")} className="text-[15px]">
          A loan opening
        </Ext>
        <Ext href={hs("1796383413.240872104")} className="text-[15px]">
          A cheater declined
        </Ext>
      </div>
    </div>
  );
}

const SLIDES: { name: string; Body: () => ReactNode }[] = [
  { name: "Lien", Body: Intro },
  { name: "Problem", Body: Problem },
  { name: "Solution", Body: Solution },
  { name: "Architecture", Body: Architecture },
  { name: "Why Hedera", Body: WhyHedera },
  { name: "Why ENS", Body: Ens },
  { name: "Market opportunity", Body: Market },
  { name: "Demo", Body: Demo },
];

/* ------------------------------------------------------------------------------------------------
 * Deck: arrow keys, space, Home/End, F for fullscreen, #n in the URL
 * ----------------------------------------------------------------------------------------------*/

/** The slide number lives in the URL hash (#3), so a slide can be linked and the browser keeps it. */
const subscribeHash = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

function Arrow({ back }: { back?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" className={back ? "rotate-180" : ""}>
      <path d="M4 12h15M13 6l6 6-6 6" />
    </svg>
  );
}

export default function PitchPage() {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash, () => "");
  const deck = useRef<HTMLDivElement>(null);
  const last = SLIDES.length - 1;
  const n = Number(hash.slice(1));
  const i = Number.isInteger(n) && n >= 1 ? Math.min(last, n - 1) : 0;

  const go = useCallback((to: number) => window.location.replace(`#${Math.max(0, Math.min(last, to)) + 1}`), [last]);

  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void deck.current?.requestFullscreen();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (["ArrowRight", "PageDown", " "].includes(e.key)) {
        e.preventDefault();
        go(i + 1);
      } else if (["ArrowLeft", "PageUp"].includes(e.key)) {
        e.preventDefault();
        go(i - 1);
      } else if (e.key === "Home") go(0);
      else if (e.key === "End") go(last);
      else if (e.key === "f" || e.key === "F") toggleFull();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, i, last, toggleFull]);

  const { Body, name } = SLIDES[i];
  const square = "flex h-11 w-11 shrink-0 items-center justify-center rounded-[2px] border border-rule-strong text-ink hover:border-ink-2 disabled:text-ink-3 disabled:opacity-50";

  return (
    <div ref={deck} id="main" className="flex h-dvh flex-col bg-ground">
      <section aria-roledescription="slide" aria-label={`${i + 1} of ${SLIDES.length}: ${name}`} className="min-h-0 flex-1 overflow-y-auto">
        <div key={i} className="relay mx-auto flex min-h-full max-w-[1280px] flex-col px-5 pb-10 pt-8 sm:px-10 sm:pt-10">
          {i > 0 && (
            <div className="flex items-center gap-4 text-[13px] text-ink-3">
              <span className="fig">
                {pad(i + 1)} / {pad(SLIDES.length)}
              </span>
              <span className="h-px w-8 bg-rule-strong" aria-hidden />
              <span className="font-medium uppercase tracking-[0.08em]">{name}</span>
            </div>
          )}
          <div className="flex flex-1 flex-col justify-center pt-6">
            <Body />
          </div>
        </div>
      </section>
      <nav aria-label="Slides" className="border-t border-rule bg-ground">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-4 px-5 sm:px-10">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous slide" className={square}>
              <Arrow back />
            </button>
            <div className="hidden items-center gap-1 sm:flex">
              {SLIDES.map((s, k) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => go(k)}
                  aria-label={`Slide ${k + 1}: ${s.name}`}
                  aria-current={k === i ? "step" : undefined}
                  className="flex h-8 items-center"
                >
                  <span className={`block h-2 ${k === i ? "w-8 bg-lit" : k < i ? "w-2 bg-ink-3" : "w-2 bg-track"}`} />
                </button>
              ))}
            </div>
            <button type="button" onClick={() => go(i + 1)} disabled={i === last} aria-label="Next slide" className={square}>
              <Arrow />
            </button>
          </div>
          <div className="flex items-center gap-5 text-[13px] text-ink-3">
            <span className="fig whitespace-nowrap text-ink-2">
              {i + 1} / {SLIDES.length}
            </span>
            <span className="fig hidden gap-4 lg:flex">
              <span>← → to move</span>
              <span>F for fullscreen</span>
            </span>
            <Link href="/" className="whitespace-nowrap text-[14px] text-ink hover:text-lit">
              Open the app
            </Link>
          </div>
        </div>
      </nav>
    </div>
  );
}
