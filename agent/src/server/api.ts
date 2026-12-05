import express, { type NextFunction, type Request, type Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { z } from "zod";
import { config, HEDERA_CAIP2 } from "../config.js";
import { Lien, LienError } from "../lien.js";
import { Mirror, hashscanTopic } from "../hedera/mirror.js";
import { mountMcp } from "./mcp.js";
import { mountCcip } from "./ccip.js";
import { cors, mountViews } from "./views.js";
import { usdc } from "../util/units.js";
import { log } from "../log.js";

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).then((body) => res.json(body)).catch(next);

export function agentCard() {
  const c = config();
  return {
    name: c.LIEN_ENS_NAME,
    description: "Lien lends small amounts of USDC to AI agents on Hedera and is repaid automatically from their own income. The agent's ENS name is the collateral.",
    endpoints: { mcp: `${c.PUBLIC_URL}/mcp`, http: c.PUBLIC_URL },
    network: HEDERA_CAIP2(),
    account: c.LIEN_ACCOUNT_ID,
    usdc: c.USDC_TOKEN_ID,
    ledgerTopic: c.HCS_LEDGER_TOPIC || null,
    decisionsTopic: c.HCS_DECISIONS_TOPIC || null,
    erc8004: c.ERC8004_AGENT_ID ? { registry: c.ERC8004_REGISTRY, agentId: c.ERC8004_AGENT_ID, chainId: 11155111 } : null,
    products: {
      "lien-cash": "USDC loan repaid by a share of every payment into your split",
      "lien-pay": "Lien pays an x402 seller for you; the price plus a small fee is added to your loan",
      "lien-score": `Free tier lookup; full report over x402 for ${c.REPORT_PRICE_USDC} USDC`,
    },
  };
}

export function createApp(lien: Lien) {
  const c = config();
  const app = express();
  cors(app); // before the x402 paywall so its 402 responses carry CORS headers too
  app.use(express.json({ limit: "256kb" }));

  // --- x402: Lien sells credit reports and books each sale as revenue ------------------------
  const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: c.X402_FACILITATOR_URL }))
    .register(HEDERA_CAIP2(), new ExactHederaScheme({ defaultAssets: { [HEDERA_CAIP2()]: { asset: c.USDC_TOKEN_ID, decimals: 6 } } }))
    .onAfterSettle(async (ctx) => {
      if (!ctx.result.success) return;
      await lien.books.revenue("report", BigInt(ctx.requirements.amount), ctx.result.transaction, ctx.result.payer);
    });
  app.use(
    paymentMiddleware(
      {
        "GET /score/:name/report": {
          accepts: { scheme: "exact", network: HEDERA_CAIP2(), payTo: c.LIEN_ACCOUNT_ID, price: { amount: usdc(c.REPORT_PRICE_USDC).toString(), asset: c.USDC_TOKEN_ID } },
          description: "Full Lien credit report for an ENS name: loans, repayments, decisions",
          mimeType: "application/json",
        },
      },
      resourceServer,
    ),
  );

  // --- public -----------------------------------------------------------------------------
  app.get("/", (_req, res) => res.json(agentCard()));
  app.get("/health", (_req, res) => res.json({ ok: true, frozen: lien.store.frozen }));
  // ERC-8004 registration file (the agentURI registered on Sepolia).
  app.get("/.well-known/erc8004.json", (_req, res) => {
    const card = agentCard();
    res.json({
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: card.name,
      description: card.description,
      services: [
        { name: "MCP", endpoint: card.endpoints.mcp },
        { name: "web", endpoint: card.endpoints.http },
        { name: "ENS", endpoint: card.name },
      ],
      registrations: c.ERC8004_AGENT_ID ? [{ agentId: Number(c.ERC8004_AGENT_ID), agentRegistry: `eip155:11155111:${c.ERC8004_REGISTRY}` }] : [],
      supportedTrust: ["reputation"],
    });
  });

  app.post("/borrowers", wrap(async (req) => lien.registerBorrower(z.object({ ensName: z.string(), evmAddress: z.string() }).parse(req.body))));
  app.post("/applications", wrap(async (req) => lien.apply(z.object({ ensName: z.string() }).parse(req.body))));
  app.post(
    "/applications/:id/accept",
    wrap(async (req) => lien.accept({ applicationId: String(req.params.id), termsSignature: z.string().regex(/^0x[0-9a-fA-F]+$/).parse(req.body?.termsSignature) as `0x${string}` })),
  );
  app.get("/loans/:id", wrap(async (req) => lien.status({ loanId: String(req.params.id) })));
  app.get("/status/:name", wrap(async (req) => lien.status({ ensName: String(req.params.name) })));
  app.get("/pool", wrap(async () => lien.poolInfo()));
  app.get("/pay-by-name/:name", wrap(async (req) => lien.checkPayTo({ name: String(req.params.name), payTo: z.string().parse(req.query.payTo) })));
  app.get("/score/:name", wrap(async (req) => lien.score(String(req.params.name))));
  app.get("/score/:name/report", wrap(async (req) => lien.report(String(req.params.name))));
  app.post(
    "/pay/quote",
    wrap(async (req) =>
      lien.quotePayment(z.object({ ensName: z.string(), url: z.string().url(), method: z.string().optional(), body: z.string().optional(), headers: z.record(z.string(), z.string()).optional(), sellerName: z.string().optional() }).parse(req.body)),
    ),
  );
  app.post("/pay/:quoteId", wrap(async (req) => lien.payOnBehalf({ quoteId: String(req.params.quoteId), drawSignature: z.string().parse(req.body?.drawSignature) as `0x${string}` })));

  app.get(
    "/books",
    wrap(async () => {
      const totals = lien.store.totals();
      const t = await lien.treasury.snapshot().catch(() => null);
      return {
        ...totals,
        ledger: c.HCS_LEDGER_TOPIC ? hashscanTopic(c.HCS_LEDGER_TOPIC) : null,
        decisions: c.HCS_DECISIONS_TOPIC ? hashscanTopic(c.HCS_DECISIONS_TOPIC) : null,
        treasury: t && { usdc: t.usdcBalance.toString(), hbarTinybar: t.hbarTinybar.toString(), utilisation: t.utilisation, paused: t.paused, reasons: t.reasons },
        loans: lien.store.loans().map((l) => ({ loanId: l.loan_id, name: l.ens_name, status: l.status, principal: l.principal, repaid: l.repaid_total, dueAt: l.due_at })),
      };
    }),
  );
  app.get(
    "/ledger/:topic",
    wrap(async (req) => {
      const topic = req.params.topic === "decisions" ? c.HCS_DECISIONS_TOPIC : c.HCS_LEDGER_TOPIC;
      if (!topic) throw new LienError("topic not configured", 404);
      return new Mirror().topicMessages(topic, { sinceSeq: Number(req.query.since ?? 0), limit: 100 });
    }),
  );

  // --- owner console API (human in the loop) -----------------------------------------------
  const owner = express.Router();
  owner.use((req, res, next) => {
    const got = Buffer.from(req.header("authorization")?.replace(/^Bearer /, "") ?? "");
    const want = Buffer.from(c.OWNER_TOKEN);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return void res.status(401).json({ error: "owner token required" });
    next();
  });
  owner.get("/queue", (_req, res) => res.json(lien.store.applications("pending-owner").map((a) => ({ ...a, terms: JSON.parse(a.terms_json ?? "null"), reasons: JSON.parse(a.reasons_json) }))));
  owner.get("/applications", (_req, res) => res.json(lien.store.applications()));
  owner.get("/loans", (_req, res) => res.json(lien.store.loans()));
  owner.post("/applications/:id/approve", wrap(async (req) => lien.ownerApprove(String(req.params.id))));
  owner.post("/loans/:id/write-off", wrap(async (req) => lien.writeOff(String(req.params.id))));
  owner.post("/applications/:id/decline", wrap(async (req) => lien.ownerDecline(String(req.params.id), req.body?.reason)));
  owner.post(
    "/freeze",
    wrap(async (req) => {
      const frozen = z.object({ frozen: z.boolean() }).parse(req.body).frozen;
      lien.store.setFrozen(frozen);
      await lien.books.post({ kind: "treasury", usdc: "0", hbar: "0", utilisation: 0, paused: frozen }).catch(() => undefined);
      log.warn(`owner ${frozen ? "froze" : "unfroze"} lending`);
      return { frozen };
    }),
  );
  app.use("/owner", owner);

  mountViews(app, lien);
  mountMcp(app, lien);
  mountCcip(app, lien);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) return void res.status(400).json({ error: "invalid input", issues: err.issues });
    if (err instanceof LienError) return void res.status(err.status).json({ error: err.message });
    log.error("request failed", err);
    res.status(500).json({ error: (err as Error).message });
  });
  return app;
}
