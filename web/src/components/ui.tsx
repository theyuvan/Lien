"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { MIRROR } from "@/lib/api";
import { etherscan, hashscan, short } from "@/lib/format";
import { ArrowOut, Check, Copy } from "./icons";

/** A module in the mosaic: a ruled title row, then its content. `span` is columns of 12. */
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
    <section className={`${spanClass[span] ?? "col-span-12"} flex flex-col ${className}`}>
      {title !== undefined && (
        <header className="flex h-9 items-center justify-between gap-3 border-b border-rule px-3">
          <h2 className="label !text-bone-2">{title}</h2>
          {aside && <div className="flex items-center gap-3 text-xs text-bone-3">{aside}</div>}
        </header>
      )}
      <div className={`flex-1 ${pad ? "p-3" : ""}`}>{children}</div>
    </section>
  );
}

/** Label/value pairs in ruled rows. */
export function Rows({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="divide-y divide-rule">
      {rows.map(([k, v], i) => (
        <div key={i} className="grid grid-cols-[minmax(7rem,38%)_1fr] items-baseline gap-3 py-1.5">
          <dt className="label">{k}</dt>
          <dd className="min-w-0 break-words text-sm">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A figure in a ruled cell: number large, its name small beneath. */
export function Figure({ value, name, tone = "rest" }: { value: ReactNode; name: string; tone?: "rest" | "live" | "fail" }) {
  const color = tone === "live" ? "text-amber" : tone === "fail" ? "text-red" : "text-bone";
  return (
    <div className="flex flex-col justify-between gap-2 p-3">
      <span className={`fig text-2xl leading-none ${color}`}>{value}</span>
      <span className="label">{name}</span>
    </div>
  );
}

/** State as a mark: amber when live, bone at rest, red on failure. */
export function Mark({ state }: { state: string }) {
  const s = state.toLowerCase();
  const live = ["open", "locked", "active", "offered", "pending-owner", "awaiting-lock", "approve", "spawn", "regrow", "received", "expected"].includes(s);
  const fail = ["declined", "decline", "defaulted", "overdue", "seized", "flagged", "expired", "cancelled", "prune", "pruned"].includes(s);
  const color = live ? "text-amber border-amber/60" : fail ? "text-red border-red/60" : "text-bone-2 border-rule-strong";
  return <span className={`fig inline-flex h-5 items-center border px-1.5 text-[11px] uppercase tracking-wider ${color}`}>{s.replace(/-/g, " ")}</span>;
}

export function Tier({ tier }: { tier: string | null | undefined }) {
  if (!tier) return <span className="text-bone-3">—</span>;
  const color = tier === "A" || tier === "B" ? "bg-amber text-ground" : tier === "D" ? "border border-rule-strong text-bone-2" : "bg-bone text-ground";
  return <span className={`fig inline-flex h-5 w-5 items-center justify-center text-xs font-semibold ${color}`}>{tier}</span>;
}

export function Ext({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`group inline-flex items-center gap-1 text-bone underline decoration-rule-strong hover:text-amber hover:decoration-amber ${className}`}>
      {children}
      <ArrowOut className="shrink-0 text-bone-3 transition-transform duration-150 group-hover:-translate-y-px group-hover:translate-x-px group-hover:text-amber" />
    </a>
  );
}

/** A hash or address you can copy, optionally linked. */
export function Hash({ value, href, head = 6, tail = 4 }: { value: string | null | undefined; href?: string; head?: number; tail?: number }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className="text-bone-3">—</span>;
  const text = <span className="fig">{short(value, head, tail)}</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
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
        className="inline-flex h-6 w-6 items-center justify-center text-bone-3 hover:text-amber"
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
        <div key={i} className="h-4 animate-pulse bg-panel-2" style={{ width: `${90 - i * 13}%` }} />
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
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  busy?: boolean;
  kind?: "primary" | "secondary" | "danger";
  type?: "button" | "submit";
}) {
  const look =
    kind === "primary"
      ? "bg-amber text-ground hover:bg-[#ffc233] active:bg-amber-2"
      : kind === "danger"
        ? "border border-red/70 text-red hover:bg-red/10"
        : "border border-rule-strong text-bone hover:border-amber hover:text-amber";
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || busy}
      className={`fig inline-flex h-9 items-center justify-center gap-2 px-4 text-[13px] font-medium uppercase tracking-wider transition-[background,color,border-color,transform] duration-150 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40 ${look}`}
    >
      {busy && <span className="cursor !h-3 !w-2" aria-hidden />}
      {children}
    </button>
  );
}
