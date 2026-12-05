import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Deploys LienPool on Hedera with Lien's operator key (LIEN_EVM_PRIVATE_KEY) as the operator,
 * lets the pool pull USDC from Lien's account (repayments, junior deposits) and seeds the junior
 * (first-loss) layer with JUNIOR_USDC of Lien's own money.
 *
 *   JUNIOR_USDC=20 npx hardhat run scripts/deploy-pool.ts --network hederaTestnet
 */
const tokenIdToEvm = (id: string) => "0x" + BigInt(id.split(".")[2]).toString(16).padStart(40, "0");

async function main() {
  const [operator] = await ethers.getSigners();
  const usdc = tokenIdToEvm(process.env.USDC_TOKEN_ID ?? "0.0.429274");
  const params = { feeBps: 2000, juniorPremiumBps: 2000, maxUtilBps: 8000, maxLoanBps: 2500, minJuniorBps: 1000 };
  // POOL_ADDRESS resumes setup on a pool that is already deployed instead of deploying another
  const pool = process.env.POOL_ADDRESS
    ? await ethers.getContractAt("LienPool", process.env.POOL_ADDRESS)
    : await (await ethers.getContractFactory("LienPool")).deploy(usdc, operator.address, params, true, { gasLimit: 4_000_000 });
  await pool.waitForDeployment();
  const address = await pool.getAddress();
  console.log(`LienPool: ${address}  operator ${operator.address}`, params);

  // HTS allowances are int64, so MaxUint256 reverts; one billion USDC is plenty
  const token = await ethers.getContractAt("@openzeppelin/contracts/token/ERC20/IERC20.sol:IERC20", usdc);
  await (await token.approve(address, 1_000_000_000n * 1_000_000n, { gasLimit: 1_000_000 })).wait();
  console.log("pool may pull USDC from Lien's account");
  const junior = BigInt(Math.round(Number(process.env.JUNIOR_USDC ?? "0") * 1e6));
  if (junior > 0n) {
    await (await pool.depositJunior(junior, { gasLimit: 400_000 })).wait();
    console.log(`junior layer seeded with ${Number(junior) / 1e6} USDC`);
  }

  const file = path.join(__dirname, "..", "..", "deployments", `${network.name}.json`);
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  fs.writeFileSync(file, JSON.stringify({ ...prev, pool: address, poolParams: params }, null, 2) + "\n");
  console.log(`wrote ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
