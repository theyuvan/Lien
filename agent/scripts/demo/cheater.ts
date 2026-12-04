/**
 * Demo cheater: a borrower that fakes revenue by creating fresh accounts, funding them itself and
 * having them "buy" from its own split. Lien's funding-graph walk should flag every one of them.
 *
 *   CHEATER_ACCOUNT_ID=0.0.x CHEATER_PRIVATE_KEY=<ecdsa hex> CHEATER_PAYTO=0.0.<split> FAKES=4 npm run demo:cheater
 */
import {
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TokenId,
  TransferTransaction,
} from "@hiero-ledger/sdk";

const accountId = process.env.CHEATER_ACCOUNT_ID;
const keyHex = process.env.CHEATER_PRIVATE_KEY;
const payTo = process.env.CHEATER_PAYTO;
if (!accountId || !keyHex || !payTo) throw new Error("set CHEATER_ACCOUNT_ID, CHEATER_PRIVATE_KEY, CHEATER_PAYTO");
const usdc = TokenId.fromString(process.env.USDC_TOKEN_ID ?? "0.0.429274");
const fakes = Number(process.env.FAKES ?? 4);
const amount = Number(process.env.FAKE_PAYMENT_MICRO ?? 500_000); // 0.50 USDC each

const client = (process.env.HEDERA_NETWORK === "mainnet" ? Client.forMainnet() : Client.forTestnet()).setOperator(
  AccountId.fromString(accountId),
  PrivateKey.fromStringECDSA(keyHex.replace(/^0x/, "")),
);

for (let i = 0; i < fakes; i++) {
  const key = PrivateKey.generateECDSA();
  const create = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key)
    .setInitialBalance(new Hbar(2))
    .setMaxAutomaticTokenAssociations(1)
    .execute(client);
  const fake = (await create.getReceipt(client)).accountId!;
  // fund the fake customer with the cheater's own USDC...
  await (await new TransferTransaction().addTokenTransfer(usdc, AccountId.fromString(accountId), -amount).addTokenTransfer(usdc, fake, amount).execute(client)).getReceipt(client);
  // ...and have it "pay" the cheater's split
  const pay = await new TransferTransaction()
    .addTokenTransfer(usdc, fake, -amount)
    .addTokenTransfer(usdc, AccountId.fromString(payTo), amount)
    .freezeWith(client)
    .sign(key);
  await (await pay.execute(client)).getReceipt(client);
  console.log(`fake customer ${fake} paid ${amount / 1e6} USDC to ${payTo}`);
}
process.exit(0);
