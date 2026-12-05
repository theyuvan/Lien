/**
 * After Lien is hosted, point its public identity at the new URL:
 *  - lien.eth: agent-endpoint[mcp], agent-endpoint[web], url, agent-context (ENSIP-26)
 *  - ERC-8004 agentURI -> <PUBLIC_URL>/.well-known/erc8004.json (setAgentURI)
 * Run locally with PUBLIC_URL set to the hosted URL:
 *   PUBLIC_URL=https://lien.onrender.com npm run update:url
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseAbi, type Address } from "viem";
import { ROOT, config } from "../src/config.js";
import { sepoliaClients } from "../src/ens/client.js";
import { identity } from "../src/ens/identity.js";
import { EnsRecords, writeRecords } from "../src/ens/records.js";

const c = config();
const url = c.PUBLIC_URL.replace(/\/+$/, "");
if (!/^https:\/\//.test(url)) throw new Error(`PUBLIC_URL must be the public https URL (got ${url})`);
const health = await fetch(`${url}/health`).then((r) => r.ok).catch(() => false);
if (!health) throw new Error(`${url}/health is not reachable; deploy first`);

const id = identity();
if (!id) throw new Error("run setup:identity first");
const ens = new EnsRecords();
const context = (await ens.text(c.LIEN_ENS_NAME, "agent-context")) ?? "";
const r = await writeRecords(id.resolver, c.LIEN_ENS_NAME, {
  texts: {
    "agent-endpoint[mcp]": `${url}/mcp`,
    "agent-endpoint[web]": url,
    url,
    "agent-context": context.replace(/https?:\/\/[^\s)]+/g, (m) => (m.includes("localhost") ? url : m)),
  },
});
console.log(`lien.eth endpoints -> ${url} (tx ${r?.hash})`);

const erc = path.join(ROOT, "contract", "deployments", "erc8004.json");
if (fs.existsSync(erc)) {
  const d = JSON.parse(fs.readFileSync(erc, "utf8"));
  const agentURI = `${url}/.well-known/erc8004.json`;
  const { wallet, public: pub } = sepoliaClients();
  const hash = await wallet.writeContract({
    address: d.registry as Address,
    abi: parseAbi(["function setAgentURI(uint256 agentId, string newURI)"]),
    functionName: "setAgentURI",
    args: [BigInt(d.agentId), agentURI],
  });
  await pub.waitForTransactionReceipt({ hash });
  fs.writeFileSync(erc, JSON.stringify({ ...d, agentURI }, null, 2) + "\n");
  console.log(`ERC-8004 agent ${d.agentId} URI -> ${agentURI} (tx ${hash})`);
}
const sep = path.join(ROOT, "contract", "deployments", "sepolia.json");
const live = fs.existsSync(sep) ? JSON.parse(fs.readFileSync(sep, "utf8")) : {};
if (live.liveResolver) {
  const gateway = `${url}/ccip/{sender}/{data}.json`;
  const { wallet, public: pub, account } = sepoliaClients();
  const hash = await wallet.writeContract({
    address: live.liveResolver as Address,
    abi: parseAbi(["function setGateway(string url, address signer)"]),
    functionName: "setGateway",
    args: [gateway, account.address],
  });
  await pub.waitForTransactionReceipt({ hash });
  fs.writeFileSync(sep, JSON.stringify({ ...live, liveGateway: gateway }, null, 2) + "\n");
  console.log(`LienLiveResolver gateway -> ${gateway} (tx ${hash})`);
}
console.log("verify:", await ens.text(c.LIEN_ENS_NAME, "agent-endpoint[mcp]"));
process.exit(0);
