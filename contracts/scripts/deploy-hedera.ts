import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Deploys LienSplitFactory on Hedera (testnet by default).
 * The deployer becomes the lender, so run it with Lien's ECDSA operator key (LIEN_EVM_PRIVATE_KEY).
 */
function tokenIdToEvm(id: string): string {
  const num = BigInt(id.split(".")[2]);
  return "0x" + num.toString(16).padStart(40, "0");
}

async function main() {
  const [deployer] = await ethers.getSigners();
  const usdcId = process.env.USDC_TOKEN_ID ?? "0.0.429274";
  const usdc = tokenIdToEvm(usdcId);
  console.log(`network=${network.name} deployer(lender)=${deployer.address} usdc=${usdcId} (${usdc})`);

  const Factory = await ethers.getContractFactory("LienSplitFactory");
  const factory = await Factory.deploy(usdc, deployer.address, true);
  await factory.waitForDeployment();
  const address = await factory.getAddress();
  console.log(`LienSplitFactory: ${address}`);

  const out = path.join(__dirname, "..", "..", "deployments");
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `${network.name}.json`);
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  fs.writeFileSync(
    file,
    JSON.stringify({ ...prev, chainId: Number(network.config.chainId), lender: deployer.address, usdcTokenId: usdcId, usdcEvm: usdc, splitFactory: address, deployedAt: new Date().toISOString() }, null, 2) + "\n",
  );
  console.log(`wrote ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
