/** Associates an account with testnet USDC. Defaults to Lien's account from .env. */
import { AccountId, Client, PrivateKey, TokenAssociateTransaction } from "@hiero-ledger/sdk";
import { config } from "../src/config.js";

const c = config();
const accountId = process.env.ACCOUNT_ID ?? c.LIEN_ACCOUNT_ID;
const keyHex = (process.env.ACCOUNT_KEY ?? c.LIEN_EVM_PRIVATE_KEY).replace(/^0x/, "");
const key = PrivateKey.fromStringECDSA(keyHex);
const client = (c.HEDERA_NETWORK === "mainnet" ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(accountId), key);
try {
  const tx = await new TokenAssociateTransaction().setAccountId(accountId).setTokenIds([c.USDC_TOKEN_ID]).execute(client);
  const r = await tx.getReceipt(client);
  console.log(`${accountId} associated with ${c.USDC_TOKEN_ID}: ${r.status} (tx ${tx.transactionId})`);
} catch (e) {
  const msg = (e as Error).message;
  if (msg.includes("TOKEN_ALREADY_ASSOCIATED")) console.log(`${accountId} already associated with ${c.USDC_TOKEN_ID}`);
  else throw e;
}
process.exit(0);
