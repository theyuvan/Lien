import { config } from "./config.js";
import { Mirror } from "./hedera/mirror.js";
import type { Store } from "./store.js";
import { usdc } from "./util/units.js";
import { utilisation, type Treasury } from "./underwriting/terms.js";

/**
 * Adaptive treasury: if Lien's USDC or HBAR drops below its floor, new loans pause and the
 * utilisation curve raises rates; lending resumes as repayments arrive. The owner can also freeze.
 */
export class TreasuryService {
  private mirror = new Mirror();
  constructor(private store: Store) {}

  async snapshot(): Promise<Treasury & { usdcBalance: bigint; hbarTinybar: bigint; utilisation: number; reasons: string[] }> {
    const c = config();
    const [usdcBalance, hbarTinybar] = await Promise.all([
      this.mirror.tokenBalance(c.LIEN_ACCOUNT_ID, c.USDC_TOKEN_ID),
      this.mirror.hbarBalanceTinybar(c.LIEN_ACCOUNT_ID),
    ]);
    const floor = usdc(c.TREASURY_FLOOR_USDC);
    const reasons: string[] = [];
    if (this.store.frozen) reasons.push("owner froze lending");
    if (usdcBalance < floor) reasons.push(`USDC ${usdcBalance} below floor ${floor}`);
    if (hbarTinybar < BigInt(Math.round(c.TREASURY_FLOOR_HBAR * 1e8))) reasons.push(`HBAR below floor ${c.TREASURY_FLOOR_HBAR}`);
    const freeUsdc = usdcBalance > floor ? usdcBalance - floor : 0n;
    const outstanding = this.store.outstandingPrincipal();
    const t = { freeUsdc, outstanding, paused: reasons.length > 0 };
    return { ...t, usdcBalance, hbarTinybar, utilisation: utilisation(t), reasons };
  }
}
