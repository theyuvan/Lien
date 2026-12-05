/**
 * Points loan.lien.eth and pool.lien.eth at LienLiveResolver (deploy it first with
 * contract/scripts/deploy-live-resolver.ts). Children such as shop.loan.lien.eth need no
 * registration: ENSIP-10 wildcard resolution sends them to loan.lien.eth's resolver.
 * Uses the fleet hot key, which holds the REGISTRAR role on lien.eth's subregistry.
 *
 *   npm run setup:live
 */
import { createWalletClient, getAddress, http, parseAbi, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createSubname } from "@ensdomains/ensjs/wallet/v2";
import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT, config } from "../src/config.js";
import { sepoliaClients } from "../src/ens/client.js";
import { identity } from "../src/ens/identity.js";
import { EnsRecords } from "../src/ens/records.js";
import { labelhash } from "../src/util/ids.js";

const c = config();
const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "contract", "deployments", "sepolia.json"), "utf8"));
const resolver = dep.liveResolver as Hex | undefined;
const id = identity();
if (!resolver) throw new Error("deploy LienLiveResolver first (contract/scripts/deploy-live-resolver.ts)");
if (!id?.subregistry || !c.ENS_AGENT_PRIVATE_KEY) throw new Error("run npm run setup:fleet first (needs the subregistry and the fleet key)");

const { chain, public: pub, account: owner } = sepoliaClients();
const key = c.ENS_AGENT_PRIVATE_KEY;
const agent = createWalletClient({ chain, transport: http(c.SEPOLIA_RPC_URL), account: privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex) });
const stateAbi = parseAbi(["function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))"]);

for (const label of ["loan", "pool"]) {
  const s = await pub.readContract({ address: id.subregistry, abi: stateAbi, functionName: "getState", args: [labelhash(label)] });
  if (s.latestOwner !== zeroAddress) {
    console.log(`${label}.${c.LIEN_ENS_NAME} already exists (owner ${s.latestOwner}); set its resolver to ${resolver} by hand if needed`);
    continue;
  }
  const hash = await createSubname(agent, {
    registryAddress: id.subregistry,
    label,
    owner: getAddress(owner.address),
    subregistryAddress: zeroAddress,
    resolverAddress: resolver,
    roleBitmap: 0n,
    expires: BigInt(Math.floor(Date.now() / 1000) + 365 * 86400),
  });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`${label}.${c.LIEN_ENS_NAME} -> LienLiveResolver ${resolver} (tx ${hash})`);
}

const ens = new EnsRecords();
console.log("pool.lien.eth description:", await ens.text(`pool.${c.LIEN_ENS_NAME}`, "description"));
