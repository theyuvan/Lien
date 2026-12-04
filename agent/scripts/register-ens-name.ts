/**
 * Registers a <label>.eth name on Sepolia ENSv2 through the ETH registrar (commit → wait → register).
 * Sepolia ENSv2 prices names in ENS's test USDC, which has a public mint, so the script mints what
 * it needs first. Defaults to LIEN_ENS_NAME owned by SEPOLIA_PRIVATE_KEY.
 *
 *   npm run register-name                       # registers LIEN_ENS_NAME for Lien
 *   NAME=shop.eth OWNER_KEY=0x.. npm run register-name
 */
import { createPublicClient, createWalletClient, http, keccak256, parseAbi, toHex, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { randomBytes } from "node:crypto";
import { config } from "../src/config.js";

const REGISTRAR = (process.env.ENS_ETH_REGISTRAR ?? "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3") as Hex;
const TEST_USDC = (process.env.ENS_TEST_USDC ?? "0x240b0316Df57887DBBE58b586508b19e633a14aa") as Hex;
const DURATION = BigInt(Number(process.env.YEARS ?? 1) * 365 * 86400);

const c = config();
const name = (process.env.NAME ?? c.LIEN_ENS_NAME).toLowerCase();
const [label, tld] = name.split(".");
if (tld !== "eth" || name.split(".").length !== 2) throw new Error("only <label>.eth names");
const keyHex = (process.env.OWNER_KEY ?? c.SEPOLIA_PRIVATE_KEY) as Hex;
const account = privateKeyToAccount(keyHex.startsWith("0x") ? keyHex : (`0x${keyHex}` as Hex));
const transport = http(c.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });

const registrar = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256, uint256)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
]);
const erc20 = parseAbi([
  "function mint(address to, uint256 amount)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address, address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
]);

async function send(label: string, p: Promise<Hex>) {
  const hash = await p;
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  console.log(`${label}: ${hash}`);
}

if (!(await pub.readContract({ address: REGISTRAR, abi: registrar, functionName: "isAvailable", args: [label] }))) {
  throw new Error(`${name} is not available`);
}
const [base, premium] = await pub.readContract({ address: REGISTRAR, abi: registrar, functionName: "getRegisterPrice", args: [label, DURATION, TEST_USDC] });
const price = base + premium;
console.log(`${name} for ${Number(DURATION) / 86400} days costs ${Number(price) / 1e6} test USDC; owner ${account.address}`);

const bal = await pub.readContract({ address: TEST_USDC, abi: erc20, functionName: "balanceOf", args: [account.address] });
if (bal < price) await send("mint test USDC", wallet.writeContract({ address: TEST_USDC, abi: erc20, functionName: "mint", args: [account.address, price - bal + 1_000_000n] }));
const allowance = await pub.readContract({ address: TEST_USDC, abi: erc20, functionName: "allowance", args: [account.address, REGISTRAR] });
if (allowance < price) await send("approve registrar", wallet.writeContract({ address: TEST_USDC, abi: erc20, functionName: "approve", args: [REGISTRAR, price] }));

const secret = keccak256(toHex(randomBytes(32)));
const referrer = `0x${"00".repeat(32)}` as Hex;
const commitment = await pub.readContract({
  address: REGISTRAR,
  abi: registrar,
  functionName: "makeCommitment",
  args: [label, account.address, secret, zeroAddress, zeroAddress, DURATION, referrer],
});
await send("commit", wallet.writeContract({ address: REGISTRAR, abi: registrar, functionName: "commit", args: [commitment] }));

// The registrar enforces a minimum commitment age; retry the register until it's old enough.
for (let attempt = 1; ; attempt++) {
  await new Promise((r) => setTimeout(r, 30_000));
  try {
    await pub.simulateContract({
      account,
      address: REGISTRAR,
      abi: registrar,
      functionName: "register",
      args: [label, account.address, secret, zeroAddress, zeroAddress, DURATION, TEST_USDC, referrer],
    });
  } catch (e) {
    if (attempt >= 10) throw e;
    console.log(`commitment not ready yet (attempt ${attempt}), waiting...`);
    continue;
  }
  await send(
    `register ${name}`,
    wallet.writeContract({ address: REGISTRAR, abi: registrar, functionName: "register", args: [label, account.address, secret, zeroAddress, zeroAddress, DURATION, TEST_USDC, referrer] }),
  );
  break;
}
console.log(`${name} registered to ${account.address}`);
process.exit(0);
