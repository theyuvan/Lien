/**
 * Creates Lien's two public HCS topics (ledger and decisions) and saves them to
 * contract/deployments/hcs.json, which the agent reads automatically. Only Lien's key can submit.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT, config } from "../src/config.js";
import { hcs } from "../src/hedera/hcs.js";
import { hashscanTopic } from "../src/hedera/mirror.js";

const file = path.join(ROOT, "contract", "deployments", "hcs.json");
if (fs.existsSync(file)) {
  console.log(`topics already exist in ${file}:`, fs.readFileSync(file, "utf8"));
  process.exit(0);
}
const name = config().LIEN_ENS_NAME;
const ledgerTopic = await hcs.createTopic(`${name} ledger: loans, repayments, revenue and costs`);
const decisionsTopic = await hcs.createTopic(`${name} decisions: every credit decision with inputs and reasons`);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify({ ledgerTopic, decisionsTopic, createdAt: new Date().toISOString() }, null, 2) + "\n");
console.log(`ledger    ${ledgerTopic}  ${hashscanTopic(ledgerTopic)}`);
console.log(`decisions ${decisionsTopic}  ${hashscanTopic(decisionsTopic)}`);
console.log(`saved to ${file}`);
process.exit(0);
