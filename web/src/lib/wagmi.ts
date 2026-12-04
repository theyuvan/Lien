import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { sepolia, hederaTestnet } from "viem/chains";

/** Borrowers sign on two chains: Sepolia (ENS name, vault) and Hedera testnet (loan terms). */
export const wagmiConfig = createConfig({
  chains: [sepolia, hederaTestnet],
  connectors: [injected()],
  transports: {
    [sepolia.id]: http(process.env.NEXT_PUBLIC_SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com"),
    [hederaTestnet.id]: http(process.env.NEXT_PUBLIC_HEDERA_RPC ?? "https://testnet.hashio.io/api"),
  },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
