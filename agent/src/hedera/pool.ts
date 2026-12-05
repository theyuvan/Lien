import { keccak256, parseAbi, parseEventLogs, toBytes, type Address } from "viem";
import { config } from "../config.js";
import { hederaEvm } from "./client.js";
import { log } from "../log.js";

/**
 * Lien Pool (contract/contracts/LienPool.sol on Hedera EVM): other agents' USDC (senior layer) on top of
 * Lien's own first-loss capital (junior layer). Lien draws from it to fund a loan and returns
 * principal + interest as the split repays; Lien keeps its fee, the layers share the rest.
 * Disabled (null) until POOL_ADDRESS is set, so the agent still lends from its own account.
 */
export const poolAbi = parseAbi([
  "function totalAssets() view returns (uint256)",
  "function juniorAssets() view returns (uint256)",
  "function seniorAssets() view returns (uint256)",
  "function lent() view returns (uint256)",
  "function idle() view returns (uint256)",
  "function utilisationBps() view returns (uint256)",
  "function maxBorrow() view returns (uint256)",
  "function feesEarned() view returns (uint256)",
  "function seniorLosses() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function blocked(address) view returns (bool)",
  "function queueLength() view returns (uint256)",
  "function paused() view returns (bool)",
  "function params() view returns (uint16 feeBps, uint16 juniorPremiumBps, uint16 maxUtilBps, uint16 maxLoanBps, uint16 minJuniorBps)",
  "function borrow(uint256 amount, bytes32 loanRef)",
  "function repay(bytes32 loanRef, uint256 principal, uint256 interest)",
  "function writeOff(bytes32 loanRef, uint256 principal)",
  "function setBlocked(address account, bool isBlocked)",
  "function processQueue(uint256 maxItems) returns (uint256)",
  "event Repaid(bytes32 indexed loanRef, uint256 principal, uint256 interest, uint256 fee, uint256 toJunior, uint256 toSenior)",
]);

export interface PoolState {
  address: Address;
  totalAssets: bigint;
  junior: bigint;
  senior: bigint;
  lent: bigint;
  idle: bigint;
  utilisationBps: number;
  maxBorrow: bigint;
  feesEarned: bigint;
  seniorLosses: bigint;
  queue: number;
  paused: boolean;
  feeBps: number;
  juniorPremiumBps: number;
  maxUtilBps: number;
  maxLoanBps: number;
  minJuniorBps: number;
  /** senior USDC value of one whole share (1e12 base units), micro-USDC */
  sharePrice: bigint;
}

export const loanRef = (loanId: string) => keccak256(toBytes(`lien-loan:${loanId}`));

export class PoolService {
  private evm = hederaEvm();
  constructor(readonly address: Address) {}

  static fromConfig(): PoolService | null {
    const a = config().POOL_ADDRESS;
    return a ? new PoolService(a as Address) : null;
  }

  private read<T>(functionName: string, args: unknown[] = []): Promise<T> {
    return this.evm.public.readContract({ address: this.address, abi: poolAbi, functionName, args } as never) as Promise<T>;
  }

  private async write(functionName: string, args: unknown[], gas: bigint) {
    const tx = await this.evm.wallet.writeContract({ address: this.address, abi: poolAbi, functionName, args, gas } as never);
    const receipt = await this.evm.public.waitForTransactionReceipt({ hash: tx });
    if (receipt.status !== "success") throw new Error(`pool.${functionName} reverted: ${tx}`);
    return receipt;
  }

  async state(): Promise<PoolState> {
    const [totalAssets, junior, senior, lent, idle, util, maxBorrow, fees, losses, queue, paused, p, sharePrice] = await Promise.all([
      this.read<bigint>("totalAssets"),
      this.read<bigint>("juniorAssets"),
      this.read<bigint>("seniorAssets"),
      this.read<bigint>("lent"),
      this.read<bigint>("idle"),
      this.read<bigint>("utilisationBps"),
      this.read<bigint>("maxBorrow"),
      this.read<bigint>("feesEarned"),
      this.read<bigint>("seniorLosses"),
      this.read<bigint>("queueLength"),
      this.read<boolean>("paused"),
      this.read<readonly [number, number, number, number, number]>("params"),
      this.read<bigint>("convertToAssets", [10n ** 12n]),
    ]);
    return {
      address: this.address,
      totalAssets,
      junior,
      senior,
      lent,
      idle,
      utilisationBps: Number(util),
      maxBorrow,
      feesEarned: fees,
      seniorLosses: losses,
      queue: Number(queue),
      paused,
      feeBps: p[0],
      juniorPremiumBps: p[1],
      maxUtilBps: p[2],
      maxLoanBps: p[3],
      minJuniorBps: p[4],
      sharePrice,
    };
  }

  /** Senior shares held by any of these EVM addresses (wash-lending check). */
  async sharesHeldBy(addresses: Address[]): Promise<{ address: Address; shares: bigint }[]> {
    const out = await Promise.all(addresses.map(async (a) => ({ address: a, shares: await this.read<bigint>("balanceOf", [a]).catch(() => 0n) })));
    return out.filter((x) => x.shares > 0n);
  }

  async borrow(loanId: string, amount: bigint) {
    return (await this.write("borrow", [amount, loanRef(loanId)], 120_000n)).transactionHash;
  }

  /** Returns principal + interest; Lien keeps its fee. Gives back the split of the interest. */
  async repay(loanId: string, principal: bigint, interest: bigint) {
    const receipt = await this.write("repay", [loanRef(loanId), principal, interest], 400_000n);
    const [ev] = parseEventLogs({ abi: poolAbi, logs: receipt.logs, eventName: "Repaid" });
    return { tx: receipt.transactionHash, fee: ev?.args.fee ?? 0n, toJunior: ev?.args.toJunior ?? 0n, toSenior: ev?.args.toSenior ?? 0n };
  }

  async writeOff(loanId: string, principal: bigint) {
    return (await this.write("writeOff", [loanRef(loanId), principal], 120_000n)).transactionHash;
  }

  /** Bars these addresses from depositing while they borrow (no lending to yourself). */
  async block(addresses: Address[], isBlocked = true) {
    for (const a of addresses) {
      if ((await this.read<boolean>("blocked", [a])) === isBlocked) continue;
      await this.write("setBlocked", [a, isBlocked], 60_000n).catch((e) => log.warn(`pool.setBlocked(${a}) failed`, (e as Error).message));
    }
  }
}

/** Senior APY implied by recent interest, as a display number (not a promise). */
export function seniorApy(state: PoolState, interestToSenior30d: bigint): number {
  if (state.senior === 0n) return 0;
  return (Number(interestToSenior30d) / Number(state.senior)) * (365 / 30);
}

