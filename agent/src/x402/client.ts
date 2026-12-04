import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentRequirements } from "@x402/core/types";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { config, HEDERA_CAIP2 } from "../config.js";
import { lienKey } from "../hedera/client.js";

/**
 * Lien's own x402 buyer. Used for (1) Lien Pay: paying a seller on a borrower's behalf, and
 * (2) Lien's paid inputs (data / risk checks it buys per application). Every payment is in
 * USDC on Hedera and is capped per call by a payment policy.
 */
export function lienPayingFetch(maxMicroUsdc: bigint) {
  const c = config();
  const signer = createClientHederaSigner(c.LIEN_ACCOUNT_ID, lienKey(), { network: HEDERA_CAIP2() });
  const client = new x402Client()
    .register(HEDERA_CAIP2(), new ExactHederaScheme(signer))
    .registerPolicy((_v, accepts) =>
      accepts.filter((r) => r.network === HEDERA_CAIP2() && r.asset === c.USDC_TOKEN_ID && BigInt(r.amount) <= maxMicroUsdc),
    );
  return wrapFetchWithPayment(fetch, client);
}

/** Reads a seller's 402 quote without paying. */
export async function quote(url: string, init?: RequestInit): Promise<{ requirements: PaymentRequirements[]; status: number }> {
  const res = await fetch(url, init);
  if (res.status !== 402) return { requirements: [], status: res.status };
  const header = res.headers.get("PAYMENT-REQUIRED");
  if (header) return { requirements: decodePaymentRequiredHeader(header).accepts, status: 402 };
  const body = (await res.json().catch(() => ({}))) as { accepts?: PaymentRequirements[] };
  return { requirements: body.accepts ?? [], status: 402 };
}

/** Picks the USDC-on-Hedera requirement from a quote. */
export function usdcRequirement(reqs: PaymentRequirements[]): PaymentRequirements | undefined {
  const c = config();
  return reqs.find((r) => r.scheme === "exact" && r.network === HEDERA_CAIP2() && r.asset === c.USDC_TOKEN_ID);
}

export function settlementOf(res: Response): { transaction?: string; payer?: string } | null {
  const h = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
  if (!h) return null;
  try {
    const s = decodePaymentResponseHeader(h) as { transaction?: string; payer?: string };
    return s;
  } catch {
    return null;
  }
}
