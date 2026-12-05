import * as fs from "node:fs";
import * as path from "node:path";
import type { Address } from "viem";
import { ROOT } from "../config.js";

/**
 * Lien's ENS identity (lien.eth) and its fleet subtree, written by scripts/setup-identity.ts and
 * scripts/setup-fleet.ts into contract/deployments/sepolia-identity.json.
 */
export interface IdentityDeployment {
  name: string;
  resolver: Address; // lien.eth's own resolver (owner key only)
  subregistry?: Address; // lien.eth's subregistry: the <borrower>.lien.eth fleet
  fleetResolver?: Address; // resolver serving only the fleet subnames
  fleetAgent?: Address; // hot key with per-record + subname roles only
}

export function identity(): IdentityDeployment | null {
  const file = path.join(ROOT, "contract", "deployments", "sepolia-identity.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

export function saveIdentity(d: IdentityDeployment) {
  const dir = path.join(ROOT, "contract", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "sepolia-identity.json"), JSON.stringify(d, null, 2) + "\n");
}
