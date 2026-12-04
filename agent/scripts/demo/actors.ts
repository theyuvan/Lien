/** Demo actors (keys for throwaway testnet accounts), stored in data/ which git ignores. */
import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT } from "../../src/config.js";

export interface Actor {
  role: "shop" | "customer" | "cheater";
  accountId: string;
  evm: string;
  key: string; // ECDSA hex, controls the Hedera account and the same EVM address on Sepolia
  ensName?: string;
}

/** DEMO_ACTORS_FILE lets a run (e.g. the e2e script) use its own fresh cast. */
export const ACTORS_FILE = process.env.DEMO_ACTORS_FILE ?? path.join(ROOT, "data", "demo-actors.json");

export function loadActors(): Actor[] {
  return fs.existsSync(ACTORS_FILE) ? JSON.parse(fs.readFileSync(ACTORS_FILE, "utf8")) : [];
}

export function saveActors(actors: Actor[]) {
  fs.mkdirSync(path.dirname(ACTORS_FILE), { recursive: true });
  fs.writeFileSync(ACTORS_FILE, JSON.stringify(actors, null, 2));
}

export function actor(role: Actor["role"]): Actor | undefined {
  return loadActors().find((a) => a.role === role);
}

/** Split contract id saved by `npm run borrower -- register` for a name. */
export function savedPayTo(ensName: string): string | undefined {
  const f = path.join(ROOT, "data", `borrower-${ensName}.json`);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")).payTo : undefined;
}
