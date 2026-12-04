"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Stats } from "@/lib/api";
import { hashscan } from "@/lib/format";

export const SCREENS = [
  { key: "F1", name: "Overview", href: "/terminal", word: "overview" },
  { key: "F2", name: "Loans", href: "/terminal/loans", word: "loans" },
  { key: "F3", name: "Credit map", href: "/terminal/map", word: "map" },
  { key: "F4", name: "ENS fleet", href: "/terminal/fleet", word: "fleet" },
  { key: "F5", name: "Books", href: "/terminal/books", word: "books" },
  { key: "F6", name: "Borrow", href: "/terminal/borrow", word: "borrow" },
  { key: "F7", name: "Connect agent", href: "/terminal/connect", word: "connect" },
  { key: "F8", name: "Owner", href: "/terminal/owner", word: "owner" },
] as const;

/** Where a command goes: a name, a loan id, a Hedera account, or a screen word. */
export function routeCommand(raw: string): { href: string; external?: boolean } | null {
  const q = raw.trim().toLowerCase().replace(/^<lien>\s*/, "");
  if (!q) return null;
  const screen = SCREENS.find((s) => s.word === q || s.key.toLowerCase() === q);
  if (screen) return { href: screen.href };
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/.test(q)) return { href: `/terminal/name/${q}` };
  if (/^[a-z0-9-]+$/.test(q) && !/^\d+$/.test(q)) return { href: `/terminal/name/${q}.eth` };
  if (/^\d{10,}$/.test(q)) return { href: `/terminal/loans?loan=${q}` };
  if (/^0\.0\.\d+$/.test(q)) return { href: hashscan.account(q), external: true };
  return null;
}

/** The command line: type a name, a loan id, an account or a screen, then GO. */
export function CommandBar({ action, autoFocus = false, large = false }: { action?: ReactNode; autoFocus?: boolean; large?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && ["INPUT", "TEXTAREA"].includes(e.target.tagName);
      if (e.key === "/" && !typing) {
        e.preventDefault();
        input.current?.focus();
      }
      if (e.altKey && /^[1-8]$/.test(e.key)) {
        e.preventDefault();
        router.push(SCREENS[Number(e.key) - 1].href);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const go = () => {
    const r = routeCommand(value);
    if (!r) {
      setError(`Unknown command "${value}". Try a name (shop.eth), a loan id, an account (0.0.123) or a screen (map, fleet, books).`);
      return;
    }
    setError(null);
    if (r.external) window.open(r.href, "_blank", "noreferrer");
    else router.push(r.href);
    setValue("");
  };

  return (
    <div className="w-full">
      <form
        className={`flex items-stretch border border-rule-strong bg-ground focus-within:border-amber ${large ? "h-14" : "h-11"}`}
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
        role="search"
      >
        <label htmlFor="cmd" className={`fig flex items-center border-r border-rule px-3 text-amber ${large ? "text-base" : "text-sm"}`}>
          &lt;LIEN&gt;
        </label>
        <input
          id="cmd"
          ref={input}
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="name.eth · loan id · 0.0.account · map · fleet · books"
          autoComplete="off"
          spellCheck={false}
          className={`fig min-w-0 flex-1 bg-transparent px-3 text-bone outline-none placeholder:text-bone-3 ${large ? "text-lg" : "text-sm"}`}
          aria-describedby={error ? "cmd-error" : undefined}
        />
        <kbd className="fig hidden items-center px-2 text-xs text-bone-3 sm:flex" aria-hidden>
          /
        </kbd>
        <button type="submit" className={`fig border-l border-rule px-4 font-semibold text-amber hover:bg-amber hover:text-ground ${large ? "text-base" : "text-sm"}`}>
          GO
        </button>
        {action}
      </form>
      {error && (
        <p id="cmd-error" role="alert" className="fig mt-1 text-xs text-red">
          {error}
        </p>
      )}
    </div>
  );
}

/** Live status strip: network, Lien's account, lending state. */
function StatusStrip() {
  const { data } = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/stats"), refetchInterval: 15_000 });
  const account = process.env.NEXT_PUBLIC_LIEN_ACCOUNT ?? "0.0.7098247";
  return (
    <div className="fig flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] uppercase tracking-wider text-bone-3">
      <span>
        hedera <span className="text-bone-2">testnet</span>
      </span>
      <span>
        ens <span className="text-bone-2">sepolia v2</span>
      </span>
      <a className="hover:text-amber" href={hashscan.account(account)} target="_blank" rel="noreferrer">
        lien <span className="text-bone-2">{account}</span>
      </a>
      <span>
        lending{" "}
        {data ? (
          data.frozen ? <span className="text-red">frozen</span> : <span className="text-amber">open</span>
        ) : (
          <span className="text-bone-2">…</span>
        )}
      </span>
    </div>
  );
}

/** The F-key row. `path` is null while the current path streams in (prerendered shell). */
function ScreenNav({ path }: { path: string | null }) {
  return (
    <nav aria-label="Screens" className="border-t border-rule">
      <ul className="mx-auto flex max-w-[1600px] overflow-x-auto px-4">
        {SCREENS.map((s, i) => {
          const active = path !== null && (s.href === "/terminal" ? path === "/terminal" : path.startsWith(s.href));
          return (
            <li key={s.key}>
              <Link
                href={s.href}
                aria-current={active ? "page" : undefined}
                title={`Alt+${i + 1}`}
                className={`fig flex h-9 items-center gap-2 whitespace-nowrap border-r border-rule px-3 text-xs uppercase tracking-wider transition-colors ${
                  active ? "bg-amber text-ground" : "text-bone-2 hover:bg-panel-2 hover:text-bone"
                }`}
              >
                <span className={active ? "text-ground/70" : "text-amber"}>{s.key}</span>
                {s.name}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function LiveScreenNav() {
  return <ScreenNav path={usePathname()} />;
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-rule bg-panel">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-2 px-4 py-3">
          <div className="flex items-center justify-between gap-4">
            <Link href="/" className="flex items-baseline gap-2" aria-label="Lien home">
              <span className="font-display text-lg font-bold tracking-tight [font-stretch:125%]">LIEN</span>
              <span className="label hidden sm:inline">credit terminal</span>
            </Link>
            <StatusStrip />
          </div>
          <CommandBar />
        </div>
        <Suspense fallback={<ScreenNav path={null} />}>
          <LiveScreenNav />
        </Suspense>
      </header>
      <main id="main" className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-4">
        {children}
      </main>
      <footer className="border-t border-rule">
        <div className="fig mx-auto flex max-w-[1600px] flex-wrap justify-between gap-2 px-4 py-3 text-[11px] uppercase tracking-wider text-bone-3">
          <span>every figure links to its transaction</span>
          <span>alt+1…8 screens · / command</span>
        </div>
      </footer>
    </div>
  );
}
