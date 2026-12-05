import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

/**
 * Deploys LienVault on Sepolia against the live ENSv2 contracts and allow-lists the .eth registry.
 * Addresses come from @ensdomains/ensjs 5.4 (Sepolia). Override with env vars if ENS redeploys.
 */
// ensjs calls this `ensRegistry`; it is the .eth PermissionedRegistry (its getParent() is (root, "eth")).
const ENS_ETH_REGISTRY = process.env.ENS_ETH_REGISTRY ?? "0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4";
const ENS_VERIFIABLE_FACTORY = process.env.ENS_VERIFIABLE_FACTORY ?? "0xDa70306C98E97eCe36F997a21368e53298572991";
const ENS_PERMISSIONED_RESOLVER_IMPL = process.env.ENS_PERMISSIONED_RESOLVER_IMPL ?? "0x115eb53F0c60696633855F90b138178Fb40b2b2C";

async function main() {
  const [deployer] = await ethers.getSigners();
  const signer = process.env.LIEN_VAULT_SIGNER ?? deployer.address;
  console.log(`network=${network.name} deployer(lender)=${deployer.address} signer=${signer}`);

  const ethRegistry = ENS_ETH_REGISTRY;
  const reg = new ethers.Contract(ethRegistry, ["function getParent() view returns (address, string)"], deployer);
  const [, parentLabel] = await reg.getParent();
  if (parentLabel !== "eth") throw new Error(`${ethRegistry} is not the .eth registry (parent label ${parentLabel})`);
  console.log(`.eth registry: ${ethRegistry}`);

  // Text records each borrower keeps editing while its name is locked, delegated one by one with
  // ENSv2 Enhanced Access Control (per-record roles). lien.* records stay with the vault.
  const borrowerTextKeys = [
    "agent-context",
    "agent-endpoint[mcp]",
    "agent-endpoint[a2a]",
    "agent-endpoint[web]",
    "description",
    "url",
    "avatar",
  ];
  const Vault = await ethers.getContractFactory("LienVault");
  const vault = await Vault.deploy(deployer.address, signer, ENS_VERIFIABLE_FACTORY, ENS_PERMISSIONED_RESOLVER_IMPL, borrowerTextKeys);
  await vault.waitForDeployment();
  const address = await vault.getAddress();
  console.log(`LienVault: ${address}`);
  await (await vault.setAllowedRegistry(ethRegistry, true)).wait();
  // lien.repay is written by the fleet hot key, so the vault operator key can stay offline.
  let recordAgent = deployer.address;
  if (process.env.ENS_AGENT_PRIVATE_KEY) {
    recordAgent = new ethers.Wallet(process.env.ENS_AGENT_PRIVATE_KEY).address;
    await (await vault.setRecordAgent(recordAgent)).wait();
  }
  console.log(`lien.repay record agent: ${recordAgent}`);

  const out = path.join(__dirname, "..", "..", "deployments");
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `${network.name}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ chainId: 11155111, lender: deployer.address, signer, recordAgent, vault: address, borrowerTextKeys, ethRegistry, verifiableFactory: ENS_VERIFIABLE_FACTORY, resolverImpl: ENS_PERMISSIONED_RESOLVER_IMPL, deployedAt: new Date().toISOString() }, null, 2) + "\n",
  );
  console.log(`wrote ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
