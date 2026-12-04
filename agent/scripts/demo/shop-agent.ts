/**
 * Demo borrower: a small service agent selling a paid endpoint over x402 on Hedera. Its payTo is
 * the Lien split, so every sale builds its credit history and repays its loan automatically.
 *
 *   SHOP_PAYTO=0.0.<split contract id> SHOP_PORT=8500 npm run demo:shop
 * (or omit SHOP_PAYTO and set BORROWER_ENS_NAME after `npm run borrower -- register`)
 */
import * as fs from "node:fs";
import * as path from "node:path";
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { ROOT } from "../../src/config.js";
import { actor } from "./actors.js";

const network = (process.env.HEDERA_NETWORK === "mainnet" ? "hedera:mainnet" : "hedera:testnet") as `hedera:${string}`;
const usdcId = process.env.USDC_TOKEN_ID ?? "0.0.429274";
const name = process.env.BORROWER_ENS_NAME ?? actor("shop")?.ensName ?? "shop.eth";
const saved = path.join(ROOT, "data", `borrower-${name}.json`);
const payTo = process.env.SHOP_PAYTO ?? (fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, "utf8")).payTo : undefined);
if (!payTo) throw new Error("set SHOP_PAYTO (the split contract id) or register the borrower first");
const price = process.env.SHOP_PRICE_MICRO ?? "100000"; // 0.10 USDC
const port = Number(process.env.SHOP_PORT ?? 8500);

const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: process.env.X402_FACILITATOR_URL ?? "https://x402.org/facilitator" })).register(
  network,
  new ExactHederaScheme({ defaultAssets: { [network]: { asset: usdcId, decimals: 6 } } }),
);

const app = express();
app.use(
  paymentMiddleware(
    {
      "GET /forecast": {
        accepts: { scheme: "exact", network, payTo, price: { amount: price, asset: usdcId } },
        description: `${name}: a short market forecast`,
        mimeType: "application/json",
      },
    },
    server,
  ),
);
app.get("/forecast", (_req, res) => {
  const moods = ["calm", "choppy", "trending up", "trending down"];
  res.json({ by: name, forecast: moods[Math.floor(Math.random() * moods.length)], at: new Date().toISOString() });
});
app.listen(port, () => console.log(`${name} selling GET /forecast for ${Number(price) / 1e6} USDC, payTo ${payTo}, on :${port}`));
