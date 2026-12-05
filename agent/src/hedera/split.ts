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
  "function openLoan(uint256 loanId, uint256 principal, uint256 debt, uint16 shareBps, uint16 stepShareBps, uint16 defaultShareBps, uint64 dueAt, uint256 deadline, bytes borrowerSig)",
  "function stepShareBps() view returns (uint16)",
  "function baseShareBps() view returns (uint16)",
  "function stepUp()",
  "function stepDown()",
  "event ShareChanged(uint256 indexed loanId, uint16 shareBps, bool stepped)",
  "function drawDebt(uint256 amount, bytes32 ref, uint256 deadline, bytes borrowerSig)",
  "function distribute() returns (uint256 toLender, uint256 toBorrower)",
  "event Distributed(uint256 indexed loanId, uint256 received, uint256 toLender, uint256 toBorrower, uint256 debtLeft, bool defaulted)",
  "event LoanRepaid(uint256 indexed loanId, uint256 totalRepaid)",
  "event LoanOpened(uint256 indexed loanId, uint256 principal, uint256 debt, uint16 shareBps, uint16 defaultShareBps, uint64 dueAt)",
]);

/**
 * Hedera charges at least 80% of the gas limit, so every limit here sits about 25% above what the
 * call really uses on testnet (measured from the mirror node), not at a round "safe" number.
 *  - a payout that auto-associates a new recipient with USDC: ~800k used
 *  - a plain payout (distribute / openLoan): ~60-125k used
 *  - createSplit (contract creation + HTS association): ~1.95M used
 */
const ASSOCIATING_TRANSFER_GAS = 1_050_000n;
const PAYOUT_GAS = 135_000n;
const CREATE_SPLIT_GAS = 2_450_000n;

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
export type SignedTerms = { loanId: bigint; principal: bigint; debt: bigint; shareBps: number; stepShareBps: number; defaultShareBps: number; dueAt: bigint; deadline: bigint };

export function termsTypedData(split: Address, t: SignedTerms) {
  return {
    domain: { name: "LienSplit", version: "1", chainId: HEDERA_CHAIN_ID(), verifyingContract: split },
    types: {
      Terms: [
        { name: "split", type: "address" },
        { name: "loanId", type: "uint256" },
        { name: "principal", type: "uint256" },
        { name: "debt", type: "uint256" },
        { name: "shareBps", type: "uint16" },
        { name: "stepShareBps", type: "uint16" },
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
    const tx = await this.evm.wallet.writeContract({ address: this.factory(), abi: splitFactoryAbi, functionName: "createSplit", args: [borrower], gas: CREATE_SPLIT_GAS });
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

  /**
   * Gas = the relay's estimate plus 25%, but at least `floor`. The relay's estimate leaves out the
   * cost of auto-associating a recipient with USDC on its first HTS transfer (several hundred
   * thousand gas), so calls that pay a not-yet-associated account get a high floor. A blanket huge
   * limit everywhere would waste HBAR: Hedera charges for most of the gas limit.
   */
  private async write(address: Address, functionName: string, args: unknown[], floor: bigint) {
    let gas = floor;
    try {
      const est = await this.evm.public.estimateContractGas({ address, abi: splitAbi, functionName, args, account: this.evm.account } as never);
      const padded = (est * 125n) / 100n;
      if (padded > gas) gas = padded;
    } catch {
      /* use the floor */
    }
    const tx = await this.evm.wallet.writeContract({ address, abi: splitAbi, functionName, args, gas } as never);
    const receipt = await this.evm.public.waitForTransactionReceipt({ hash: tx });
    if (receipt.status !== "success") throw new Error(`${functionName} reverted: ${tx}`);
    return receipt;
  }

  /** True when `account` (0.0.x or EVM alias) does not hold USDC yet, so a transfer must auto-associate it. */
  private async needsAssociation(account: string): Promise<boolean> {
    try {
      const res = await fetch(`${config().MIRROR_NODE_URL}/api/v1/accounts/${account}/tokens?token.id=${config().USDC_TOKEN_ID}`);
      if (!res.ok) return true;
      const body = (await res.json()) as { tokens?: unknown[] };
      return !body.tokens?.length;
    } catch {
      return true;
    }
  }

  private async payoutFloor(borrower: Address): Promise<bigint> {
    return (await this.needsAssociation(borrower)) ? ASSOCIATING_TRANSFER_GAS : PAYOUT_GAS;
  }

  async openLoan(split: Address, t: SignedTerms, sig: Hex) {
    const borrower = (await this.read(split)).borrower;
    const receipt = await this.write(split, "openLoan", [t.loanId, t.principal, t.debt, t.shareBps, t.stepShareBps, t.defaultShareBps, t.dueAt, t.deadline, sig], await this.payoutFloor(borrower));
    return receipt.transactionHash;
  }

  /** Guardian: switch the open loan to the step-up share the borrower signed for (or back). */
  async setStepped(split: Address, stepped: boolean) {
    const receipt = await this.write(split, stepped ? "stepUp" : "stepDown", [], 60_000n);
    return receipt.transactionHash;
  }

  async drawDebt(split: Address, amount: bigint, ref: Hex, deadline: bigint, sig: Hex) {
    const receipt = await this.write(split, "drawDebt", [amount, ref, deadline, sig], 150_000n);
    return receipt.transactionHash;
  }

  /** Calls distribute() and returns what moved, parsed from the event. */
  async distribute(split: Address) {
    const borrower = (await this.read(split)).borrower;
    const receipt = await this.write(split, "distribute", [], await this.payoutFloor(borrower));
    const [ev] = parseEventLogs({ abi: splitAbi, logs: receipt.logs, eventName: "Distributed" });
    const repaid = parseEventLogs({ abi: splitAbi, logs: receipt.logs, eventName: "LoanRepaid" }).length > 0;
    return { tx: receipt.transactionHash, event: ev?.args, repaid };
  }
}
