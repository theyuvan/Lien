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
process.env.POOL_ADDRESS = ""; // the pool is deployed on testnet; unit tests run without it

let server: Server;
let base = "";
let store: import("../src/store.js").Store;

beforeAll(async () => {
  const { Store } = await import("../src/store.js");
  const { Lien } = await import("../src/lien.js");
  const { createApp } = await import("../src/server/api.js");
  store = new Store(":memory:");
  const app = createApp(new Lien(store));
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

  it("lists the nine MCP tools", async () => {
    const res = await fetch(base + "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const body = await res.json();
    const names = body.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["accept_offer", "apply_for_credit", "check_pay_to", "get_score", "loan_status", "pay_on_my_behalf", "pool_info", "quote_payment", "register_borrower"]);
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

  it("reports the pool as not deployed when POOL_ADDRESS is unset", async () => {
    const p = await (await fetch(base + "/pool")).json();
    expect(p.enabled).toBe(false);
  });

  it("keeps the free score public and the owner console locked", async () => {
    const s = await (await fetch(base + "/score/nobody.eth")).json();
    expect(s.tier).toBe("D");
    expect((await fetch(base + "/owner/queue")).status).toBe(401);
    const ok = await fetch(base + "/owner/queue", { headers: { authorization: "Bearer test-owner-token-123456" } });
    expect(ok.status).toBe(200);
  });

  it("answers CCIP-Read for <borrower>.loan.lien.eth with a signature the resolver accepts", async () => {
    const v = await import("viem");
    const { privateKeyToAccount } = await import("viem/accounts");
    const { dnsEncode } = await import("../src/util/ids.js");
    store.upsertBorrower({ evm: "0x00000000000000000000000000000000000000aa", ens_name: "shop.eth", hedera_account: "0.0.5", split_evm: "0x00000000000000000000000000000000000a1b2c", split_contract_id: "0.0.662316", created_at: 1 });
    const recAbi = v.parseAbi(["function text(bytes32 node, string key) view returns (string)", "function addr(bytes32 node, uint256 coinType) view returns (bytes)"]);
    const resolveAbi = v.parseAbi(["function resolve(bytes name, bytes data) view returns (bytes)"]);
    const sender = "0x000000000000000000000000000000000000cc1d" as const;
    const ask = async (inner: `0x${string}`) => {
      const request = v.encodeFunctionData({ abi: resolveAbi, functionName: "resolve", args: [dnsEncode("shop.loan.lien.eth"), inner] });
      const res = await fetch(`${base}/ccip/${sender}/${request}.json`);
      expect(res.status).toBe(200);
      const [result, expires, sig] = v.decodeAbiParameters([{ type: "bytes" }, { type: "uint64" }, { type: "bytes" }], (await res.json()).data);
      const digest = v.keccak256(v.encodePacked(["bytes2", "address", "uint64", "bytes32", "bytes32"], ["0x1900", sender, expires, v.keccak256(request), v.keccak256(result)]));
      expect(await v.recoverAddress({ hash: digest, signature: sig })).toBe(privateKeyToAccount(`0x${"22".repeat(32)}`).address);
      return result;
    };
    const node = v.namehash("shop.loan.lien.eth");
    const status = await ask(v.encodeFunctionData({ abi: recAbi, functionName: "text", args: [node, "lien.status"] }));
    expect(v.decodeFunctionResult({ abi: recAbi, functionName: "text", data: status })).toBe("no-loan");
    const hedera = await ask(v.encodeFunctionData({ abi: recAbi, functionName: "addr", args: [node, BigInt((0x80000000 | 296) >>> 0)] }));
    expect(v.decodeFunctionResult({ abi: recAbi, functionName: "addr", data: hedera })).toBe("0x00000000000000000000000000000000000a1b2c");
  });
});
