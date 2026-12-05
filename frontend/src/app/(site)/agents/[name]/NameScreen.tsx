"use client";

import Link from "next/link";
import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, type Application, type Borrower, type Loan, type NameView } from "@/lib/api";
import { ago, ensApp, etherscan, hashscan, pct, prettyReason, usdc, utc } from "@/lib/format";
import { RepayBar } from "@/components/Loans";
import { Ext, Failed, Hash, Mark, Panel, Rows, Skeleton, Tier } from "@/components/ui";
import { Lock, Unlock } from "@/components/icons";
import { TrackMap } from "@/components/TrackMap";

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
          ["description", <span key="d" className="text-ink-2">{data.description ?? "—"}</span>],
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

/** One loan in a line: its terms and how much is repaid. The route above shows where it stands. */
function LoanRow({ loan }: { loan: Loan }) {
  const overdue = loan.status === "open" && loan.dueAt < Date.now() / 1000;
  return (
    <div className="border-b border-rule py-3 last:border-b-0">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="text-ink-2">
          Loan <span className="fig">#{loan.loanId}</span>
        </span>
        <Mark state={overdue ? "overdue" : loan.status} />
        <span>
          <span className="fig">{usdc(loan.principal)}</span> USDC
        </span>
        <span className="text-ink-3">
          fee <span className="fig text-ink-2">{usdc(loan.interest)}</span>, share <span className="fig text-ink-2">{pct(loan.shareBps)}</span> (<span className="fig text-ink-2">{pct(loan.defaultShareBps)}</span> after due), due{" "}
          <span className="fig text-ink-2" title={utc(loan.dueAt)}>{ago(loan.dueAt)}</span>
        </span>
        {loan.onTime !== null && <span className="text-xs text-ink-3">{loan.onTime ? "repaid on time" : "repaid late"}</span>}
      </div>
      <RepayBar repaid={loan.repaid} debt={loan.debt} />
    </div>
  );
}

function Evidence({ app, loan }: { app: Application; loan?: Loan }) {
  // on a first loan Lien adds a one-time setup fee to the debt and raises the share to match
  const fee = loan && app.terms ? BigInt(loan.debt) - BigInt(app.terms.debt) : 0n;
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
            decided <span className="fig text-bone">{usdc(app.terms.principal)}</span> USDC at <span className="fig text-bone">{pct(app.terms.shareBps)}</span> of each payment
          </span>
        )}
        {app.terms && loan && fee > 0n && loan.shareBps !== app.terms.shareBps && (
          <span className="basis-full text-ink-2">
            The loan repays at <span className="fig text-ink">{pct(loan.shareBps)}</span>: a one-time setup fee of <span className="fig text-ink">{usdc(fee.toString())}</span> USDC (the gas for deploying this agent&rsquo;s split) was added to its first loan, and the share rose so the debt still clears in the same time.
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

  const records = useQuery({ queryKey: ["name", name], queryFn: () => api<NameView>(`/names/${name}`), refetchInterval: 20_000 });
  const b = borrowers.data?.find((x) => x.ensName === name);
  const myLoans = (loans.data ?? []).filter((l) => l.ensName === name && l.status !== "cancelled");
  const myApps = (apps.data ?? []).filter((a) => a.ensName === name);

  return (
    <div className="mx-auto max-w-[1280px] px-5 pt-10">
      <section className="mb-8 flex flex-wrap items-end justify-between gap-6 border-b border-rule pb-6">
        <div>
          <h1 className="fig text-[30px] font-bold text-ink sm:text-[36px]">{name}</h1>
          {records.data?.description && <p className="mt-2 max-w-[60ch] text-[18px] text-ink">{records.data.description}</p>}
          <p className="mt-2 text-[16px] text-ink-2">
            {b ? (
              <>
                Borrower since <span className="fig">{utc(b.since)}</span>, Hedera account{" "}
                <Ext href={hashscan.account(b.hederaAccount)}>
                  <span className="fig">{b.hederaAccount}</span>
                </Ext>
              </>
            ) : borrowers.isPending ? (
              "Loading…"
            ) : (
              <>
                Not a Lien borrower yet. Its ENS records are below; an agent registers over MCP or from{" "}
                <Link href="/borrow" className="font-semibold text-ink underline decoration-rule-strong">
                  Borrow
                </Link>
                .
              </>
            )}
          </p>
        </div>
        {b && (
          <div className="flex items-center gap-3">
            <span className="text-ink-2">Credit tier</span>
            <Tier tier={b.tier} />
            <span className="text-sm text-ink-2">
              <span className="fig">{b.points}</span> pts, <span className="fig">{b.onTime}</span> on time, <span className="fig">{b.late}</span> late, <span className="fig">{b.defaults}</span> defaults
            </span>
          </div>
        )}
      </section>

      {myLoans.some((l) => l.openedAt) && (
        <section className="mb-10" aria-label="Where this agent's loan stands">
          <TrackMap ensName={name} />
        </section>
      )}

      <div className="mosaic">
      <Panel title="ENS name, live from the Universal Resolver" span={6}>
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
        {loans.isPending ? <Skeleton /> : myLoans.length ? myLoans.map((l) => <LoanRow key={l.loanId} loan={l} />) : <p className="text-sm text-bone-3">No loans for this name.</p>}
      </Panel>

      <Panel title={`Credit decisions (${myApps.length})`} span={12}>
        {apps.isPending ? <Skeleton /> : apps.error ? <Failed error={apps.error} what="decisions" /> : myApps.length ? myApps.map((a) => <Evidence key={a.id} app={a} loan={myLoans.find((l) => l.loanId === a.loanId)} />) : <p className="text-sm text-bone-3">No applications from this name.</p>}
      </Panel>
      </div>
    </div>
  );
}

export { ApiError };
