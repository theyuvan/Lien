/**
 * Funds a test lender from Lien's account so the Lien Pool deposit flow can be exercised:
 * HBAR for gas and some USDC to deposit.
 *   npx tsx scripts/demo/fund-lender.ts <0.0.x | 0xEvmAddress> [hbar=3] [usdc=1]
 * A MetaMask address that has never been used on Hedera is created by the HBAR transfer
 * (auto-account creation); the USDC follows once the mirror node shows the new account.
 */
import { AccountId, Client, Hbar, PrivateKey, TokenId, TransferTransaction } from "@hiero-ledger/sdk";
import { config } from "../../src/config.js";

const c = config();
const MIRROR = "https://testnet.mirrornode.hedera.com";
const [to, hbar = "3", usdc = "1"] = process.argv.slice(2);
if (!to) throw new Error("usage: fund-lender.ts <0.0.x | 0xEvmAddress> [hbar] [usdc]");

const lien = AccountId.fromString(c.LIEN_ACCOUNT_ID);
const client = Client.forTestnet().setOperator(lien, PrivateKey.fromStringECDSA(c.LIEN_EVM_PRIVATE_KEY.replace(/^0x/, "")));
const target = to.startsWith("0x") ? AccountId.fromEvmAddress(0, 0, to) : AccountId.fromString(to);

if (Number(hbar) > 0) {
  const h = await new TransferTransaction().addHbarTransfer(lien, new Hbar(-Number(hbar))).addHbarTransfer(target, new Hbar(Number(hbar))).execute(client);
  console.log(`sent ${hbar} HBAR to ${to}: ${(await h.getReceipt(client)).status.toString()} ${h.transactionId.toString()}`);
}

// the account id of the (possibly just created) account
let id = to.startsWith("0x") ? "" : to;
for (let i = 0; !id && i < 20; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  const r = await fetch(`${MIRROR}/api/v1/accounts/${to}`);
  if (r.ok) id = ((await r.json()) as { account: string }).account;
}
if (!id) throw new Error("the mirror node does not show the account yet; run again in a minute");
console.log(`Hedera account ${id}`);

const units = BigInt(Math.round(Number(usdc) * 1e6));
const u = await new TransferTransaction()
  .addTokenTransfer(TokenId.fromString(c.USDC_TOKEN_ID), lien, -Number(units))
  .addTokenTransfer(TokenId.fromString(c.USDC_TOKEN_ID), id, Number(units))
  .execute(client);
console.log(`sent ${usdc} USDC to ${id}: ${(await u.getReceipt(client)).status.toString()} ${u.transactionId.toString()}`);
client.close();
