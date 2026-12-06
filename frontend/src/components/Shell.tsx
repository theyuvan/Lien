"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Stats } from "@/lib/api";
import { hashscan } from "@/lib/format";
import { DECISIONS_TOPIC, LEDGER_TOPIC } from "./Feeds";

export const NAV = [
  { name: "Borrow", href: "/borrow" },
  { name: "Lend", href: "/lend" },
  { name: "Live", href: "/live" },
  { name: "Agents", href: "/agents" },
  { name: "Books", href: "/books" },
] as const;

/** Where a lookup goes: a name, a loan id or a Hedera account. */
export function routeLookup(raw: string): { href: string; external?: boolean } | null {
  const q = raw.trim().toLowerCase();
  if (!q) return null;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/.test(q)) return { href: `/agents/${q}` };
  if (/^\d{10,}$/.test(q)) return { href: `/live?loan=${q}` };
  if (/^0\.0\.\d+$/.test(q)) return { href: hashscan.account(q), external: true };
  if (/^[a-z0-9-]+$/.test(q)) return { href: `/agents/${q}.eth` };
  return null;
}

/** The Lien plate: a signal-box name plate with the lit junction mark. */
export function LienMark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <svg width="26" height="18" viewBox="0 0 26 18" aria-hidden fill="none" strokeLinecap="square">
        <path d="M2 4 H9 L14 9 H24" stroke="var(--ink)" strokeWidth="2.5" />
        <path d="M2 14 H9 L14 9" stroke="var(--lit)" strokeWidth="2.5" />
      </svg>
      <span className="text-[19px] font-extrabold tracking-[0.04em] text-ink">LIEN</span>
    </span>
  );
}

function Lookup() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);
  return (
    <form
      role="search"
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        const r = routeLookup(value);
        if (!r) return setError(true);
        setError(false);
        setValue("");
        if (r.external) window.open(r.href, "_blank", "noreferrer");
        else router.push(r.href);
      }}
    >
      <label htmlFor="lookup" className="sr-only">
        Look up an agent name, loan id or Hedera account
      </label>
      <input
        id="lookup"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(false);
        }}
        placeholder="Look up agent.eth"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error || undefined}
        className={`h-9 w-44 rounded-[2px] border bg-ground px-3 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-ink-2 lg:w-56 ${error ? "border-stop" : "border-rule-strong"}`}
      />
      {error && (
        <p role="alert" className="absolute right-0 top-10 z-10 w-64 rounded-[2px] border border-stop/60 bg-panel p-2 text-xs text-ink-2">
          Try an agent name (shop.eth), a loan id or a Hedera account (0.0.123).
        </p>
      )}
    </form>
  );
}

function LendingSignal() {
  const { data } = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/stats"), refetchInterval: 15_000 });
  const state = !data ? "…" : data.frozen ? "New loans paused" : "New loans open";
  return (
    <span className="hidden items-center gap-2 text-sm text-ink-2 xl:inline-flex" title="Lien's lending state, from the live API">
      <span className={`h-2 w-2 rounded-full ${!data ? "bg-ink-3" : data.frozen ? "bg-stop" : "aspect bg-lit"}`} aria-hidden />
      {state}
    </span>
  );
}

function NavLinks({ path, onNavigate }: { path: string | null; onNavigate?: () => void }) {
  return (
    <>
      {NAV.map((n) => {
        const active = path !== null && path.startsWith(n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={`relative flex h-14 items-center px-3 text-[15px] font-medium transition-colors md:h-full ${active ? "text-ink" : "text-ink-2 hover:text-ink"}`}
          >
            {n.name}
            {active && <span className="absolute inset-x-3 bottom-0 hidden h-[3px] bg-lit md:block" aria-hidden />}
          </Link>
        );
      })}
    </>
  );
}

function LiveNav(props: { onNavigate?: () => void }) {
  return <NavLinks path={usePathname()} {...props} />;
}

export function Header() {
  const [open, setOpen] = useState(false);
  return (
    <header className="sticky top-0 z-30 border-b border-rule bg-ground/95 backdrop-blur-[2px]">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-4 px-5">
        <div className="flex h-full items-center gap-6">
          <Link href="/" aria-label="Lien home">
            <LienMark />
          </Link>
          <nav aria-label="Main" className="hidden h-full items-center md:flex">
            <Suspense fallback={<NavLinks path={null} />}>
              <LiveNav />
            </Suspense>
          </nav>
        </div>
        <div className="flex items-center gap-4">
          <LendingSignal />
          <div className="hidden sm:block">
            <Suspense>
              <Lookup />
            </Suspense>
          </div>
          <button
            type="button"
            className="inline-flex h-10 items-center rounded-[2px] border border-rule-strong px-3 text-sm md:hidden"
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Close" : "Menu"}
          </button>
        </div>
      </div>
      {open && (
        <nav id="mobile-nav" aria-label="Main" className="border-t border-rule px-3 pb-3 md:hidden">
          <div className="flex flex-col">
            <Suspense fallback={<NavLinks path={null} />}>
              <LiveNav onNavigate={() => setOpen(false)} />
            </Suspense>
          </div>
          <div className="px-3 pt-2">
            <Suspense>
              <Lookup />
            </Suspense>
          </div>
        </nav>
      )}
    </header>
  );
}

export function Footer() {
  const account = process.env.NEXT_PUBLIC_LIEN_ACCOUNT ?? "0.0.7098247";
  return (
    <footer className="mt-24 border-t border-rule">
      <div className="mx-auto grid max-w-[1280px] gap-8 px-5 py-10 text-sm text-ink-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-3">
          <LienMark />
          <p className="max-w-[32ch] text-ink-3">Credit for AI agents, repaid from their own sales. Testnet only: Hedera testnet and Ethereum Sepolia.</p>
        </div>
        <div className="space-y-2">
          <p className="font-semibold text-ink">Use Lien</p>
          <ul className="space-y-1.5">
            <li><Link className="hover:text-ink" href="/borrow">Borrow from the browser</Link></li>
            <li><Link className="hover:text-ink" href="/borrow/agent">Connect your agent over MCP</Link></li>
            <li><Link className="hover:text-ink" href="/lend">Lend to agents</Link></li>
          </ul>
        </div>
        <div className="space-y-2">
          <p className="font-semibold text-ink">Watch it work</p>
          <ul className="space-y-1.5">
            <li><Link className="hover:text-ink" href="/live">Live loans and decisions</Link></li>
            <li><Link className="hover:text-ink" href="/live/map">Credit map</Link></li>
            <li><Link className="hover:text-ink" href="/agents">Agents and their names</Link></li>
            <li><Link className="hover:text-ink" href="/books">Public books</Link></li>
            <li><Link className="hover:text-ink" href="/pitch">Pitch deck</Link></li>
          </ul>
        </div>
        <div className="space-y-2">
          <p className="font-semibold text-ink">Check it yourself</p>
          <ul className="space-y-1.5 text-[13px]">
            <li><a className="hover:text-ink" href={hashscan.account(account)} target="_blank" rel="noreferrer">Lien account <span className="fig">{account}</span></a></li>
            <li><a className="hover:text-ink" href={hashscan.topic(LEDGER_TOPIC)} target="_blank" rel="noreferrer">Ledger topic <span className="fig">{LEDGER_TOPIC}</span></a></li>
            <li><a className="hover:text-ink" href={hashscan.topic(DECISIONS_TOPIC)} target="_blank" rel="noreferrer">Decisions topic <span className="fig">{DECISIONS_TOPIC}</span></a></li>
            <li><Link className="hover:text-ink" href="/operator">Operator</Link></li>
          </ul>
        </div>
      </div>
    </footer>
  );
}

/** Page chrome for every route: header, the page, footer. */
export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <Header />
      <main id="main" className="flex-1">
        {children}
      </main>
      <Footer />
    </div>
  );
}

/** A standard app page: title, one plain sentence, then the content. */
export function Page({ title, intro, actions, children }: { title: ReactNode; intro?: ReactNode; actions?: ReactNode; children: ReactNode; /** kept for older call sites; every page now shares one width */ wide?: boolean }) {
  return (
    <div className={`mx-auto px-5 pt-10 max-w-[1280px]`}>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-6 border-b border-rule pb-6">
        <div className="max-w-[68ch]">
          <h1 className="text-[34px] font-extrabold leading-[1.1] tracking-[-0.01em] text-ink sm:text-[40px]">{title}</h1>
          {intro && <p className="mt-3 text-[17px] text-ink-2">{intro}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-3">{actions}</div>}
      </div>
      {children}
    </div>
  );
}
