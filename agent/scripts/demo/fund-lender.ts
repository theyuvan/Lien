/**
 * Funds a test lender from Lien's account so the Lien Pool deposit flow can be exercised:
 * HBAR for gas and some USDC to deposit. The account must already be associated with USDC.
 *   npx tsx scripts/demo/fund-lender.ts <accountId> [hbar=3] [usdc=1]
 */
import { AccountId, Client, Hbar, PrivateKey, TokenId, TransferTransaction } from "@hiero-ledger/sdk";
import { config } from "../../src/config.js";

const c = config();
const [to, hbar = "3", usdc = "1"] = process.argv.slice(2);
if (!to) throw new Error("usage: fund-lender.ts <accountId> [hbar] [usdc]");

const lien = AccountId.fromString(c.LIEN_ACCOUNT_ID);
const client = Client.forTestnet().setOperator(lien, PrivateKey.fromStringECDSA(c.LIEN_EVM_PRIVATE_KEY.replace(/^0x/, "")));
const units = BigInt(Math.round(Number(usdc) * 1e6));
const tx = await new TransferTransaction()
  .addHbarTransfer(lien, new Hbar(-Number(hbar)))
  .addHbarTransfer(to, new Hbar(Number(hbar)))
  .addTokenTransfer(TokenId.fromString(c.USDC_TOKEN_ID), lien, -Number(units))
  .addTokenTransfer(TokenId.fromString(c.USDC_TOKEN_ID), to, Number(units))
  .execute(client);
const receipt = await tx.getReceipt(client);
console.log(`sent ${hbar} HBAR and ${usdc} USDC to ${to}: ${receipt.status.toString()} ${tx.transactionId.toString()}`);
client.close();
