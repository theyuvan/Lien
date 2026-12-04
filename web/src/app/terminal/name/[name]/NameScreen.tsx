"use client";

import Link from "next/link";
import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, type Application, type Borrower, type Loan, type NameView, type Status } from "@/lib/api";
import { ago, ensApp, etherscan, hashscan, pct, prettyReason, usdc, utc } from "@/lib/format";
import { RepayBar } from "@/components/Loans";
import { Ext, Failed, Hash, Mark, Panel, Rows, Skeleton, Tier } from "@/components/ui";
import { Lock, Unlock } from "@/components/icons";

function NameRecords({ name }: { name: string }) {
  const { data, error, isPending } = useQuery({ queryKey: ["name", name], queryFn: () => api<NameView>(`/names/${name}`), refetchInterval: 20_000 });
  if (isPending) return <Skeleton lines={6} />;
  if (error) return <Failed error={error} what="ENS records" />;
  const locked = data.lockedByVault;
  return (
    <>
      <p className={`mb-3 flex items-center gap-2 text-sm ${locked ? "text-amber" : "text-bone-2"}`}>
        {locked ? <Lock /> : <Unlock />}
        {locked
          ? "Held by the Lien vault. Its Hedera payment address is pinned to the split until the loan is repaid."
          : data.owner
            ? "Owned by the agent. Nothing is locked."
            : "This name is not registered on Sepolia ENSv2."}
      </p>
      <Rows
        rows={[
          ["name", <Ext key="n" href={ensApp(name)}>{name}</Ext>],
          ["owner", <Hash key="o" value={data.owner} href={data.owner ? etherscan.address(data.owner) : undefined} />],
          ["resolver", <Hash key="r" value={data.resolver} href={data.resolver ? etherscan.address(data.resolver) : undefined} />],
          ["pays to (ENSIP-11, Hedera)", <Hash key="p" value={data.hederaPaymentAddress} />],
          ["lien.status", data.lienStatus ? <Mark key="s" state={data.lienStatus} /> : <span className="text-bone-3">—</span>],
          ["lien.loan", <span key="l" className="fig">{data.lienLoan ?? "—"}</span>],
          ["agent-endpoint[mcp]", <span key="m" className="fig break-all text-bone-2">{data.mcp ?? "—"}</span>],
        ]}
      />
    </>
  );
}

function LoanLifecycle({ loan }: { loan: Loan }) {
  const { data } = useQuery({ queryKey: ["status", loan.loanId], queryFn: () => api<Status>(`/loans/${loan.loanId}`), refetchInterval: 15_000 });
  const overdue = loan.status === "open" && loan.dueAt < Date.now() / 1000;
  const steps: [string, boolean, string][] = [
    ["offered", true, ""],
    ["name locked", !!data?.vault && ["Locked", "Released", "Seized"].includes(data.vault.status), data?.vault?.status ?? ""],
    ["disbursed", loan.openedAt !== null, loan.openedAt ? ago(loan.openedAt) : ""],
    ["repaying", Number(loan.repaid) > 0, `${usdc(loan.repaid, 4)} of ${usdc(loan.debt, 4)}`],
    ["repaid", loan.status === "closed" || loan.status === "repaid", loan.closedAt ? ago(loan.closedAt) : ""],
    ["name released", data?.vault?.status === "Released", ""],
  ];
  return (
    <div className="border-b border-rule py-3 last:border-b-0">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="fig text-bone-2">loan {loan.loanId}</span>
        <Mark state={overdue ? "overdue" : loan.status} />
        <span className="fig">{usdc(loan.principal)} USDC</span>
        <span className="text-bone-3">
          fee <span className="fig text-bone-2">{usdc(loan.interest)}</span> · share <span className="fig text-bone-2">{pct(loan.shareBps)}</span>, <span className="fig text-bone-2">{pct(loan.defaultShareBps)}</span> after due · due <span className="fig text-bone-2" title={utc(loan.dueAt)}>{ago(loan.dueAt)}</span>
        </span>
        {loan.onTime !== null && <span className="text-xs text-bone-3">{loan.onTime ? "repaid on time" : "repaid late"}</span>}
      </div>
      <ol className="grid grid-cols-2 gap-px bg-rule sm:grid-cols-3 xl:grid-cols-6">
        {steps.map(([label, done, note], i) => (
          <li key={label} className={`flex flex-col gap-1 bg-panel p-2 ${done ? "" : "opacity-50"}`}>
            <span className={`fig text-[11px] uppercase tracking-wider ${done ? (i === steps.findLastIndex((s) => s[1]) ? "text-amber" : "text-bone") : "text-bone-3"}`}>
              {String(i + 1).padStart(2, "0")} {label}
            </span>
            <span className="fig text-xs text-bone-3">{note || (done ? "done" : "waiting")}</span>
          </li>
        ))}
      </ol>
      <div className="mt-2">
        <RepayBar repaid={loan.repaid} debt={loan.debt} />
      </div>
    </div>
  );
}

function Evidence({ app }: { app: Application }) {
  const ev = app.evidence as {
    revenue?: { r7: string; payers: number; hhi: number; cv: number; excludedSelfFunded: string };
    selfFunding?: { flagged?: string[]; independentPayers?: number; payersTraced?: number };
  };
  const r = ev.revenue;
  return (
    <div className="border-b border-rule py-3 last:border-b-0">
      <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
        <Mark state={app.status} />
        <span className="fig text-bone-3">{ago(app.at)}</span>
        {app.terms && (
          <span className="text-bone-2">
            offered <span className="fig text-bone">{usdc(app.terms.principal)}</span> USDC at <span className="fig text-bone">{pct(app.terms.shareBps)}</span> of each payment
          </span>
        )}
      </div>
      {r && (
        <div className="mb-2 grid grid-cols-2 gap-px bg-rule text-sm sm:grid-cols-5">
          {[
            ["clean revenue 7d", `${usdc(r.r7, 4)}`],
            ["independent payers", String(r.payers)],
            ["concentration HHI", r.hhi.toFixed(2)],
            ["volatility CV", r.cv.toFixed(2)],
            ["thrown out", `${usdc(r.excludedSelfFunded, 4)}`],
          ].map(([k, v]) => (
            <div key={k} className="bg-panel p-2">
              <div className={`fig ${k === "thrown out" && Number(r.excludedSelfFunded) > 0 ? "text-red" : ""}`}>{v}</div>
              <div className="label">{k}</div>
            </div>
          ))}
        </div>
      )}
      <ul className="space-y-0.5 text-sm">
        {app.reasons.map((reason, i) => (
          <li key={i} className={`${/funded by the borrower|shares funder|created together/.test(reason) ? "text-red" : reason.startsWith("LLM") ? "text-bone-2" : "text-bone-3"}`}>
            <span className="fig mr-2 text-bone-3">›</span>
            {prettyReason(reason)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function NameScreen({ params }: { params: Promise<{ name: string }> }) {
  const { name: raw } = use(params);
  const name = decodeURIComponent(raw).toLowerCase();
  const borrowers = useQuery({ queryKey: ["borrowers"], queryFn: () => api<Borrower[]>("/borrowers"), refetchInterval: 20_000 });
  const loans = useQuery({ queryKey: ["loans"], queryFn: () => api<Loan[]>("/loans"), refetchInterval: 10_000 });
  const apps = useQuery({ queryKey: ["applications"], queryFn: () => api<Application[]>("/applications"), refetchInterval: 15_000 });

  const b = borrowers.data?.find((x) => x.ensName === name);
  const myLoans = (loans.data ?? []).filter((l) => l.ensName === name && l.status !== "cancelled");
  const myApps = (apps.data ?? []).filter((a) => a.ensName === name);

  return (
    <div className="mosaic">
      <section className="col-span-12 flex flex-wrap items-end justify-between gap-4 p-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight [font-stretch:112%]">{name}</h1>
          <p className="mt-1 text-sm text-bone-2">
            {b ? (
              <>
                Borrower since <span className="fig">{utc(b.since)}</span> · Hedera account{" "}
                <Ext href={hashscan.account(b.hederaAccount)}>
                  <span className="fig">{b.hederaAccount}</span>
                </Ext>
              </>
            ) : borrowers.isPending ? (
              "Loading…"
            ) : (
              <>
                Not a Lien borrower yet. Its ENS records are below; an agent registers over MCP or from{" "}
                <Link href="/terminal/borrow" className="text-amber underline">
                  Borrow
                </Link>
                .
              </>
            )}
          </p>
        </div>
        {b && (
          <div className="flex items-center gap-3">
            <span className="label">credit tier</span>
            <Tier tier={b.tier} />
            <span className="fig text-sm text-bone-2">
              {b.points} pts · {b.onTime} on time · {b.late} late · {b.defaults} defaults
            </span>
          </div>
        )}
      </section>

      <Panel title="ENS name · live from the Universal Resolver" span={6}>
        <NameRecords name={name} />
      </Panel>
      <Panel title="Split and credit name" span={6}>
        {b ? (
          <Rows
            rows={[
              ["split contract (x402 payTo)", <Ext key="s" href={hashscan.contract(b.split.contractId)}><span className="fig">{b.split.contractId}</span></Ext>],
              ["split EVM address", <Hash key="e" value={b.split.evm} />],
              ["borrower EVM", <Hash key="b" value={b.evm} href={etherscan.address(b.evm)} />],
              ["credit name", <Ext key="f" href={ensApp(b.fleetName)}><span className="fig">{b.fleetName}</span></Ext>],
              ["fleet state", <Mark key="fs" state={b.fleetState === "present" ? "active" : b.fleetState} />],
            ]}
          />
        ) : borrowers.error ? (
          <Failed error={borrowers.error} what="borrowers" />
        ) : (
          <p className="text-sm text-bone-3">No split yet.</p>
        )}
      </Panel>

      <Panel title={`Loans (${myLoans.length})`} span={12}>
        {loans.isPending ? <Skeleton /> : myLoans.length ? myLoans.map((l) => <LoanLifecycle key={l.loanId} loan={l} />) : <p className="text-sm text-bone-3">No loans for this name.</p>}
      </Panel>

      <Panel title={`Credit decisions (${myApps.length})`} span={12}>
        {apps.isPending ? <Skeleton /> : apps.error ? <Failed error={apps.error} what="decisions" /> : myApps.length ? myApps.map((a) => <Evidence key={a.id} app={a} />) : <p className="text-sm text-bone-3">No applications from this name.</p>}
      </Panel>
    </div>
  );
}

export { ApiError };
