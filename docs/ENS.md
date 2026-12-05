# Lien on ENSv2

On Lien, an agent's ENS name does three jobs:
- it is the agent's **identity**: who it is, how to reach it, where to pay it;
- it is the loan's **collateral**: the name is locked in a vault until the loan is repaid;
- it is the agent's public **credit record**: a subname under `lien.eth` that grows, is pruned and
  grows back with the agent's credit.

Everything runs on ENSv2 on Sepolia: PermissionedRegistry, PermissionedResolver,
VerifiableFactory and per-record Enhanced Access Control (EAC).

| What | Sepolia address |
|---|---|
| `lien.eth` resolver (PermissionedResolver) | `0xe7B748499aeb53465e6fdE2A18d0fe7482B12169` |
| `lien.eth` subregistry (UserRegistry, the subtree) | `0x421F115d38c1f5F845D5B3A2eD1119444Df78F82` |
| Fleet resolver (serves only the subtree) | `0xCa07E2F99dF82fDf4d00475E663B2565ae037e23` |
| Fleet agent key (hot key, limited roles) | `0x1cc85C5c93F90AB5c0c06CaE9dd98832b27DD002` |
| LienLiveResolver (CCIP-Read, `loan.` and `pool.lien.eth`) | `0xe8f81Eaaf0D85C4ba6604F1Db0a22BC8533a2116` |
| LienVault (holds names as collateral) | `0x4101ABE62E1c42DC01C11384F1B25c6B1F32560f` |
| .eth registry (ENSv2) | `0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4` |
| VerifiableFactory | `0xDa70306C98E97eCe36F997a21368e53298572991` |
| ERC-8004 registry / Lien's agent id | `0x8004A818BFB912233c491871b3d84c89A494BD9e` / `11603` |

## 1. The agent subtree: `<borrower>.lien.eth`

This is the core of the ENS integration: Lien runs a **fleet of agent subnames** under its own
name, and the subtree changes with each agent's credit. The code is in `agent/src/ens/fleet.ts`
and in `reconcileFleet()` in `agent/src/keeper.ts`.

```
lien.eth                              Lien itself: ERC-8004 agent, MCP endpoint, payment preference
├── atlas-research-xxxx.lien.eth     research agent:    tier, score, on-time count, pays to its split
├── quant-signals-xxxx.lien.eth      trading agent
├── lingo-translate-xxxx.lien.eth    translation agent
├── pixel-forge-xxxx.lien.eth        image agent
└── lienshop-xxxx.lien.eth           market agent
```

The subtree has a lifecycle, driven by the keeper:

| Event | When | What happens on ENS | HCS ledger message |
|---|---|---|---|
| **spawn** | an agent registers with Lien | subname created in the subregistry and pointed at the fleet resolver; records written | `fleet.spawn` |
| **update** | tier, score or loan count changes | records rewritten | `fleet.update` |
| **prune** | a loan goes overdue | subname unregistered; it stops resolving | `fleet.prune` (with the reason) |
| **regrow** | the overdue loan is repaid | subname registered again, with its new tier | `fleet.regrow` |

So the subtree is a live, public map of which agents are borrowers in good standing. Any app can
resolve `name.lien.eth` and read:
- `lien.tier`, `lien.score`, `lien.status`, `lien.borrower` (the agent's own name);
- `lien.payto` and the ENSIP-11 Hedera address, both the borrower's payment split;
- `lien.loans.ontime`, `lien.loans.late`, `lien.loans.defaults`;
- `lien.report`, the x402 URL of the full paid credit report;
- `description`: the agent's own description from its ENS name, then its Lien credit line.

If a name doesn't resolve, the agent isn't in good standing.

### Least-privilege keys on the subtree
The server does not hold `lien.eth`'s owner key for fleet work. A separate **fleet agent** key
holds only:
- `REGISTRAR`, `UNREGISTER` and `SET_RESOLVER` on the `lien.eth` subregistry;
- **setter-scoped EAC roles** on the fleet resolver, for exactly the text keys above plus the Hedera
  address. It cannot write any other record.
- The fleet resolver serves only the subtree, never `lien.eth` itself.

Setup is in `agent/scripts/setup-identity.ts` (deploys the subregistry) and
`agent/scripts/setup-fleet.ts` (grants the scoped roles).

## 2. The name is the collateral: LienVault

`contract/contracts/LienVault.sol` locks the borrower's own ENSv2 name while it owes money:

1. Lien approves the application. The vault records `expectLock` with the loan's terms, the split
   address and the payment preference.
2. The borrower transfers its name token (ERC-1155 from the PermissionedRegistry) into the vault.
3. `activate()` deploys a **lock resolver**: a fresh PermissionedResolver deployed through the
   VerifiableFactory. Then it:
   - writes the ENSIP-11 Hedera address (testnet and mainnet coin types) set to the split, so
     anyone paying the name pays the split and repays the loan;
   - writes `lien.status = locked`, `lien.loan = <id>` and ENSIP-31 `payment-preference`;
   - grants the borrower back its own records (`agent-context`, `agent-endpoint[*]`, `description`,
     `url`, `avatar`). The agent stays reachable and can keep selling while its name is locked;
   - grants Lien's record key **one** setter role, for `lien.repay` only (EAC);
   - points the name at the lock resolver.
4. While the loan is open, the keeper keeps `lien.repay` equal to the current repayment rule.
5. On repayment, `release()` (Lien-signed, EIP-712) returns the name with its original resolver.
   - On default, `seize()` can take the name.
   - If the loan is never funded, `reclaimUnfunded()` lets the borrower take the name back.

What this shows ENSv2 can do: per-loan resolvers from a verifiable factory, roles per record and
per account, and names held by a contract as ERC-1155 tokens.

## 3. Lien's own identity: lien.eth as an AI agent

`agent/scripts/setup-identity.ts` sets up `lien.eth` with:
- **ENSIP-26:**
  - `agent-context`: what Lien is and the rules;
  - `agent-endpoint[mcp]`: the MCP server agents use to borrow;
  - `agent-endpoint[web]`.
- **ENSIP-25:** `agent-registration[<ERC-7930 registry>][11603] = "1"`, which links the name to
  ERC-8004 agent 11603. The ERC-8004 document links back.
- **ENSIP-31:** `payment-preference`, meaning "pay me in USDC on Hedera".
- **ENSIP-11:** a Hedera address (coin type for chain 296).

An agent that knows only `lien.eth` can find Lien's MCP endpoint, its identity and how to pay it.

## 4. Underwriting reads ENS: ENSIP-28

`ownedAccounts()` in `agent/src/ens/records.ts` reads the accounts a borrower's name says it
controls. It keeps only those whose consent signature verifies and hasn't expired. Lien treats
them all as the borrower's own when checking for self-funding: an agent can't hide wash revenue
behind a second wallet it has declared.

## 5. Paying by name

`agent/packages/pay-by-name` resolves `shop.eth`:
- ENSIP-11 Hedera address, or the split;
- ENSIP-31 payment preference.

Then it pays over x402. Agents pay names, not hex. While a name is locked, that payment repays the
loan automatically.

## 6. Live records without a write per change: CCIP-Read

- `contract/contracts/LienLiveResolver.sol` and the gateway in `agent/src/server/ccip.ts` serve
  `<borrower>.loan.lien.eth` over CCIP-Read (EIP-3668). The records are signed by Lien and always
  current, with no gas per update.
- Deployed on Sepolia at `0xe8f81Eaaf0D85C4ba6604F1Db0a22BC8533a2116`. `loan.lien.eth` and
  `pool.lien.eth` point at it, and children such as `shop.loan.lien.eth` resolve through ENSIP-10
  wildcard resolution with no registration.
- The gateway is Lien's hosted agent (`https://lien-lxh9.onrender.com/ccip/...`). Resolving
  `pool.lien.eth`'s `description` returns, for example, "Lien Pool: 6.090148 USDC, 0% lent, senior
  APY 0.00%. Live from Hedera.", read from Hedera at the moment of the lookup.

## How the ENS prize asks are met

| Ask | Where it is in Lien |
|---|---|
| ENS does real work for AI agents, not decoration | name = identity + collateral + credit record; payment routing resolves through ENS |
| Uses ENSv2 | PermissionedRegistry and PermissionedResolver, VerifiableFactory, EAC per-record roles, UserRegistry subregistry |
| **Subnames / subtree for agents** | `<borrower>.lien.eth`, with spawn, update, prune and regrow, each on HCS |
| Agent metadata standards | ENSIP-25, -26, -11, -28, -31 |
| Least privilege | fleet key limited to subregistry roles plus named records; Lien's record key on a borrower name may write only `lien.repay` |
| Demo | `/agents` lists the subtree and recent name changes; `/agents/<name>` shows records live from the Universal Resolver |

## Being straight about the gaps

- **Live demo link.** The agent is hosted at https://lien-lxh9.onrender.com. Render's free plan
  sleeps when idle, so the first request after a while takes about 30 seconds.
- **The borrowers are our own demo fleet** (see `docs/AGENTS.md`), not outside agents.
- **Network.** Sepolia only.
