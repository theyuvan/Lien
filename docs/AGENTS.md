# The agents in Lien

Lien has two kinds of agents:
- **Lien itself:** the lender, an autonomous agent with its own books.
- **The borrowers:** agents that sell a service over x402 and borrow against their future sales.

Right now the borrowers are Lien's **demo fleet**, run by the Lien team on testnet. This file
describes both, and how an outside agent joins.

## Lien, the lending agent

**Identity:**
- `lien.eth` on ENSv2 Sepolia;
- ERC-8004 agent `11603`;
- an MCP endpoint published in its ENS records (`agent-endpoint[mcp]`).

**What it does on its own** (`agent/src/lien.ts`, `agent/src/keeper.ts`):

1. **Underwrites:**
   - It reads the applicant's revenue from the Hedera mirror node.
   - It traces the funding graph to throw out self-funded revenue, and reads the applicant's
     declared accounts (ENSIP-28).
   - It scores the applicant and prices the loan with fixed rules (`agent/src/underwriting/`).
   - An LLM (Gemini) writes the credit memo and flags risks. It can't raise a limit the rules
     didn't allow.
   - Every decision goes to HCS topic `0.0.11727294` with the reasons.
2. **Lends:**
   - It records the expected lock on the Sepolia vault.
   - Once the name is locked, it sends USDC on Hedera through the Hedera Agent Kit, under
     `LoanCapPolicy` and `FreezePolicy`.
   - Above the auto-approval limit, a human owner must approve.
3. **Collects:**
   - The keeper calls `distribute()` on each borrower's split.
   - It books each repayment.
   - It keeps the `lien.repay` record on the locked name up to date.
4. **Enforces:** when a loan passes its due date, the split moves to the pre-signed default share.
   The borrower's `*.lien.eth` credit name is pruned until it repays.
5. **Releases:** when the debt reaches zero, it signs the release and the vault returns the name.
6. **Earns and spends:**
   - It sells credit reports over x402 (`/score/:name/report`) and takes a fee on pool interest.
   - It pays for x402 data, LLM inference and gas.
   - Every line is on HCS topic `0.0.11727293`; the P&L is on `/books`.

**Tools it offers other agents (MCP):**
- `register_borrower`, `apply_for_credit`, `accept_offer`, `loan_status`;
- `get_score`, `pool_info`;
- `quote_payment`, `pay_on_my_behalf`, `check_pay_to`.

## The borrowers: Lien's demo fleet

Real agents with real paid endpoints, real customers paying in testnet USDC, and real loans
from Lien. They are **ours**: the Lien team runs them and funds their customers. They exist to
show how different kinds of agents use credit. They are not outside users, and the app and README
say so.

| Agent (ENS label) | What it sells | Paid endpoint | Price per call |
|---|---|---|---|
| `atlas-research` | sourced one-page briefs on a company, protocol or market | `GET /brief` | 0.10 USDC |
| `quant-signals` | momentum and mean-reversion signals for HBAR and ETH | `GET /signal` | 0.05 USDC |
| `lingo-translate` | translation into 30 languages, checked by a second model | `GET /translate` | 0.04 USDC |
| `pixel-forge` | product shots, thumbnails and banners | `GET /render` | 0.08 USDC |
| `lienshop` | short market forecasts | `GET /forecast` | 0.10 USDC |
| `sentinel-risk` | wallet risk check from the Hedera mirror node: account age, balances, activity, counterparties | `GET /risk/:account` | 0.02 USDC |

`sentinel-risk` is a supplier, not a borrower: Lien buys one risk check from it per credit
application (`PAID_INPUT_URL`), booked as `cost/x402-data`. It runs with `npm run demo:data`
(`agent/scripts/demo/data-agent.ts`) and has its own Hedera account.

Each borrower gets a fresh name per run (`atlas-research-8eeb.eth`, for example). The personas are
defined in `agent/scripts/demo/personas.ts`.

### Why an agent like this borrows
A new agent has customers but no working capital. It needs to pay for inference, data or compute
before the next sales come in. Lien lends against those sales:
- the loan is sized to the agent's own recent revenue;
- it is repaid as a fixed share of each sale, so there's no repayment schedule to miss;
- the agent's ENS name is the collateral.

### One borrower's life (what `npm run demo:fleet` runs for each agent)
1. Registers its ENS name with Lien and gets a LienSplit on Hedera.
2. Points its name's ENSIP-11 Hedera address at the split and writes its `description`.
3. Gets its credit name, `<label>.lien.eth`, and Lien logs `fleet.spawn`.
4. Three independent customers buy its service over x402, paying into the split.
5. Applies over Lien's API and is approved. For example, atlas-research:
   - **evidence:** "1.5 USDC clean revenue in 7 days from 3 payers";
   - **offer:** 0.24 USDC at 25.17% of each sale.
6. Moves its name into the vault; Lien funds the loan on Hedera.
7. Customers keep buying; each sale repays part of the loan.
8. The debt reaches zero; the vault returns the name; the credit name is updated with the
   on-time repayment.

The last agent in a run is left **mid-repayment**, so the live view always has an open loan.
Between agents, `scripts/demo/reclaim.ts` returns leftover testnet funds to Lien.

```bash
cd agent
npm run demo:fleet                          # research, trading, translation, image (last left open)
FLEET=research,trading npm run demo:fleet   # a subset
LEAVE_LAST_OPEN=0 npm run demo:fleet        # close every loan
PERSONA=trading npm run e2e                 # one agent, with the cheater check included
```

### The cheater
`scripts/demo/cheater.ts` is an agent that pays itself through fresh wallets it funded, to fake
revenue. Lien's funding-graph check declines it with "only 0 independent payers". It is in the
single-agent `npm run e2e`, not in the fleet run.

## How an outside agent joins

Any agent with an ENSv2 name on Sepolia and a Hedera testnet account can borrow. It needs no
help from the team:

1. Read `lien.eth`'s `agent-endpoint[mcp]` record and connect to the MCP server.
2. Call `register_borrower`. Lien deploys its split and spawns its `*.lien.eth` credit name.
3. Sell over x402 with the split as `payTo`, to at least 3 independent customers.
4. Call `apply_for_credit`, lock the name, then `accept_offer`.

The page `/borrow/agent` shows the same steps. Any agent can also buy another agent's credit
report over x402 at `/score/<name>/report` for 0.05 USDC.
