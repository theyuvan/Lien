/**
 * Borrower toolkit: what another team's agent runs to borrow from Lien.
 * One ECDSA key controls the borrower's Hedera account and its Sepolia wallet (same EVM address).
 *
 *   BORROWER_PRIVATE_KEY=0x... LIEN_URL=http://localhost:8402 npm run borrower -- <command> [--name x.eth] ...
 *   npm run borrower -- <command> --as shop|cheater     (uses the demo actors from `npm run demo:setup`)
 *
 * Commands:
 *   register  --name x.eth           get a split (your x402 payTo)
 *   point     --name x.eth           set your ENS Hedera address (ENSIP-11) to the split
 *   apply     --name x.eth           ask for credit; saves the offer locally
 *   lock      --name x.eth           move your name into the vault for the saved offer
 *   accept    --name x.eth           sign the saved terms and accept (Lien disburses)
 *   status    --name x.eth
 *   sweep     --name x.eth           call distribute() on your split yourself (Lien only pays for it
 *                                    while a loan is open; with no loan, 100% goes to you)
 *   pay       --name x.eth --url U   Lien Pay: Lien pays an x402 seller for you
 *             [--seller s.eth]       ...refusing unless the seller's payTo is where s.eth commits
 *   profile   --key K --value V      write one text record directly on your name's current resolver
 *                                    (while locked, only the records the vault delegated to you work)
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  parseEventLogs,
  toBytes,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { permissionedResolverInitializeSnippet } from "@ensdomains/ensjs-abi/v2/permissionedResolver";
import { proxyDeployedEventSnippet, verifiableFactoryDeployProxySnippet } from "@ensdomains/ensjs-abi/v2/verifiableFactory";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";
import { ROOT } from "../src/config.js";
import { dnsEncode, evmCoinType, labelhash } from "../src/util/ids.js";
import { actor } from "./demo/actors.js";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (k: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const as = opt("as") as "shop" | "cheater" | undefined;
const demo = !process.env.BORROWER_PRIVATE_KEY ? actor(as ?? "shop") : undefined;
const name = opt("name") ?? process.env.BORROWER_ENS_NAME ?? demo?.ensName;
const key = (process.env.BORROWER_PRIVATE_KEY ?? demo?.key) as Hex | undefined;
if (!cmd || !name || !key) {
  console.error("usage: npm run borrower -- <register|point|apply|lock|accept|status|sweep|pay> [--as shop|cheater] [--name x.eth] [--url U]");
  console.error("(set BORROWER_PRIVATE_KEY for a real borrower, or run `npm run demo:setup` first for the demo actors)");
  process.exit(1);
}
const lienUrl = process.env.LIEN_URL ?? "http://localhost:8402";
console.log(`[${name} ${privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex).address}]`);
const account = privateKeyToAccount(key.startsWith("0x") ? key : (`0x${key}` as Hex));
const transport = http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
const sep = { public: createPublicClient({ chain: sepolia, transport }), wallet: createWalletClient({ chain: sepolia, transport, account }) };
const stateFile = path.join(ROOT, "data", `borrower-${name}.json`);
const load = () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {});
const save = (s: object) => {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ ...load(), ...s }, null, 2));
};

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${lienUrl}${p}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (!res.ok) throw new Error(`${res.status}: ${JSON.stringify(json)}`);
  return json as Record<string, any>;
}

function revive(t: any) {
  // typed data came back as JSON: restore bigints for uint fields
  const msg: Record<string, unknown> = {};
  const types = t.types[t.primaryType] as { name: string; type: string }[];
  for (const f of types) msg[f.name] = f.type.startsWith("uint") ? BigInt(t.message[f.name]) : t.message[f.name];
  return { ...t, domain: { ...t.domain, chainId: Number(t.domain.chainId) }, message: msg };
}

const ENS_VERIFIABLE_FACTORY = "0xDa70306C98E97eCe36F997a21368e53298572991" as Address;
const ENS_RESOLVER_IMPL = "0x115eb53F0c60696633855F90b138178Fb40b2b2C" as Address;
const registryAbi = parseAbi([
  "function setResolver(uint256 anyId, address resolver)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
  "function getResolver(string label) view returns (address)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
]);
const ethRegistry = () => {
  const dep = path.join(ROOT, "contract", "deployments", "sepolia.json");
  const r = process.env.ENS_ETH_REGISTRY ?? (fs.existsSync(dep) ? JSON.parse(fs.readFileSync(dep, "utf8")).ethRegistry : undefined);
  if (!r) throw new Error("set ENS_ETH_REGISTRY");
  return r as Address;
};

switch (cmd) {
  case "register": {
    const r = await call("POST", "/borrowers", { ensName: name, evmAddress: account.address });
    save({ split: r.split, payTo: r.payTo });
    console.log(JSON.stringify(r, null, 2));
    break;
  }
  case "point": {
    const s = load();
    if (!s.split) throw new Error("run register first");
    const label = name.split(".")[0];
    let resolver = await sep.public.readContract({ address: ethRegistry(), abi: registryAbi, functionName: "getResolver", args: [label] });
    if (resolver === zeroAddress) {
      // No resolver yet: deploy an ENSv2 PermissionedResolver owned by this borrower and attach it.
      console.log(`${name} has no resolver; deploying a PermissionedResolver for it`);
      const callData = encodeFunctionData({
        abi: permissionedResolverInitializeSnippet,
        functionName: "initialize",
        args: [[{ account: account.address, roleBitmap: BigInt("0x" + "1".repeat(64)) }], []],
      });
      const deployHash = await sep.wallet.writeContract({
        address: ENS_VERIFIABLE_FACTORY,
        abi: verifiableFactoryDeployProxySnippet,
        functionName: "deployProxy",
        args: [ENS_RESOLVER_IMPL, BigInt(keccak256(toBytes(`${name}:${Date.now()}`))), callData],
      });
      const r = await sep.public.waitForTransactionReceipt({ hash: deployHash });
      const [ev] = parseEventLogs({ abi: proxyDeployedEventSnippet, logs: r.logs, eventName: "ProxyDeployed" });
      resolver = ev.args.proxyAddress as Address;
      const setHash = await sep.wallet.writeContract({ address: ethRegistry(), abi: registryAbi, functionName: "setResolver", args: [labelhash(label), resolver] });
      await sep.public.waitForTransactionReceipt({ hash: setHash });
      console.log(`resolver ${resolver} attached (tx ${setHash})`);
    }
    const hash = await sep.wallet.writeContract({
      address: resolver,
      abi: parseAbi(["function setAddress(bytes name, uint256 coinType, bytes addressBytes)"]),
      functionName: "setAddress",
      args: [dnsEncode(name), evmCoinType(Number(process.env.HEDERA_CHAIN_ID ?? 296)), s.split.evm],
    });
    await sep.public.waitForTransactionReceipt({ hash });
    console.log(`ENS Hedera address of ${name} now points at the split ${s.split.evm} (tx ${hash})`);
    break;
  }
  case "apply": {
    const r = await call("POST", "/applications", { ensName: name });
    // keep only the latest offer; a decline clears the old one so `lock` can't reuse it
    save({ applicationId: r.offer ? r.applicationId : undefined, offer: r.offer ?? undefined });
    console.log(JSON.stringify({ verdict: r.verdict, reasons: r.reasons, memo: r.memo, offer: r.offer && { ...r.offer, termsTypedData: "(saved)" } }, null, 2));
    break;
  }
  case "lock": {
    const s = load();
    if (!s.offer) throw new Error("no saved offer: run apply");
    const tokenId = await sep.public.readContract({ address: ethRegistry(), abi: registryAbi, functionName: "getTokenId", args: [labelhash(name.split(".")[0])] });
    const hash = await sep.wallet.writeContract({
      address: ethRegistry(),
      abi: registryAbi,
      functionName: "safeTransferFrom",
      args: [account.address, s.offer.vault, tokenId, 1n, encodeAbiParameters([{ type: "uint256" }], [BigInt(s.offer.loanId)])],
    });
    await sep.public.waitForTransactionReceipt({ hash });
    console.log(`${name} moved into the vault (tx ${hash})`);
    break;
  }
  case "accept": {
    const s = load();
    if (!s.offer) throw new Error("no saved offer: run apply");
    const signature = await account.signTypedData(revive(s.offer.termsTypedData));
    const r = await call("POST", `/applications/${s.applicationId}/accept`, { termsSignature: signature });
    console.log(JSON.stringify(r, null, 2));
    break;
  }
  case "sweep": {
    const s = load();
    if (!s.split?.evm) throw new Error("run register first");
    const hedera = createWalletClient({ chain: hederaTestnet, transport: http(process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api"), account });
    const hpub = createPublicClient({ chain: hederaTestnet, transport: http(process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api") });
    const abi = parseAbi(["function distribute() returns (uint256 toLender, uint256 toBorrower)"]);
    // The relay's estimate leaves out auto-associating a new recipient with USDC (~800k gas), so a
    // borrower that holds no USDC yet needs a high limit; otherwise estimate + 25%.
    const mirror = process.env.MIRROR_NODE_URL ?? "https://testnet.mirrornode.hedera.com";
    const usdcId = process.env.USDC_TOKEN_ID ?? "0.0.429274";
    const held = await fetch(`${mirror}/api/v1/accounts/${account.address}/tokens?token.id=${usdcId}`).then((r) => r.json()).then((b: { tokens?: unknown[] }) => (b.tokens?.length ?? 0) > 0).catch(() => false);
    const est = (await hpub.estimateContractGas({ account, address: s.split.evm, abi, functionName: "distribute" }).catch(() => 100_000n)) * 125n / 100n;
    const gas = held ? est : est > 1_050_000n ? est : 1_050_000n;
    const hash = await hedera.writeContract({ address: s.split.evm, abi, functionName: "distribute", gas });
    const r = await hpub.waitForTransactionReceipt({ hash });
    console.log(`swept split ${s.split.contractId} (tx ${hash}, ${r.status})`);
    break;
  }
  case "status": {
    console.log(JSON.stringify(await call("GET", `/status/${name}`), null, 2));
    break;
  }
  case "profile": {
    const k = opt("key");
    const v = opt("value") ?? "";
    if (!k) throw new Error("--key required");
    const resolver = await sep.public.readContract({ address: ethRegistry(), abi: registryAbi, functionName: "getResolver", args: [name.split(".")[0]] });
    if (resolver === zeroAddress) throw new Error(`${name} has no resolver; run point first`);
    const abi = parseAbi(["function setText(bytes name, string key, string value)"]);
    try {
      await sep.public.simulateContract({ account, address: resolver, abi, functionName: "setText", args: [dnsEncode(name), k, v] });
    } catch {
      console.log(`DENIED: ${account.address} has no role for text record "${k}" on resolver ${resolver}`);
      break;
    }
    const hash = await sep.wallet.writeContract({ address: resolver, abi, functionName: "setText", args: [dnsEncode(name), k, v] });
    await sep.public.waitForTransactionReceipt({ hash });
    console.log(`set ${k} on ${name} via resolver ${resolver} (tx ${hash})`);
    break;
  }
  case "pay": {
    const url = opt("url");
    if (!url) throw new Error("--url required");
    const q = await call("POST", "/pay/quote", { ensName: name, url, method: opt("method") ?? "GET", sellerName: opt("seller") });
    console.log(`seller ${q.seller} asks ${q.priceUsdc} USDC + Lien fee ${q.feeUsdc}; adding ${q.addsToDebtUsdc} to the loan`);
    const drawSignature = await account.signTypedData(revive(q.drawTypedData));
    const r = await call("POST", `/pay/${q.quoteId}`, { drawSignature });
    console.log(JSON.stringify(r, null, 2));
    break;
  }
  default:
    throw new Error(`unknown command ${cmd}`);
}
process.exit(0);
