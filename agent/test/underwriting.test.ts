import { describe, it, expect } from "vitest";
import { hashStruct, keccak256, toBytes } from "viem";
import { detectSelfFunding, type FundingGraphSource } from "../src/underwriting/funding.js";
import { revenueStats, type Payment } from "../src/underwriting/revenue.js";
import { ruleTerms, stricter, utilisationRateBps, type Policy } from "../src/underwriting/terms.js";
import { scorePoints, tierOf } from "../src/underwriting/score.js";
import { usdc, fmtUsdc } from "../src/util/units.js";
import { erc7930, evmCoinType, entityToEvm, evmToEntity } from "../src/util/ids.js";

function graph(edges: Record<string, string[]>, created: Record<string, number> = {}): FundingGraphSource {
  return {
    funders: async (a) => (edges[a] ?? []).map((funder, i) => ({ funder, ts: 1000 + i })),
    createdAt: async (a) => created[a] ?? null,
  };
}

describe("self-funding detection", () => {
  it("flags payers funded by the borrower within two hops", async () => {
    const src = graph({ p1: ["borrower"], p2: ["mid"], mid: ["borrower"], p3: ["alice"], borrower: ["faucet"] });
    const r = await detectSelfFunding(
      [{ payer: "p1", firstPaidTs: 5000 }, { payer: "p2", firstPaidTs: 5000 }, { payer: "p3", firstPaidTs: 5000 }],
      src,
      { borrowerAccounts: ["borrower"], ignoreFunders: ["faucet"] },
    );
    expect(r.flagged.get("p1")?.kind).toBe("funded-by-borrower");
    expect(r.flagged.get("p2")?.kind).toBe("funded-by-borrower");
    expect([...r.clean]).toEqual(["p3"]);
  });

  it("flags payers sharing the borrower's funder, and ENSIP-28 accounts count as the borrower", async () => {
    const src = graph({ borrower: ["sponsor"], p1: ["sponsor"], p2: ["side"], p3: ["bob"] });
    const r = await detectSelfFunding(
      [{ payer: "p1", firstPaidTs: 1 }, { payer: "p2", firstPaidTs: 1 }, { payer: "p3", firstPaidTs: 1 }],
      src,
      { borrowerAccounts: ["borrower", "side"] },
    );
    expect(r.flagged.get("p1")?.kind).toBe("common-funder");
    expect(r.flagged.get("p2")?.kind).toBe("funded-by-borrower");
    expect(r.clean.has("p3")).toBe(true);
  });

  it("stops after maxHops", async () => {
    const src = graph({ p1: ["a"], a: ["b"], b: ["borrower"] });
    const r = await detectSelfFunding([{ payer: "p1", firstPaidTs: 1 }], src, { borrowerAccounts: ["borrower"], maxHops: 2 });
    expect(r.clean.has("p1")).toBe(true);
  });

  it("flags payers created together by one funder just before paying", async () => {
    const src = graph({ p1: ["farm"], p2: ["farm"], p3: ["farm"], p4: ["carol"] }, { p1: 10_000, p2: 10_100, p3: 10_200, p4: 10_000 });
    const r = await detectSelfFunding(
      ["p1", "p2", "p3", "p4"].map((payer) => ({ payer, firstPaidTs: 10_500 })),
      src,
      { borrowerAccounts: ["borrower"] },
    );
    expect(r.flagged.get("p1")?.kind).toBe("timing-cluster");
    expect(r.flagged.get("p3")?.kind).toBe("timing-cluster");
    expect(r.clean.has("p4")).toBe(true);
  });
});

describe("revenue stats", () => {
  const now = 7 * 86400;
  const pay = (payer: string, amt: number, day: number): Payment => ({ payer, amount: usdc(amt), ts: day * 86400 + 100 });

  it("computes R7, N, HHI and excludes flagged payers", () => {
    const ps = [pay("a", 10, 0), pay("b", 10, 1), pay("c", 10, 2), pay("d", 10, 3), pay("x", 100, 4)];
    const s = revenueStats(ps, new Set(["a", "b", "c", "d"]), now);
    expect(s.r7).toBe(usdc(40));
    expect(s.payers).toBe(4);
    expect(s.hhi).toBeCloseTo(0.25);
    expect(s.excluded).toBe(usdc(100));
  });

  it("measures volatility", () => {
    const steady = revenueStats([0, 1, 2, 3, 4, 5, 6].map((d) => pay("a", 1, d)), new Set(["a"]), now);
    const spiky = revenueStats([pay("a", 7, 6)], new Set(["a"]), now);
    expect(steady.cv).toBeCloseTo(0);
    expect(spiky.cv).toBeGreaterThan(2);
  });
});

describe("terms", () => {
  const policy: Policy = {
    maxLoan: usdc(25), minPayers: 3, maxHhi: 0.5, limitFactor: 0.3, baseRateBps: 300, volRateBps: 500,
    targetRepayDays: 7, minShareBps: 1000, maxShareBps: 5000, defaultShareBps: 6000, termDays: 14, capitalShare: 0.25,
  };
  const now = 7 * 86400;
  const stats = revenueStats(
    Array.from({ length: 28 }, (_, i) => ({ payer: `p${i % 4}`, amount: usdc(1), ts: Math.floor(i / 4) * 86400 + 10 })),
    new Set(["p0", "p1", "p2", "p3"]),
    now,
  );

  it("lends a share of clean revenue and sets a share that repays in ~T days", () => {
    const d = ruleTerms(stats, { freeUsdc: usdc(100), outstanding: 0n, paused: false }, policy);
    expect(d.ok).toBe(true);
    if (!d.ok) return;
    // 0.3 × 28 × (1 − 0.25) = 6.3
    expect(fmtUsdc(d.terms.principal)).toBe("6.3");
    expect(d.terms.debt).toBe(d.terms.principal + d.terms.interest);
    expect(d.terms.shareBps).toBeGreaterThanOrEqual(policy.minShareBps);
    expect(d.terms.shareBps).toBeLessThanOrEqual(policy.maxShareBps);
  });

  it("declines concentrated or thin revenue and paused treasuries", () => {
    const thin = revenueStats([{ payer: "a", amount: usdc(50), ts: 100 }], new Set(["a"]), now);
    const d = ruleTerms(thin, { freeUsdc: usdc(100), outstanding: 0n, paused: false }, policy);
    expect(d.ok).toBe(false);
    expect(ruleTerms(stats, { freeUsdc: usdc(100), outstanding: 0n, paused: true }, policy).ok).toBe(false);
  });

  it("caps by free capital", () => {
    const d = ruleTerms(stats, { freeUsdc: usdc(8), outstanding: 0n, paused: false }, policy);
    expect(d.ok && fmtUsdc(d.terms.principal)).toBe("2");
  });

  it("utilisation curve is gentle then steep", () => {
    expect(utilisationRateBps(0)).toBe(0);
    expect(utilisationRateBps(0.8)).toBe(200);
    expect(utilisationRateBps(1)).toBe(3200);
  });

  it("LLM can only tighten", () => {
    const d = ruleTerms(stats, { freeUsdc: usdc(100), outstanding: 0n, paused: false }, policy);
    if (!d.ok) throw new Error();
    const looser = stricter(d.terms, { maxPrincipal: usdc(1000), minRateBps: 0, minShareBps: 0 }, policy);
    expect(looser).toEqual(d.terms);
    const tighter = stricter(d.terms, { maxPrincipal: usdc(2), minRateBps: 2000, minShareBps: 4000 }, policy);
    expect(tighter.principal).toBe(usdc(2));
    expect(tighter.rateBps).toBe(2000);
    expect(tighter.shareBps).toBe(4000);
  });
});

describe("score", () => {
  it("tiers", () => {
    expect(tierOf(scorePoints({ onTime: 0, late: 0, defaults: 0, daysActive: 3 }))).toBe("D");
    expect(tierOf(scorePoints({ onTime: 3, late: 0, defaults: 0, daysActive: 30 }))).toBe("A");
    expect(tierOf(scorePoints({ onTime: 3, late: 0, defaults: 1, daysActive: 30 }))).toBe("B");
  });
});

describe("encodings", () => {
  it("ERC-7930 matches the ENSIP-25 and ENSIP-31 examples", () => {
    expect(erc7930(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432")).toBe("0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432");
    expect(erc7930(8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")).toBe("0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    expect(erc7930(1, null)).toBe("0x00010000010100");
  });

  it("ENSIP-11 coin type and Hedera ids", () => {
    expect(evmCoinType(296)).toBe(2147483944n);
    expect(entityToEvm("0.0.429274").toLowerCase()).toBe("0x0000000000000000000000000000000000068cda");
    expect(evmToEntity("0x0000000000000000000000000000000000068cda")).toBe("0.0.429274");
  });

  it("ENSIP-28 consent type hash matches the spec", () => {
    const h = keccak256(toBytes("Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)"));
    expect(h).toBe("0x8dff32c14409d396587044aa7663b77f60b1d374ec13710f3f0acdc3a810a94d");
    expect(typeof hashStruct).toBe("function");
  });

  it("usdc parsing", () => {
    expect(usdc(5.5)).toBe(5_500_000n);
    expect(usdc("0.000001")).toBe(1n);
    expect(fmtUsdc(5_500_000n)).toBe("5.5");
  });
});

describe("EIP-712 terms match LienSplit", () => {
  it("builds the same Terms type string as the contract's TERMS_TYPEHASH", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { termsTypedData } = await import("../src/hedera/split.js");
    const sol = fs.readFileSync(path.resolve(__dirname, "../../contracts/contracts/LienSplit.sol"), "utf8");
    const onChain = sol.match(/"(Terms\([^"]+\))"/)![1];
    const t = termsTypedData("0x0000000000000000000000000000000000000001", { loanId: 1n, principal: 1n, debt: 1n, shareBps: 1, stepShareBps: 1, defaultShareBps: 1, dueAt: 1n, deadline: 1n });
    const local = `Terms(${t.types.Terms.map((f) => `${f.type} ${f.name}`).join(",")})`;
    expect(local).toBe(onChain);
  }, 60_000);
});
