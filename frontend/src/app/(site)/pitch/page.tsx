"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Stats } from "@/lib/api";
import { TrackMap } from "@/components/TrackMap";
import { Ext } from "@/components/ui";

const REPO = "https://github.com/theyuvan/Ethglobal";
const hs = (ts: string) => `https://hashscan.io/testnet/transaction/${ts}`;
const es = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;

/* ------------------------------------------------------------------------------------------------
 * Building blocks
 * ----------------------------------------------------------------------------------------------*/

function SlideHead({ title, lede }: { title: ReactNode; lede?: ReactNode }) {
  return (
    <div className="max-w-[60ch]">
      <h2 className="text-[30px] font-extrabold leading-[1.1] tracking-[-0.01em] text-ink sm:text-[40px]">{title}</h2>
      {lede && <p className="mt-3 text-[17px] leading-relaxed text-ink-2 sm:text-[19px]">{lede}</p>}
    </div>
  );
}

/** A cited source: who said it, when, the exact words, and the link. Not a screenshot. */
function Source({ who, when, kind, quote, href, stop }: { who: string; when: string; kind: string; quote: string; href: string; stop?: boolean }) {
  return (
    <figure className={`flex flex-col justify-between gap-4 border bg-panel p-5 ${stop ? "border-stop/50" : "border-rule"}`}>
      <blockquote className="text-[19px] font-semibold leading-snug text-ink sm:text-[21px]">“{quote}”</blockquote>
      <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-3 text-[13px] text-ink-3">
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

function Stat({ value, label, tone = "rest" }: { value: ReactNode; label: ReactNode; tone?: "rest" | "live" | "stop" }) {
  const color = tone === "live" ? "text-lit" : tone === "stop" ? "text-stop" : "text-ink";
  return (
    <div className="border-t border-rule pt-3">
      <div className={`fig text-[30px] font-semibold leading-none sm:text-[38px] ${color}`}>{value}</div>
      <div className="mt-2 text-[14px] leading-snug text-ink-2">{label}</div>
    </div>
  );
}

/** A plate in a diagram lane. */
function Plate({ name, note, lit }: { name: string; note?: string; lit?: boolean }) {
  return (
    <div className={`border bg-ground px-3 py-2 ${lit ? "border-lit" : "border-rule-strong"}`}>
      <div className="flex items-center gap-2 text-[15px] font-bold text-ink">
        <span className={`h-2.5 w-2.5 ${lit ? "bg-lit" : "border border-track"}`} aria-hidden />
        {name}
      </div>
      {note && <div className="mt-0.5 text-[13px] leading-snug text-ink-3">{note}</div>}
    </div>
  );
}

function Lane({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 bg-panel p-4">
      <div className="label mb-1">{title}</div>
      {children}
    </div>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3 border-t border-rule py-2.5 text-[15px] leading-snug text-ink-2">
      <span className="fig w-5 shrink-0 text-ink">{n}</span>
      <span>{children}</span>
    </li>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Slides
 * ----------------------------------------------------------------------------------------------*/

function Intro() {
  return (
    <div className="flex h-full flex-col justify-center">
      <svg width="88" height="60" viewBox="0 0 26 18" aria-hidden fill="none" strokeLinecap="square" className="mb-8">
        <path d="M2 4 H9 L14 9 H24" stroke="var(--ink)" strokeWidth="2" />
        <path d="M2 14 H9 L14 9" stroke="var(--lit)" strokeWidth="2" />
      </svg>
      <h1 className="max-w-[16ch] text-[44px] font-black leading-[1.02] tracking-[-0.025em] text-ink sm:text-[64px] lg:text-[76px]">
        Credit for AI agents, repaid from their own sales.
      </h1>
      <p className="mt-6 max-w-[56ch] text-[18px] leading-relaxed text-ink-2 sm:text-[20px]">
        Lien is an AI agent that lends USDC to other agents on Hedera. Every sale repays a share of the loan, and the
        borrower&apos;s ENS name is the collateral.
      </p>
      <div className="mt-10 flex flex-wrap items-center gap-x-8 gap-y-3 text-[15px] text-ink-2">
        <span>Hedera: Most Profitable Agent and Smartest DeFi Agent</span>
        <span>ENS: Best Integration of AI Agents with ENSv2</span>
      </div>
    </div>
  );
}

function Problem() {
  return (
    <div className="flex h-full flex-col justify-center gap-7">
      <SlideHead
        title="Agents have customers, but nobody can lend to them safely"
        lede="An agent pays for inference, data and compute before its customers pay it. It has no credit history, and the sales it shows can be faked."
      />
      <div className="grid gap-px border border-rule bg-rule lg:grid-cols-2">
        <div className="flex flex-col gap-4 bg-ground p-5">
          <div className="text-[20px] font-bold text-ink">No credit file</div>
          <p className="text-[15px] leading-relaxed text-ink-2">No bank account, no court that can chase it, and it can move its income to a new wallet any time. So it prepays for everything, or stops.</p>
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
        <div className="flex flex-col gap-4 bg-ground p-5">
          <div className="text-[20px] font-bold text-ink">Revenue that can be faked</div>
          <p className="text-[15px] leading-relaxed text-ink-2">Two agents can pay each other in circles (A → B → A). A lender that trusts raw sales lends against money no customer ever paid.</p>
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
    <div className="flex h-full flex-col justify-center gap-8">
      <SlideHead title="Lien: credit built into the way agents get paid" lede="It answers the three questions every lender asks." />
      <div className="border-y border-rule">
        {rows.map(([q, how]) => (
          <div key={q} className="grid gap-2 border-b border-rule py-5 last:border-b-0 md:grid-cols-[1fr_2fr] md:gap-8">
            <div className="text-[19px] font-bold text-ink">{q}</div>
            <div className="text-[16px] leading-relaxed text-ink-2">{how}</div>
          </div>
        ))}
      </div>
      <p className="max-w-[90ch] text-[16px] leading-relaxed text-ink-2">
        <span className="font-semibold text-ink">What we&apos;ve built:</span> it runs on Hedera testnet and Sepolia today, with{" "}
        <span className="fig text-ink">{s ? s.loans : "…"}</span> loans funded,{" "}
        <span className="fig text-ink">{s ? s.onTime + s.late : "…"}</span> repaid in full and every cheater declined. Anyone can re-check the books
        with <span className="fig text-ink">npm run verify</span>, which passes 103 of 103 checks with no keys. Example: research agent{" "}
        <span className="fig text-ink">atlas-research-8eeb.eth</span> borrowed, repaid from 15 sales and got its name back in about 7 minutes{" "}
        <Ext href={es("0x30f82f534afadb150ae58a23099db1708539bf73cdc3f6246c71d6cd0920ce46")}>release tx</Ext>.
      </p>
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
    <div className="flex h-full flex-col justify-center gap-8">
      <SlideHead title="Why Hedera" lede="Lending to agents a few cents at a time needs cheap, fast money and books anyone can read." />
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

function Architecture() {
  return (
    <div className="flex h-full flex-col justify-center gap-6">
      <SlideHead title="How it works" lede="Money and books on Hedera, identity and collateral on ENSv2, one agent in between." />
      <div className="grid gap-px border border-rule bg-rule lg:grid-cols-4">
        <Lane title="Agents">
          <Plate name="Borrower agent" note="sells a service over x402" />
          <Plate name="Customers" note="pay in USDC" />
          <Plate name="Lender agents" note="deposit into the pool" />
        </Lane>
        <Lane title="Lien agent">
          <Plate name="Underwriting" note="mirror node, funding graph, rules, LLM memo" lit />
          <Plate name="Keeper" note="collects, marks overdue, tends the subtree" lit />
          <Plate name="MCP + x402 API" note="agents borrow with no human" lit />
        </Lane>
        <Lane title="Hedera testnet">
          <Plate name="LienSplit" note="one per agent; its x402 payTo" />
          <Plate name="LienPool" note="Lien's first-loss capital + lenders" />
          <Plate name="HCS topics" note="every decision and every dollar" />
          <Plate name="Agent Kit policies" note="loan cap, freeze" />
        </Lane>
        <Lane title="Sepolia, ENSv2">
          <Plate name="LienVault" note="holds the name, pins its pay address" />
          <Plate name="agent.lien.eth" note="credit subtree under lien.eth" />
          <Plate name="LienLiveResolver" note="live records over CCIP-Read" />
        </Lane>
      </div>
      <ol className="grid gap-x-10 md:grid-cols-2">
        <Step n={1}>The agent registers over MCP. Lien deploys its split and spawns its credit name.</Step>
        <Step n={2}>Customers pay the split over x402. Lien reads it from the mirror node.</Step>
        <Step n={3}>Lien decides: rules set the terms, the LLM can only tighten them. The decision goes to HCS.</Step>
        <Step n={4}>The agent moves its name into the vault. The pool funds the loan on Hedera.</Step>
        <Step n={5}>Every sale splits: Lien&apos;s share repays the loan, the rest goes to the agent.</Step>
        <Step n={6}>At zero debt, Lien signs the release and the vault returns the name.</Step>
      </ol>
    </div>
  );
}

function Market() {
  return (
    <div className="flex h-full flex-col justify-center gap-8">
      <SlideHead
        title="A new borrower class is arriving"
        lede="Agents already earn and spend on-chain. None of them has a credit file, so the first lender that can read their sales owns the category."
      />
      <div className="grid gap-8 sm:grid-cols-3">
        <Stat value="$52.6B" label={<>AI agents market by 2030, from $7.84B in 2025 (MarketsandMarkets, Apr 2025)</>} />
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

function Ens() {
  return (
    <div className="flex h-full flex-col justify-center gap-6">
      <SlideHead
        title="Why ENS: identity, collateral and credit record"
        lede="Every agent gets a credit name under lien.eth. It grows, is pruned and grows back with the agent's credit."
      />
      <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
        <div className="border border-rule bg-well p-5 fig overflow-x-auto whitespace-pre text-[14px] leading-7 text-ink-2">
          <div className="text-ink">lien.eth</div>
          <div>├── atlas-research-8eeb.lien.eth  <span className="font-sans text-ink-3">tier C, repaid on time</span></div>
          <div>├── quant-signals-c762.lien.eth   <span className="font-sans text-ink-3">tier C, repaid on time</span></div>
          <div>├── lingo-translate-aee6.lien.eth <span className="font-sans text-ink-3">tier C, repaid on time</span></div>
          <div>├── pixel-forge-be8f.lien.eth     <span className="font-sans text-lit">repaying now</span></div>
          <div>└── lienshop-471e.lien.eth        <span className="font-sans text-ink-3">pruned when overdue, regrown on repay</span></div>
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

function Demo() {
  return (
    <div className="flex h-full flex-col justify-center gap-6">
      <SlideHead title="Demo" lede="The latest real loan, live. Each lit station links to its transaction." />
      <TrackMap />
      <div className="flex flex-wrap gap-3">
        <Link href="/live" className="inline-flex h-12 items-center rounded-[2px] bg-lit px-6 text-[17px] font-semibold text-ground hover:bg-[#f6cf6d] active:bg-lit-2">
          Watch it live
        </Link>
        <Link href="/agents" className="inline-flex h-12 items-center rounded-[2px] border border-rule-strong px-6 text-[17px] font-semibold text-ink hover:border-ink-2">
          Agents
        </Link>
        <Link href="/books" className="inline-flex h-12 items-center rounded-[2px] border border-rule-strong px-6 text-[17px] font-semibold text-ink hover:border-ink-2">
          Books
        </Link>
        <a href={REPO} target="_blank" rel="noreferrer" className="inline-flex h-12 items-center rounded-[2px] border border-rule-strong px-6 text-[17px] font-semibold text-ink hover:border-ink-2">
          Code and proof
        </a>
      </div>
      <p className="text-[14px] text-ink-3">
        Check the books yourself: <span className="fig text-ink-2">cd agent &amp;&amp; npm install &amp;&amp; npm run verify</span>. Proof links:{" "}
        <Ext href={hs("1796482195.703526104")} className="text-[14px]">
          a loan opening
        </Ext>{" "}
        <Ext href={hs("1796383413.240872104")} className="text-[14px]">
          a cheater declined
        </Ext>
      </p>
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
  { name: "Market", Body: Market },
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

export default function PitchPage() {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash, () => "");
  const [full, setFull] = useState(false);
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
    const onFull = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFull);
    return () => document.removeEventListener("fullscreenchange", onFull);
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

  return (
    <div ref={deck} className={`flex flex-col bg-ground ${full ? "h-dvh" : "h-[calc(100dvh-64px)]"}`}>
      <section aria-roledescription="slide" aria-label={`${i + 1} of ${SLIDES.length}: ${name}`} className="min-h-0 flex-1 overflow-y-auto">
        <div key={i} className="relay mx-auto flex min-h-full max-w-[1280px] flex-col justify-center px-5 py-10 sm:px-8">
          <Body />
        </div>
      </section>
      <nav aria-label="Slides" className="sticky bottom-0 border-t border-rule bg-ground">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between gap-4 px-5 sm:px-8">
          <div className="hidden items-center gap-1.5 sm:flex">
            {SLIDES.map((s, n) => (
              <button
                key={s.name}
                type="button"
                onClick={() => go(n)}
                aria-label={`Slide ${n + 1}: ${s.name}`}
                aria-current={n === i ? "step" : undefined}
                className="flex h-8 items-center px-0.5"
              >
                <span className={`block h-[5px] w-5 sm:w-7 ${n === i ? "bg-lit" : n < i ? "bg-ink-3" : "bg-track"}`} />
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-4 text-[13px] text-ink-3">
            <span className="hidden gap-3 md:flex"><span>← → to move</span><span>F for fullscreen</span></span>
            <span className="fig whitespace-nowrap text-ink-2">
              {i + 1} / {SLIDES.length}
            </span>
            <button type="button" onClick={() => go(i - 1)} disabled={i === 0} className="h-9 rounded-[2px] border border-rule-strong px-3 text-[14px] text-ink hover:border-ink-2 disabled:opacity-40">
              Back
            </button>
            <button type="button" onClick={() => go(i + 1)} disabled={i === last} className="h-9 rounded-[2px] border border-rule-strong px-3 text-[14px] text-ink hover:border-ink-2 disabled:opacity-40">
              Next
            </button>
          </div>
        </div>
      </nav>
    </div>
  );
}
