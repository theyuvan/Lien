import * as fs from "node:fs";
import * as path from "node:path";
import { getAddress, parseAbi, type Address } from "viem";
import { createSubname } from "@ensdomains/ensjs/wallet/v2";
import { ROOT, config } from "../config.js";
import { sepoliaClients } from "./client.js";
import { writeRecords } from "./records.js";
import { labelhash } from "../util/ids.js";

/**
 * Lien's ENS identity (lien.eth) and the credit-tier subtree <borrower>.lien.eth.
 * Addresses written by scripts/setup-identity.ts into deployments/sepolia-identity.json.
 */
export interface IdentityDeployment {
  name: string;
  resolver: Address;
  subregistry?: Address;
}

export function identity(): IdentityDeployment | null {
  const file = path.join(ROOT, "deployments", "sepolia-identity.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

export function saveIdentity(d: IdentityDeployment) {
  const dir = path.join(ROOT, "deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "sepolia-identity.json"), JSON.stringify(d, null, 2) + "\n");
}

/** Subname label for a borrower: alice.eth → alice.lien.eth */
export const scoreName = (borrowerName: string) => `${borrowerName.split(".")[0]}.${config().LIEN_ENS_NAME}`;

/** Creates <label>.lien.eth if needed (owned by Lien) and writes the public credit tier. */
export async function writeScore(borrowerName: string, s: { tier: string; points: number; onTime?: number; defaults?: number }) {
  const id = identity();
  if (!id?.subregistry) return null;
  const { wallet, public: pub, account } = sepoliaClients();
  const label = borrowerName.split(".")[0];
  const sub = parseAbi(["function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))"]);
  const state = await pub.readContract({ address: id.subregistry, abi: sub, functionName: "getState", args: [labelhash(label)] });
  if (state.latestOwner === "0x0000000000000000000000000000000000000000") {
    const hash = await createSubname(wallet, {
      registryAddress: id.subregistry,
      label,
      owner: getAddress(account.address),
      subregistryAddress: "0x0000000000000000000000000000000000000000",
      resolverAddress: id.resolver,
      roleBitmap: (1n << 24n) | ((1n << 24n) << 128n), // set-resolver and its admin
      expires: BigInt(Math.floor(Date.now() / 1000) + 365 * 86400),
    });
    await pub.waitForTransactionReceipt({ hash });
  }
  return writeRecords(id.resolver, scoreName(borrowerName), {
    texts: {
      "lien.tier": s.tier,
      "lien.score": String(s.points),
      "lien.borrower": borrowerName,
      "lien.loans.ontime": String(s.onTime ?? 0),
      "lien.loans.defaults": String(s.defaults ?? 0),
      "lien.report": `${config().PUBLIC_URL}/score/${borrowerName}/report`,
    },
  });
}
