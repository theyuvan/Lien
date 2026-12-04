/**
 * Demo customer: an independent account that buys from the shop over x402.
 *
 *   CUSTOMER_ACCOUNT_ID=0.0.x CUSTOMER_PRIVATE_KEY=<ecdsa hex> SHOP_URL=http://localhost:8500/forecast COUNT=3 npm run demo:customer
 */
import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";

const network = (process.env.HEDERA_NETWORK === "mainnet" ? "hedera:mainnet" : "hedera:testnet") as `hedera:${string}`;
const accountId = process.env.CUSTOMER_ACCOUNT_ID;
const keyHex = process.env.CUSTOMER_PRIVATE_KEY;
if (!accountId || !keyHex) throw new Error("set CUSTOMER_ACCOUNT_ID and CUSTOMER_PRIVATE_KEY");
const url = process.env.SHOP_URL ?? "http://localhost:8500/forecast";
const count = Number(process.env.COUNT ?? 1);

const signer = createClientHederaSigner(accountId, PrivateKey.fromStringECDSA(keyHex.replace(/^0x/, "")), { network });
const pay = wrapFetchWithPayment(fetch, new x402Client().register(network, new ExactHederaScheme(signer)));

for (let i = 0; i < count; i++) {
  const res = await pay(url);
  const h = res.headers.get("PAYMENT-RESPONSE");
  const settled = h ? (decodePaymentResponseHeader(h) as { transaction?: string }) : null;
  console.log(res.status, JSON.stringify(await res.json()), settled?.transaction ?? "");
}
process.exit(0);
