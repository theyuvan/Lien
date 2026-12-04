/**
 * Demo customer: an independent account that buys from the shop over x402.
 *
 *   npm run demo:customer                 every demo customer buys COUNT times (default 1)
 *   COUNT=5 npm run demo:customer
 *   CUSTOMER_ACCOUNT_ID=0.0.x CUSTOMER_PRIVATE_KEY=<ecdsa hex> npm run demo:customer   (one specific buyer)
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { loadActors } from "./actors.js";

const network = (process.env.HEDERA_NETWORK === "mainnet" ? "hedera:mainnet" : "hedera:testnet") as `hedera:${string}`;
const url = process.env.SHOP_URL ?? "http://localhost:8500/forecast";
const count = Number(process.env.COUNT ?? 1);
const buyers = process.env.CUSTOMER_ACCOUNT_ID && process.env.CUSTOMER_PRIVATE_KEY
  ? [{ accountId: process.env.CUSTOMER_ACCOUNT_ID, key: process.env.CUSTOMER_PRIVATE_KEY }]
  : loadActors().filter((a) => a.role === "customer");
if (!buyers.length) throw new Error("no customers: run `npm run demo:setup` or set CUSTOMER_ACCOUNT_ID / CUSTOMER_PRIVATE_KEY");

for (let i = 0; i < count; i++) {
  for (const b of buyers) {
    const signer = createClientHederaSigner(b.accountId, PrivateKey.fromStringECDSA(b.key.replace(/^0x/, "")), { network });
    const pay = wrapFetchWithPayment(fetch, new x402Client().register(network, new ExactHederaScheme(signer)));
    const res = await pay(url);
    const h = res.headers.get("PAYMENT-RESPONSE");
    const settled = h ? (decodePaymentResponseHeader(h) as { transaction?: string }) : null;
    const body = await res.text();
    console.log(`${b.accountId} -> ${res.status} ${body.slice(0, 120)} ${settled?.transaction ? `tx ${settled.transaction}` : ""}`);
  }
}
process.exit(0);
