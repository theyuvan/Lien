/**
 * Returns the HBAR, USDC and Sepolia ETH left in demo actors (data/e2e-actors-*.json, data/demo-actors.json) to Lien.
 * Keeps a little HBAR in each account for the transfer fee.
 *   npx tsx scripts/demo/reclaim.ts                every actors file
 *   npx tsx scripts/demo/reclaim.ts 2026-12-06     only files whose name contains this text, so an
 *                                                  open loan's customers from another run keep paying
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AccountId, Client, Hbar, HbarUnit, PrivateKey, TokenId, TransferTransaction } from "@hiero-ledger/sdk";
import { createWalletClient, formatEther, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "../../src/config.js";
import { sepoliaClients } from "../../src/ens/client.js";

const c = config();
const MIRROR = "https://testnet.mirrornode.hedera.com";
const usdc = TokenId.fromString(c.USDC_TOKEN_ID);
const lien = AccountId.fromString(c.LIEN_ACCOUNT_ID);
const KEEP_TINYBAR = 10_000_000n; // 0.1 HBAR for fees

const dataDir = path.resolve(import.meta.dirname, "../../../data");
const only = process.argv[2];
const files = readdirSync(dataDir).filter((f) => /^e2e-actors-.*\.json$|^demo-actors\.json$/.test(f) && (!only || f.includes(only)));
console.log(`reclaiming from ${files.length} actors file(s)${only ? ` matching "${only}"` : ""}`);
const seen = new Set<string>();
let hbarBack = 0n;
let usdcBack = 0n;
let ethBack = 0n;
const sep = sepoliaClients();
const gasPrice = await sep.public.getGasPrice();

for (const f of files) {
  const actors = JSON.parse(readFileSync(path.join(dataDir, f), "utf8")) as { accountId: string; key: string }[];
  for (const a of actors) {
    if (!a.accountId || !a.key || seen.has(a.accountId)) continue;
    seen.add(a.accountId);
    // Sepolia ETH (shops and cheaters got some to register their names)
    const account = privateKeyToAccount(a.key.startsWith("0x") ? (a.key as `0x${string}`) : `0x${a.key}`);
    const wei = await sep.public.getBalance({ address: account.address });
    const fee = 21_000n * gasPrice * 2n;
    if (wei > fee * 2n) try {
      const wallet = createWalletClient({ chain: sep.chain, transport: http(c.SEPOLIA_RPC_URL), account });
      const hash = await wallet.sendTransaction({ to: sep.account.address, value: wei - fee, gas: 21_000n, maxFeePerGas: gasPrice * 2n, maxPriorityFeePerGas: gasPrice });
      await sep.public.waitForTransactionReceipt({ hash });
      ethBack += wei - fee;
      console.log(`${account.address}: ${formatEther(wei - fee)} ETH -> operator`);
    } catch (e) {
      console.log(`${account.address}: ETH failed ${(e as Error).message.split("\n")[0]}`);
    }
    const j = (await (await fetch(`${MIRROR}/api/v1/accounts/${a.accountId}`)).json()) as { balance: { balance: number; tokens: { token_id: string; balance: number }[] } };
    const tinybar = BigInt(j.balance.balance);
    const micro = BigInt(j.balance.tokens.find((t) => t.token_id === c.USDC_TOKEN_ID)?.balance ?? 0);
    const hbar = tinybar > KEEP_TINYBAR ? tinybar - KEEP_TINYBAR : 0n;
    if (hbar === 0n && micro === 0n) continue;
    const id = AccountId.fromString(a.accountId);
    const client = Client.forTestnet().setOperator(id, PrivateKey.fromStringECDSA(a.key.replace(/^0x/, "")));
    const tx = new TransferTransaction();
    if (hbar > 0n) tx.addHbarTransfer(id, Hbar.from(-Number(hbar), HbarUnit.Tinybar)).addHbarTransfer(lien, Hbar.from(Number(hbar), HbarUnit.Tinybar));
    if (micro > 0n) tx.addTokenTransfer(usdc, id, -Number(micro)).addTokenTransfer(usdc, lien, Number(micro));
    try {
      await (await tx.execute(client)).getReceipt(client);
      hbarBack += hbar;
      usdcBack += micro;
      console.log(`${a.accountId}: ${Number(hbar) / 1e8} HBAR, ${Number(micro) / 1e6} USDC -> Lien`);
    } catch (e) {
      console.log(`${a.accountId}: failed ${(e as Error).message.split("\n")[0]}`);
    }
    client.close();
  }
}
console.log(`returned ${Number(hbarBack) / 1e8} HBAR and ${Number(usdcBack) / 1e6} USDC to ${c.LIEN_ACCOUNT_ID}, ${formatEther(ethBack)} ETH to ${sep.account.address}`);
