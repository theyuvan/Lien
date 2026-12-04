/**
 * Sets up Lien's borrower fleet (<borrower>.lien.eth) with least-privilege ENSv2 roles:
 *   1. a hot "fleet agent" key (generated into .env as ENS_AGENT_PRIVATE_KEY if missing), with gas
 *   2. a fleet resolver that serves only the subtree (lien.eth keeps its own resolver)
 *   3. Enhanced Access Control per record: the agent may write exactly FLEET_TEXT_KEYS and the
 *      Hedera address record on the fleet resolver, nothing else
 *   4. registry roles on the subregistry: REGISTRAR (spawn), UNREGISTER (prune), SET_RESOLVER
 *   5. existing subnames moved to the fleet resolver; lien.eth publishes where the fleet lives
 * Run with the lien.eth owner key (SEPOLIA_PRIVATE_KEY). Idempotent.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { encodeFunctionData, keccak256, parseAbi, parseEther, parseEventLogs, stringToHex, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { deployVerifiableProxy } from "@ensdomains/ensjs/wallet/v2";
import { proxyDeployedEventSnippet } from "@ensdomains/ensjs-abi/v2/verifiableFactory";
import { permissionedResolverInitializeSnippet } from "@ensdomains/ensjs-abi/v2/permissionedResolver";
import { ROOT, config, HEDERA_CHAIN_ID } from "../src/config.js";
import { sepoliaClients, ensAddresses } from "../src/ens/client.js";
import { identity, saveIdentity } from "../src/ens/identity.js";
import { FLEET_TEXT_KEYS } from "../src/ens/fleet.js";
import { EnsRecords, writeRecords } from "../src/ens/records.js";
import { evmCoinType, labelhash } from "../src/util/ids.js";

const RESOLVER_SET_ADDRESS = 1n << 0n;
const RESOLVER_SET_TEXT = 1n << 4n;
const RESOLVER_ALL = BigInt("0x" + "1".repeat(64));
const REG_REGISTRAR = 1n << 0n;
const REG_UNREGISTER = 1n << 12n;
const REG_SET_RESOLVER = 1n << 24n;
const FLEET_AGENT_REGISTRY_ROLES = REG_REGISTRAR | REG_UNREGISTER | REG_SET_RESOLVER;

const c = config();
const { wallet, public: pub, account } = sepoliaClients();
const ens = ensAddresses();
const id = identity();
if (!id?.subregistry) throw new Error("run `npm run setup:identity` first (it creates the lien.eth subregistry)");

// 1. hot key
let agentKey = c.ENS_AGENT_PRIVATE_KEY as Hex | "";
if (!agentKey) {
  agentKey = generatePrivateKey();
  const envFile = path.join(ROOT, ".env");
  fs.appendFileSync(envFile, `\n# Lien's fleet agent (hot key; per-record + subname roles only)\nENS_AGENT_PRIVATE_KEY=${agentKey}\n`);
  console.log("generated ENS_AGENT_PRIVATE_KEY into .env");
}
const agent = privateKeyToAccount(agentKey as Hex).address;
console.log("fleet agent:", agent);
if ((await pub.getBalance({ address: agent })) < parseEther("0.002")) {
  const hash = await wallet.sendTransaction({ to: agent, value: parseEther("0.005") });
  await pub.waitForTransactionReceipt({ hash });
  console.log("funded fleet agent with 0.005 Sepolia ETH");
}

const resolverAbi = parseAbi([
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
  "function roles(uint256 resource, address account) view returns (uint256)",
  "function setText(bytes name, string key, string value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);
const registryAbi = parseAbi([
  "function grantRootRoles(uint256 roleBitmap, address account) returns (bool)",
  "function roles(uint256 anyId, address account) view returns (uint256)",
  "function getResolver(string label) view returns (address)",
  "function setResolver(uint256 anyId, address resolver)",
]);
async function send(label: string, hash: Hex) {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  console.log(`${label}: ${hash}`);
}

// 2. fleet resolver
let fleetResolver = id.fleetResolver;
if (!fleetResolver) {
  const callData = encodeFunctionData({
    abi: permissionedResolverInitializeSnippet,
    functionName: "initialize",
    args: [[{ account: account.address, roleBitmap: RESOLVER_ALL }], []],
  });
  const hash = await deployVerifiableProxy(wallet, { factoryAddress: ens.verifiableFactory, implAddress: ens.permissionedResolverImpl, callData });
  const r = await pub.waitForTransactionReceipt({ hash });
  const [ev] = parseEventLogs({ abi: proxyDeployedEventSnippet, logs: r.logs, eventName: "ProxyDeployed" });
  fleetResolver = ev.args.proxyAddress as Address;
  console.log("fleet resolver:", fleetResolver);
  saveIdentity({ ...id, fleetResolver, fleetAgent: agent });
}

// 3. per-record roles for the agent on the fleet resolver
for (const key of FLEET_TEXT_KEYS) {
  const resource = BigInt(keccak256(stringToHex(key)));
  const have = await pub.readContract({ address: fleetResolver, abi: resolverAbi, functionName: "roles", args: [resource, agent] });
  if ((have & RESOLVER_SET_TEXT) !== 0n) continue;
  const setter = encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: ["0x00", key, ""] });
  await send(`grant text "${key}"`, await wallet.writeContract({ address: fleetResolver, abi: resolverAbi, functionName: "grantSetterRoles", args: [setter, agent] }));
}
const coin = evmCoinType(HEDERA_CHAIN_ID());
const coinResource = BigInt(keccak256(toHex(coin, { size: 32 })));
if (((await pub.readContract({ address: fleetResolver, abi: resolverAbi, functionName: "roles", args: [coinResource, agent] })) & RESOLVER_SET_ADDRESS) === 0n) {
  const setter = encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: ["0x00", coin, "0x"] });
  await send(`grant address coin ${coin}`, await wallet.writeContract({ address: fleetResolver, abi: resolverAbi, functionName: "grantSetterRoles", args: [setter, agent] }));
}

// 4. registry roles on the subregistry (root resource = every subname)
const regRoles = await pub.readContract({ address: id.subregistry, abi: registryAbi, functionName: "roles", args: [0n, agent] });
if ((regRoles & FLEET_AGENT_REGISTRY_ROLES) !== FLEET_AGENT_REGISTRY_ROLES) {
  await send("grant subregistry REGISTRAR|UNREGISTER|SET_RESOLVER", await wallet.writeContract({ address: id.subregistry, abi: registryAbi, functionName: "grantRootRoles", args: [FLEET_AGENT_REGISTRY_ROLES, agent] }));
}

// 5. move existing subnames to the fleet resolver
const borrowerFiles = fs.existsSync(path.join(ROOT, "data")) ? fs.readdirSync(path.join(ROOT, "data")).filter((f) => /^borrower-.+\.json$/.test(f)) : [];
for (const f of borrowerFiles) {
  const label = f.replace(/^borrower-/, "").replace(/\.json$/, "").split(".")[0];
  const current = await pub.readContract({ address: id.subregistry, abi: registryAbi, functionName: "getResolver", args: [label] });
  if (current !== "0x0000000000000000000000000000000000000000" && current.toLowerCase() !== fleetResolver.toLowerCase()) {
    await send(`move ${label}.${c.LIEN_ENS_NAME} to fleet resolver`, await wallet.writeContract({ address: id.subregistry, abi: registryAbi, functionName: "setResolver", args: [labelhash(label), fleetResolver] }));
  }
}

// Before the fleet resolver existed, score records for <label>.lien.eth were written on lien.eth's own
// resolver. ENSv2 falls back to the parent's resolver for an unregistered subname, so those leftovers
// would still answer after a prune. Clear them.
const LEGACY_KEYS = ["lien.tier", "lien.score", "lien.borrower", "lien.loans.ontime", "lien.loans.defaults", "lien.report"];
for (const f of borrowerFiles) {
  const label = f.replace(/^borrower-/, "").replace(/\.json$/, "").split(".")[0];
  const sub = `${label}.${c.LIEN_ENS_NAME}`;
  const stale = await new EnsRecords().text(sub, "lien.tier").catch(() => null);
  const onParent = stale && (await pub.readContract({ address: id.subregistry, abi: registryAbi, functionName: "getResolver", args: [label] })) === "0x0000000000000000000000000000000000000000";
  const res = await writeRecords(id.resolver, sub, { texts: Object.fromEntries(LEGACY_KEYS.map((k) => [k, ""])) });
  if (res) console.log(`cleared legacy records for ${sub} on lien.eth's resolver${onParent ? " (they were answering for the pruned name)" : ""}: ${res.hash}`);
}

// lien.eth says where its fleet lives
const r = await writeRecords(id.resolver, c.LIEN_ENS_NAME, {
  texts: { "lien.fleet.registry": id.subregistry, "lien.fleet.resolver": fleetResolver, "lien.fleet.agent": agent },
});
console.log("lien.eth fleet records:", r?.hash);
saveIdentity({ ...identity()!, fleetResolver, fleetAgent: agent });
console.log("fleet ready");
process.exit(0);
