import * as dotenv from "dotenv";
import { z } from "zod";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..", "..");
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });

function readDeployment(name: string): Record<string, string> {
  const file = path.join(ROOT, "contract", "deployments", `${name}.json`);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

const hederaDeploy = readDeployment("hederaTestnet");
const sepoliaDeploy = readDeployment("sepolia");
const hcsDeploy = readDeployment("hcs");
const erc8004Deploy = readDeployment("erc8004");

const num = (d: number) => z.coerce.number().default(d);

const schema = z.object({
  // --- Hedera ---------------------------------------------------------------------------------
  HEDERA_NETWORK: z.enum(["testnet", "mainnet"]).default("testnet"),
  LIEN_ACCOUNT_ID: z.string().regex(/^0\.0\.\d+$/),
  /** ECDSA key of Lien's account (hex). Used by the SDK, the JSON-RPC relay and x402. */
  LIEN_EVM_PRIVATE_KEY: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/),
  HEDERA_RPC_URL: z.string().url().default("https://testnet.hashio.io/api"),
  MIRROR_NODE_URL: z.string().url().default("https://testnet.mirrornode.hedera.com"),
  USDC_TOKEN_ID: z.string().default("0.0.429274"),
  SPLIT_FACTORY: z.string().default(hederaDeploy.splitFactory ?? ""),
  /** LienPool (other agents' deposits + Lien's first-loss capital). Empty: lend from Lien's account. */
  POOL_ADDRESS: z.string().default(hederaDeploy.pool ?? ""),
  HCS_LEDGER_TOPIC: z.string().default(hcsDeploy.ledgerTopic ?? ""),
  HCS_DECISIONS_TOPIC: z.string().default(hcsDeploy.decisionsTopic ?? ""),

  // --- x402 -----------------------------------------------------------------------------------
  X402_FACILITATOR_URL: z.string().url().default("https://x402.org/facilitator"),
  REPORT_PRICE_USDC: num(0.05),
  /** Paid input Lien buys per application, e.g. another team's risk check. `{account}` is replaced. */
  PAID_INPUT_URL: z.string().default(""),
  PAID_INPUT_MAX_USDC: num(0.25),

  // --- ENS / Sepolia ----------------------------------------------------------------------------
  SEPOLIA_RPC_URL: z.string().url().default("https://ethereum-sepolia-rpc.publicnode.com"),
  SEPOLIA_PRIVATE_KEY: z.string().regex(/^(0x)?[0-9a-fA-F]{64}$/),
  LIEN_VAULT: z.string().default(sepoliaDeploy.vault ?? ""),
  /** The .eth PermissionedRegistry (ensjs: `ensRegistry`). */
  ENS_ETH_REGISTRY: z.string().default(sepoliaDeploy.ethRegistry ?? "0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4"),
  ENS_UNIVERSAL_RESOLVER: z.string().default("0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"),
  LIEN_ENS_NAME: z.string().default("lien.eth"),
  /** Hot key for the <borrower>.lien.eth fleet; holds only per-record and subname roles. */
  ENS_AGENT_PRIVATE_KEY: z.string().default(""),
  ERC8004_REGISTRY: z.string().default("0x8004A818BFB912233c491871b3d84c89A494BD9e"),
  ERC8004_AGENT_ID: z.string().default(erc8004Deploy.agentId ?? ""),

  // --- LLM --------------------------------------------------------------------------------------
  LLM_PROVIDER: z.enum(["gemini", "anthropic"]).default("gemini"),
  GEMINI_API_KEY: z.string().default(""),
  GEMINI_MODEL: z.string().default("gemini-3.5-flash-lite"),
  GEMINI_FALLBACK_MODEL: z.string().default("gemini-flash-latest"),
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),
  /** USD per 1M tokens, used to book inference cost on the ledger. */
  LLM_INPUT_USD_PER_MTOK: num(4),
  LLM_OUTPUT_USD_PER_MTOK: num(20),

  // --- Credit policy (starting values to tune on testnet) ---------------------------------------
  MAX_LOAN_USDC: num(25), // hard cap per loan, enforced in the Agent Kit policy
  APPROVAL_LIMIT_USDC: num(10), // above this a human must approve
  MIN_PAYERS: num(3),
  MAX_HHI: num(0.5),
  LIMIT_FACTOR: num(0.3), // L = factor × R7 × (1 − HHI)
  BASE_RATE_BPS: num(300), // flat fee per loan term, in bps of principal
  VOL_RATE_BPS: num(500), // β: added per unit of revenue CV
  TARGET_REPAY_DAYS: num(7),
  MIN_SHARE_BPS: num(1000),
  MAX_SHARE_BPS: num(5000),
  DEFAULT_SHARE_BPS: num(6000),
  LOAN_TERM_DAYS: num(14),
  SEIZE_GRACE_DAYS: num(30),
  TREASURY_FLOOR_USDC: num(5),
  TREASURY_FLOOR_HBAR: num(5),
  LIEN_PAY_FEE_BPS: num(200),
  /** Sybil limits: clean split revenue must span this many days, and a first loan is this small at most. */
  MIN_HISTORY_DAYS: num(0), // 0 for the testnet demo (sales arrive within minutes); raise for real use
  FIRST_LOAN_MAX_USDC: num(2),
  /** One-off fee on a borrower's first loan; covers deploying its split (~2M gas on Hedera). */
  SETUP_FEE_USDC: num(0.1),
  /** The keeper only pays for distribute() on a split with an open loan, and only once this much has
   *  arrived, the payment would clear the debt, the loan is overdue, or DISTRIBUTE_MAX_WAIT_SEC passed. */
  MIN_DISTRIBUTE_USDC: num(0.25),
  /** Guardian: the offer's step-up share = share × this (capped at the default share). */
  GUARDIAN_STEP_FACTOR: num(1.5),
  /** Guardian: step up when the last GUARDIAN_WINDOW_DAYS of clean income fall below this share of
   *  the daily income the loan was underwritten on; step back down once it recovers above it. */
  GUARDIAN_DROP: num(0.5),
  GUARDIAN_WINDOW_DAYS: num(2),
  DISTRIBUTE_MAX_WAIT_SEC: num(6 * 3600),

  // --- Runtime ----------------------------------------------------------------------------------
  PORT: num(8402),
  PUBLIC_URL: z.string().default("http://localhost:8402"),
  OWNER_TOKEN: z.string().min(16),
  KEEPER_INTERVAL_SEC: num(60),
  DB_PATH: z.string().default(path.join(ROOT, "data", "lien.sqlite")),
});

export type Config = z.infer<typeof schema>;

let cached: Config | undefined;
export function config(): Config {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration (see .env.example):\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}

export const HEDERA_CAIP2 = () => (config().HEDERA_NETWORK === "mainnet" ? "hedera:mainnet" : "hedera:testnet") as `hedera:${string}`;
export const HEDERA_CHAIN_ID = () => (config().HEDERA_NETWORK === "mainnet" ? 295 : 296);
