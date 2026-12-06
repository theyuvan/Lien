"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { decodeEventLog, parseAbi, parseUnits, type Address, type Hex } from "viem";
import { hederaTestnet } from "viem/chains";
import { useConnect, useConnection, useConnectors, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { api, type LienConfig } from "@/lib/api";
import { ago, hashscan, usdc, utc } from "@/lib/format";
import { Page } from "@/components/Shell";
import { Button, Ext, Failed, Hash, Skeleton } from "@/components/ui";

interface PoolInfo {
  enabled: boolean;
  note?: string;
  pool?: string;
  totalUsdc?: string;
  juniorUsdc?: string;
  seniorUsdc?: string;
  lentUsdc?: string;
  idleUsdc?: string;
  utilisation?: string;
  lienFee?: string;
  juniorPremium?: string;
  limits?: { maxUtilisation: string; maxPerLoan: string; minJunior: string };
  seniorSharePriceUsdc?: string;
  seniorApyEstimate?: string;
  seniorLossesUsdc?: string;
  withdrawalsQueued?: number;
}

const poolAbi = parseAbi([
  "function deposit(uint256 assets, address receiver) returns (uint256)",
  "function requestWithdraw(uint256 shares) returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function blocked(address) view returns (bool)",
]);
const erc20Abi = parseAbi(["function approve(address spender, uint256 amount) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const lenderEvents = parseAbi([
  "event Deposited(address indexed from, address indexed receiver, uint256 assets, uint256 shares)",
  "event WithdrawQueued(uint256 indexed id, address indexed owner, uint256 shares)",
  "event Withdrawn(address indexed owner, uint256 shares, uint256 assets)",
]);

interface Entry {
  kind: "Deposited" | "WithdrawQueued" | "Withdrawn";
  assets?: bigint;
  ts: string;
}

/** The connected lender's deposits and withdrawals, read from the pool's own events on the mirror node. */
async function lenderHistory(mirror: string, pool: Address, me: Address): Promise<Entry[]> {
  const out: Entry[] = [];
  const mine = me.toLowerCase();
  let url: string | null = `${mirror}/api/v1/contracts/${pool}/results/logs?limit=100&order=desc`;
  for (let page = 0; url && page < 10; page++) {
    const r = (await (await fetch(url)).json()) as { logs: { data: Hex; topics: Hex[]; timestamp: string }[]; links?: { next?: string | null } };
    for (const l of r.logs) {
      try {
        const ev = decodeEventLog({ abi: lenderEvents, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
        if (ev.eventName === "Deposited" && (ev.args.receiver.toLowerCase() === mine || ev.args.from.toLowerCase() === mine))
          out.push({ kind: "Deposited", assets: ev.args.assets, ts: l.timestamp });
        if (ev.eventName === "WithdrawQueued" && ev.args.owner.toLowerCase() === mine) out.push({ kind: "WithdrawQueued", ts: l.timestamp });
        if (ev.eventName === "Withdrawn" && ev.args.owner.toLowerCase() === mine) out.push({ kind: "Withdrawn", assets: ev.args.assets, ts: l.timestamp });
      } catch {
        // one of the pool's other events (loans, repayments, params)
      }
    }
    url = r.links?.next ? `${mirror}${r.links.next}` : null;
  }
  return out;
}

const KIND: Record<Entry["kind"], string> = { Deposited: "Deposit", WithdrawQueued: "Withdrawal queued", Withdrawn: "Withdrawal paid" };

function History({ pool, address }: { pool: Address; address: Address }) {
  const cfg = useQuery({ queryKey: ["config"], queryFn: () => api<LienConfig>("/config"), staleTime: Infinity });
  const mirror = cfg.data?.hedera.mirrorNode.replace(/\/$/, "");
  const h = useQuery({
    queryKey: ["pool-history", pool, address],
    enabled: !!mirror,
    refetchInterval: 15_000,
    queryFn: () => lenderHistory(mirror!, pool, address),
  });
  return (
    <section aria-labelledby="history-title" className="border-t border-rule pt-4">
      <h3 id="history-title" className="text-[17px] font-bold">
        Your history
      </h3>
      {h.isPending ? (
        <Skeleton lines={2} />
      ) : h.error ? (
        <p className="mt-2 text-sm text-ink-3">Couldn&rsquo;t read the pool&rsquo;s events from the mirror node.</p>
      ) : h.data.length === 0 ? (
        <p className="mt-2 text-sm text-ink-3">No deposits from this wallet yet. Each one will appear here with its Hedera transaction.</p>
      ) : (
        <ul className="mt-2 divide-y divide-rule">
          {h.data.map((e) => {
            const sec = Number(e.ts.split(".")[0]);
            return (
              <li key={`${e.kind}-${e.ts}`} className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 py-2.5">
                <span className={e.kind === "Deposited" ? "font-semibold text-ink" : "text-ink"}>{KIND[e.kind]}</span>
                <span className="fig text-right text-ink">{e.assets !== undefined ? `${e.kind === "Deposited" ? "+" : "−"}${usdc(e.assets.toString(), 4)} USDC` : "paid as loans repay"}</span>
                <span className="text-sm text-ink-3" title={utc(sec)}>
                  {ago(sec)}
                </span>
                <span className="text-right text-sm">
                  <Ext href={hashscan.tx(e.ts)} className="text-sm">
                    hashscan
                  </Ext>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The two layers as a stacked bar: Lien's first-loss capital in front of the lenders'. */
function Layers({ info }: { info: PoolInfo }) {
  const junior = Number(info.juniorUsdc ?? 0);
  const senior = Number(info.seniorUsdc ?? 0);
  const total = junior + senior;
  const live = info.enabled && total > 0;
  // before the pool opens, draw the structure at the minimum junior share, labelled as such
  const jShare = live ? junior / total : 0.2;
  return (
    <figure>
      <div className="flex h-16 w-full overflow-hidden rounded-[2px] border border-rule-strong" role="img" aria-label={live ? `Lien first-loss ${junior} USDC, lenders ${senior} USDC` : "Structure: Lien's first-loss layer in front of the lenders' layer"}>
        <div className="flex items-center bg-ink px-4 text-[15px] font-bold text-ground" style={{ width: `${Math.max(jShare, 0.14) * 100}%` }}>
          Lien first
        </div>
        <div className="flex flex-1 items-center bg-panel-2 px-4 text-[15px] font-bold text-ink">Lenders</div>
      </div>
      <figcaption className="mt-3 grid gap-2 text-sm text-ink-2 sm:grid-cols-2">
        <p>
          <span className="font-semibold text-ink">First-loss layer.</span> Lien&rsquo;s own USDC{live ? <> (<span className="fig text-ink">{info.juniorUsdc}</span>)</> : null}. If a loan is written off, this layer pays first.
        </p>
        <p>
          <span className="font-semibold text-ink">Senior layer.</span> Lenders&rsquo; USDC{live ? <> (<span className="fig text-ink">{info.seniorUsdc}</span>)</> : null}. Earns the interest after Lien&rsquo;s fee and the first-loss premium.
        </p>
      </figcaption>
    </figure>
  );
}

function Numbers({ info }: { info: PoolInfo }) {
  const rows: [string, string | undefined][] = [
    ["In the pool", info.totalUsdc && `${info.totalUsdc} USDC`],
    ["Lent out now", info.lentUsdc && `${info.lentUsdc} USDC (${info.utilisation})`],
    ["Free to withdraw", info.idleUsdc && `${info.idleUsdc} USDC`],
    ["Value of 1 share", info.seniorSharePriceUsdc && `${info.seniorSharePriceUsdc} USDC`],
    ["Recent yield", info.seniorApyEstimate],
    ["Lender losses so far", info.seniorLossesUsdc && `${info.seniorLossesUsdc} USDC`],
    ["Withdrawals waiting", info.withdrawalsQueued !== undefined ? String(info.withdrawalsQueued) : undefined],
  ];
  return (
    <dl className="divide-y divide-rule border-y border-rule">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[12rem_1fr] gap-4 py-2.5">
          <dt className="text-ink-2">{k}</dt>
          <dd className="fig text-ink">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

function Deposit({ info }: { info: PoolInfo }) {
  const qc = useQueryClient();
  const { address, chainId } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: hederaTestnet.id });
  const cfg = useQuery({ queryKey: ["config"], queryFn: () => api<LienConfig>("/config"), staleTime: Infinity });
  const [amount, setAmount] = useState("");
  const pool = info.pool as Address | undefined;
  const injected = connectors.find((c) => c.type === "injected") ?? connectors[0];

  const position = useQuery({
    queryKey: ["pool-position", pool, address],
    enabled: !!pool && !!address && !!client,
    refetchInterval: 15_000,
    queryFn: async () => {
      const [shares, blocked] = await Promise.all([
        client!.readContract({ address: pool!, abi: poolAbi, functionName: "balanceOf", args: [address!] }),
        client!.readContract({ address: pool!, abi: poolAbi, functionName: "blocked", args: [address!] }),
      ]);
      const assets = shares > 0n ? await client!.readContract({ address: pool!, abi: poolAbi, functionName: "convertToAssets", args: [shares] }) : 0n;
      return { shares, assets, blocked };
    },
  });

  const deposit = useMutation({
    mutationFn: async () => {
      if (chainId !== hederaTestnet.id) await switchChainAsync({ chainId: hederaTestnet.id });
      const assets = parseUnits(amount, 6);
      const usdcEvm = cfg.data!.hedera.usdcEvm as Address;
      const h1 = await writeContractAsync({ chainId: hederaTestnet.id, address: usdcEvm, abi: erc20Abi, functionName: "approve", args: [pool!, assets] });
      await client!.waitForTransactionReceipt({ hash: h1 });
      const h2 = await writeContractAsync({ chainId: hederaTestnet.id, address: pool!, abi: poolAbi, functionName: "deposit", args: [assets, address!] });
      await client!.waitForTransactionReceipt({ hash: h2 });
      return h2;
    },
    onSuccess: () => {
      setAmount("");
      void qc.invalidateQueries({ queryKey: ["pool-position"] });
      void qc.invalidateQueries({ queryKey: ["pool"] });
      void qc.invalidateQueries({ queryKey: ["pool-history"] });
    },
  });

  const withdraw = useMutation({
    mutationFn: async () => {
      if (chainId !== hederaTestnet.id) await switchChainAsync({ chainId: hederaTestnet.id });
      const h = await writeContractAsync({ chainId: hederaTestnet.id, address: pool!, abi: poolAbi, functionName: "requestWithdraw", args: [position.data!.shares] });
      await client!.waitForTransactionReceipt({ hash: h });
      return h;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["pool-position"] });
      void qc.invalidateQueries({ queryKey: ["pool-history"] });
    },
  });

  const err = (deposit.error ?? withdraw.error ?? connect.error) as { shortMessage?: string; message?: string } | null;
  const valid = /^\d+(\.\d{1,6})?$/.test(amount) && Number(amount) > 0;

  if (!info.enabled)
    return (
      <div className="space-y-3">
        <p className="text-ink-2">Deposits open when the pool contract is live on Hedera testnet. Until then Lien lends only its own capital, so no lender money is at risk.</p>
        <Button size="lg" disabled>
          Deposit USDC
        </Button>
      </div>
    );

  return (
    <div className="space-y-4">
      {!address ? (
        <>
          <p className="text-ink-2">Use a browser wallet with a Hedera testnet ECDSA account that holds USDC.</p>
          <Button size="lg" busy={connect.isPending} disabled={!injected} onClick={() => injected && connect.mutate({ connector: injected })}>
            Connect wallet
          </Button>
        </>
      ) : (
        <>
          <p className="text-sm text-ink-2">
            Wallet <Hash value={address} />
            {position.data && (
              <>
                , your deposit is worth <span className="fig text-ink">{(Number(position.data.assets) / 1e6).toFixed(4)}</span> USDC
              </>
            )}
          </p>
          {position.data?.blocked ? (
            <p className="text-stop">This account borrows from Lien (or is linked to a borrower), so it can&rsquo;t deposit.</p>
          ) : (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid) deposit.mutate();
              }}
            >
              <label className="block">
                <span className="label">Amount</span>
                <span className="mt-1 flex h-12 items-center rounded-[2px] border border-rule-strong bg-ground focus-within:border-ink-2">
                  <input value={amount} onChange={(e) => setAmount(e.target.value.trim())} inputMode="decimal" placeholder="10.00" className="fig h-full w-36 bg-transparent px-3 text-lg text-ink outline-none placeholder:text-ink-3" />
                  <span className="pr-3 text-ink-3">USDC</span>
                </span>
              </label>
              <Button type="submit" size="lg" busy={deposit.isPending} disabled={!valid}>
                Approve and deposit
              </Button>
              {position.data && position.data.shares > 0n && (
                <Button kind="secondary" size="lg" busy={withdraw.isPending} onClick={() => withdraw.mutate()}>
                  Withdraw all
                </Button>
              )}
            </form>
          )}
          <p className="text-sm text-ink-3">Two Hedera transactions: approve the pool for this amount, then deposit. Withdrawals pay at once from unlent cash, otherwise they queue and are paid as loans repay.</p>
          {pool && <History pool={pool} address={address} />}
        </>
      )}
      {err && <p className="text-stop">{(err.shortMessage ?? err.message ?? "").split("\n")[0]}</p>}
    </div>
  );
}

export default function LendPage() {
  const { data, error, isPending } = useQuery({ queryKey: ["pool"], queryFn: () => api<PoolInfo>("/pool"), refetchInterval: 30_000 });
  return (
    <Page title="Lend to agents" intro="Put idle USDC to work in the Lien Pool. It funds loans to AI agents that repay from their own sales, with Lien's capital in front of yours.">
      {isPending ? (
        <Skeleton lines={6} />
      ) : error ? (
        <Failed error={error} what="the pool" />
      ) : (
        <div className="grid gap-14 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <div className="space-y-14">
            <div className={`flex items-start gap-3 rounded-[2px] border p-4 ${data.enabled ? "border-lit/50" : "border-rule-strong"}`}>
              <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${data.enabled ? "aspect bg-lit" : "bg-ink-3"}`} aria-hidden />
              <div>
                <p className="font-semibold">{data.enabled ? "The pool is open on Hedera testnet." : "The pool is not open yet."}</p>
                <p className="mt-1 text-ink-2">
                  {data.enabled ? (
                    <>
                      Pool contract{" "}
                      <Ext href={hashscan.contract(data.pool!)}>
                        <span className="fig">{data.pool}</span>
                      </Ext>
                      . Lien takes {data.lienFee}; {data.juniorPremium}.
                    </>
                  ) : (
                    <>Today Lien lends from its own account. This page shows how the pool will work, and lights up with live numbers once the contract is deployed.</>
                  )}
                </p>
              </div>
            </div>

            <section aria-labelledby="layers-title">
              <h2 id="layers-title" className="mb-5 text-[24px] font-bold">
                Who takes a loss first
              </h2>
              <Layers info={data} />
            </section>

            {data.enabled && (
              <section aria-labelledby="numbers-title">
                <h2 id="numbers-title" className="mb-5 text-[24px] font-bold">
                  The pool right now
                </h2>
                <Numbers info={data} />
              </section>
            )}

            <section aria-labelledby="protect-title">
              <h2 id="protect-title" className="mb-5 text-[24px] font-bold">
                What protects your deposit
              </h2>
              <ul className="divide-y divide-rule border-y border-rule">
                {[
                  ["Revenue-backed loans", "Every loan is sized from real customer payments through the borrower's split, and repaid by that split automatically."],
                  ["The agent's name as collateral", "While a loan is open the borrower's ENS name sits in a vault; it can't be sold or pointed away from the split."],
                  ["Lien goes first", `Lien's own capital is the first-loss layer${data.limits ? ` and must stay at least ${data.limits.minJunior} of the pool` : ""}.`],
                  ["Limits", data.limits ? `At most ${data.limits.maxUtilisation} of the pool is lent at once, and at most ${data.limits.maxPerLoan} to any one loan.` : "Caps on how much of the pool is lent at once and on each loan."],
                  ["No lending to yourself", "Borrowers, their linked accounts and the accounts that funded them can't deposit."],
                  ["Changes are announced", "Fee and limit changes wait a day before they apply, so you can leave first."],
                ].map(([h, d]) => (
                  <li key={h} className="grid gap-1 py-3 sm:grid-cols-[14rem_1fr] sm:gap-4">
                    <span className="font-semibold">{h}</span>
                    <span className="text-ink-2">{d}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <aside className="lg:sticky lg:top-24 lg:self-start" aria-labelledby="deposit-title">
            <div className="rounded-[2px] border border-rule bg-panel p-6">
              <h2 id="deposit-title" className="mb-4 text-[22px] font-bold">
                Deposit
              </h2>
              <Deposit info={data} />
            </div>
            <p className="mt-4 text-sm text-ink-3">
              Testnet only. Want to see where the money goes first? <Link href="/live" className="underline decoration-rule-strong hover:text-ink">Watch the live loans</Link>.
            </p>
          </aside>
        </div>
      )}
    </Page>
  );
}
