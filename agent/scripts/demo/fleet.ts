/**
 * Runs Lien's demo fleet on testnet: one agent per persona (scripts/demo/personas.ts), each
 * going through the full loan with fresh customers. The last one is left mid-repayment so the
 * live view always shows an open loan. Between agents, reclaim.ts returns leftover HBAR, USDC
 * and Sepolia ETH to Lien so the next agent can be funded. Needs the Lien server running.
 *
 *   npm run demo:fleet                              research, trading, translation, then image (left open)
 *   FLEET=research,trading npm run demo:fleet       a chosen subset; the last one is left open
 *   LEAVE_LAST_OPEN=0 npm run demo:fleet            close every loan
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PERSONAS } from "./personas.js";

const order = (process.env.FLEET ?? "research,trading,translation,image").split(",").map((s) => s.trim()).filter(Boolean);
for (const k of order) if (!PERSONAS[k]) throw new Error(`unknown persona ${k}`);
const leaveLastOpen = process.env.LEAVE_LAST_OPEN !== "0";
const cwd = path.resolve(import.meta.dirname, "../..");
const run = (script: string, env: Record<string, string> = {}) =>
  execFileSync("npx", ["tsx", script], { cwd, stdio: "inherit", shell: true, env: { ...process.env, ...env } });

const done: string[] = [];
for (const [i, key] of order.entries()) {
  const last = i === order.length - 1;
  console.log(`\n=== demo fleet ${i + 1}/${order.length}: ${PERSONAS[key].label} (${key}) ===\n`);
  let ok = false;
  try {
    run("scripts/e2e.ts", { PERSONA: key, E2E_FLEET: "1", E2E_LEAVE_OPEN: last && leaveLastOpen ? "1" : "0" });
    done.push(key);
    ok = true;
  } catch (e) {
    console.error(`${key} failed: ${(e as Error).message.split("\n")[0]}; continuing with the next agent`);
  }
  // the open loan's agent and customers keep their funds so it can keep repaying later;
  // a failed run has no open loan, so its funds always go back to Lien
  if (!(ok && last && leaveLastOpen)) run("scripts/demo/reclaim.ts");
}
console.log(`\nDemo fleet finished: ${done.join(", ") || "none"} of ${order.join(", ")}`);
process.exit(done.length ? 0 : 1);
