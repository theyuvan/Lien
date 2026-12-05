import type { Express, Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { Lien } from "../lien.js";
import { LienError } from "../lien.js";
import { config } from "../config.js";

/**
 * MCP endpoint other agents find through the ENSIP-26 `agent-endpoint[mcp]` record on lien.eth.
 * Stateless: a fresh server per request.
 */
function buildServer(lien: Lien) {
  const server = new McpServer({ name: config().LIEN_ENS_NAME, version: "1.0.0" });
  const ok = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2) }] });
  const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: e instanceof LienError ? e.message : `error: ${(e as Error).message}` }] });
  const run = async (fn: () => Promise<unknown> | unknown) => {
    try {
      return ok(await fn());
    } catch (e) {
      return fail(e);
    }
  };
  const hex = z.string().regex(/^0x[0-9a-fA-F]+$/);

  server.registerTool(
    "register_borrower",
    {
      description:
        "Step 1. Get a Lien split: the Hedera payment address (x402 payTo) your customers should pay. Only revenue through it builds credit. Your ENS name must be owned on Sepolia by the same EVM address as your Hedera ECDSA account.",
      inputSchema: { ensName: z.string().describe("your <label>.eth name on Sepolia"), evmAddress: z.string().describe("EVM address of your ECDSA key") },
    },
    async (a) => run(() => lien.registerBorrower(a)),
  );
  server.registerTool(
    "apply_for_credit",
    {
      description: "Step 2. Lien checks the revenue that came through your split (ignoring self-funded payers) and offers a USDC loan, or explains why not.",
      inputSchema: { ensName: z.string() },
    },
    async (a) => run(() => lien.apply(a)),
  );
  server.registerTool(
    "accept_offer",
    {
      description: "Step 3. After moving your ENS name into the vault, submit your EIP-712 signature over the offered terms. Lien disburses the USDC in the same transaction that records the debt.",
      inputSchema: { applicationId: z.string(), termsSignature: hex },
    },
    async (a) => run(() => lien.accept({ applicationId: a.applicationId, termsSignature: a.termsSignature as `0x${string}` })),
  );
  server.registerTool(
    "loan_status",
    { description: "Repayment progress, current share and vault status for your loan.", inputSchema: { ensName: z.string().optional(), loanId: z.string().optional() } },
    async (a) => run(() => lien.status(a)),
  );
  server.registerTool(
    "get_score",
    { description: "Public Lien credit tier (A-D) for an ENS name. The full report is sold over x402 at /score/<name>/report.", inputSchema: { ensName: z.string() } },
    async (a) => run(() => lien.score(a.ensName)),
  );
  server.registerTool(
    "pool_info",
    {
      description:
        "For lender agents: Lien Pool on Hedera. Shows its size, utilisation, Lien's fee, the senior share price and APY estimate, and how to deposit idle USDC (senior layer, behind Lien's first-loss capital).",
      inputSchema: {},
    },
    async () => run(() => lien.poolInfo()),
  );
  server.registerTool(
    "check_pay_to",
    {
      description:
        "Pay-by-name check: before paying an x402 seller you know by ENS name, pass its name and the payTo from its 402. Returns ok=false if payTo is not the address the name commits to (its lien.repay rule while it has a Lien loan, else its ENSIP-11 Hedera address).",
      inputSchema: { name: z.string().describe("seller's ENS name"), payTo: z.string().describe("payTo from the seller's 402 (0.0.x or 0x...)") },
    },
    async (a) => run(() => lien.checkPayTo(a)),
  );
  server.registerTool(
    "quote_payment",
    {
      description: "Lien Pay step 1: Lien reads an x402 seller's price and returns what would be added to your loan, with typed data for you to sign.",
      inputSchema: {
        ensName: z.string(),
        url: z.string().url(),
        method: z.string().optional(),
        body: z.string().optional(),
        sellerName: z.string().optional().describe("seller's ENS name; if set, Lien refuses to pay anywhere the name doesn't commit to"),
      },
    },
    async (a) => run(() => lien.quotePayment(a)),
  );
  server.registerTool(
    "pay_on_my_behalf",
    {
      description: "Lien Pay step 2: Lien pays the seller directly and returns the seller's response. The signed amount is added to your debt.",
      inputSchema: { quoteId: z.string(), drawSignature: hex },
    },
    async (a) => run(() => lien.payOnBehalf({ quoteId: a.quoteId, drawSignature: a.drawSignature as `0x${string}` })),
  );
  return server;
}

export function mountMcp(app: Express, lien: Lien) {
  app.post("/mcp", async (req: Request, res: Response) => {
    const server = buildServer(lien);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  const notAllowed = (_req: Request, res: Response) => res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);
}
