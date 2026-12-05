import { describe, it, expect } from "vitest";
import { encodeAbiParameters, encodeFunctionResult, parseAbi, type PublicClient } from "viem";
import { checkPayTo, payByName, PayByNameRefused, toEvm } from "../src/index.js";

const recAbi = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);
const SPLIT_EVM = "0x00000000000000000000000000000000000a1b2c";
const rule = JSON.stringify({ v: 1, lender: "0.0.7098247", payTo: "0.0.662316", payToEvm: SPLIT_EVM, shareBps: 2000, loan: "7" });

/** Fake Universal Resolver: answers text(lien.repay) and addr(hedera) from a record set. */
function fakeClient(records: { repay?: string; hedera?: string }): PublicClient {
  return {
    readContract: async ({ args }: { args: [string, `0x${string}`] }) => {
      const sel = args[1].slice(0, 10);
      if (sel === "0x59d1d43c") {
        if (!records.repay) throw new Error("no record");
        return [encodeFunctionResult({ abi: recAbi, functionName: "text", result: records.repay }), "0x"];
      }
      if (!records.hedera) throw new Error("no record");
      return [encodeFunctionResult({ abi: recAbi, functionName: "addr", result: records.hedera as `0x${string}` }), "0x"];
    },
  } as unknown as PublicClient;
}
const noMirror = (async () => new Response("", { status: 404 })) as typeof fetch;

describe("pay-by-name", () => {
  it("accepts the split named in lien.repay, by Hedera id or EVM address", async () => {
    const client = fakeClient({ repay: rule, hedera: SPLIT_EVM });
    expect((await checkPayTo("shop.eth", "0.0.662316", { client, fetch: noMirror })).ok).toBe(true);
    expect((await checkPayTo("shop.eth", SPLIT_EVM.toUpperCase().replace("0X", "0x"), { client, fetch: noMirror })).ok).toBe(true);
  });

  it("refuses a fresh wallet while a loan is open", async () => {
    const client = fakeClient({ repay: rule, hedera: SPLIT_EVM });
    const r = await checkPayTo("shop.eth", "0.0.999999", { client, fetch: noMirror });
    expect(r.ok).toBe(false);
    expect(r.enforced).toBe(true);
    expect(r.reason).toMatch(/lien\.repay/);
  });

  it("falls back to the Hedera address record, and enforces nothing with neither", async () => {
    expect((await checkPayTo("a.eth", "0.0.662316", { client: fakeClient({ hedera: SPLIT_EVM }), fetch: noMirror })).ok).toBe(true);
    expect((await checkPayTo("a.eth", "0.0.5", { client: fakeClient({ hedera: SPLIT_EVM }), fetch: noMirror })).ok).toBe(false);
    const none = await checkPayTo("a.eth", "0.0.5", { client: fakeClient({}), fetch: noMirror });
    expect(none).toMatchObject({ ok: true, enforced: false });
  });

  it("long-zero ids map to EVM addresses without the mirror", async () => {
    expect(await toEvm("0.0.662316", { fetch: noMirror })).toBe(SPLIT_EVM);
  });

  it("payByName never calls the paying fetch when the 402 points elsewhere", async () => {
    const header = btoa(JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network: "hedera:testnet", payTo: "0.0.999999" }] }));
    const sellerFetch = (async () => new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": header } })) as unknown as typeof fetch;
    let paid = false;
    const paying = async () => {
      paid = true;
      return new Response("ok");
    };
    const opts = { client: fakeClient({ repay: rule }), fetch: async (u: RequestInfo | URL, i?: RequestInit) => (String(u).includes("mirror") ? noMirror(u, i) : sellerFetch(u, i)) };
    await expect(payByName("shop.eth", "https://shop.example/forecast", paying, undefined, opts as never)).rejects.toBeInstanceOf(PayByNameRefused);
    expect(paid).toBe(false);
  });

  it("encodes nothing unexpected", () => {
    expect(encodeAbiParameters([{ type: "string" }], [rule]).length).toBeGreaterThan(0);
  });
});
