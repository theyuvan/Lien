import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import * as dotenv from "dotenv";
dotenv.config({ path: "../.env" });

const hederaKey = process.env.LIEN_EVM_PRIVATE_KEY;
const sepoliaKey = process.env.SEPOLIA_PRIVATE_KEY;

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun", viaIR: true },
  },
  networks: {
    hederaTestnet: {
      url: process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api",
      chainId: 296,
      accounts: hederaKey ? [hederaKey] : [],
    },
    hederaMainnet: {
      url: process.env.HEDERA_MAINNET_RPC_URL ?? "https://mainnet.hashio.io/api",
      chainId: 295,
      accounts: hederaKey ? [hederaKey] : [],
    },
    sepolia: {
      url: process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
      chainId: 11155111,
      accounts: sepoliaKey ? [sepoliaKey] : [],
    },
  },
};

export default config;
