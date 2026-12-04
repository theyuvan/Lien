import { parseAbi, parseEventLogs, type Address, type Hex } from "viem";
import { config, HEDERA_CHAIN_ID } from "../config.js";
import { hederaEvm } from "./client.js";
import { Mirror } from "./mirror.js";

export const splitFactoryAbi = parseAbi([
  "function createSplit(address borrower) returns (address)",
  "function splitOf(address borrower) view returns (address)",
  "function isSplit(address split) view returns (bool)",
  "function splitCount() view returns (uint256)",
  "function allSplits(uint256) view returns (address)",
  "event SplitCreated(address indexed borrower, address indexed split)",
]);

export const splitAbi = parseAbi([
  "function borrower() view returns (address)",
  "function lender() view returns (address)",
  "function loanId() view returns (uint256)",
  "function debt() view returns (uint256)",
  "function shareBps() view returns (uint16)",
  "function defaultShareBps() view returns (uint16)",
  "function dueAt() view returns (uint64)",
  "function drawNonce() view returns (uint256)",
  "function associated() view returns (bool)",
  "function totalRepaid() view returns (uint256)",
  "function totalReceived() view returns (uint256)",
  "function totalToBorrower() view returns (uint256)",
  "function currentShareBps() view returns (uint16)",
  "function associate()",
  "function openLoan(uint256 loanId, uint256 principal, uint256 debt, uint16 shareBps, uint16 defaultShareBps, uint64 dueAt, uint256 deadline, bytes borrowerSig)",
  "function drawDebt(uint256 amount, bytes32 ref, uint256 deadline, bytes borrowerSig)",
  "function distribute() returns (uint256 toLender, uint256 toBorrower)",
  "event Distributed(uint256 indexed loanId, uint256 received, uint256 toLender, uint256 toBorrower, uint256 debtLeft, bool defaulted)",
  "event LoanRepaid(uint256 indexed loanId, uint256 totalRepaid)",
  "event LoanOpened(uint256 indexed loanId, uint256 principal, uint256 debt, uint16 shareBps, uint16 defaultShareBps, uint64 dueAt)",
]);

export interface SplitState {
  address: Address;
  borrower: Address;
  loanId: bigint;
  debt: bigint;
  shareBps: number;
  defaultShareBps: number;
  dueAt: number;
  drawNonce: bigint;
  associated: boolean;
  totalRepaid: bigint;
  totalReceived: bigint;
}

/** EIP-712 terms the borrower signs; the split only opens a loan with this exact signature. */
export function termsTypedData(split: Address, t: { loanId: bigint; principal: bigint; debt: bigint; shareBps: number; defaultShareBps: number; dueAt: bigint; deadline: bigint }) {
  return {
    domain: { name: "LienSplit", version: "1", chainId: HEDERA_CHAIN_ID(), verifyingContract: split },
    types: {
      Terms: [
        { name: "split", type: "address" },
        { name: "loanId", type: "uint256" },
        { name: "principal", type: "uint256" },
        { name: "debt", type: "uint256" },
        { name: "shareBps", type: "uint16" },
        { name: "defaultShareBps", type: "uint16" },
        { name: "dueAt", type: "uint64" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Terms" as const,
    message: { split, ...t },
  };
}

export function drawTypedData(split: Address, d: { loanId: bigint; amount: bigint; ref: Hex; nonce: bigint; deadline: bigint }) {
  return {
    domain: { name: "LienSplit", version: "1", chainId: HEDERA_CHAIN_ID(), verifyingContract: split },
    types: {
      Draw: [
        { name: "split", type: "address" },
        { name: "loanId", type: "uint256" },
        { name: "amount", type: "uint256" },
        { name: "ref", type: "bytes32" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Draw" as const,
    message: { split, ...d },
  };
}

export class SplitService {
  private evm = hederaEvm();
  private mirror = new Mirror();

  private factory(): Address {
    const f = config().SPLIT_FACTORY;
    if (!f) throw new Error("SPLIT_FACTORY not set: deploy contracts first (npm run deploy:hedera in contracts/)");
    return f as Address;
  }

  async splitOf(borrower: Address): Promise<Address | null> {
    const s = await this.evm.public.readContract({ address: this.factory(), abi: splitFactoryAbi, functionName: "splitOf", args: [borrower] });
    return s === "0x0000000000000000000000000000000000000000" ? null : s;
  }

  async isSplit(addr: Address): Promise<boolean> {
    return this.evm.public.readContract({ address: this.factory(), abi: splitFactoryAbi, functionName: "isSplit", args: [addr] });
  }

  async allSplits(): Promise<Address[]> {
    const n = await this.evm.public.readContract({ address: this.factory(), abi: splitFactoryAbi, functionName: "splitCount" });
    const out: Address[] = [];
    for (let i = 0n; i < n; i++) {
      out.push(await this.evm.public.readContract({ address: this.factory(), abi: splitFactoryAbi, functionName: "allSplits", args: [i] }));
    }
    return out;
  }

  /** Deploys the borrower's split. Returns its EVM address and Hedera contract id (the x402 payTo). */
  async createSplit(borrower: Address): Promise<{ address: Address; contractId: string; tx: Hex }> {
    const existing = await this.splitOf(borrower);
    if (existing) return { address: existing, contractId: await this.contractIdWithRetry(existing), tx: "0x" };
    const tx = await this.evm.wallet.writeContract({ address: this.factory(), abi: splitFactoryAbi, functionName: "createSplit", args: [borrower], gas: 3_000_000n });
    const receipt = await this.evm.public.waitForTransactionReceipt({ hash: tx });
    if (receipt.status !== "success") throw new Error(`createSplit reverted: ${tx}`);
    const [ev] = parseEventLogs({ abi: splitFactoryAbi, logs: receipt.logs, eventName: "SplitCreated" });
    const address = ev.args.split;
    if (!(await this.read(address)).associated) {
      // association can fail silently inside the constructor; retry directly
      await this.write(address, "associate", [], 800_000n);
    }
    return { address, contractId: await this.contractIdWithRetry(address), tx };
  }

  private async contractIdWithRetry(address: Address): Promise<string> {
    for (let i = 0; i < 10; i++) {
      try {
        return await this.mirror.contractId(address);
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    throw new Error(`mirror node has not indexed contract ${address} yet`);
  }

  async read(address: Address): Promise<SplitState> {
    const r = <F extends "borrower" | "loanId" | "debt" | "shareBps" | "defaultShareBps" | "dueAt" | "drawNonce" | "associated" | "totalRepaid" | "totalReceived">(functionName: F) =>
      this.evm.public.readContract({ address, abi: splitAbi, functionName } as never) as Promise<unknown>;
    const [borrower, loanId, debt, shareBps, defaultShareBps, dueAt, drawNonce, associated, totalRepaid, totalReceived] = await Promise.all([
      r("borrower"), r("loanId"), r("debt"), r("shareBps"), r("defaultShareBps"), r("dueAt"), r("drawNonce"), r("associated"), r("totalRepaid"), r("totalReceived"),
    ]);
    return {
      address,
      borrower: borrower as Address,
      loanId: loanId as bigint,
      debt: debt as bigint,
      shareBps: Number(shareBps),
      defaultShareBps: Number(defaultShareBps),
      dueAt: Number(dueAt),
      drawNonce: drawNonce as bigint,
      associated: associated as boolean,
      totalRepaid: totalRepaid as bigint,
      totalReceived: totalReceived as bigint,
    };
  }

  private async write(address: Address, functionName: string, args: unknown[], gas: bigint) {
    const tx = await this.evm.wallet.writeContract({ address, abi: splitAbi, functionName, args, gas } as never);
    const receipt = await this.evm.public.waitForTransactionReceipt({ hash: tx });
    if (receipt.status !== "success") throw new Error(`${functionName} reverted: ${tx}`);
    return receipt;
  }

  async openLoan(split: Address, t: { loanId: bigint; principal: bigint; debt: bigint; shareBps: number; defaultShareBps: number; dueAt: bigint; deadline: bigint }, sig: Hex) {
    const receipt = await this.write(split, "openLoan", [t.loanId, t.principal, t.debt, t.shareBps, t.defaultShareBps, t.dueAt, t.deadline, sig], 600_000n);
    return receipt.transactionHash;
  }

  async drawDebt(split: Address, amount: bigint, ref: Hex, deadline: bigint, sig: Hex) {
    const receipt = await this.write(split, "drawDebt", [amount, ref, deadline, sig], 300_000n);
    return receipt.transactionHash;
  }

  /** Calls distribute() and returns what moved, parsed from the event. */
  async distribute(split: Address) {
    const receipt = await this.write(split, "distribute", [], 500_000n);
    const [ev] = parseEventLogs({ abi: splitAbi, logs: receipt.logs, eventName: "Distributed" });
    const repaid = parseEventLogs({ abi: splitAbi, logs: receipt.logs, eventName: "LoanRepaid" }).length > 0;
    return { tx: receipt.transactionHash, event: ev?.args, repaid };
  }
}
