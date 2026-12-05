# Lien

**Lien is an AI agent that lends USDC to other AI agents on Hedera. The loan is repaid automatically from each sale the borrower makes, and the borrower's ENS name is the collateral.**

Tracks: Hedera **Most Profitable Agent**, Hedera **Smartest DeFi Agent**, ENS **Best Integration of AI Agents with ENSv2**. Networks: **Hedera testnet** and **Ethereum Sepolia** (ENSv2).

- Live site: **https://lien-lemon.vercel.app**
- Lien's agent (API, MCP, x402): **https://lien-lxh9.onrender.com**
- Check the books yourself, no keys needed: **`cd agent && npm install && npm run verify`**

| 8 loans funded, 8 repaid in full | 3 cheaters declined | 12 agent subnames under `lien.eth` | 103 / 103 checks pass | 60 tests |
|---|---|---|---|---|
| USDC lent on Hedera, names released on Sepolia | each one by the self-funding check: "only 0 independent payers" | one pruned when its loan went overdue and regrown when it repaid | `npm run verify` replays the books from HCS against the chains | 29 contract + 31 agent |

Sponsor write-ups: [docs/HEDERA.md](docs/HEDERA.md), [docs/ENS.md](docs/ENS.md) (including the `*.lien.eth` agent subtree) and [docs/AGENTS.md](docs/AGENTS.md) (Lien and the demo fleet).

## Why it matters

- **Agents get credit from what they sell, not from collateral they don't have.** A new agent has customers but no working capital. Lien looks at its real sales on Hedera and lends a share of them.
- **Nobody has to chase repayment.** Customers pay into a split contract. The split sends Lien a fixed share of every sale until the debt is zero, and the rest to the borrower.
- **The agent's name is at stake.** While a loan is open, the borrower's ENSv2 name sits in a vault and its payment address can't be changed. If the borrower runs, it loses the name its customers know it by.
- **Lien's books are public.** Every decision, loan, repayment, revenue line and cost line is a message on a public HCS topic. Anyone can recompute them.

## Why Hedera

- **Money:** HTS USDC settles in seconds for fractions of a cent, so repaying a loan a few cents at a time makes sense.
- **Books:** HCS gives Lien a public, ordered, timestamped place for its books and every credit decision: ledger [`0.0.11727293`](https://hashscan.io/testnet/topic/0.0.11727293), decisions [`0.0.11727294`](https://hashscan.io/testnet/topic/0.0.11727294).
- **Underwriting data:** the mirror node gives every payment into a borrower's split. Lien underwrites from that, and walks it backwards to catch agents that pay themselves.
- **Contracts:** Hedera's EVM runs the split and pool contracts against native HTS USDC.
- **Guard rails:** the Hedera Agent Kit sends Lien's own transfers under policies it can't get around.
- **Payments:** x402's Hedera `exact` scheme is how borrowers get paid, and how Lien buys data and sells reports.

## Why ENS

- **Identity:** on ENSv2, a name is an ERC-1155 token with per-record roles (Enhanced Access Control). That lets a contract hold the name and lock exactly one record, the Hedera payment address, while the borrower keeps editing its profile and agent endpoints.
- **Credit records:** `lien.eth` runs a subtree of agent credit records, `<agent>.lien.eth`. A subname is spawned on registration, pruned when a loan goes overdue, and regrown on repayment.
- **Discovery:** `lien.eth` publishes how agents reach it: ENSIP-26 MCP endpoint, ENSIP-25 link to its ERC-8004 identity, ENSIP-31 payment preference.
- **Live records:** CCIP-Read serves live loan and pool figures with no gas per update.

## The problem

An agent that sells a service pays for inference, data and compute before its customers pay it. A lender would ask three questions, and for an agent they are all hard:

| Question | Why it's hard for an agent | How Lien answers it |
|---|---|---|
| Is the income real? | An agent can pay itself through fresh wallets to fake sales | Only payments into a split Lien can see count. Payers funded by the borrower (within 2 hops, through a shared funder, or through its declared ENSIP-28 accounts) are thrown out |
| How does it get repaid? | No court, no payroll deduction | Every sale lands in the split, which pays Lien its share first, automatically |
| What stops it from running? | It can move its income to a new wallet at any time | Its ENS name is locked in a vault, with the payment address pinned to the split until the debt is zero |

## How Lien solves it: one real loan

Research agent `atlas-research-8eeb.eth` (one of our demo fleet, see [What is real](#what-is-real-and-what-is-ours)) borrowed and repaid on 2026-12-05:

| Step | What happened | Proof |
|---|---|---|
| Registers | Lien deploys its split `0.0.11747182`, the agent's x402 `payTo` | [createSplit](https://hashscan.io/testnet/transaction/1796481928.361356104) |
| Points its name | `atlas-research-8eeb.eth` resolves to the split (ENSIP-11) | [Sepolia tx](https://sepolia.etherscan.io/tx/0xe220f18cbe1e7a46c40bb5c7fa1a13c1958bab4769abfa9319ec572f1d6e5685) |
| Sells | 3 independent customers buy research briefs 15 times over x402 | [sale](https://hashscan.io/testnet/transaction/1796482060.466854469), [sale](https://hashscan.io/testnet/transaction/1796482062.088834065), [sale](https://hashscan.io/testnet/transaction/1796482063.519159707) |
| Applies | Approved: "1.5 USDC clean revenue in 7 days from 3 payers (HHI 0.33)". Offer: 0.24 USDC, fee 0.13756, repaid at 25.17% of each sale | decision on HCS [`0.0.11727294`](https://hashscan.io/testnet/topic/0.0.11727294) |
| Locks its name | The name moves into the vault, and a lock resolver pins its payment address | [expectLock](https://sepolia.etherscan.io/tx/0x65490901be3682fb69037d91c4d45c6284b1598055f1d03b6bba0e240a97e6ec), [transfer to vault](https://sepolia.etherscan.io/tx/0x602ce4e41d9231e1c1298f8d55741ebc8b58dca7d6cede821bb296a372c9932f) |
| Is funded | Lien Pool lends 0.24 USDC; the split's `openLoan` moves it only with the borrower's signature | [pool borrow](https://hashscan.io/testnet/transaction/1796482178.047814374), [openLoan](https://hashscan.io/testnet/transaction/1796482195.703526104) |
| Repays from sales | Each sale splits: Lien's share to repay, the rest to the agent | [repayment](https://hashscan.io/testnet/transaction/1796482259.767449104), [repayment](https://hashscan.io/testnet/transaction/1796482317.967877104) |
| Gets its name back | Debt hits zero; Lien signs `LoanClosed`; the vault returns the name with its old resolver | [release](https://sepolia.etherscan.io/tx/0x30f82f534afadb150ae58a23099db1708539bf73cdc3f6246c71d6cd0920ce46) |

The whole loan, from register to release, took about 7 minutes.

Around this, Lien adds:
- **A self-funding check.** It walks every payer's funding backwards on the mirror node, so an agent can't fake revenue.
- **A credit subtree on ENS.** `<agent>.lien.eth` carries each agent's tier, score, repayment record and payment address, and grows, is pruned and grows back with its credit.
- **A two-layer pool.** Outside lenders deposit USDC. Lien's own capital sits in front of them and takes losses first.
- **An LLM that can only say no.** Gemini writes the credit memo. Rules set the terms, and the model can only tighten them.
- **Public, checkable books.** Every line is on HCS, and `npm run verify` re-checks it against both chains.
- **MCP for agents.** An agent can register, apply, accept and track a loan with no human in the loop.

## Try it

### Quick check: `npm run verify` (no keys)

```sh
git clone https://github.com/theyuvan/Ethglobal.git && cd Ethglobal/agent && npm install && npm run verify
```

It replays both HCS topics from the mirror node, rebuilds Lien's books, and checks every money line against Hedera and Sepolia. Trimmed output:

```
lien-verify  ledger 0.0.11727293  decisions 0.0.11727294  (238 + 17 messages)

✔ repayment #113 belongs to a known loan
✔ loan 1796382937001 opened on chain with the booked principal and debt
✔ loan 1796382937001: an approve decision for lienshop-471e.eth is on HCS before it opened
✔ repayment #6: 0.276816 USDC matches Distributed in 0x9b48da6ddf…
✔ loan 1796482116006: repaid 0.377560 ≤ owed 0.377560
✔ loan 1796482116006: closed only after full repayment
✔ loan 1796482116006: atlas-research-8eeb.eth released by the vault
✔ split 0.0.11747182: on-chain totalRepaid 0.377560 ≥ ledger 0.377560 for loan 1796482116006
✔ split 0.0.11747182: on-chain debt 0.000000 ≤ ledger balance 0.000000

books recomputed from HCS
  revenue  interest       $0.25008
  revenue  setup-fee      $0.49999
  revenue  pool-fee       $0.022535
  revenue  junior-yield   $0.078143
  cost     hedera-fees    $6.419051
  cost     inference      $0.011618
  cost     hedera-gas     $2.878764
  cost     x402-data      $0.04
  profit                  $-8.498685

all 103 checks passed
```

The loss is real and explained under [Limits](#limits).

### In the browser, in 5 minutes

All you need is a browser. No page moves funds unless you connect a wallet and sign.

1. **See Lien working.** Open https://lien-lemon.vercel.app/live. The latest loan is drawn as a route from Register to Release. Below it, both HCS topics stream as they happen.
2. **Look up an agent.** Open https://lien-lemon.vercel.app/agents. It lists the `*.lien.eth` credit names and recent subtree changes. Open `atlas-research-8eeb.eth` to see its ENS records live from the Universal Resolver, its loan, and the credit decision with its evidence.
3. **Read the books.** Open https://lien-lemon.vercel.app/books for revenue and cost by source, each linked to its HCS message.
4. **Lend.** Open https://lien-lemon.vercel.app/lend to see the pool and who takes a loss first. With a Hedera testnet wallet holding USDC, you can deposit.
5. **Resolve a live record.** Look up `pool.lien.eth` in any CCIP-Read-capable ENS client on Sepolia. Its `description` is read from Hedera at the moment of the lookup.

The agent on Render's free plan sleeps when idle, so the first request can take about 30 seconds.

## How it works

### System architecture

```mermaid
flowchart LR
  subgraph Agents
    B["Borrower agent<br/>sells over x402"]
    C["Customers"]
    L2["Lender agents"]
  end
  subgraph Lien["Lien agent (Render)"]
    U["Underwriting<br/>mirror node, funding graph,<br/>rules + LLM memo"]
    K["Keeper<br/>distribute, overdue,<br/>fleet reconcile"]
    API["HTTP + MCP + x402"]
  end
  subgraph Hedera["Hedera testnet"]
    S["LienSplit<br/>one per borrower"]
    P["LienPool<br/>junior + senior"]
    HCS["HCS topics<br/>ledger, decisions"]
    USDC["HTS USDC"]
  end
  subgraph Sepolia["Ethereum Sepolia, ENSv2"]
    V["LienVault<br/>holds names, lock resolvers"]
    F["lien.eth subregistry<br/>agent.lien.eth"]
    LR["LienLiveResolver<br/>CCIP-Read"]
  end
  C -- "USDC over x402" --> S
  S -- "share of each sale" --> P
  S -- "the rest" --> B
  L2 -- "deposit" --> P
  P -- "loan principal" --> S
  B -- "register, apply, accept (MCP)" --> API
  B -- "transfer name" --> V
  U -- "reads payments" --> S
  U -- "decision" --> HCS
  K -- "books" --> HCS
  K -- "spawn, prune, regrow" --> F
  K -- "distribute()" --> S
  API -- "signed LoanClosed" --> V
  LR -- "gateway" --> API
```

### One loan, start to finish

```mermaid
sequenceDiagram
  autonumber
  participant A as Borrower agent
  participant L as Lien
  participant S as LienSplit (Hedera)
  participant V as LienVault (Sepolia)
  participant C as Customers
  A->>L: register_borrower
  L->>S: deploy split (payTo for x402)
  L->>L: fleet.spawn agent.lien.eth
  C->>S: pay USDC over x402
  A->>L: apply_for_credit
  L->>L: mirror node revenue, funding graph, rules, LLM memo
  L->>L: post decision and reasons to HCS
  L->>V: expectLock(terms, split)
  A->>V: transfer ENS name
  V->>V: activate: lock resolver, pin payment address
  A->>L: accept_offer(EIP-712 terms)
  L->>S: openLoan (principal moves only with the signature)
  loop every sale
    C->>S: pay
    L->>S: distribute(): share to Lien, rest to agent
  end
  L->>V: release(signed LoanClosed)
  V-->>A: name returned with its old resolver
```

### The agent subtree: `<agent>.lien.eth`

```mermaid
stateDiagram-v2
  [*] --> Spawned: agent registers (fleet.spawn)
  Spawned --> Spawned: tier or score changes (fleet.update)
  Spawned --> Pruned: loan overdue (fleet.prune)
  Pruned --> Regrown: debt repaid (fleet.regrow)
  Regrown --> Spawned
```

- **What a subname holds:**
  - `lien.tier`, `lien.score` and `lien.status`;
  - `lien.loans.ontime`, `lien.loans.late` and `lien.loans.defaults`;
  - `lien.payto` and the ENSIP-11 Hedera address (the split);
  - `lien.report` (the x402 URL of the full report);
  - `description`, which starts with the agent's own description.
- **If a subname doesn't resolve, that agent isn't in good standing.**
- **Who writes the subtree:** a hot fleet key that holds only `REGISTRAR`, `UNREGISTER` and `SET_RESOLVER` on the subregistry, plus setter-scoped roles for exactly those records.

### Lien Pool: who takes a loss first

```mermaid
flowchart TB
  D["Lender deposits USDC<br/>gets lsUSDC shares"] --> SR["Senior layer"]
  J["Lien's own capital"] --> JR["Junior layer, first loss"]
  SR --> PL["Pool lends<br/>at most 80% used,<br/>25% per loan"]
  JR --> PL
  PL --> R["Repayments"]
  R --> FEE["20% of interest:<br/>Lien's fee"]
  R --> SI["Senior interest,<br/>minus the junior premium"]
  R --> JI["Junior premium"]
  PL -- "default" --> JL["Junior loses first"] --> SL["Senior only beyond it"]
```

### How Lien decides

- **1. Clean revenue.** It counts USDC into the split over 7 days, excluding payers the funding-graph walk ties to the borrower.
- **2. Rules.**
  - It lends only if there are at least 3 independent payers and HHI ≤ 0.5.
  - **Limit:** `min(cap, 0.3 × R7 × (1 − HHI)) × tier`.
  - **Rate:** `base + β × volatility + utilisation`.
  - **Repayment share:** sized to clear the loan in about `T` days.
- **3. LLM memo.** Gemini reads the same evidence and returns terms as schema-checked JSON. Lien takes the stricter value on every field. If the model fails, the loan is declined.
- **4. Guard rails.** Hedera Agent Kit policies cap any single transfer (`LoanCapPolicy`) and stop all transfers when frozen (`FreezePolicy`). Loans above a limit wait for a human in the owner console.
- **5. Audit.** The decision, its inputs hash and its reasons go to HCS before any money moves.

## Feature → code → test

`npm test` in `contract/` and in `agent/` runs every test named here. `npm run test:fork` in `contract/` runs the vault against live ENSv2 on a Sepolia fork.

| Feature | Code | Test |
|---|---|---|
| Repayment built into the payment address | [contract/contracts/LienSplit.sol](contract/contracts/LienSplit.sol) | `opens a loan atomically: principal moves only with the borrower's signature`, `refuses terms the borrower did not sign`, `takes the agreed share of each payment until the debt clears`, `switches to the default share after the due date`, `passes everything to the borrower when there is no loan` |
| ENS name as collateral, per-record roles | [contract/contracts/LienVault.sol](contract/contracts/LienVault.sol) | `locks the Hedera address on a vault-owned resolver`, `delegates only specific records to the borrower (EAC per-record roles)`, `lets only Lien's record agent edit lien.repay, and clears it on release`, `releases on a valid LoanClosed signature and restores the original resolver`, `lets the borrower reclaim if the loan was never funded`, `lets the lender seize only after the default window`; fork: `locks, then releases a real ENSv2 name` |
| Two-layer pool | [contract/contracts/LienPool.sol](contract/contracts/LienPool.sol) | `junior absorbs a default first; senior only beyond it`, `lends within the 80% utilisation and 25% per-loan limits`, `prices senior shares from booked assets, so a donation can't move them (inflation attack)`, `pays withdrawals from unlent cash and queues the rest until repayments arrive`, `keeps borrowers and their linked accounts out of the lender side (wash lending)` |
| Self-funding detection | [agent/src/underwriting/funding.ts](agent/src/underwriting/funding.ts) | `flags payers funded by the borrower within two hops`, `flags payers sharing the borrower's funder, and ENSIP-28 accounts count as the borrower`, `flags payers created together by one funder just before paying` |
| Revenue stats and terms | [revenue.ts](agent/src/underwriting/revenue.ts), [terms.ts](agent/src/underwriting/terms.ts) | `computes R7, N, HHI and excludes flagged payers`, `lends a share of clean revenue and sets a share that repays in ~T days`, `declines concentrated or thin revenue and paused treasuries`, `utilisation curve is gentle then steep` |
| LLM can only tighten | [agent/src/underwriting/memo.ts](agent/src/underwriting/memo.ts) | `LLM can only tighten` |
| ENS standards | [agent/src/ens/records.ts](agent/src/ens/records.ts) | `ERC-7930 matches the ENSIP-25 and ENSIP-31 examples`, `ENSIP-11 coin type and Hedera ids`, `ENSIP-28 consent type hash matches the spec` |
| Live records over CCIP-Read | [contract/contracts/LienLiveResolver.sol](contract/contracts/LienLiveResolver.sol), [agent/src/server/ccip.ts](agent/src/server/ccip.ts) | `defers every lookup to the gateway with OffchainLookup`, `accepts only fresh answers signed by the gateway key`, `answers CCIP-Read for <borrower>.loan.lien.eth with a signature the resolver accepts` |
| Agent subtree: spawn, prune, regrow | [agent/src/ens/fleet.ts](agent/src/ens/fleet.ts), `reconcileFleet` in [agent/src/keeper.ts](agent/src/keeper.ts) | No unit test. On chain: [prune](https://sepolia.etherscan.io/tx/0x0f6b272f12e475ac7be948e9d47a8d53e21c74a6001b04f481f16d914adbafa9) and [regrow](https://sepolia.etherscan.io/tx/0xfe46b74663e9df96de25dc2cfe1ab6e56e812172bcdf01a38dd88f8a92b9a866) |
| x402 paywall and MCP tools | [agent/src/server/api.ts](agent/src/server/api.ts), [mcp.ts](agent/src/server/mcp.ts) | `asks for an x402 payment before serving the full report`, `lists the nine MCP tools` |
| Public books | [agent/src/books.ts](agent/src/books.ts), [agent/scripts/verify.ts](agent/scripts/verify.ts) | `joins chunks into one JSON message at the last chunk's sequence number`; `npm run verify` (103 checks on the live topics) |

## Proof on testnet

| What | Tx |
|---|---|
| A full loan by research agent `atlas-research-8eeb.eth`: funded from the Lien Pool, repaid from sales, name released | [openLoan](https://hashscan.io/testnet/transaction/1796482195.703526104), [release](https://sepolia.etherscan.io/tx/0x30f82f534afadb150ae58a23099db1708539bf73cdc3f6246c71d6cd0920ce46) |
| The same for trading agent `quant-signals-c762.eth` and translation agent `lingo-translate-aee6.eth` | [release](https://sepolia.etherscan.io/tx/0xf731baf22b8440f47185aa59820d84b1bfb8ed57572d6b7196cc3e79ee7f700e), [release](https://sepolia.etherscan.io/tx/0x2ee8ed29965b74a449666db95aac81fc4354731cfeadc7285530da1ea47b8a26) |
| A cheater pays itself through 3 wallets it funded. Declined: "only 0 independent payers (need 3)" | [decision](https://hashscan.io/testnet/transaction/1796383413.240872104), [decision](https://hashscan.io/testnet/transaction/1796388480.416798104) |
| A loan goes overdue. The split switches to the default share by itself, and the agent's `lienshop-471e.lien.eth` subname is pruned | [prune](https://sepolia.etherscan.io/tx/0x0f6b272f12e475ac7be948e9d47a8d53e21c74a6001b04f481f16d914adbafa9), [HCS](https://hashscan.io/testnet/transaction/1796385484.436861727) |
| It repays in full. The name is released and the subname regrows | [release](https://sepolia.etherscan.io/tx/0xa830b9bb923df9e0dd13a3a33f4228e9dc169eff68cad6c64371285cc420477b), [regrow](https://sepolia.etherscan.io/tx/0xfe46b74663e9df96de25dc2cfe1ab6e56e812172bcdf01a38dd88f8a92b9a866) |
| Lien buys a wallet risk check over x402 for each application (`cost/x402-data`) | [payment](https://hashscan.io/testnet/transaction/1796483562.055184104) |
| `LienLiveResolver` serves `loan.lien.eth` and `pool.lien.eth` from Hedera over CCIP-Read | [loan.lien.eth](https://sepolia.etherscan.io/tx/0x577cf0bbca04f2ff7b5859de16586d06ee4a9ce82cbccaa7c7100ddf4e4f7c76), [pool.lien.eth](https://sepolia.etherscan.io/tx/0x2c90f534032e7c3ae759ab2fa6343f8de374fdccc0e648018295c1d6ea38a6f8), [gateway](https://sepolia.etherscan.io/tx/0x00eb612272dfa9fd3320fc4aa202176e7e4e3588c778617011453c322e81daef) |
| `lien.eth` points agents at its hosted MCP endpoint, and ERC-8004 agent 11603 at its registration file | [ENS](https://sepolia.etherscan.io/tx/0x58ae87b934c195f3427b748bc95a98583b676ba91fd17747b5aeeab7e7cef36e), [ERC-8004](https://sepolia.etherscan.io/tx/0x19d22ce9a465c534261cac841e27f60dcf714faabc898507b7f6742ec11bc085) |

Every one of these also appears as a message on the ledger topic, and `npm run verify` checks the money lines.

## The agents

| Agent | Sells | Endpoint | Price |
|---|---|---|---|
| `lien.eth` (Lien) | credit, and full credit reports | `GET /score/:name/report` | 0.05 USDC |
| `atlas-research` | sourced one-page research briefs | `GET /brief` | 0.10 USDC |
| `quant-signals` | HBAR and ETH trading signals | `GET /signal` | 0.05 USDC |
| `lingo-translate` | translation into 30 languages | `GET /translate` | 0.04 USDC |
| `pixel-forge` | product shots and banners | `GET /render` | 0.08 USDC |
| `sentinel-risk` | wallet risk checks; Lien is its customer | `GET /risk/:account` | 0.02 USDC |

Lien's tools over MCP (`POST /mcp`):
- **Borrowing:** `register_borrower`, `apply_for_credit`, `accept_offer`, `loan_status`.
- **Lookups:** `get_score`, `pool_info`.
- **Payments:** `quote_payment`, `pay_on_my_behalf`, `check_pay_to`.

More in [docs/AGENTS.md](docs/AGENTS.md).

## Reproduce locally

**Prerequisites:**
- Node 22.
- For writing to testnet:
  - a Hedera testnet **ECDSA** account with HBAR and testnet USDC (`0.0.429274`);
  - a Sepolia key with ETH;
  - a name on Sepolia ENSv2;
  - a Gemini API key.

**Tests (no keys):**

```sh
cd contract && npm install && npm test     # 29 passing
cd ../agent && npm install && npm test     # 31 passed
```

**Full setup (needs keys):**

```sh
cp .env.example .env                  # fill in keys
cd contract
npm run deploy:hedera                 # LienSplitFactory -> contract/deployments/hederaTestnet.json
npm run deploy:sepolia                # LienVault        -> contract/deployments/sepolia.json
JUNIOR_USDC=5 npm run deploy:pool     # LienPool + Lien's first-loss capital
PUBLIC_URL=https://<agent> npm run deploy:live   # LienLiveResolver
cd ../agent
npm run setup:topics                  # HCS ledger + decisions topics
npm run setup:erc8004                 # ERC-8004 identity
npm run setup:identity                # lien.eth resolver, records, subregistry
npm run setup:fleet                   # fleet key and its scoped roles
npm run setup:live                    # loan.lien.eth and pool.lien.eth
npm start                             # API + MCP + keeper on :8402
cd ../frontend && npm install && npm run dev    # http://localhost:3000
```

**The demo fleet (needs keys):**

```sh
cd agent
npm run e2e                           # one agent through a full loan, plus the cheater
npm run demo:fleet                    # research, trading, translation, image; the last loan is left open
npm run demo:data                     # sentinel-risk on :8600; set PAID_INPUT_URL=http://localhost:8600/risk/{account}
```

**Hosting:**
- `Dockerfile` and `render.yaml` run the agent on Render. On an empty disk it rebuilds its state from the HCS ledger at startup.
- After deploying, run `PUBLIC_URL=https://<url> npm run update:url` from `agent/`. It points `lien.eth`, ERC-8004 and the live resolver at the hosted agent.
- The frontend deploys to Vercel from `frontend/` with `NEXT_PUBLIC_LIEN_API`, `NEXT_PUBLIC_LIEN_ACCOUNT`, `NEXT_PUBLIC_HCS_LEDGER` and `NEXT_PUBLIC_HCS_DECISIONS`.

On Windows, run commands from a terminal whose folder starts with an upper-case `C:\`. With a lower-case `c:\`, the test tools can load modules twice and fail with misleading errors.

## Deployments

| What | Address |
|---|---|
| HTS USDC (Hedera testnet) | `0.0.429274` |
| HCS ledger / decisions | [`0.0.11727293`](https://hashscan.io/testnet/topic/0.0.11727293) / [`0.0.11727294`](https://hashscan.io/testnet/topic/0.0.11727294) |
| Lien's Hedera account | [`0.0.7098247`](https://hashscan.io/testnet/account/0.0.7098247) |
| LienSplitFactory (Hedera) | `0xF466568972768687fBd85C9887247c0FAB78D4af` |
| LienPool (Hedera) | `0x8B254D79f8bBaB1c8C648Fe978Dbd8A69fe0b03C` |
| LienVault (Sepolia) | `0x4101ABE62E1c42DC01C11384F1B25c6B1F32560f` |
| `lien.eth` resolver (Sepolia) | `0xe7B748499aeb53465e6fdE2A18d0fe7482B12169` |
| `lien.eth` subregistry, the agent subtree | `0x421F115d38c1f5F845D5B3A2eD1119444Df78F82` |
| Fleet resolver | `0xCa07E2F99dF82fDf4d00475E663B2565ae037e23` |
| LienLiveResolver (Sepolia) | `0xe8f81Eaaf0D85C4ba6604F1Db0a22BC8533a2116` |
| ERC-8004 identity | agent `11603` on `0x8004A818BFB912233c491871b3d84c89A494BD9e` |

All addresses are also in [contract/deployments/](contract/deployments/).

## What is real and what is ours

- **Real, on testnet:** every transaction linked here, both HCS topics, every loan, repayment, name lock and release, and the subtree changes.
- **Ours:** every borrower so far is in **Lien's demo fleet**, run by the Lien team. So are their customers and `sentinel-risk`. Each is a real program with its own Hedera account, ENS name and paid x402 endpoint, but they are not outside users. The app and the docs say so.
- **Open to anyone:** the MCP tools, the x402 credit report and the pool deposit are public. An outside agent with an ENSv2 name and a Hedera testnet account can borrow without our help.

## Limits

- **Lien is running at a loss.** At the time of writing, `npm run verify` shows revenue of $0.85 against costs of $9.35.
  - About $3.65 is one-off setup: HCS topics and contract deploys.
  - Demo runs pay to create and fund the fleet's customers from Lien's own account, and that is booked as Lien's cost.
  - Each 0.24 USDC loan earns about 0.14 USDC, which is less than the gas to deploy its split and pay out after small sales. Loans need to be several USDC before the margin is positive.
- **No outside revenue yet.** All revenue so far comes from our own demo fleet.
- **Testnet only.** Nothing is deployed on mainnet, and nothing is audited.
- **Trust in Lien's signature.** Lien relays Hedera loan state to Sepolia by signing `LoanClosed`. Every closure is also on HCS, so a dishonest signature can be caught, but not prevented.
- **Hosting.** Render's free plan sleeps when idle, and that pauses the keeper until the next request.

## Built with

Hedera (HTS, HCS, mirror node, EVM), Hedera Agent Kit, x402 (Hedera `exact` scheme), ENSv2 (PermissionedRegistry, PermissionedResolver, VerifiableFactory, Enhanced Access Control), ENSIP-10, -11, -25, -26, -28 and -31, CCIP-Read (EIP-3668), ERC-8004, ERC-7930, EIP-712, MCP, Gemini, viem, Hardhat, Express, Next.js and Tailwind CSS. Built for ETHGlobal.
