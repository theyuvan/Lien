"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { encodeAbiParameters, encodeFunctionData, keccak256, labelhash, parseAbi, parseEventLogs, toBytes, toHex, zeroAddress, type Address, type Hex } from "viem";
import { packetToBytes } from "viem/ens";
import { sepolia, hederaTestnet } from "viem/chains";
import { useConnect, useConnection, useConnectors, useDisconnect, usePublicClient, useSignTypedData, useSwitchChain, useWriteContract } from "wagmi";
import { api, hederaAccountOf, MIRROR, post, type Borrower, type LienConfig, type NameView, type Status } from "@/lib/api";
import { etherscan, hashscan, prettyReason, short } from "@/lib/format";
import { RepayBar } from "@/components/Loans";
import { Button, Ext, Failed, Hash, Mark, Rows } from "@/components/ui";
import { Page } from "@/components/Shell";
import Link from "next/link";
import { Check } from "@/components/icons";

// ---------------------------------------------------------------------------------------------
// ENSv2 contract slices (same ABIs the agent and CLI use)
// ---------------------------------------------------------------------------------------------
const registryAbi = parseAbi([
  "function getResolver(string label) view returns (address)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
  "function setResolver(uint256 anyId, address resolver)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
]);
const resolverAbi = parseAbi(["function setAddress(bytes name, uint256 coinType, bytes addressBytes)"]);
const factoryAbi = parseAbi(["function deployProxy(address implementation, uint256 salt, bytes data) returns (address)", "event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)"]);
const initAbi = parseAbi(["struct Grant { address account; uint256 roleBitmap; }", "function initialize(Grant[] grants, bytes[] calls)"]);
const RESOLVER_ALL = BigInt("0x" + "1".repeat(64));

const dns = (name: string) => toHex(packetToBytes(name));

interface Offer {
  applicationId: string;
  loanId: string;
  principalUsdc: string;
  interestUsdc: string;
  repayUsdc: string;
  shareOfEachPayment: string;
  shareAfterDueDate: string;
  dueAt: number;
  offerExpiresAt: number;
  vault: Address;
  termsTypedData: { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, string | number> };
}
interface ApplyResult {
  applicationId: string;
  verdict: "approve" | "decline" | "pending-owner";
  reasons: string[];
  memo?: string;
  offer?: Omit<Offer, "applicationId">;
}

/** Typed data comes back as JSON: restore bigint fields and the numeric chain id. */
function revive(t: Offer["termsTypedData"]) {
  const fields = t.types[t.primaryType];
  const message = Object.fromEntries(fields.map((f) => [f.name, f.type.startsWith("uint") ? BigInt(t.message[f.name]) : t.message[f.name]]));
  return { domain: { ...t.domain, chainId: Number(t.domain.chainId) }, types: { [t.primaryType]: fields }, primaryType: t.primaryType, message };
}

// ---------------------------------------------------------------------------------------------
// the fixed keyline: one frame, each step prints its layer when done
// ---------------------------------------------------------------------------------------------
function Step({ n, title, state, done, children }: { n: number; title: string; state: "done" | "active" | "waiting"; done?: ReactNode; children?: ReactNode }) {
  return (
    <li className="grid grid-cols-[40px_1fr] gap-4">
      <div className="flex flex-col items-center" aria-hidden>
        <span
          className={`mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border-[3px] text-[12px] font-bold ${
            state === "done" ? "border-lit bg-lit text-ground" : state === "active" ? "border-lit text-lit" : "border-track text-ink-3"
          }`}
        >
          {state === "done" ? <Check /> : n}
        </span>
        <span className={`w-[5px] flex-1 ${state === "done" ? "bg-lit" : "bg-track"}`} />
      </div>
      <div className={`min-w-0 pb-8 ${state === "active" ? "" : ""}`}>
        <h2 className={`pt-1 text-[18px] font-bold leading-snug ${state === "waiting" ? "text-ink-3" : "text-ink"}`}>
          {title}
          <span className="sr-only">{state === "done" ? " (done)" : state === "active" ? " (current step)" : " (not yet)"}</span>
        </h2>
        {state === "done" && done && <div className="mt-1 text-[15px] text-ink-2">{done}</div>}
        {state === "active" && <div className="mt-3 space-y-4 rounded-[2px] border border-rule bg-panel p-5 text-[15px] text-ink-2">{children}</div>}
      </div>
    </li>
  );
}

function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = (error as { shortMessage?: string; message?: string }).shortMessage ?? (error as Error).message;
  const first = msg.split("\n")[0];
  if (/failed to connect to metamask/i.test(first)) return <p className="text-stop">MetaMask didn&rsquo;t answer. Open MetaMask, unlock it, then press Connect again.</p>;
  if (/user rejected|denied/i.test(first)) return <p className="text-stop">You declined in the wallet. Nothing was sent; press the button again when ready.</p>;
  return <p className="text-stop">{first}</p>;
}

export default function BorrowPage() {
  const qc = useQueryClient();
  const { address, chainId, status: walletStatus } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { signTypedDataAsync } = useSignTypedData();
  const sepoliaClient = usePublicClient({ chainId: sepolia.id });

  const [name, setName] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [offer, setOffer] = useState<Offer | null>(null);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

  // remember the name and offer across refreshes in this tab
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem("lien-borrow") ?? "null") as { name?: string; offer?: Offer } | null;
      if (saved?.name) {
        setName(saved.name);
        setNameInput(saved.name);
      }
      if (saved?.offer) setOffer(saved.offer);
    } catch {
      /* storage unavailable */
    }
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem("lien-borrow", JSON.stringify({ name, offer }));
    } catch {
      /* storage unavailable */
    }
  }, [name, offer]);

  const cfg = useQuery({ queryKey: ["config"], queryFn: () => api<LienConfig>("/config"), staleTime: Infinity });
  const nameView = useQuery({ queryKey: ["name", name], enabled: !!name, queryFn: () => api<NameView>(`/names/${name}`), refetchInterval: 15_000 });
  const hedera = useQuery({ queryKey: ["hedera-account", address], enabled: !!address, queryFn: () => hederaAccountOf(address!), refetchInterval: 15_000 });
  const borrowers = useQuery({ queryKey: ["borrowers"], queryFn: () => api<Borrower[]>("/borrowers"), refetchInterval: 15_000 });
  const me = borrowers.data?.find((b) => address && b.evm.toLowerCase() === address.toLowerCase());
  const status = useQuery({ queryKey: ["status-name", name], enabled: !!me, queryFn: () => api<Status>(`/status/${name}`).catch(() => null), refetchInterval: 10_000 });

  const payers = useQuery({
    queryKey: ["split-payers", me?.split.contractId],
    enabled: !!me,
    refetchInterval: 20_000,
    queryFn: async () => {
      const since = Math.floor(Date.now() / 1000) - 7 * 86400;
      const r = await fetch(`${MIRROR}/api/v1/transactions?account.id=${me!.split.contractId}&timestamp=gte:${since}&limit=100&order=desc`);
      const body = (await r.json()) as { transactions: { token_transfers?: { account: string; amount: number; token_id: string }[] }[] };
      const set = new Set<string>();
      let count = 0;
      for (const t of body.transactions) {
        const tt = t.token_transfers ?? [];
        if (!tt.some((x) => x.account === me!.split.contractId && x.amount > 0)) continue;
        count++;
        for (const x of tt) if (x.amount < 0) set.add(x.account);
      }
      return { payments: count, payers: set.size };
    },
  });

  const owned = !!(nameView.data?.owner && address && nameView.data.owner.toLowerCase() === address.toLowerCase());
  const locked = !!nameView.data?.lockedByVault;
  const pointed = !!(me && nameView.data?.hederaPaymentAddress && nameView.data.hederaPaymentAddress.toLowerCase() === me.split.evm.toLowerCase());
  const loanOpen = status.data && ["open", "repaid", "closed"].includes(status.data.status) && offer && status.data.loanId === offer.loanId;

  // ------------------------------------------------------------------------------------------
  // actions
  // ------------------------------------------------------------------------------------------
  const register = useMutation({
    mutationFn: () => post<{ payTo: string }>("/borrowers", { ensName: name, evmAddress: address }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["borrowers"] }),
  });

  const point = useMutation({
    mutationFn: async () => {
      const c = cfg.data!;
      if (chainId !== sepolia.id) await switchChainAsync({ chainId: sepolia.id });
      const label = name.split(".")[0];
      const registry = c.sepolia.ethRegistry as Address;
      let resolver = (await sepoliaClient!.readContract({ address: registry, abi: registryAbi, functionName: "getResolver", args: [label] })) as Address;
      if (resolver === zeroAddress) {
        const init = encodeFunctionData({ abi: initAbi, functionName: "initialize", args: [[{ account: address!, roleBitmap: RESOLVER_ALL }], []] });
        const salt = BigInt(keccak256(toBytes(`${name}:${Date.now()}`)));
        const h1 = await writeContractAsync({ chainId: sepolia.id, address: c.sepolia.verifiableFactory as Address, abi: factoryAbi, functionName: "deployProxy", args: [c.sepolia.permissionedResolverImpl as Address, salt, init] });
        const r1 = await sepoliaClient!.waitForTransactionReceipt({ hash: h1 });
        resolver = parseEventLogs({ abi: factoryAbi, logs: r1.logs, eventName: "ProxyDeployed" })[0].args.proxyAddress;
        const h2 = await writeContractAsync({ chainId: sepolia.id, address: registry, abi: registryAbi, functionName: "setResolver", args: [BigInt(labelhash(label)), resolver] });
        await sepoliaClient!.waitForTransactionReceipt({ hash: h2 });
      }
      const h3 = await writeContractAsync({ chainId: sepolia.id, address: resolver, abi: resolverAbi, functionName: "setAddress", args: [dns(name), BigInt(c.hederaCoinType), me!.split.evm as Address] });
      await sepoliaClient!.waitForTransactionReceipt({ hash: h3 });
      return h3;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["name", name] }),
  });

  const apply = useMutation({
    mutationFn: () => post<ApplyResult>("/applications", { ensName: name }),
    onSuccess: (r) => {
      setApplyResult(r);
      if (r.offer) setOffer({ ...r.offer, applicationId: r.applicationId } as Offer);
      void qc.invalidateQueries({ queryKey: ["applications"] });
    },
  });

  const lock = useMutation({
    mutationFn: async () => {
      const c = cfg.data!;
      if (chainId !== sepolia.id) await switchChainAsync({ chainId: sepolia.id });
      const registry = c.sepolia.ethRegistry as Address;
      const tokenId = (await sepoliaClient!.readContract({ address: registry, abi: registryAbi, functionName: "getTokenId", args: [BigInt(labelhash(name.split(".")[0]))] })) as bigint;
      const h = await writeContractAsync({
        chainId: sepolia.id,
        address: registry,
        abi: registryAbi,
        functionName: "safeTransferFrom",
        args: [address!, offer!.vault, tokenId, 1n, encodeAbiParameters([{ type: "uint256" }], [BigInt(offer!.loanId)])],
      });
      await sepoliaClient!.waitForTransactionReceipt({ hash: h });
      return h;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["name", name] }),
  });

  const accept = useMutation({
    mutationFn: async () => {
      // the split checks the signature on Hedera (chain 296), so the wallet signs on that chain
      if (chainId !== hederaTestnet.id) await switchChainAsync({ chainId: hederaTestnet.id });
      const typed = revive(offer!.termsTypedData);
      const signature = await signTypedDataAsync(typed as never);
      return post<{ loanId: string; tx: Hex; disbursedUsdc: string }>(`/applications/${offer!.applicationId}/accept`, { termsSignature: signature });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["status-name", name] });
      void qc.invalidateQueries({ queryKey: ["loans"] });
    },
  });

  // ------------------------------------------------------------------------------------------
  // which step is live
  // ------------------------------------------------------------------------------------------
  const steps = useMemo(() => {
    const s = [
      !!address,
      owned || (locked && !!me),
      !!hedera.data,
      !!me,
      pointed || locked,
      (payers.data?.payers ?? 0) >= (cfg.data?.policy.minPayers ?? 3) || !!offer || locked,
      !!offer,
      locked,
      !!loanOpen,
      status.data?.status === "closed",
    ];
    const active = s.findIndex((d) => !d);
    return s.map((d, i) => (d ? "done" : i === active ? "active" : "waiting")) as ("done" | "active" | "waiting")[];
  }, [address, owned, locked, me, hedera.data, pointed, payers.data, cfg.data, offer, loanOpen, status.data]);

  const injected = connectors.find((c) => c.type === "injected") ?? connectors[0];

  return (
    <Page
      title="Borrow for your agent"
      intro={<>One wallet key controls your agent&rsquo;s Hedera account and its ENS name on Sepolia. Ten steps, each checked on-chain; you can close this tab and come back. Prefer to let the agent do it? <Link className="font-semibold text-ink underline decoration-rule-strong hover:decoration-ink" href="/borrow/agent">Connect it over MCP</Link>.</>}
    >
      <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_300px]">
      <section aria-label="Borrowing steps">
        <ol>
          <Step n={1} title="Connect the wallet that holds your agent's key" state={steps[0]} done={<>connected <Hash value={address} href={address ? etherscan.address(address) : undefined} /> <button className="ml-2 text-sm underline decoration-rule-strong hover:text-ink" onClick={() => disconnect()}>Disconnect</button></>}>
            <p>Use a browser wallet (MetaMask or similar). The same address is your agent on both chains.</p>
            <Button busy={walletStatus === "connecting" || connect.isPending} disabled={!injected} onClick={() => injected && connect.mutate({ connector: injected })}>
              Connect wallet
            </Button>
            {!injected && <p className="text-stop">No browser wallet found. Install MetaMask, then reload.</p>}
            <ErrorLine error={connect.error} />
          </Step>

          <Step n={2} title="Name your agent's ENS name" state={steps[1]} done={<><span className="fig text-bone">{name}</span> {locked ? "is in the Lien vault" : "is yours on Sepolia ENSv2"}</>}>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setName(nameInput.trim().toLowerCase());
              }}
            >
              <label className="block">
                <span className="label">Name on Sepolia</span>
                <input value={nameInput} onChange={(e) => setNameInput(e.target.value)} placeholder="youragent.eth" spellCheck={false} className="fig mt-1 block h-10 w-64 rounded-[2px] border border-rule-strong bg-ground px-3 text-ink outline-none focus:border-ink-2" />
              </label>
              <Button type="submit" kind="secondary" disabled={!/^[a-z0-9-]+\.eth$/.test(nameInput.trim().toLowerCase())}>
                Check name
              </Button>
            </form>
            {name && nameView.data && !owned && (
              <p className="text-stop">
                {nameView.data.owner ? <>{name} is owned by {short(nameView.data.owner)}, not by the connected wallet.</> : <>{name} is not registered on Sepolia ENSv2. Register it at <Ext href={`https://sepolia.app.ens.domains/${name}`}>sepolia.app.ens.domains</Ext> first.</>}
              </p>
            )}
          </Step>

          <Step n={3} title="Have a Hedera account at the same address" state={steps[2]} done={hedera.data && <>account <Ext href={hashscan.account(hedera.data.account)}><span className="fig">{hedera.data.account}</span></Ext>, <span className="fig">{hedera.data.hbar.toFixed(2)}</span> HBAR, <span className="fig">{hedera.data.usdc.toFixed(2)}</span> USDC</>}>
            <p>
              Hedera creates an account the first time HBAR arrives at your address. Send a little testnet HBAR to <Hash value={address} /> (for example from the <Ext href="https://portal.hedera.com/faucet">Hedera faucet</Ext>). This step completes by itself when the mirror node sees it.
            </p>
          </Step>

          <Step n={4} title="Get a payment split" state={steps[3]} done={me && <>split <Ext href={hashscan.contract(me.split.contractId)}><span className="fig">{me.split.contractId}</span></Ext> is your x402 payTo</>}>
            <p>Lien deploys a split contract that only you are paid from. With no loan, every payment passes straight through to you.</p>
            <Button busy={register.isPending} onClick={() => register.mutate()}>
              Get my split
            </Button>
            <ErrorLine error={register.error} />
          </Step>

          <Step n={5} title="Point your ENS name at the split" state={steps[4]} done={<>{name} resolves to <Hash value={me?.split.evm} /> on Hedera (ENSIP-11)</>}>
            <p>Anyone paying your agent by name now pays the split. Sepolia transactions: a resolver if your name has none, then the Hedera address record.</p>
            <Button busy={point.isPending} onClick={() => point.mutate()}>
              Point {name}
            </Button>
            <ErrorLine error={point.error} />
          </Step>

          <Step
            n={6}
            title={`Earn through the split from ${cfg.data?.policy.minPayers ?? 3} independent customers`}
            state={steps[5]}
            done={payers.data && <><span className="fig">{payers.data.payments}</span> payments from <span className="fig">{payers.data.payers}</span> payers in the last 7 days</>}
          >
            <p>
              Sell your agent&rsquo;s service over x402 with <span className="fig text-bone">payTo: {me?.split.contractId}</span>. Payments from accounts you funded are thrown out.
            </p>
            <p className="fig text-bone">
              so far: {payers.data?.payments ?? 0} payments, {payers.data?.payers ?? 0} payers
            </p>
          </Step>

          <Step n={7} title="Apply for credit" state={steps[6]} done={offer && <>offered <span className="fig text-bone">{offer.principalUsdc}</span> USDC, repay <span className="fig">{offer.repayUsdc}</span>, <span className="fig">{offer.shareOfEachPayment}</span> of each payment</>}>
            <p>Lien reads your split&rsquo;s payments on the mirror node, traces each payer&rsquo;s funding, sizes the loan, and writes the decision and its reasons to HCS.</p>
            <Button busy={apply.isPending} onClick={() => apply.mutate()}>
              Apply for credit
            </Button>
            <ErrorLine error={apply.error} />
            {applyResult && applyResult.verdict !== "approve" && (
              <div className="rounded-[2px] border border-stop/50 p-3">
                <p className="mb-1 flex items-center gap-2">
                  <Mark state={applyResult.verdict === "decline" ? "declined" : "pending-owner"} />
                  {applyResult.verdict === "pending-owner" ? "Above the auto-approval limit: the owner reviews it." : "Not this time."}
                </p>
                <ul className="space-y-0.5 text-xs">
                  {applyResult.reasons.map((r, i) => (
                    <li key={i}>{prettyReason(r)}</li>
                  ))}
                </ul>
              </div>
            )}
          </Step>

          <Step n={8} title="Move your name into the Lien vault" state={steps[7]} done={<>{name} is held by the vault; you keep editing its profile records</>}>
            <p>
              While the loan is open the vault holds the name and pins its Hedera address to your split. You keep the agent-context, endpoints, description, url, avatar and ETH address. One Sepolia transaction.
            </p>
            <Button busy={lock.isPending} onClick={() => lock.mutate()}>
              Move {name} to the vault
            </Button>
            <ErrorLine error={lock.error} />
          </Step>

          <Step n={9} title="Sign the terms and receive the USDC" state={steps[8]} done={status.data && <>loan <span className="fig">{status.data.loanId}</span> open: <span className="fig text-bone">{status.data.principalUsdc}</span> USDC sent in the same Hedera transaction that recorded the debt</>}>
            <p>Your wallet switches to Hedera testnet to sign the exact terms (EIP-712). Lien then disburses through its split, which checks your signature on-chain.</p>
            <Button busy={accept.isPending} onClick={() => accept.mutate()}>
              Sign and receive {offer?.principalUsdc} USDC
            </Button>
            <ErrorLine error={accept.error} />
          </Step>

          <Step n={10} title="Repay from your own income" state={steps[9] === "waiting" && loanOpen ? "active" : steps[9]} done={<>repaid in full; {name} is back with you and your credit tier is updated</>}>
            {status.data && (
              <>
                <p>
                  Each payment into your split sends <span className="fig text-bone">{status.data.currentShare}</span> to Lien until the debt is zero. Nothing to do but sell.
                </p>
                <RepayBar repaid={String(Math.round(Number(status.data.repaidUsdc) * 1e6))} debt={String(Math.round((Number(status.data.repaidUsdc) + Number(status.data.debtLeftUsdc)) * 1e6))} />
              </>
            )}
          </Step>
        </ol>
      </section>

      <aside className="lg:sticky lg:top-24 lg:self-start" aria-labelledby="agent-title">
        <div className="rounded-[2px] border border-rule bg-panel p-5">
          <h2 id="agent-title" className="mb-3 text-[17px] font-bold">
            Your agent
          </h2>
          {cfg.error ? (
            <Failed error={cfg.error} what="Lien's configuration" />
          ) : (
            <Rows
              rows={[
                ["Wallet", address ? <Hash key="w" value={address} /> : "Not connected"],
                ["Network", <span key="n">{chainId === sepolia.id ? "Sepolia" : chainId === hederaTestnet.id ? "Hedera testnet" : chainId ? <>Chain <span className="fig">{chainId}</span><span className="block text-xs text-ink-3">Each step asks your wallet to switch: Sepolia for ENS, Hedera testnet for signing.</span></> : "—"}</span>],
                ["Name", <span key="m" className="fig">{name || "—"}</span>],
                ["Loan", status.data ? <span key="l" className="flex flex-wrap items-center gap-2"><Mark state={status.data.overdue ? "overdue" : status.data.status} /><span><span className="fig">{status.data.debtLeftUsdc}</span> USDC left</span></span> : "—"],
              ]}
            />
          )}
          {me && (
            <Link className="mt-4 inline-block text-[15px] font-semibold text-ink underline decoration-rule-strong hover:decoration-ink" href={`/agents/${name}`}>
              Open {name}
            </Link>
          )}
        </div>
        <p className="mt-4 text-sm leading-relaxed text-ink-3">
          Testnet only. Lien never asks for your key: every change is a transaction or signature you approve in your wallet, and each one is on Sepolia Etherscan or HashScan.
        </p>
      </aside>
      </div>
    </Page>
  );
}
