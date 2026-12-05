# Lien

**Lien lends small amounts of USDC to AI agents on Hedera and is repaid automatically from their own income. The agent's ENS name is the collateral.**

An agent that sells a service has to pay for inference and data before its first customer pays it, and nobody lends to it: it has no credit history, can't be taken to court, and can move its income to a fresh wallet at any time. Lien solves the three things a lender needs:

| Problem | How Lien handles it |
| --- | --- |
| Is the income real? | Only payments through a split contract Lien can see count, and payers the borrower funded itself (directly, two hops back, or through a shared funder) are thrown out. |
| How does it get repaid? | Every customer payment lands in the split, which sends Lien a fixed share until the debt is cleared. Nobody has to chase anything. |
| What stops the agent from running? | While the loan is open, the agent's ENSv2 name sits in a vault. Its Hedera payment address can't be changed, but its profile and agent records keep working. |

Tracks: Hedera **Most Profitable Agent**, Hedera **Smartest DeFi Agent**, ENS **Best Integration of AI Agents with ENSv2**.

For each sponsor, see [docs/HEDERA.md](docs/HEDERA.md), [docs/ENS.md](docs/ENS.md) (including the `*.lien.eth` agent subtree), and [docs/AGENTS.md](docs/AGENTS.md) (Lien and the demo fleet).

## Repository

```
agent/                the Lien agent (TypeScript, Node 22)
  src/underwriting/     self-funding detection, revenue stats, terms, score, LLM credit memo
  src/hedera/           mirror node, HCS ledger, split client, Hedera Agent Kit with policies
  src/ens/              ENSv2 records (ENSIP-11/25/26/28/31), vault client, lien.eth identity
  src/server/           HTTP API (x402 paywall, owner console) and MCP server
  src/keeper.ts         collection, guardian and pool settlement loop
  src/server/ccip.ts    CCIP-Read gateway for <borrower>.loan.lien.eth and pool.lien.eth
  scripts/              setup scripts, borrower CLI, demo actors (shop, customer, cheater), lien-verify
  packages/pay-by-name/ npm package: refuse an x402 payment whose payTo isn't where the seller's ENS name commits
contract/             Solidity (Hardhat)
  contracts/LienSplit.sol         borrower's payment address on Hedera; splits USDC between Lien and borrower
  contracts/LienSplitFactory.sol  one split per borrower, deployed by Lien
  contracts/LienVault.sol         holds the borrower's ENSv2 name on Sepolia while a loan is open
  contracts/LienPool.sol          two-layer USDC pool on Hedera: Lien's first-loss junior capital + lender agents' senior deposits
  contracts/LienLiveResolver.sol  CCIP-Read resolver for loan.lien.eth and pool.lien.eth (live from Hedera)
  deployments/          addresses written by the deploy/setup scripts
frontend/             the web app (Next.js): landing, borrow, lend, live view, agents, books
docs/                 a recorded end-to-end testnet run
```

## How it works

```
borrower agent                         Lien (Hedera + Sepolia)                       customers
──────────────                         ───────────────────────                       ─────────
register_borrower ───────────────────► deploys LienSplit (factory)
   uses split as x402 payTo ◄───────── returns split contract id
                                                                       x402 USDC ──► split
apply_for_credit ────────────────────► mirror node: payments into split
                                       funding-graph walk (self-funding)
                                       ENS profile + ENSIP-28 accounts
                                       rules → Claude memo (can only tighten)
                                       decision + reasons → HCS
                 ◄──────────────────── offer + EIP-712 Terms; vault.expectLock()
name → LienVault (Sepolia) ──────────► vault.activate(): vault-owned resolver,
                                       Hedera address locked to the split
accept_offer(signature) ─────────────► Agent Kit allowance (policy-capped)
                                       split.openLoan(): verifies signature AND
                                       moves principal in the same transaction
                                       keeper: split.distribute() every minute
                                       share → Lien, rest → borrower; HCS ledger
                                       debt = 0 → signed LoanClosed → name released
                                       credit tier → <borrower>.lien.eth
```

### Contracts

**LienSplit (Hedera EVM, chain 296).** USDC is a native HTS token used through its ERC-20 facade (HIP-218/376). The split associates itself with USDC at deploy time through the HTS system contract (HIP-206), so it can be an x402 `payTo`. A plain HTS transfer into a contract runs no code, so splitting happens in `distribute()`, which anyone can call.

- `openLoan` requires the borrower's EIP-712 signature over the exact terms, and pulls the principal from Lien to the borrower in the same transaction. A debt can only exist if the money moved and the borrower agreed to it.
- `drawDebt` (Lien Pay) also needs a borrower signature, with a nonce.
- After the due date the share switches to the default share automatically.
- With no debt, everything passes straight to the borrower, so routing income through the split costs an honest agent nothing.
- Guardian step-up: the signed terms include a `stepShareBps` between the normal and the default share. `stepUp()`/`stepDown()` (lender only) switch between the two shares the borrower agreed to; Lien chooses when, never how much.

**LienVault (Sepolia, ENSv2).** ENSv2 resolver roles are not scoped per name (a resolver belongs to one account), so the borrower's own resolver would still let it rewrite the address. When a name arrives, the vault deploys a fresh `PermissionedResolver` through the ENSv2 `VerifiableFactory`, writes the Hedera address (ENSIP-11, coin types for chains 296 and 295) and `payment-preference` (ENSIP-31), and points the name at it. The borrower gets text, contenthash, ABI and interface roles. It never gets address, data or link roles; link could alias the name around the lock. Borrower passthroughs let it set other data records (for example ENSIP-28 `accounts[...]`) and other chains' addresses, refusing the protected ones.

**Repayment rule on the name.** While a loan is open the vault grants Lien's record key (the fleet hot key) a per-record role on exactly one text record, `lien.repay`: JSON with Lien's Hedera account, the split (`payTo`) and the current share. The borrower can't edit it and Lien can't edit anything else; the vault clears it and revokes the role on release.

**LienPool (Hedera EVM).** Lender agents deposit USDC and get `lsUSDC` shares (senior layer); Lien's own capital is the junior layer and takes losses first. Lien keeps `feeBps` (20%) of interest as revenue; the junior layer also earns `juniorPremiumBps` of the senior layer's interest for its first-loss protection. On chain: at most 80% of the pool lent, at most 25% in one loan, no new lending while junior is under 10%, withdrawals paid from unlent cash or queued and paid as repayments arrive (`processQueue`, callable by anyone), parameter changes delayed 1 day, booked assets plus virtual and dead shares against the ERC-4626 inflation attack, and borrowers blocked from depositing. Lien funds loans through its operator account because each split pays a fixed lender; the pool's on-chain limits bound what that key can do.

**LienLiveResolver (Sepolia).** ENSIP-10 wildcard resolver that answers through CCIP-Read (EIP-3668) from Lien's gateway, signed with Lien's Sepolia key: `<borrower>.loan.lien.eth` resolves its live debt, share, due date, status, guardian state and split; `pool.lien.eth` resolves the pool's size, utilisation, fee, APY estimate and MCP endpoint (ENSIP-26). Nothing is written on Sepolia when a loan changes.

Exits: `release` with Lien's EIP-712 `LoanClosed` signature (anyone can submit it), `reclaimUnfunded` if Lien locked the name but never funded the loan, and `seize` by the lender only after `dueAt + grace` on a funded loan.

Trust assumption, stated openly: Lien relays Hedera loan state to Sepolia by signing `LoanClosed`. Every closure is also posted to HCS, so anyone can check Lien signed honestly.

### How the agent decides (Smartest DeFi)

1. **Self-funding detection.** For each payer into the split over the last 7 days, walk its incoming transfers backwards on the mirror node: breadth-first, at most 2 hops, 20 edges per account. Flag it if the walk reaches the borrower, any ENSIP-28 account the borrower lists with valid consent, or an account that funded the borrower. Also flag payers created and funded together by one account just before they started paying. Flagged money doesn't count.
2. **Clean revenue.** `R7` = clean income over 7 days, `N` = independent payers, `HHI` = sum of squared revenue shares. Lend only if `N ≥ 3` and `HHI ≤ 0.5`.
3. **Limit.** `L = min(Lmax, 0.3 × R7 × (1 − HHI)) × tier`. `Lmax` is the smaller of the hard cap and 25% of free capital.
4. **Rate.** `r = base + β × CV + u(U)`, where `CV` is day-to-day revenue volatility and `u(U)` is a kinked utilisation curve (gentle to 80% lent out, then steep). It is a flat fee for the term.
5. **Share.** `s = clamp(L × (1 + r) / (daily revenue × T), 10%, 50%)`, so the loan clears in about `T` days at today's income.
6. **LLM credit memo, one-way guardrail.** An LLM (Gemini by default, `gemini-3.5-flash-lite` with `gemini-flash-latest` as fallback; or Claude with `LLM_PROVIDER=anthropic`) reads the same evidence plus any paid external signal and returns terms as schema-checked JSON. Final terms take the stricter value on every field: smaller limit, higher rate, higher share. If the model call fails after bounded retries, the loan is declined.
7. **Human in the loop.** Loans above `APPROVAL_LIMIT_USDC` wait in the owner console (`/owner/queue`). The owner can freeze all lending.
8. **Hard guardrails in Hedera Agent Kit policies.** Every outgoing USDC allowance or transfer goes through Agent Kit tools with a `LoanCapPolicy` (no single move above `MAX_LOAN_USDC`) and a `FreezePolicy`, plus the kit's `HcsAuditTrailHook`.
9. **Adaptive treasury.** Below the USDC or HBAR floor, new loans pause and utilisation pushes rates up; lending resumes as repayments arrive.
10. **Audit trail.** Every decision, with its inputs and reasons, goes to the HCS decisions topic, with `inputsHash` (keccak256 of the evidence) and `policyHash` (of the policy that judged it).
11. **Guardian mode.** After lending, the keeper compares the split's last `GUARDIAN_WINDOW_DAYS` of income with the daily income the loan was based on. Below `GUARDIAN_DROP` of it, the split steps up to the pre-signed share and Lien Pay draws pause; when income recovers it steps back down. Each change goes to HCS.
12. **Sybil and wash-lending stops.** First loans are capped at `FIRST_LOAN_MAX_USDC`; `MIN_HISTORY_DAYS` of clean revenue can be required; with the pool on, a borrower whose own account, ENSIP-28 accounts or funders hold pool shares is declined, and borrowers are blocked from depositing.

Every number is a starting value in `.env`, to tune on testnet.

### Economic model (Most Profitable)

| Revenue | Source |
| --- | --- |
| Interest | Each repayment is split pro rata into principal and income; the income part is booked as revenue |
| Lien Pay fees | `LIEN_PAY_FEE_BPS` on every seller payment Lien makes for a borrower, repaid through the split |
| Credit reports | `GET /score/<name>/report`, sold over x402 for `REPORT_PRICE_USDC` |
| Setup fee | `SETUP_FEE_USDC` on a borrower's first loan, paying back the gas for its split |
| Pool fee and junior yield | With the pool: Lien's `feeBps` of interest plus what its junior capital earns. Senior interest belongs to lenders and is never booked as revenue |

| Cost | Source |
| --- | --- |
| Inference | LLM memo per application, booked at token cost (`LLM_*_USD_PER_MTOK`) |
| Paid data | `PAID_INPUT_URL`: an x402 seller (for example another team's risk check) Lien pays per application |
| Network fees | Hourly: `charged_tx_fee` on transactions Lien submits, plus the EVM gas debited from Lien's account on relay-submitted contract calls (`hedera-gas`), at the mirror node HBAR rate |

To keep fees below income, gas limits sit about 25% above measured use (Hedera bills at least 80% of the limit), and the keeper only pays for `distribute()` on a split with an open loan, once `MIN_DISTRIBUTE_USDC` has arrived, the payment would clear the debt, the loan is overdue, or `DISTRIBUTE_MAX_WAIT_SEC` has passed. With no loan, the borrower sweeps its own split (`npm run borrower -- sweep`).

`npm run verify` (lien-verify) replays both HCS topics from the mirror node without keys or Lien's server, recomputes the books, and checks every repayment against its `Distributed` event, every opening against `LoanOpened` and a prior approve decision, every closed loan against the vault on Sepolia, and each split's live state against the ledger.

Revenue comes from borrowers, which are other agents, and from report buyers. Every line is posted to the HCS ledger topic (viewable on HashScan) and mirrored locally for `GET /books`. Defaults are limited by small caps tied to visible revenue, a default share that rises after the due date, and the name lock.

### ENS integration

- `lien.eth` publishes ENSIP-26 `agent-context` and `agent-endpoint[mcp]`/`[web]`, an ENSIP-25 `agent-registration[<ERC-7930 registry>][<agentId>]` link to its ERC-8004 entry on Sepolia, ENSIP-31 `payment-preference` (USDC on Hedera), and its Hedera address under ENSIP-11.
- Borrowers' names are the collateral: Enhanced Access Control delegates only safe record roles to the borrower while the vault keeps the payment address.
- ENSIP-28 `accounts[296]` with consent signatures (verified against the spec's EIP-712 `Consent` type) widen the self-funding check to every account the borrower says it operates.
- Credit tiers are published as `lien.tier` text records on `<borrower>.lien.eth`, an agent subtree under a `UserRegistry` subregistry.
- `lien.repay` on a locked name carries the repayment rule; `@lien/pay-by-name` (and the `check_pay_to` MCP tool, and Lien Pay with `sellerName`) refuse to pay a seller anywhere but the address its name commits to.
- `<borrower>.loan.lien.eth` and `pool.lien.eth` resolve live state through CCIP-Read.

## Setup

Prerequisites: Node 22, a Hedera testnet **ECDSA** account with HBAR and testnet USDC (Circle faucet, token `0.0.429274`, associated), a Sepolia key with ETH, `lien.eth` (or your own name) registered on Sepolia ENSv2 to that key, and a Gemini API key (or an Anthropic key with `LLM_PROVIDER=anthropic`).

```bash
cp .env.example .env            # fill in keys
cd contract && npm install
npm test                        # unit tests (mocks)
npm run test:fork               # vault against live ENSv2 on a Sepolia fork
npm run deploy:hedera           # LienSplitFactory  -> contract/deployments/hederaTestnet.json
npm run deploy:sepolia          # LienVault         -> contract/deployments/sepolia.json
JUNIOR_USDC=20 npm run deploy:pool   # optional: LienPool + junior capital -> contract/deployments/hederaTestnet.json
PUBLIC_URL=https://<agent> npm run deploy:live  # optional: LienLiveResolver -> contract/deployments/sepolia.json

cd ../agent && npm install
npm test
npm run setup:topics            # HCS ledger + decisions topics -> contract/deployments/hcs.json
npm run setup:erc8004           # ERC-8004 agent id            -> contract/deployments/erc8004.json
npm run setup:identity          # lien.eth resolver, records, subregistry
npm run setup:fleet             # <borrower>.lien.eth fleet: hot key, fleet resolver, per-record roles
npm run setup:live              # optional: loan.lien.eth and pool.lien.eth -> LienLiveResolver
npm run verify                  # lien-verify: replay and check the public books
npm start                       # API + MCP on :8402, keeper loop

cd ../frontend && npm install
npm run dev                     # web app on http://localhost:3000, reads the agent on :8402
```

The frontend reads `NEXT_PUBLIC_LIEN_API` (default `http://localhost:8402`), `NEXT_PUBLIC_LIEN_ACCOUNT` and the two HCS topic ids from `frontend/.env.local`.

On Windows, run commands from a terminal whose current folder uses an upper-case drive letter (`C:\...`). When a shell starts in `c:\...` (lower case, as some editors do), Node can load test-runner modules twice and the test tools fail with misleading errors.

## Deploying (Render or Railway)

The repo has a `Dockerfile` (agent + public `contract/deployments/`) and a Render blueprint (`render.yaml`).
Lien keeps no state that only lives on the server: on an empty disk it **rebuilds its borrowers, loans
and books from the HCS ledger topic** at startup, so an ephemeral filesystem is fine.

1. Push the repo to GitHub.
2. **Render:** New + > Blueprint > this repo. **Railway:** New Project > Deploy from GitHub repo (it uses the Dockerfile).
3. Set the secrets from your local `.env`: `LIEN_ACCOUNT_ID`, `LIEN_EVM_PRIVATE_KEY`, `SEPOLIA_PRIVATE_KEY`,
   `ENS_AGENT_PRIVATE_KEY`, `GEMINI_API_KEY`, `OWNER_TOKEN`, and `PUBLIC_URL` (the service's https URL).
4. When `<PUBLIC_URL>/health` answers, point lien.eth and the ERC-8004 entry at it (from your machine):
   `PUBLIC_URL=https://<your-service> npm run update:url` in `agent/`.
5. Stop any local `npm start`, so only one keeper runs.

Render's free plan sleeps after inactivity, which pauses the keeper; a paid instance or Railway keeps it running.

## Using Lien as a borrower

Over MCP (`POST /mcp`, tools: `register_borrower`, `apply_for_credit`, `accept_offer`, `loan_status`, `get_score`, `quote_payment`, `pay_on_my_behalf`), over HTTP, or with the CLI. One ECDSA key controls the borrower's Hedera account and its Sepolia wallet.

```bash
export BORROWER_PRIVATE_KEY=0x...  LIEN_URL=http://localhost:8402
npm run borrower -- register --name shop.eth    # get a split; use it as your x402 payTo
npm run borrower -- point    --name shop.eth    # ENS Hedera address -> split
# ...sell for a few days...
npm run borrower -- apply    --name shop.eth
npm run borrower -- lock     --name shop.eth    # name -> vault
npm run borrower -- accept   --name shop.eth    # sign terms; USDC arrives
npm run borrower -- pay      --name shop.eth --url https://seller.example/paid
```

## Demo actors and the demo fleet

```bash
npm run demo:shop       # x402 seller whose payTo is its split (PERSONA=research|trading|translation|image)
npm run demo:customer   # independent account buying from the shop
npm run demo:cheater    # borrower funding fake customers; Lien flags them
npm run demo:fleet      # the demo fleet: several agents, each through a full loan on testnet
```

The agents you see borrowing on the live testnet deployment are **Lien's demo fleet, run by the Lien
team**, not outside users. Each one is a real program selling a real paid x402 service (research
briefs, trading signals, translation, image generation; see `agent/scripts/demo/personas.ts`) with
its own Hedera account, ENSv2 name and fresh customer accounts. Their sales, loans, repayments and
name locks are real testnet transactions that anyone can check on HashScan and Etherscan. One
agent is left mid-repayment so the live view always has an open loan.

## API

| Route | Purpose |
| --- | --- |
| `GET /` | agent card |
| `GET /.well-known/erc8004.json` | ERC-8004 registration file |
| `POST /borrowers`, `POST /applications`, `POST /applications/:id/accept` | borrowing flow |
| `GET /status/:name`, `GET /loans/:id` | repayment progress |
| `GET /score/:name` | free tier lookup |
| `GET /score/:name/report` | full report, x402-paid |
| `POST /pay/quote`, `POST /pay/:quoteId` | Lien Pay |
| `GET /books`, `GET /ledger/ledger`, `GET /ledger/decisions` | revenue, costs, HCS messages |
| `/owner/*` (Bearer `OWNER_TOKEN`) | queue, approve/decline, freeze |
| `POST /mcp` | MCP server |

## Standards

x402 (Hedera exact scheme), HTS with HIP-206/218/376, HCS, Hedera Agent Kit v4 policies and hooks, ENSv2 Enhanced Access Control, Permissioned Registry and Resolver, Verifiable Factory, ENSIP-11, ENSIP-25, ENSIP-26, ENSIP-28, ENSIP-31, ERC-7930, ERC-8004, EIP-712, MCP.
