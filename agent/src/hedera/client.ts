import { AccountId, Client, PrivateKey } from "@hiero-ledger/sdk";
import { createPublicClient, createWalletClient, http, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hedera, hederaTestnet } from "viem/chains";
import { config } from "../config.js";

let sdkClient: Client | undefined;

export function lienKey(): PrivateKey {
  const hex = config().LIEN_EVM_PRIVATE_KEY.replace(/^0x/, "");
  return PrivateKey.fromStringECDSA(hex);
}

/** Hiero SDK client with Lien as operator (HCS, token association, transfers). */
export function hederaClient(): Client {
  if (sdkClient) return sdkClient;
  const c = config();
  const client = c.HEDERA_NETWORK === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  client.setOperator(AccountId.fromString(c.LIEN_ACCOUNT_ID), lienKey());
  sdkClient = client;
  return client;
}

export function hederaChain(): Chain {
  return config().HEDERA_NETWORK === "mainnet" ? hedera : hederaTestnet;
}

/** viem clients over the Hiero JSON-RPC relay (Hashio) for the split contracts. */
export function hederaEvm() {
  const c = config();
  const account = privateKeyToAccount(`0x${c.LIEN_EVM_PRIVATE_KEY.replace(/^0x/, "")}`);
  const transport = http(c.HEDERA_RPC_URL, { timeout: 60_000 });
  const chain = hederaChain();
  return {
    account,
    public: createPublicClient({ chain, transport }),
    wallet: createWalletClient({ chain, transport, account }),
  };
}
