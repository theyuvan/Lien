import { parseAbi, type Address, type Hex } from "viem";
import { config } from "../config.js";
import { sepoliaClients } from "./client.js";
import { dnsEncode, labelhash } from "../util/ids.js";

export const vaultAbi = parseAbi([
  "function expectLock(uint256 loanId, address borrower, address registry, uint256 labelHash, bytes dnsName, bytes splitAddress, bytes paymentPreference, uint64 fundBy, uint64 seizeAfter)",
  "function activate(uint256 loanId, string label) returns (address)",
  "function markFunded(uint256 loanId)",
  "function release(uint256 loanId, uint256 deadline, bytes signature)",
  "function seize(uint256 loanId, address to)",
  "function signer() view returns (address)",
  "function allowedRegistry(address) view returns (bool)",
  "function getLoan(uint256 loanId) view returns ((address borrower, address registry, uint256 labelHash, bytes dnsName, bytes splitAddress, bytes paymentPreference, address originalResolver, address lockResolver, uint64 fundBy, uint64 seizeAfter, bool funded, uint8 status))",
]);

export const VaultStatus = ["None", "Expected", "Received", "Locked", "Released", "Seized"] as const;
export type VaultStatusName = (typeof VaultStatus)[number];

export class VaultService {
  private c = sepoliaClients();

  private get address(): Address {
    const v = config().LIEN_VAULT;
    if (!v) throw new Error("LIEN_VAULT not set: deploy contracts first (npm run deploy:sepolia in contracts/)");
    return v as Address;
  }

  private async write(functionName: string, args: unknown[]) {
    const hash = await this.c.wallet.writeContract({ address: this.address, abi: vaultAbi, functionName, args } as never);
    const receipt = await this.c.public.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`vault.${functionName} reverted: ${hash}`);
    return { hash, gasCostWei: receipt.gasUsed * receipt.effectiveGasPrice };
  }

  /** Registers the loan so the vault accepts exactly this name from exactly this borrower. */
  async expectLock(p: { loanId: bigint; borrower: Address; ensName: string; splitEvm: Address; paymentPreference: Hex; fundBy: number; seizeAfter: number }) {
    const label = p.ensName.split(".")[0];
    return this.write("expectLock", [
      p.loanId,
      p.borrower,
      config().ENS_ETH_REGISTRY,
      labelhash(label),
      dnsEncode(p.ensName),
      p.splitEvm,
      p.paymentPreference,
      BigInt(p.fundBy),
      BigInt(p.seizeAfter),
    ]);
  }

  async activate(loanId: bigint, ensName: string) {
    return this.write("activate", [loanId, ensName.split(".")[0]]);
  }

  async markFunded(loanId: bigint) {
    return this.write("markFunded", [loanId]);
  }

  async seize(loanId: bigint, to: Address) {
    return this.write("seize", [loanId, to]);
  }

  async getLoan(loanId: bigint) {
    const l = await this.c.public.readContract({ address: this.address, abi: vaultAbi, functionName: "getLoan", args: [loanId] });
    return { ...l, statusName: VaultStatus[l.status] as VaultStatusName };
  }

  /** EIP-712 LoanClosed signature; anyone can submit it to release the name. */
  async signLoanClosed(loanId: bigint, deadline: bigint): Promise<Hex> {
    return this.c.wallet.signTypedData({
      account: this.c.account,
      domain: { name: "LienVault", version: "1", chainId: this.c.chain.id, verifyingContract: this.address },
      types: { LoanClosed: [{ name: "loanId", type: "uint256" }, { name: "deadline", type: "uint256" }] },
      primaryType: "LoanClosed",
      message: { loanId, deadline },
    });
  }

  async release(loanId: bigint) {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const sig = await this.signLoanClosed(loanId, deadline);
    return this.write("release", [loanId, deadline, sig]);
  }

  get vaultAddress() {
    return this.address;
  }
}
