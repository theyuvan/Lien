import { TopicCreateTransaction, TopicId, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { config } from "../config.js";
import { hederaClient, lienKey } from "./client.js";
import { log } from "../log.js";

/**
 * Two public HCS topics are Lien's books:
 *  - ledger:    every loan, repayment, revenue and cost (the Most Profitable ledger)
 *  - decisions: every credit decision with its inputs and reasons (the DeFi audit trail)
 * Money amounts are micro-USDC strings so they stay exact. `usd` is a display convenience.
 */

export type LedgerEntry =
  | { kind: "borrower.registered"; borrower: string; evm: string; hederaAccount: string; split: string; splitEvm: string; at: number }
  | { kind: "loan.open"; loanId: string; borrower: string; split: string; principal: string; debt: string; shareBps: number; defaultShareBps?: number; stepShareBps?: number; dueAt: number; tx: string }
  | { kind: "loan.draw"; loanId: string; amount: string; fee: string; seller: string; ref: string; tx: string }
  | { kind: "repayment"; loanId: string; amount: string; principalPart: string; interestPart: string; debtLeft: string; tx: string }
  | { kind: "loan.closed"; loanId: string; totalRepaid: string; releaseTx?: string }
  | { kind: "loan.default"; loanId: string; debtLeft: string }
  | { kind: "revenue"; source: "interest" | "lien-pay-fee" | "report" | "setup-fee" | "pool-fee" | "junior-yield"; amount: string; ref: string; payer?: string }
  | { kind: "pool.borrow"; loanId: string; amount: string; tx: string }
  | { kind: "pool.repay"; loanId: string; principal: string; interest: string; fee: string; toJunior: string; toSenior: string; tx: string }
  | { kind: "pool.writeoff"; loanId: string; principal: string; tx: string }
  | { kind: "pool"; total: string; junior: string; senior: string; lent: string; utilisationBps: number; queue: number; sharePrice: string }
  | { kind: "cost"; source: "x402-data" | "inference" | "hedera-fees" | "hedera-gas" | "sepolia-gas" | "lien-pay-seller"; amount: string; usd: number; ref: string; note?: string }
  | { kind: "guardian"; loanId: string; action: "step-up" | "step-down"; shareBps: number; recentDaily: string; baselineDaily: string; tx: string }
  | { kind: "repay-rule"; loanId: string; name: string; rule: string; tx: string }
  | { kind: "treasury"; usdc: string; hbar: string; utilisation: number; paused: boolean }
  | { kind: "fleet.spawn" | "fleet.regrow" | "fleet.update" | "fleet.prune"; name: string; borrower: string; tier?: string; reason?: string; tx: string };

export type DecisionEntry = {
  kind: "decision";
  applicationId: string;
  applicant: string;
  verdict: "approve" | "decline" | "pending-owner";
  terms?: { limit: string; rateBps: number; shareBps: number; termDays: number };
  inputs: Record<string, unknown>;
  /** keccak256 of the full evidence the rules read, and of the policy that judged it (replayable) */
  inputsHash?: string;
  policyHash?: string;
  reasons: string[];
  memo?: string;
};

export class Hcs {
  async createTopic(memo: string): Promise<string> {
    const client = hederaClient();
    const tx = await new TopicCreateTransaction()
      .setTopicMemo(memo)
      .setSubmitKey(lienKey().publicKey) // only Lien can write its own books
      .execute(client);
    const receipt = await tx.getReceipt(client);
    return receipt.topicId!.toString();
  }

  async submit(topicId: string, payload: object): Promise<{ seq: string; txId: string }> {
    if (!topicId) {
      log.warn("HCS topic not configured; skipping", payload);
      return { seq: "0", txId: "" };
    }
    const client = hederaClient();
    const message = JSON.stringify({ v: 1, ts: Math.floor(Date.now() / 1000), agent: config().LIEN_ENS_NAME, ...payload });
    const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(message).execute(client);
    const receipt = await tx.getReceipt(client);
    return { seq: receipt.topicSequenceNumber?.toString() ?? "0", txId: tx.transactionId.toString() };
  }

  ledger(entry: LedgerEntry) {
    return this.submit(config().HCS_LEDGER_TOPIC, entry);
  }

  decision(entry: DecisionEntry) {
    return this.submit(config().HCS_DECISIONS_TOPIC, entry);
  }
}

export const hcs = new Hcs();
