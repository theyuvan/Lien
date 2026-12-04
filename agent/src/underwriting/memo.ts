import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { config } from "../config.js";
import { usdc } from "../util/units.js";
import { log } from "../log.js";

/**
 * The LLM reads the same evidence as the rules and proposes terms plus a short memo. It is a
 * one-way guardrail: the final terms take the stricter of rules and LLM on every field, so the
 * model can tighten a loan but never loosen it. If the call fails, the loan is declined.
 */

const MemoSchema = z.object({
  verdict: z.enum(["approve", "decline"]),
  maxPrincipalUsdc: z.number().describe("Largest principal you would lend, in USDC"),
  minRateBps: z.number().int().describe("Lowest flat fee for the term you would accept, in basis points of principal"),
  minShareBps: z.number().int().describe("Lowest repayment share of each incoming payment, in basis points"),
  risks: z.array(z.string()).describe("Concrete risks you see in the evidence, most important first"),
  memo: z.string().describe("Two to four sentences a human credit officer can read in ten seconds"),
});
export type Memo = z.infer<typeof MemoSchema>;

const SYSTEM = `You are the credit officer inside Lien, an agent that lends small amounts of USDC to other AI agents on Hedera.
Loans are repaid automatically: every customer payment to the borrower passes through a split contract that sends Lien a fixed share until the debt is paid. While the loan is open, the borrower's ENS name is held in a vault so it cannot redirect payments.

You receive the evidence the rule engine used and the terms it proposes. Your job is to look for what the rules might miss: revenue that looks staged, a business that is shrinking, a payer mix that could vanish, odd profile records, or anything in the external risk signal.
- Only rely on the evidence given. Do not invent facts.
- If the evidence supports the rule terms, return them unchanged. Tighten them when you see a specific risk, and say which.
- Decline only for a concrete reason.
Keep the memo short and plain.`;

export async function creditMemo(evidence: Record<string, unknown>): Promise<{ memo: Memo; costUsd: number } | { error: string }> {
  const c = config();
  const client = new Anthropic();
  try {
    const response = await client.beta.messages.parse({
      model: c.ANTHROPIC_MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium", format: zodOutputFormat(MemoSchema) },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: `Evidence and proposed terms (JSON, money in micro-USDC unless the key says otherwise):\n${JSON.stringify(evidence, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}`,
        },
      ],
    });
    const r = response as unknown as {
      stop_reason: string;
      parsed_output: Memo | null;
      usage: { input_tokens: number; output_tokens: number };
    };
    const costUsd = (r.usage.input_tokens * c.LLM_INPUT_USD_PER_MTOK + r.usage.output_tokens * c.LLM_OUTPUT_USD_PER_MTOK) / 1e6;
    if (r.stop_reason === "refusal") return { error: "model declined to assess this application" };
    if (!r.parsed_output) return { error: `no structured memo (stop_reason ${r.stop_reason})` };
    return { memo: r.parsed_output, costUsd };
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return { error: "LLM rate limited" };
    if (e instanceof Anthropic.AuthenticationError) return { error: "LLM credentials missing or invalid" };
    if (e instanceof Anthropic.APIError) return { error: `LLM API error ${e.status}` };
    log.error("credit memo failed", e);
    return { error: (e as Error).message };
  }
}

export function memoLimits(m: Memo) {
  return { maxPrincipal: usdc(Math.max(0, m.maxPrincipalUsdc)), minRateBps: Math.max(0, m.minRateBps), minShareBps: Math.max(0, m.minShareBps) };
}
