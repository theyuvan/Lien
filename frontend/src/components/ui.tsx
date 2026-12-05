"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { MIRROR } from "@/lib/api";
import { etherscan, hashscan, short } from "@/lib/format";
import { ArrowOut, Check, Copy } from "./icons";

/**
 * A section of a page: a plain heading and its content inside one hairline plate. `span` is
 * columns of 12 when the section sits in a grid.
 */
export function Panel({
  title,
  span = 12,
  aside,
  children,
  className = "",
  pad = true,
}: {
  title?: ReactNode;
  span?: number;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  pad?: boolean;
}) {
  const spanClass: Record<number, string> = {
    3: "col-span-12 md:col-span-6 xl:col-span-3",
    4: "col-span-12 md:col-span-6 xl:col-span-4",
    5: "col-span-12 xl:col-span-5",
    6: "col-span-12 xl:col-span-6",
    7: "col-span-12 xl:col-span-7",
    8: "col-span-12 xl:col-span-8",
    9: "col-span-12 xl:col-span-9",
    12: "col-span-12",
  };
  return (
    <section className={`${spanClass[span] ?? "col-span-12"} flex min-w-0 flex-col ${className}`}>
      {title !== undefined && (
        <header className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-rule px-4 py-2">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          {aside && <div className="flex items-center gap-3 text-sm text-ink-3">{aside}</div>}
        </header>
      )}
      <div className={`flex-1 ${pad ? "p-4" : ""}`}>{children}</div>
    </section>
  );
}

/** Label/value pairs in ruled rows. */
export function Rows({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="divide-y divide-rule">
      {rows.map(([k, v], i) => (
        <div key={i} className="grid grid-cols-[minmax(7rem,38%)_1fr] items-baseline gap-3 py-2">
          <dt className="label">{k}</dt>
          <dd className="min-w-0 break-words text-[15px]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A figure: number large, its name beneath. */
export function Figure({ value, name, tone = "rest" }: { value: ReactNode; name: string; tone?: "rest" | "live" | "fail" }) {
  const color = tone === "live" ? "text-lit" : tone === "fail" ? "text-stop" : "text-ink";
  return (
    <div className="flex flex-col justify-between gap-1.5 p-4">
      <span className={`fig text-2xl leading-none ${color}`}>{value}</span>
      <span className="label">{name}</span>
    </div>
  );
}

const LIVE_STATES = ["open", "locked", "active", "offered", "pending-owner", "awaiting-lock", "approve", "spawn", "regrow", "received", "expected", "repaying"];
const STOP_STATES = ["declined", "decline", "defaulted", "overdue", "seized", "flagged", "expired", "cancelled", "prune", "pruned"];

/** State as a signal plate: yellow while live, white at rest, red on a stop. */
export function Mark({ state }: { state: string }) {
  const s = state.toLowerCase();
  const live = LIVE_STATES.includes(s);
  const fail = STOP_STATES.includes(s);
  const look = live ? "border-lit/70 text-lit" : fail ? "border-stop/70 text-stop" : "border-rule-strong text-ink-2";
  const dot = live ? "bg-lit" : fail ? "bg-stop" : "bg-ink-3";
  return (
    <span className={`inline-flex h-6 items-center gap-1.5 rounded-[2px] border px-2 text-[13px] font-medium ${look}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} aria-hidden />
      {s.replace(/-/g, " ")}
    </span>
  );
}

export function Tier({ tier }: { tier: string | null | undefined }) {
  if (!tier) return <span className="text-ink-3">—</span>;
  const color = tier === "A" || tier === "B" ? "bg-lit text-ground" : tier === "D" ? "border border-rule-strong text-ink-2" : "bg-ink text-ground";
  return <span className={`fig inline-flex h-6 w-6 items-center justify-center rounded-[2px] text-xs font-semibold ${color}`} title={`credit tier ${tier}`}>{tier}</span>;
}

export function Ext({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`group inline-flex items-center gap-1 text-ink underline decoration-rule-strong hover:text-lit hover:decoration-lit ${className}`}>
      {children}
      <ArrowOut className="shrink-0 text-bone-3 group-hover:-translate-y-px group-hover:translate-x-px group-hover:text-amber" />
    </a>
  );
}

/** A hash or address you can copy, optionally linked. */
export function Hash({ value, href, head = 6, tail = 4 }: { value: string | null | undefined; href?: string; head?: number; tail?: number }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className="text-bone-3">—</span>;
  const text = <span className="fig">{short(value, head, tail)}</span>;
  return (
    <span className="inline-flex items-center gap-3 sm:gap-1.5">
      {href ? <Ext href={href}>{text}</Ext> : text}
      <button
        type="button"
        aria-label={copied ? "Copied" : `Copy ${value}`}
        title={value}
        onClick={() => {
          void navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
        className="inline-flex h-9 w-9 items-center justify-center text-bone-3 hover:text-amber sm:h-6 sm:w-6"
      >
        {copied ? <Check /> : <Copy />}
      </button>
    </span>
  );
}

/**
 * Link to a Hedera transaction on HashScan. Ledger entries carry either an EVM hash (0x…) or a
 * Hedera tx id (0.0.x@s.n); both are resolved through the mirror node to the consensus timestamp
 * HashScan addresses transactions by.
 */
export function HederaTx({ tx, label }: { tx: string | null | undefined; label?: string }) {
  const { data } = useQuery({
    queryKey: ["hedera-ts", tx],
    enabled: !!tx,
    staleTime: Infinity,
    queryFn: async () => {
      if (!tx) return null;
      if (tx.startsWith("0x")) {
        const r = await fetch(`${MIRROR}/api/v1/contracts/results/${tx}`);
        return r.ok ? ((await r.json()) as { timestamp: string }).timestamp : null;
      }
      const [acct, ts] = tx.split("@");
      const r = await fetch(`${MIRROR}/api/v1/transactions/${acct}-${ts.replace(".", "-")}`);
      if (!r.ok) return null;
      return ((await r.json()) as { transactions: { consensus_timestamp: string }[] }).transactions[0]?.consensus_timestamp ?? null;
    },
  });
  if (!tx) return <span className="text-bone-3">—</span>;
  const text = label ?? short(tx, 8, 4);
  return data ? <Ext href={hashscan.tx(data)}><span className="fig">{text}</span></Ext> : <span className="fig text-bone-2" title={tx}>{text}</span>;
}

export const SepoliaTx = ({ hash, label }: { hash: string | null | undefined; label?: string }) =>
  hash ? (
    <Ext href={etherscan.tx(hash)}>
      <span className="fig">{label ?? short(hash, 8, 4)}</span>
    </Ext>
  ) : (
    <span className="text-bone-3">—</span>
  );

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="aspect h-4 bg-panel-2" style={{ width: `${90 - i * 13}%` }} />
      ))}
    </div>
  );
}

export function Failed({ error, what }: { error: unknown; what: string }) {
  return (
    <p className="text-sm text-red">
      Could not load {what}: {(error as Error)?.message ?? "unknown error"}. Is the Lien API reachable?
    </p>
  );
}

export function Button({
  children,
  onClick,
  disabled,
  busy,
  kind = "primary",
  type = "button",
  size = "md",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  kind?: "primary" | "secondary" | "danger";
  type?: "button" | "submit";
  size?: "md" | "lg";
}) {
  const look =
    kind === "primary"
      ? "bg-lit text-ground hover:bg-[#f6cf6d] active:bg-lit-2 disabled:bg-panel-2 disabled:text-ink-3 disabled:opacity-100"
      : kind === "danger"
        ? "border border-stop/70 text-stop hover:bg-stop/10"
        : "border border-rule-strong text-ink hover:border-ink-2";
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || busy}
      className={`inline-flex items-center justify-center gap-2 rounded-[2px] font-semibold transition-[background,color,border-color] duration-100 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40 ${size === "lg" ? "h-12 px-6 text-[17px]" : "h-10 px-4 text-[15px]"} ${look}`}
    >
      {busy && <span className="cursor !h-3 !w-1.5" aria-hidden />}
      {children}
    </button>
  );
}
