/**
 * Registers Lien in the ERC-8004 Identity Registry on Sepolia and saves the agentId to
 * contract/deployments/erc8004.json. Run setup-identity afterwards so lien.eth carries the ENSIP-25 link.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseAbi, parseEventLogs, type Address } from "viem";
import { ROOT, config } from "../src/config.js";
import { sepoliaClients } from "../src/ens/client.js";

const file = path.join(ROOT, "contract", "deployments", "erc8004.json");
if (fs.existsSync(file)) {
  console.log("already registered:", fs.readFileSync(file, "utf8"));
  process.exit(0);
}
const c = config();
const abi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);
const { wallet, public: pub } = sepoliaClients();
// The registration file is served by the agent itself (see GET /.well-known/erc8004.json).
const agentURI = `${c.PUBLIC_URL}/.well-known/erc8004.json`;
const hash = await wallet.writeContract({ address: c.ERC8004_REGISTRY as Address, abi, functionName: "register", args: [agentURI] });
const receipt = await pub.waitForTransactionReceipt({ hash });
const [ev] = parseEventLogs({ abi, logs: receipt.logs, eventName: "Registered" });
const agentId = ev.args.agentId.toString();
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify({ registry: c.ERC8004_REGISTRY, chainId: 11155111, agentId, agentURI, tx: hash }, null, 2) + "\n");
console.log(`ERC-8004 agentId ${agentId} (tx ${hash}); saved to ${file}`);
process.exit(0);
