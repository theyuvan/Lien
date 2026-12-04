import { createPublicClient, createWalletClient, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { addEnsContracts } from "@ensdomains/ensjs";
import { getChainContractAddress } from "@ensdomains/ensjs/contracts";
import { config } from "../config.js";

export function sepoliaClients() {
  const c = config();
  const chain = addEnsContracts(sepolia);
  const transport = http(c.SEPOLIA_RPC_URL, { timeout: 60_000 });
  const account = privateKeyToAccount(`0x${c.SEPOLIA_PRIVATE_KEY.replace(/^0x/, "")}`);
  return {
    chain,
    account,
    public: createPublicClient({ chain, transport }),
    wallet: createWalletClient({ chain, transport, account }),
  };
}

/** ENSv2 deployment addresses on Sepolia, from ensjs (overridable through env). */
export function ensAddresses() {
  const { public: client } = sepoliaClients();
  const get = (contract: string) => getChainContractAddress({ client, contract: contract as never }) as Address;
  const c = config();
  return {
    ethRegistry: get("ensRegistry"),
    verifiableFactory: get("ensVerifiableFactory"),
    permissionedResolverImpl: get("ensPermissionedResolverImpl"),
    userRegistryImpl: get("ensUserRegistryImpl"),
    universalResolver: (c.ENS_UNIVERSAL_RESOLVER || get("ensUniversalResolver")) as Address,
  };
}
