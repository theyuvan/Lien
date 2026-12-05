/**
 * Creates the demo cast on testnet, paid for by Lien's account:
 *   shop      borrower agent: Hedera account + <label>.eth on Sepolia (same key)
 *   customer1..3  independent buyers with a little USDC
 *   cheater   borrower that will fake revenue: account + its own .eth name + USDC for fake buyers
 * Keys go to data/demo-actors.json (git-ignored). Safe to re-run: existing actors are kept.
 *
 *   npm run demo:setup
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { AccountCreateTransaction, AccountId, Hbar, PrivateKey, TokenId, TransferTransaction } from "@hiero-ledger/sdk";
import { parseEther } from "viem";
import { config, ROOT } from "../../src/config.js";
import { hederaClient } from "../../src/hedera/client.js";
import { sepoliaClients } from "../../src/ens/client.js";
import { loadActors, saveActors, type Actor } from "./actors.js";
import { persona } from "./personas.js";

const c = config();
const client = hederaClient();
const usdc = TokenId.fromString(c.USDC_TOKEN_ID);
const CUSTOMER_USDC = Number(process.env.CUSTOMER_USDC ?? 2); // per customer
const CHEATER_USDC = Number(process.env.CHEATER_USDC ?? 2);
const CUSTOMERS = Number(process.env.CUSTOMERS ?? 3);
const SEPOLIA_GAS_ETH = process.env.SEPOLIA_GAS_ETH ?? "0.005";

async function createAccount(hbar: number) {
  const key = PrivateKey.generateECDSA();
  const tx = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key)
    .setInitialBalance(new Hbar(hbar))
    .setMaxAutomaticTokenAssociations(10) // receives USDC without a separate association
    .execute(client);
  const id = (await tx.getReceipt(client)).accountId!.toString();
  return { accountId: id, evm: `0x${key.publicKey.toEvmAddress()}`, key: `0x${key.toStringRaw()}` };
}

async function sendUsdc(to: string, amount: number) {
  const micro = Math.round(amount * 1e6);
  const tx = await new TransferTransaction()
    .addTokenTransfer(usdc, AccountId.fromString(c.LIEN_ACCOUNT_ID), -micro)
    .addTokenTransfer(usdc, AccountId.fromString(to), micro)
    .execute(client);
  await tx.getReceipt(client);
}

async function sendSepoliaGas(to: string) {
  const { wallet, public: pub } = sepoliaClients();
  const hash = await wallet.sendTransaction({ to: to as `0x${string}`, value: parseEther(SEPOLIA_GAS_ETH) });
  await pub.waitForTransactionReceipt({ hash });
}

function registerName(name: string, key: string) {
  execFileSync("npx", ["tsx", "scripts/register-ens-name.ts"], {
    cwd: `${ROOT}/agent`,
    env: { ...process.env, NAME: name, OWNER_KEY: key },
    stdio: "inherit",
    shell: true,
  });
}

const actors = loadActors();
const have = (role: Actor["role"]) => actors.filter((a) => a.role === role).length;
const suffix = randomBytes(2).toString("hex");

async function borrower(role: "shop" | "cheater", label: string, usdcAmount: number) {
  if (have(role)) return console.log(`${role} exists: ${actors.find((a) => a.role === role)!.ensName}`);
  const a = await createAccount(10);
  const ensName = `${label}-${suffix}.eth`;
  console.log(`${role}: Hedera ${a.accountId} / EVM ${a.evm}`);
  if (usdcAmount > 0) await sendUsdc(a.accountId, usdcAmount);
  await sendSepoliaGas(a.evm);
  registerName(ensName, a.key);
  actors.push({ role, ...a, ensName });
  saveActors(actors);
  console.log(`${role}: ${ensName} registered`);
}

await borrower("shop", persona().label, 0);
for (let i = have("customer"); i < CUSTOMERS; i++) {
  const a = await createAccount(5);
  await sendUsdc(a.accountId, CUSTOMER_USDC);
  actors.push({ role: "customer", ...a });
  saveActors(actors);
  console.log(`customer${i + 1}: ${a.accountId} with ${CUSTOMER_USDC} USDC`);
}
if (process.env.SKIP_CHEATER !== "1") await borrower("cheater", "liencheat", CHEATER_USDC);

console.log("\nDemo cast:");
for (const a of loadActors()) console.log(`  ${a.role.padEnd(8)} ${a.accountId.padEnd(14)} ${a.ensName ?? ""}`);
console.log(`saved to ${process.env.DEMO_ACTORS_FILE ?? "data/demo-actors.json"}`);
process.exit(0);
