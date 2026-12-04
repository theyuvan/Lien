import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { ApiError, GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { config } from "../config.js";
import { usdc } from "../util/units.js";
import { log } from "../log.js";

/**
 * The LLM reads the same evidence as the rules and proposes terms plus a short memo. It is a
 * one-way guardrail: the final terms take the stricter of rules and LLM on every field, so the
 * model can tighten a loan but never loosen it. If the call fails, the loan is declined.
 *
 * Provider is chosen by LLM_PROVIDER: "gemini" (Google Gen AI SDK) or "anthropic" (Claude).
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
type MemoResult = { memo: Memo; costUsd: number; model: string } | { error: string };

const SYSTEM = `You are the credit officer inside Lien, an agent that lends small amounts of USDC to other AI agents on Hedera.
Loans are repaid automatically: every customer payment to the borrower passes through a split contract that sends Lien a fixed share until the debt is paid. While the loan is open, the borrower's ENS name is held in a vault so it cannot redirect payments.

Lien exists to give new agents their first credit. Being new, having a short history or having few payers is expected, and the rule engine already prices it: the limit is a small fraction of clean revenue (0.3 × R7 × (1 − concentration)), the fee rises with day-to-day volatility and with how much of Lien's capital is lent out, the repayment share is sized to clear the loan in about a week, payers funded by the borrower are already excluded, and there is a hard per-loan cap. Do not decline or tighten just because the borrower is new, revenue arrived in a short window, or there are only a few payers.

You receive the evidence the rule engine used and the terms it proposes. Your job is to look for what the rules might miss: revenue that looks staged in ways the funding check did not catch, a business that is shrinking, a single payer that dominates, profile records that contradict the payments (for example an ENS payment address that bypasses the split), or anything in the external risk signal.
- Only rely on the evidence given. Do not invent facts.
- If the evidence supports the rule terms, return them unchanged. Tighten them when you see a specific risk the rules did not already price, and say which.
- Decline only for a concrete red flag: signs of fraud, self-dealing, or income that is disappearing.
- To call revenue staged or self-dealt you must name the specific payer and the evidence. Timing alone (for example all revenue in one day, or a borrower active for less than a day) is not evidence: the funding check in selfFunding has already traced every payer, and the rules already price volatility.
- A borrower that has repaid earlier Lien loans on time (history.onTime) has shown that its revenue reaches Lien.
Keep the memo short and plain.`;

const evidenceText = (evidence: Record<string, unknown>) =>
  `Evidence and proposed terms (JSON, money in micro-USDC unless the key says otherwise):\n${JSON.stringify(
    evidence,
    (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    2,
  )}`;

export async function creditMemo(evidence: Record<string, unknown>): Promise<MemoResult> {
  return config().LLM_PROVIDER === "gemini" ? geminiMemo(evidence) : claudeMemo(evidence);
}

async function geminiMemo(evidence: Record<string, unknown>): Promise<MemoResult> {
  const c = config();
  if (!c.GEMINI_API_KEY) return { error: "GEMINI_API_KEY not set" };
  // v1beta serves the `-latest` aliases and JSON-schema output.
  // SDK retries are off (they back off up to 60s each); the loop below retries a bounded number of times.
  const ai = new GoogleGenAI({ apiKey: c.GEMINI_API_KEY, apiVersion: "v1beta", httpOptions: { timeout: 60_000, retryOptions: { attempts: 1 } } });
  const models = [...new Set([c.GEMINI_MODEL, c.GEMINI_FALLBACK_MODEL].filter(Boolean))];
  let lastError = "no model tried";

  // Overload (503) and rate limits (429) are usually brief: retry, then fall back to the next model.
  for (const model of models) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: evidenceText(evidence),
          config: {
            systemInstruction: SYSTEM,
            temperature: 0, // same evidence, same answer
            responseMimeType: "application/json",
            responseJsonSchema: z.toJSONSchema(MemoSchema),
          },
        });
        const u = res.usageMetadata;
        const inTok = u?.promptTokenCount ?? 0;
        const outTok = (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
        const costUsd = (inTok * c.LLM_INPUT_USD_PER_MTOK + outTok * c.LLM_OUTPUT_USD_PER_MTOK) / 1e6;
        const text = res.text;
        if (!text) return { error: `empty Gemini response (${res.candidates?.[0]?.finishReason ?? "no candidate"})` };
        const parsed = MemoSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return { error: "Gemini memo did not match the schema" };
        return { memo: parsed.data, costUsd, model };
      } catch (e) {
        const status = e instanceof ApiError ? e.status : 0;
        lastError = `Gemini ${model}: ${status || "error"} ${(e as Error).message.match(/"message":"([^"]{0,160})/)?.[1] ?? (e as Error).message.slice(0, 160)}`;
        log.warn("credit memo attempt failed", lastError);
        const retryable = status === 429 || status === 500 || status === 503 || status === 504;
        if (!retryable) break; // try the next model
        // A daily quota of 0 (e.g. Pro on the free tier) won't clear by waiting.
        if (status === 429 && /limit: 0/.test((e as Error).message)) break;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }
  return { error: lastError };
}

async function claudeMemo(evidence: Record<string, unknown>): Promise<MemoResult> {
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
      messages: [{ role: "user", content: evidenceText(evidence) }],
    });
    const costUsd = (response.usage.input_tokens * c.LLM_INPUT_USD_PER_MTOK + response.usage.output_tokens * c.LLM_OUTPUT_USD_PER_MTOK) / 1e6;
    if (response.stop_reason === "refusal") return { error: "model declined to assess this application" };
    if (!response.parsed_output) return { error: `no structured memo (stop_reason ${response.stop_reason})` };
    return { memo: response.parsed_output as Memo, costUsd, model: c.ANTHROPIC_MODEL };
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return { error: "LLM rate limited" };
    if (e instanceof Anthropic.AuthenticationError) return { error: "LLM credentials missing or invalid" };
    if (e instanceof Anthropic.APIError) return { error: `LLM API error ${e.status}` };
    log.error("Claude credit memo failed", e);
    return { error: (e as Error).message };
  }
}

export function memoLimits(m: Memo) {
  return { maxPrincipal: usdc(Math.max(0, m.maxPrincipalUsdc)), minRateBps: Math.max(0, m.minRateBps), minShareBps: Math.max(0, m.minShareBps) };
}
