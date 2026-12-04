import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Server } from "node:http";

// Throwaway config: random keys, in-memory DB. No transactions are sent by these tests.
process.env.LIEN_ACCOUNT_ID = "0.0.1234";
process.env.LIEN_EVM_PRIVATE_KEY = "0x" + "11".repeat(32);
process.env.SEPOLIA_PRIVATE_KEY = "0x" + "22".repeat(32);
process.env.OWNER_TOKEN = "test-owner-token-123456";
process.env.DB_PATH = ":memory:";
process.env.HCS_LEDGER_TOPIC = "";
process.env.HCS_DECISIONS_TOPIC = "";

let server: Server;
let base = "";

beforeAll(async () => {
  const { Store } = await import("../src/store.js");
  const { Lien } = await import("../src/lien.js");
  const { createApp } = await import("../src/server/api.js");
  const app = createApp(new Lien(new Store(":memory:")));
  await new Promise<void>((r) => {
    server = app.listen(0, () => r());
  });
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
}, 120_000);
afterAll(() => server?.close());

describe("HTTP + MCP surface", () => {
  it("serves the agent card and ERC-8004 registration file", async () => {
    const card = await (await fetch(base + "/")).json();
    expect(card.endpoints.mcp).toMatch(/\/mcp$/);
    const reg = await (await fetch(base + "/.well-known/erc8004.json")).json();
    expect(reg.type).toContain("eip-8004");
  });

  it("lists the seven MCP tools", async () => {
    const res = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const body = await res.json();
    const names = body.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["accept_offer", "apply_for_credit", "get_score", "loan_status", "pay_on_my_behalf", "quote_payment", "register_borrower"]);
  });

  it("asks for an x402 payment before serving the full report", async () => {
    const res = await fetch(base + "/score/someone.eth/report");
    expect(res.status).toBe(402);
    const header = res.headers.get("PAYMENT-REQUIRED");
    expect(header).toBeTruthy();
    const decoded = JSON.parse(Buffer.from(header!, "base64").toString("utf8"));
    const req = decoded.accepts[0];
    expect(req.network).toBe("hedera:testnet");
    expect(req.asset).toBe("0.0.429274");
    expect(req.payTo).toBe("0.0.1234");
    expect(req.amount).toBe("50000");
  }, 30_000);

  it("keeps the free score public and the owner console locked", async () => {
    const s = await (await fetch(base + "/score/nobody.eth")).json();
    expect(s.tier).toBe("D");
    expect((await fetch(base + "/owner/queue")).status).toBe(401);
    const ok = await fetch(base + "/owner/queue", { headers: { authorization: "Bearer test-owner-token-123456" } });
    expect(ok.status).toBe(200);
  });
});
