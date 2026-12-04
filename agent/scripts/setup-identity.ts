/**
 * Gives lien.eth (ENSv2, Sepolia) its agent identity:
 *  1. points it at a PermissionedResolver Lien controls (deployed via the ENSv2 VerifiableFactory)
 *  2. writes ENSIP-26 agent-context / agent-endpoint[mcp] / agent-endpoint[web],
 *     ENSIP-25 agent-registration[<ERC-7930 registry>][<agentId>] = "1",
 *     ENSIP-31 payment-preference (USDC on Hedera) and the ENSIP-11 Hedera address
 *  3. deploys a UserRegistry as lien.eth's subregistry so Lien can issue <borrower>.lien.eth
 *     credit-tier names (the agent subtree)
 * Prerequisite: register lien.eth (or your LIEN_ENS_NAME) on Sepolia with SEPOLIA_PRIVATE_KEY.
 */
import { encodeFunctionData, getAddress, parseEventLogs, zeroAddress, type Address } from "viem";
import { deployVerifiableProxy, deploySubregistry, setResolver, setSubregistry } from "@ensdomains/ensjs/wallet/v2";
import { proxyDeployedEventSnippet } from "@ensdomains/ensjs-abi/v2/verifiableFactory";
import { permissionedResolverInitializeSnippet } from "@ensdomains/ensjs-abi/v2/permissionedResolver";
import { config, HEDERA_CHAIN_ID } from "../src/config.js";
import { sepoliaClients, ensAddresses } from "../src/ens/client.js";
import { EnsRecords, writeRecords } from "../src/ens/records.js";
import { identity, saveIdentity } from "../src/ens/identity.js";
import { agentCard } from "../src/server/api.js";
import { erc7930, entityToEvm, evmCoinType } from "../src/util/ids.js";
import { hederaEvm } from "../src/hedera/client.js";

const c = config();
const name = c.LIEN_ENS_NAME;
const label = name.split(".")[0];
const { wallet, public: pub, account } = sepoliaClients();
const ens = ensAddresses();
const registry = c.ENS_ETH_REGISTRY as Address;
if (!registry) throw new Error("ENS_ETH_REGISTRY unknown: deploy the vault first (it records the .eth registry)");

const owner = await new EnsRecords().ownerOf(name);
if (!owner || getAddress(owner) !== account.address) throw new Error(`${name} must be owned by ${account.address} on Sepolia (owner: ${owner})`);

async function deployed(hash: `0x${string}`): Promise<Address> {
  const receipt = await pub.waitForTransactionReceipt({ hash });
  const [ev] = parseEventLogs({ abi: proxyDeployedEventSnippet, logs: receipt.logs, eventName: "ProxyDeployed" });
  return ev.args.proxyAddress as Address;
}

const prev = identity();
let resolver = prev?.resolver;
if (!resolver) {
  console.log("deploying PermissionedResolver for", name);
  // The resolver's initialiser is initialize(Grant[] grants, bytes[] calls); ensjs's default
  // callData is the subregistry's initialize(Grant[]), which the resolver rejects.
  const RESOLVER_ALL_ROLES = BigInt("0x" + "1".repeat(64));
  const callData = encodeFunctionData({
    abi: permissionedResolverInitializeSnippet,
    functionName: "initialize",
    args: [[{ account: account.address, roleBitmap: RESOLVER_ALL_ROLES }], []],
  });
  resolver = await deployed(
    await deployVerifiableProxy(wallet, { factoryAddress: ens.verifiableFactory, implAddress: ens.permissionedResolverImpl, callData }),
  );
  await pub.waitForTransactionReceipt({ hash: await setResolver(wallet, { registryAddress: registry, label, resolverAddress: resolver }) });
  console.log("resolver", resolver);
}

let subregistry = prev?.subregistry;
if (!subregistry) {
  console.log("deploying subregistry for <borrower>.", name);
  subregistry = await deployed(await deploySubregistry(wallet, { factoryAddress: ens.verifiableFactory, implAddress: ens.userRegistryImpl }));
  await pub.waitForTransactionReceipt({ hash: await setSubregistry(wallet, { registryAddress: registry, label, subregistryAddress: subregistry }) });
  console.log("subregistry", subregistry);
}
saveIdentity({ name, resolver, subregistry });

const card = agentCard();
const agentContext = `# ${name}

Lien lends small amounts of USDC to AI agents on Hedera and is repaid automatically from their own income. Your ENS name is the collateral.

How it works:
1. register_borrower gives you a split contract to use as your x402 payTo.
2. apply_for_credit looks at revenue through the split (self-funded payers are ignored).
3. Move your name into the Lien vault and sign the terms; USDC arrives in the same transaction.
4. Each customer payment sends Lien a fixed share until the loan is repaid; your name comes back.

Connect over MCP: see agent-endpoint[mcp]. Books are public on HCS: ledger ${card.ledgerTopic ?? "(pending)"}, decisions ${card.decisionsTopic ?? "(pending)"} on Hedera ${c.HEDERA_NETWORK}.
Credit tiers for borrowers are published as <name>.${name} text records (lien.tier).`;

const texts: Record<string, string> = {
  "agent-context": agentContext,
  "agent-endpoint[mcp]": card.endpoints.mcp,
  "agent-endpoint[web]": c.PUBLIC_URL,
  description: card.description,
  url: c.PUBLIC_URL,
  "hedera.account": c.LIEN_ACCOUNT_ID,
};
if (c.ERC8004_AGENT_ID) {
  texts[`agent-registration[${erc7930(11155111, getAddress(c.ERC8004_REGISTRY))}][${c.ERC8004_AGENT_ID}]`] = "1";
}
const lienEvm = hederaEvm().account.address;
const r = await writeRecords(resolver, name, {
  texts,
  data: { "payment-preference": erc7930(HEDERA_CHAIN_ID(), entityToEvm(c.USDC_TOKEN_ID)) },
  addrs: { [evmCoinType(HEDERA_CHAIN_ID()).toString()]: lienEvm, "60": account.address },
});
console.log("records written", r?.hash);
console.log("subregistry for score names:", subregistry ?? zeroAddress);
process.exit(0);
