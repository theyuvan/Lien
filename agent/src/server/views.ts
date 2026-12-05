import type { Express, Request, Response, NextFunction } from "express";
import { getAddress, parseAbi, type Address } from "viem";
import { config, HEDERA_CHAIN_ID } from "../config.js";
import type { Lien } from "../lien.js";
import { identity } from "../ens/identity.js";
import { fleetName, FLEET_TEXT_KEYS } from "../ens/fleet.js";
import { sepoliaClients, ensAddresses } from "../ens/client.js";
import { erc7930, evmCoinType, entityToEvm } from "../util/ids.js";
import { MirrorFundingSource, splitPayments } from "../underwriting/sources.js";
import { detectSelfFunding, describeFlag } from "../underwriting/funding.js";
import { fmtUsdc } from "../util/units.js";
import { log } from "../log.js";

/**
 * Read-only views for the web frontend. Everything here is public on-chain or on HCS already;
 * the views only gather it in one place. Each view is cached briefly so a dashboard polling every
 * few seconds does not hammer the mirror node or the Sepolia RPC.
 */

/**
 * Stale-while-revalidate: within the TTL the cached value is served; after it, the last good
 * value is still served at once while one refresh runs in the background. Only the very first
 * request for a key waits for the computation.
 */
const cache = new Map<string, { at: number; value?: unknown; pending?: Promise<unknown> }>();
function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  const fresh = hit && hit.value !== undefined && Date.now() - hit.at < ttlMs;
  if (fresh) return Promise.resolve(hit!.value as T);
  if (!hit?.pending) {
    const entry = hit ?? { at: 0 };
    entry.pending = fn()
      .then((v) => {
        entry.value = v;
        entry.at = Date.now();
        return v;
      })
      .finally(() => {
        entry.pending = undefined;
      });
    // a failed background refresh keeps serving the last good value; never an unhandled rejection
    entry.pending.catch((e) => log.warn(`view refresh failed (${key})`, (e as Error).message));
    cache.set(key, entry);
  }
  const entry = cache.get(key)!;
  return entry.value !== undefined ? Promise.resolve(entry.value as T) : (entry.pending as Promise<T>);
}

const wrap =
  (fn: (req: Request) => Promise<unknown> | unknown) =>
  (req: Request, res: Response, next: NextFunction) =>
    Promise.resolve(fn(req)).then((body) => res.json(body)).catch(next);

/** CORS for the frontend: public reads from anywhere, credentials never. */
export function cors(app: Express) {
  const allowed = (process.env.FRONTEND_ORIGINS ?? "*").split(",").map((s) => s.trim());
  app.use((req, res, next) => {
    const origin = req.header("origin");
    if (origin && (allowed.includes("*") || allowed.includes(origin))) {
      res.setHeader("Access-Control-Allow-Origin", allowed.includes("*") ? "*" : origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "content-type,authorization,payment-signature,x-payment");
      res.setHeader("Access-Control-Expose-Headers", "payment-required,payment-response,x-payment-response");
    }
    if (req.method === "OPTIONS") return void res.status(204).end();
    next();
  });
}

export function mountViews(app: Express, lien: Lien) {
  const c = config();

  /** Addresses and chain facts the browser needs for the wallet flow. */
  app.get("/config", (_req, res) => {
    const ens = ensAddresses();
    res.json({
      lienEnsName: c.LIEN_ENS_NAME,
      hedera: { network: c.HEDERA_NETWORK, chainId: HEDERA_CHAIN_ID(), rpcUrl: c.HEDERA_RPC_URL, mirrorNode: c.MIRROR_NODE_URL, lienAccount: c.LIEN_ACCOUNT_ID, usdcTokenId: c.USDC_TOKEN_ID, usdcEvm: entityToEvm(c.USDC_TOKEN_ID), splitFactory: c.SPLIT_FACTORY },
      sepolia: { chainId: 11155111, vault: c.LIEN_VAULT, ethRegistry: c.ENS_ETH_REGISTRY, verifiableFactory: ens.verifiableFactory, permissionedResolverImpl: ens.permissionedResolverImpl, universalResolver: ens.universalResolver, erc8004Registry: c.ERC8004_REGISTRY },
      hcs: { ledgerTopic: c.HCS_LEDGER_TOPIC, decisionsTopic: c.HCS_DECISIONS_TOPIC },
      erc8004AgentId: c.ERC8004_AGENT_ID,
      hederaCoinType: evmCoinType(HEDERA_CHAIN_ID()).toString(),
      paymentPreference: erc7930(HEDERA_CHAIN_ID(), entityToEvm(c.USDC_TOKEN_ID)),
      policy: { maxLoanUsdc: c.MAX_LOAN_USDC, approvalLimitUsdc: c.APPROVAL_LIMIT_USDC, minPayers: c.MIN_PAYERS, maxHhi: c.MAX_HHI, termDays: c.LOAN_TERM_DAYS, lienPayFeeBps: c.LIEN_PAY_FEE_BPS, reportPriceUsdc: c.REPORT_PRICE_USDC },
    });
  });

  /** Headline numbers for the landing page and dashboard. */
  app.get(
    "/stats",
    wrap(() =>
      cached("stats", 10_000, async () => {
        const loans = lien.store.loans();
        const totals = lien.store.totals();
        const sum = (xs: string[]) => xs.reduce((a, b) => a + BigInt(b), 0n);
        return {
          borrowers: lien.store.borrowers().length,
          loans: loans.length,
          open: loans.filter((l) => l.status === "open").length,
          closed: loans.filter((l) => l.status === "closed").length,
          onTime: loans.filter((l) => l.on_time === 1).length,
          late: loans.filter((l) => l.on_time === 0).length,
          lentUsdc: fmtUsdc(sum(loans.filter((l) => l.status !== "awaiting-lock" && l.status !== "cancelled").map((l) => l.principal))),
          repaidUsdc: fmtUsdc(sum(loans.map((l) => l.repaid_total))),
          revenueUsd: totals.revenueUsd,
          costUsd: totals.costUsd,
          frozen: lien.store.frozen,
        };
      }),
    ),
  );

  app.get(
    "/borrowers",
    wrap(() =>
      lien.store.borrowers().map((b) => {
        const loans = lien.store.loansFor(b.evm);
        const h = lien.history(b.evm);
        const latest = loans[0];
        return {
          ensName: b.ens_name,
          evm: b.evm,
          hederaAccount: b.hedera_account,
          split: { evm: b.split_evm, contractId: b.split_contract_id },
          since: b.created_at,
          tier: h.tier,
          points: h.points,
          onTime: h.onTime,
          late: h.late,
          defaults: h.defaults,
          fleetName: fleetName(b.ens_name),
          fleetState: lien.store.get(`fleet:${b.ens_name}`) ?? "pending",
          loans: loans.length,
          latestLoan: latest ? { loanId: latest.loan_id, status: latest.status, principal: latest.principal, repaid: latest.repaid_total, dueAt: latest.due_at } : null,
        };
      }),
    ),
  );

  app.get(
    "/loans",
    wrap(() =>
      lien.store.loans().map((l) => ({
        loanId: l.loan_id,
        ensName: l.ens_name,
        borrowerEvm: l.borrower_evm,
        split: { evm: l.split_evm, contractId: l.split_contract_id },
        principal: l.principal,
        interest: l.interest,
        debt: (BigInt(l.debt) + BigInt(l.drawn_total)).toString(),
        repaid: l.repaid_total,
        shareBps: l.share_bps,
        defaultShareBps: l.default_share_bps,
        dueAt: l.due_at,
        status: l.status,
        openedAt: l.opened_at,
        closedAt: l.closed_at,
        onTime: l.on_time === null ? null : l.on_time === 1,
      })),
    ),
  );

  app.get(
    "/applications",
    wrap(() =>
      lien.store.applications().map((a) => ({
        id: a.id,
        ensName: a.ens_name,
        status: a.status,
        loanId: a.loan_id,
        at: a.created_at,
        terms: a.terms_json ? JSON.parse(a.terms_json) : null,
        reasons: JSON.parse(a.reasons_json) as string[],
        evidence: JSON.parse(a.evidence_json),
      })),
    ),
  );

  /**
   * Credit map: borrowers, the accounts that paid their splits, and which payers the funding walk
   * flags. Rebuilt at most once a minute (it walks the mirror node).
   */
  // Keep the credit map warm: rebuild it in the background so no visitor waits for the walk.
  const warm = () => void fetchGraph().catch((e) => log.warn("graph warm-up failed", (e as Error).message));
  setTimeout(warm, 3_000).unref();
  setInterval(warm, 55_000).unref();

  app.get("/graph", wrap(() => fetchGraph()));

  function fetchGraph() {
    return (
      cached("graph", 60_000, async () => {
        const since = Math.floor(Date.now() / 1000) - 30 * 86400;
        const nodes: { id: string; kind: "lien" | "borrower" | "payer" | "funder"; label: string; tier?: string; flagged?: boolean; reason?: string }[] = [
          { id: c.LIEN_ACCOUNT_ID, kind: "lien", label: c.LIEN_ENS_NAME },
        ];
        const links: { source: string; target: string; kind: "payment" | "funding" | "loan"; amount?: string; count?: number }[] = [];
        const seen = new Set(nodes.map((n) => n.id));
        const add = (n: (typeof nodes)[number]) => {
          if (!seen.has(n.id)) {
            seen.add(n.id);
            nodes.push(n);
          } else if (n.flagged) {
            const ex = nodes.find((x) => x.id === n.id)!;
            Object.assign(ex, { flagged: true, reason: n.reason });
          }
        };
        const source = new MirrorFundingSource();
        for (const b of lien.store.borrowers()) {
          const h = lien.history(b.evm);
          add({ id: b.split_contract_id, kind: "borrower", label: b.ens_name, tier: h.tier });
          if (lien.store.loansFor(b.evm).some((l) => l.status !== "awaiting-lock" && l.status !== "cancelled")) {
            links.push({ source: c.LIEN_ACCOUNT_ID, target: b.split_contract_id, kind: "loan" });
          }
          const payments = await splitPayments(b.split_contract_id, since).catch(() => []);
          const byPayer = new Map<string, { amount: bigint; count: number; first: number }>();
          for (const p of payments) {
            const e = byPayer.get(p.payer) ?? { amount: 0n, count: 0, first: p.ts };
            e.amount += p.amount;
            e.count++;
            byPayer.set(p.payer, e);
          }
          const funding = await detectSelfFunding(
            [...byPayer].map(([payer, e]) => ({ payer, firstPaidTs: e.first })),
            source,
            { borrowerAccounts: [b.hedera_account, b.split_contract_id], ignoreFunders: [c.LIEN_ACCOUNT_ID] },
          ).catch(() => null);
          for (const [payer, e] of byPayer) {
            const flag = funding?.flagged.get(payer);
            add({ id: payer, kind: "payer", label: payer, flagged: !!flag, reason: flag ? describeFlag(payer, flag) : undefined });
            links.push({ source: payer, target: b.split_contract_id, kind: "payment", amount: e.amount.toString(), count: e.count });
            if (flag && flag.kind !== "timing-cluster" && flag.via.length > 1) {
              // draw the funding path that gave it away
              for (let i = 0; i < flag.via.length - 1; i++) {
                const from = flag.via[i + 1];
                const to = flag.via[i];
                const fromNode = from === b.hedera_account ? b.split_contract_id : from;
                if (from !== b.hedera_account) add({ id: from, kind: "funder", label: from });
                links.push({ source: fromNode, target: to, kind: "funding" });
              }
            }
          }
        }
        return { updatedAt: Math.floor(Date.now() / 1000), nodes, links };
      })
    );
  }

  /** lien.eth, its ERC-8004 entry and the <borrower>.lien.eth fleet, read live through ENSv2. */
  app.get(
    "/identity",
    wrap(() =>
      cached("identity", 60_000, async () => {
        const id = identity();
        const name = c.LIEN_ENS_NAME;
        const ens = lien.ens;
        const regKey = c.ERC8004_AGENT_ID ? `agent-registration[${erc7930(11155111, getAddress(c.ERC8004_REGISTRY))}][${c.ERC8004_AGENT_ID}]` : null;
        const [owner, context, mcp, web, pref, hederaAddr, reg, fleetRegistry, fleetAgent] = await Promise.all([
          ens.ownerOf(name),
          ens.text(name, "agent-context"),
          ens.text(name, "agent-endpoint[mcp]"),
          ens.text(name, "agent-endpoint[web]"),
          ens.data(name, "payment-preference"),
          ens.addr(name, evmCoinType(HEDERA_CHAIN_ID())),
          regKey ? ens.text(name, regKey) : Promise.resolve(null),
          ens.text(name, "lien.fleet.registry"),
          ens.text(name, "lien.fleet.agent"),
        ]);
        let erc8004: { agentId: string; owner: string; uri: string } | null = null;
        if (c.ERC8004_AGENT_ID) {
          try {
            const pub = sepoliaClients().public;
            const abi = parseAbi(["function ownerOf(uint256) view returns (address)", "function tokenURI(uint256) view returns (string)"]);
            const [o, uri] = await Promise.all([
              pub.readContract({ address: c.ERC8004_REGISTRY as Address, abi, functionName: "ownerOf", args: [BigInt(c.ERC8004_AGENT_ID)] }),
              pub.readContract({ address: c.ERC8004_REGISTRY as Address, abi, functionName: "tokenURI", args: [BigInt(c.ERC8004_AGENT_ID)] }),
            ]);
            erc8004 = { agentId: c.ERC8004_AGENT_ID, owner: o, uri };
          } catch (e) {
            log.warn("ERC-8004 read failed", (e as Error).message);
          }
        }
        const fleet = await Promise.all(
          lien.store.borrowers().map(async (b) => {
            const sub = fleetName(b.ens_name);
            const [tier, status, payTo, ontime, late] = await Promise.all([
              ens.text(sub, "lien.tier"),
              ens.text(sub, "lien.status"),
              ens.hederaPaymentAddress(sub),
              ens.text(sub, "lien.loans.ontime"),
              ens.text(sub, "lien.loans.late"),
            ]);
            return { name: sub, borrower: b.ens_name, resolves: tier !== null, tier, status, payTo, onTime: ontime, late };
          }),
        );
        return {
          name,
          owner,
          resolver: id?.resolver ?? null,
          records: {
            "agent-context": context,
            "agent-endpoint[mcp]": mcp,
            "agent-endpoint[web]": web,
            ...(regKey ? { [regKey]: reg } : {}),
            "payment-preference": pref,
            [`addr(${evmCoinType(HEDERA_CHAIN_ID())})`]: hederaAddr,
            "lien.fleet.registry": fleetRegistry,
            "lien.fleet.agent": fleetAgent,
          },
          erc8004,
          fleet: { subregistry: id?.subregistry ?? null, resolver: id?.fleetResolver ?? null, agent: id?.fleetAgent ?? null, agentKeys: [...FLEET_TEXT_KEYS, `addr(${evmCoinType(HEDERA_CHAIN_ID())})`], names: fleet },
        };
      }),
    ),
  );

  /** What a borrower's name looks like right now: owner, resolver, payment address, lock records. */
  app.get(
    "/names/:name",
    wrap((req) =>
      cached(`name:${req.params.name}`, 15_000, async () => {
        const name = String(req.params.name).toLowerCase();
        const ens = lien.ens;
        const [owner, resolver, payTo, status, loan, mcp, context, description] = await Promise.all([
          ens.ownerOf(name).catch(() => null),
          ens.resolverOf(name).catch(() => null),
          ens.hederaPaymentAddress(name),
          ens.text(name, "lien.status"),
          ens.text(name, "lien.loan"),
          ens.text(name, "agent-endpoint[mcp]"),
          ens.text(name, "agent-context"),
          ens.text(name, "description"),
        ]);
        return { name, owner, resolver, hederaPaymentAddress: payTo, lienStatus: status, lienLoan: loan, mcp, agentContext: context, description, lockedByVault: owner ? getAddress(owner) === getAddress(c.LIEN_VAULT || owner) && !!c.LIEN_VAULT : false };
      }),
    ),
  );
}
