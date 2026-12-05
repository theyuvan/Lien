import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Deploys LienLiveResolver on Sepolia: the CCIP-Read resolver for loan.lien.eth (live loans) and
 * pool.lien.eth (live pool stats). The gateway is Lien's agent at PUBLIC_URL; its answers are
 * signed with Lien's Sepolia key (the deployer), so that key is the resolver's signer.
 *
 *   PUBLIC_URL=https://<agent> npx hardhat run scripts/deploy-live-resolver.ts --network sepolia
 * then in agent/: npm run setup:live
 */
async function main() {
  const [deployer] = await ethers.getSigners();
  const base = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
  if (!base.startsWith("https://")) throw new Error("set PUBLIC_URL to the agent's public https URL (CCIP-Read clients need https)");
  const url = `${base}/ccip/{sender}/{data}.json`;
  const r = await (await ethers.getContractFactory("LienLiveResolver")).deploy(url, deployer.address);
  await r.waitForDeployment();
  const address = await r.getAddress();
  console.log(`LienLiveResolver: ${address}  gateway ${url}  signer ${deployer.address}`);

  const file = path.join(__dirname, "..", "..", "deployments", `${network.name}.json`);
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  fs.writeFileSync(file, JSON.stringify({ ...prev, liveResolver: address, liveGateway: url }, null, 2) + "\n");
  console.log(`wrote ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
