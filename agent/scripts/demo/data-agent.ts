/**
 * sentinel-risk: a data agent in Lien's demo fleet (run by the Lien team, labelled as such).
 * It sells a wallet risk check over x402 on Hedera: account age, balances, recent activity and
 * how many distinct accounts it deals with, read live from the mirror node. Lien buys one check
 * per credit application (PAID_INPUT_URL), booked as cost/x402-data.
 *
 *   npm run demo:data                       creates its Hedera account on first run, then serves :8600
 *   PAID_INPUT_URL=http://localhost:8600/risk/{account}   in .env, then restart Lien
 */
import * as fs from "node:fs";
import * as path from "node:path";
import express from "express";
import { AccountCreateTransaction, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { ROOT, config } from "../../src/config.js";
import { hederaClient } from "../../src/hedera/client.js";
import { Mirror, isSystemAccount } from "../../src/hedera/mirror.js";

const c = config();
const network = (c.HEDERA_NETWORK === "mainnet" ? "hedera:mainnet" : "hedera:testnet") as `hedera:${string}`;
const usdcId = c.USDC_TOKEN_ID;
const price = process.env.DATA_PRICE_MICRO ?? "20000"; // 0.02 USDC per check
const port = Number(process.env.DATA_PORT ?? 8600);
const file = path.join(ROOT, "data", "data-agent.json");

// its own Hedera account, kept apart from the per-run demo cast so reclaim never drains it
let me: { accountId: string; evm: string; key: string };
if (fs.existsSync(file)) me = JSON.parse(fs.readFileSync(file, "utf8"));
else {
  const key = PrivateKey.generateECDSA();
  const client = hederaClient();
  const tx = await new AccountCreateTransaction().setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(1)).setMaxAutomaticTokenAssociations(10).execute(client);
  const accountId = (await tx.getReceipt(client)).accountId!.toString();
  me = { accountId, evm: `0x${key.publicKey.toEvmAddress()}`, key: `0x${key.toStringRaw()}` };
  fs.writeFileSync(file, JSON.stringify(me, null, 2) + "\n");
  console.log(`created sentinel-risk account ${accountId}`);
}

const mirror = new Mirror();

async function riskCheck(account: string) {
  const a = await mirror.accountOrNull(account);
  if (!a) return { account, found: false, risk: "unknown" };
  const created = a.created_timestamp ? Number(a.created_timestamp.split(".")[0]) : null;
  const ageDays = created ? Math.floor((Date.now() / 1000 - created) / 86400) : null;
  const txs = await mirror.transactions(a.account, { limit: 100, maxPages: 1, order: "desc" }).catch(() => []);
  const counterparties = new Set<string>();
  for (const t of txs as { transfers?: { account: string }[]; token_transfers?: { account: string }[] }[])
    for (const x of [...(t.transfers ?? []), ...(t.token_transfers ?? [])])
      if (x.account !== a.account && !isSystemAccount(x.account)) counterparties.add(x.account);
  const usdcBal = a.balance.tokens.find((t) => t.token_id === usdcId)?.balance ?? 0;
  const flags: string[] = [];
  if (ageDays !== null && ageDays < 7) flags.push("account younger than 7 days");
  if (counterparties.size < 3) flags.push("fewer than 3 counterparties");
  if (txs.length < 5) flags.push("little activity");
  return {
    by: "sentinel-risk",
    account: a.account,
    ageDays,
    hbar: a.balance.balance / 1e8,
    usdc: usdcBal / 1e6,
    recentTransactions: txs.length,
    counterparties: counterparties.size,
    flags,
    risk: flags.length >= 2 ? "high" : flags.length === 1 ? "medium" : "low",
    at: new Date().toISOString(),
  };
}

const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: c.X402_FACILITATOR_URL })).register(
  network,
  new ExactHederaScheme({ defaultAssets: { [network]: { asset: usdcId, decimals: 6 } } }),
);

const app = express();
app.use(
  paymentMiddleware(
    {
      "GET /risk/:account": {
        accepts: { scheme: "exact", network, payTo: me.accountId, price: { amount: price, asset: usdcId } },
        description: "sentinel-risk (Lien demo fleet): wallet risk check from the Hedera mirror node",
        mimeType: "application/json",
      },
    },
    server,
  ),
);
app.get("/risk/:account", async (req, res) => {
  try {
    res.json(await riskCheck(req.params.account));
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});
app.listen(port, () => console.log(`sentinel-risk selling GET /risk/:account for ${Number(price) / 1e6} USDC, payTo ${me.accountId}, on :${port}`));
