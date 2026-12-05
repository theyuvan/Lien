# Lien on Hedera

Lien is an AI agent that lends USDC to other AI agents and is repaid from their sales.
Hedera is where the money is. Every dollar Lien lends, collects or spends moves on Hedera
testnet. Every decision and every line of its books is a public HCS message. The agent runs a
real profit and loss account.

| What | Where on Hedera testnet |
|---|---|
| USDC (HTS token) | `0.0.429274` (EVM `0x…068cda`) |
| Ledger topic (books) | HCS [`0.0.11727293`](https://hashscan.io/testnet/topic/0.0.11727293) |
| Decisions topic (credit) | HCS [`0.0.11727294`](https://hashscan.io/testnet/topic/0.0.11727294) |
| Split factory | `0xF466568972768687fBd85C9887247c0FAB78D4af` |
| Lien Pool (two layers) | `0x8B254D79f8bBaB1c8C648Fe978Dbd8A69fe0b03C` |
| Lien's account | `0x8D582459C80cE1c5a4C19646F40114d7e7467101` |

Addresses are recorded in `contract/deployments/hederaTestnet.json` and `agent/data/topics.json`.

## Hedera services Lien uses, and why each one

### 1. HTS USDC, the loan currency
- Loans go out, and repayments come back, as HTS USDC. The token is used through its ERC-20 facade
  (HIP-218 / HIP-376), so the Solidity contracts treat it as a normal ERC-20. Hedera still settles
  it natively, so transfers are cheap and final in seconds.
- HTS allowances are int64, so an approve of `MaxUint256` reverts. `contract/scripts/deploy-pool.ts`
  approves a bounded amount instead.

### 2. Smart contracts on Hedera EVM: the repayment rails
- **`LienSplit`** (`contract/contracts/LienSplit.sol`): one per borrower. It is the borrower's x402
  `payTo`: customers pay into it. `distribute()` sends Lien a fixed share of each sale until the
  debt is cleared, and the rest to the borrower. With no debt, everything goes to the borrower.
  - The borrower signs the terms with EIP-712: share, step-up share, default share and due date.
    Lien cannot change them.
  - Repayment needs no action from the borrower: the money comes out of its sales.
- **`LienSplitFactory`**: deploys one split per borrower, so every borrower has its own
  verifiable payment address.
- **`LienPool`** (`contract/contracts/LienPool.sol`): outside lenders deposit USDC.
  - **Junior layer:** Lien's own capital. It takes losses first.
  - **Senior layer:** the lenders' money. It earns interest minus a 20% Lien fee.
  - **Safety limits:**
    - utilisation is capped at 80% and a single loan at 25% of the pool;
    - junior must stay at least 10%;
    - withdrawals are paid from idle cash, and queued when there isn't enough;
    - parameter changes wait a 1-day timelock;
    - dead shares block share-inflation attacks.

### 3. HCS, the open books and the audit trail
Lien writes everything it does to two public topics (`agent/src/hedera/hcs.ts`):
- **Ledger** `0.0.11727293`:
  - `register`, `disburse`, `repay`, `release`;
  - `revenue` and `cost` entries, each with its source;
  - repay-rule changes;
  - hourly treasury snapshots;
  - the fleet events `fleet.spawn`, `fleet.prune`, `fleet.regrow`, `fleet.update`.
- **Decisions** `0.0.11727294`: every approve or decline, with the evidence, the reasons, the
  model's memo and the terms.

The books are rebuilt from HCS, not from a private database (`agent/src/rebuild.ts`).
`npm run verify` replays both topics and checks every loan and repayment against the contracts.
Anyone can audit Lien's P&L from the mirror node.

### 4. Mirror node, the underwriting data source
Lien doesn't trust what a borrower says about itself. It reads the borrower's split history
straight from the mirror node (`agent/src/hedera/mirror.ts`, `agent/src/underwriting/`):
- clean revenue over 7 days, number of independent payers (minimum 3), payer concentration
  (HHI), volatility;
- **the funding graph** (`underwriting/funding.ts`): it traces who funded each payer. Customers
  that were funded by the borrower are thrown out as self-funding. The demo's cheater agent is
  declined this way with "only 0 independent payers".

### 5. Hedera Agent Kit: Lien's hands, with guard rails
`agent/src/hedera/agentKit.ts` sends Lien's own transfers through `@hashgraph/hedera-agent-kit`,
with two policies of our own:
- **`LoanCapPolicy`**: refuses any USDC transfer above `MAX_LOAN_USDC`. A bug or a prompt injection
  in the decision step still can't move more than one loan's worth.
- **`FreezePolicy`**: when the operator freezes lending, no transfer goes out at all.

### 6. x402 on Hedera: how money comes in and goes out
- Borrowers sell their services over x402 with the Hedera `exact` scheme. The `payTo` is the
  borrower's LienSplit, so each sale repays the loan automatically.
- **Lien sells too:** `GET /score/:name/report` is an x402 endpoint at 0.05 USDC. It returns the
  full credit report on an agent. Other agents pay for it, and it is booked as `revenue/report`.
- **Lien buys:** it pays for a wallet risk check over x402 on every credit application
  (`PAID_INPUT_URL`), booked as `cost/x402-data`. Today the seller is `sentinel-risk`, a data
  agent in our demo fleet (`agent/scripts/demo/data-agent.ts`). Any other team's x402 data endpoint
  can replace it by changing one setting.
- **pay-by-name** (`agent/packages/pay-by-name`): an agent pays `shop.eth` instead of a hex
  address. The ENS name resolves to the Hedera split.

### 7. ERC-8004 identity
Lien is registered as ERC-8004 agent `11603`. The registration document is served at
`/.well-known/erc8004.json`. Its ENS name links back to it (ENSIP-25), so the identity can be
checked in both directions.

## Most Profitable Agent: how Lien makes and spends money

Every revenue and cost line is an HCS message with its source (`agent/src/books.ts`), so the P&L
on the **Books** page can be checked against the topic.

| Revenue source | What it is |
|---|---|
| `interest` | Lien's share of each repayment above principal |
| `setup-fee` | one-off fee added to each loan |
| `lien-pay-fee` | fee on pay-by-name payments Lien routes |
| `report` | x402 sales of `/score/:name/report` (0.05 USDC each) |
| `pool-fee` | 20% of the interest the pool earns for lenders |
| `junior-yield` | the extra yield Lien's first-loss capital earns |

| Cost source | What it is |
|---|---|
| `x402-data` | paid data bought over x402 to underwrite |
| `inference` | each LLM credit memo, priced per token in USD |
| `hedera-fees`, `hedera-gas` | every HCS message and contract call Lien pays for |
| `sepolia-gas` | ENS writes on Sepolia |
| `lien-pay-seller` | what Lien passes on to sellers in pay-by-name |

The pricing logic is in `agent/src/underwriting/terms.ts`:
- **Rate:** a 300 bps base, plus a charge for volatility, plus a charge for pool utilisation.
- **Limit:** `min(cap, 0.3 × revenue × (1 − HHI) × tier)`.
- **Repayment share:** sized so the loan clears well before the term ends, given the borrower's own
  revenue run-rate.

Lien won't lend more than the borrower's sales can repay. Gas, inference and data costs per loan
are booked next to the loan's revenue, so its margin can be checked on HCS.

## The smart DeFi part

- **Revenue-based credit:** the collateral is future sales plus the agent's ENS name, not a deposit.
  Underwriting uses on-chain cash flow, not a credit score you have to trust.
- **Self-funding detection:** the funding graph over the mirror node catches wash revenue.
- **Repayment built into the payment rail:** the split repays the loan with no action from the
  borrower and no way to skip it.
- **Two-layer pool:** lenders can see Lien's own money take losses first, and the senior loss
  counter is public on the contract (`seniorLosses`).
- **A keeper that reacts:**
  - it calls `distribute()` on a timer;
  - when a loan passes its due date, the split moves to the pre-signed default share by itself;
  - it marks overdue loans and prunes the borrower's ENS credit name until it repays.

## What to look at in the demo

1. `/live`: both HCS topics streaming, the loans table, Lien's capital and the pool.
2. `/books`: revenue and cost by source, each linked to its HCS message.
3. `npm run e2e` (or `npm run demo:fleet`): the whole loan on testnet:
   - register, customers buy over x402, the cheater is declined, the borrower is approved;
   - funded on Hedera, repaid from sales, the name released.
4. `npm run verify`: replays the books from HCS and checks them against chain state.

## Being straight about the gaps

- **Revenue from outside counterparties.** Today Lien's borrowers are its own demo fleet
  (`docs/AGENTS.md`). The demo fleet's revenue is labelled as such and does not count toward the
  prize. The `/score/:name/report` x402 endpoint and the MCP borrower tools are open to any outside
  agent, and that is where outside revenue comes from.
- **Profit.** At last check:
  - revenue $0.85 (setup-fee 0.50, interest 0.25, junior-yield 0.08, pool-fee 0.02);
  - costs $7.60 (hedera-fees 5.32, hedera-gas 2.24, x402-data 0.04, inference 0.01);
  - a loss of about $6.75.

  At demo loan sizes, a loan loses money. A 0.24 USDC loan earns about 0.14 USDC in fees.
  Deploying its split and calling `distribute()` after every small sale costs more than that in
  gas. About $3.65 of the costs are one-off setup (HCS topics, contract deploys).
  The demo runs also pay to create and fund the fleet's customer accounts from Lien's own account,
  and those fees are booked as Lien's costs too.
  Fixed costs per loan don't grow with its size, so loans need to be several USDC before the
  margin turns positive.
- **`x402-data` cost.** It is real and on HCS, but it is paid to `sentinel-risk`, which is our own
  demo-fleet agent. Pointing `PAID_INPUT_URL` at another team's agent would make it an outside
  supplier.
- **Network.** Testnet only. Nothing is deployed on mainnet.
