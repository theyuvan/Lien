import { AbstractPolicy, HederaAgentAPI, AgentMode, type PostParamsNormalizationParams } from "@hashgraph/hedera-agent-kit";
import { coreAccountPlugin, coreTokenPlugin, coreConsensusPlugin, APPROVE_TOKEN_ALLOWANCE_TOOL, TRANSFER_FUNGIBLE_TOKEN_TOOL } from "@hashgraph/hedera-agent-kit/plugins";
import { HcsAuditTrailHook } from "@hashgraph/hedera-agent-kit/hooks";
import { config } from "../config.js";
import { hederaClient } from "./client.js";
import { usdc } from "../util/units.js";

/**
 * Every outgoing USDC move Lien makes (loan allowance to a split, direct transfers) goes through
 * Hedera Agent Kit tools, so the caps live in policies the kit enforces before a transaction is
 * built, not only in a prompt. The kit's HCS audit hook also logs each call to the decisions topic.
 */

function toBig(x: unknown): bigint {
  if (x == null) return 0n;
  if (typeof x === "bigint") return x;
  if (typeof x === "number") return BigInt(Math.trunc(x));
  if (typeof x === "string") return BigInt(x);
  const o = x as { toString(): string };
  return BigInt(o.toString());
}

/** Blocks any single USDC transfer or allowance above the per-loan cap. */
export class LoanCapPolicy extends AbstractPolicy {
  name = "Lien loan cap";
  description: string;
  relevantTools = [APPROVE_TOKEN_ALLOWANCE_TOOL, TRANSFER_FUNGIBLE_TOKEN_TOOL];
  constructor(private readonly capMicro: bigint, private readonly tokenId: string) {
    super();
    this.description = `Refuses USDC (${tokenId}) moves above ${capMicro} micro-USDC in one call`;
  }
  protected shouldBlockPostParamsNormalization(p: PostParamsNormalizationParams, method: string): boolean {
    const n = p.normalisedParams as Record<string, unknown>;
    let total = 0n;
    if (method === TRANSFER_FUNGIBLE_TOKEN_TOOL) {
      for (const t of (n.tokenTransfers as { tokenId: unknown; amount: unknown }[]) ?? []) {
        const amt = toBig(t.amount);
        if (String(t.tokenId) === this.tokenId && amt > 0n) total += amt;
      }
    } else if (method === APPROVE_TOKEN_ALLOWANCE_TOOL) {
      for (const a of (n.tokenApprovals as { tokenId: unknown; amount: unknown }[]) ?? []) {
        if (String(a.tokenId) === this.tokenId) total += toBig(a.amount);
      }
    }
    return total > this.capMicro;
  }
}

/** Blocks all outflows while the owner has frozen lending or the treasury is under its floor. */
export class FreezePolicy extends AbstractPolicy {
  name = "Lien freeze";
  description = "Refuses outflows while lending is frozen";
  relevantTools = [APPROVE_TOKEN_ALLOWANCE_TOOL, TRANSFER_FUNGIBLE_TOKEN_TOOL];
  constructor(private readonly isFrozen: () => boolean) {
    super();
  }
  protected shouldBlockPreToolExecution(): boolean {
    return this.isFrozen();
  }
}

export class LienKit {
  private api: HederaAgentAPI;

  constructor(isFrozen: () => boolean) {
    const c = config();
    const client = hederaClient();
    const hooks = [
      new LoanCapPolicy(usdc(c.MAX_LOAN_USDC), c.USDC_TOKEN_ID),
      new FreezePolicy(isFrozen),
      ...(c.HCS_DECISIONS_TOPIC ? [new HcsAuditTrailHook([APPROVE_TOKEN_ALLOWANCE_TOOL, TRANSFER_FUNGIBLE_TOKEN_TOOL], c.HCS_DECISIONS_TOPIC)] : []),
    ];
    const context = { accountId: c.LIEN_ACCOUNT_ID, mode: AgentMode.AUTONOMOUS, hooks };
    // approve_token_allowance_tool lives in the account plugin; transfers in the token plugin.
    const all = [...coreAccountPlugin.tools(context), ...coreTokenPlugin.tools(context), ...coreConsensusPlugin.tools(context)];
    const tools = all.filter((t, i) => all.findIndex((u) => u.method === t.method) === i);
    this.api = new HederaAgentAPI(client, context, tools);
    const methods = new Set(this.api.listTools().map((t) => t.method));
    for (const needed of [APPROVE_TOKEN_ALLOWANCE_TOOL, TRANSFER_FUNGIBLE_TOKEN_TOOL]) {
      if (!methods.has(needed)) throw new Error(`Hedera Agent Kit tool ${needed} is not registered`);
    }
  }

  private async run(method: string, args: unknown) {
    const out = await this.api.run(method, args);
    const parsed = JSON.parse(out) as { raw?: { status?: string; transactionId?: string }; humanMessage?: string; error?: string };
    if (parsed.error || (parsed.raw?.status && parsed.raw.status !== "SUCCESS")) {
      throw new Error(`${method} failed: ${parsed.error ?? parsed.humanMessage ?? out}`);
    }
    return parsed;
  }

  /** Lets a split pull exactly `amount` USDC from Lien when the loan opens. */
  async approveLoanAllowance(splitContractId: string, amountMicro: bigint, memo: string) {
    const c = config();
    return this.run(APPROVE_TOKEN_ALLOWANCE_TOOL, {
      spenderAccountId: splitContractId,
      tokenApprovals: [{ tokenId: c.USDC_TOKEN_ID, amount: Number(amountMicro) / 1e6 }],
      transactionMemo: memo.slice(0, 100),
    });
  }

  async transferUsdc(to: string, amountMicro: bigint, memo: string) {
    const c = config();
    return this.run(TRANSFER_FUNGIBLE_TOKEN_TOOL, {
      tokenId: c.USDC_TOKEN_ID,
      transfers: [{ accountId: to, amount: Number(amountMicro) / 1e6 }],
      transactionMemo: memo.slice(0, 100),
    });
  }
}
