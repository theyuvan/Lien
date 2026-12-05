/**
 *   npx tsx src/cli.ts <name.eth> <payTo>     check a payTo against what the name commits to
 *   npx tsx src/cli.ts <name.eth> --url <URL> read the seller's 402 and check every payTo in it
 */
import { checkPayTo, requirementsOf } from "./index.js";

const [name, second, third] = process.argv.slice(2);
if (!name || !second) {
  console.error("usage: check <name.eth> <payTo> | check <name.eth> --url <URL>");
  process.exit(2);
}
const payTos = second === "--url" ? (await requirementsOf(await fetch(third))).map((a) => a.payTo) : [second];
if (!payTos.length) {
  console.error("no payment requirements found at that URL");
  process.exit(2);
}
let bad = 0;
for (const p of payTos) {
  const r = await checkPayTo(name, p);
  if (!r.ok) bad++;
  console.log(`${r.ok ? "OK     " : "REFUSE "} ${p}  ${r.reason}`);
}
process.exit(bad ? 1 : 0);
