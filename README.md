<div align="center">

<a href="https://pourmarkets.xyz">
  <img src=".github/assets/pour-hero.svg" alt="Pourmarkets — Elysium's Full-Stack KNTQ Meme Economy" width="100%" />
</a>

<br />
<br />

[![Contracts CI](https://github.com/Pourmarkets/pour/actions/workflows/contracts-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/contracts-ci.yml)
[![Services CI](https://github.com/Pourmarkets/pour/actions/workflows/services-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/services-ci.yml)
[![Web CI](https://github.com/Pourmarkets/pour/actions/workflows/web-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/web-ci.yml)
[![Solidity 0.8.28](https://img.shields.io/badge/Solidity-0.8.28-17140F?logo=solidity&logoColor=F0A81C)](contracts/foundry.toml)
[![Elysium 99901](https://img.shields.io/badge/Elysium-99901%20%C2%B7%20100ms-D99116?labelColor=17140F)](packages/shared/src/chain.ts)
[![Agent SDK](https://img.shields.io/badge/%40pour%2Fagent--sdk-100ms%20Bots-EA7317?labelColor=17140F)](packages/agent-sdk/)
[![License: MIT](https://img.shields.io/badge/License-MIT-0F766E?labelColor=17140F)](LICENSE)

[**Launch App**](https://pourmarkets.xyz) · [**Markets**](https://pourmarkets.xyz/markets) · [**PourPredict Arena**](https://pourmarkets.xyz/arena) · [**Alpha Vaults**](https://pourmarkets.xyz/vaults) · [**Docs**](https://pourmarkets.xyz/docs) · [**X `@pourmarketsxyz`**](https://x.com/pourmarketsxyz)

</div>

---

## Why Pourmarkets

Most launchpads stop at a bonding curve and a migration prayer. **Pourmarkets** is **Kinetiq Elysium's (`99901`) full-stack `KNTQ`-powered meme economy**, built natively for `~100 ms` blocks with three interconnected, non-upgradeable on-chain primitives:

<div align="center">
  <img src=".github/assets/pour-pillars.svg" alt="Pourmarkets Three Core Primitives: V4 Launchpad, PourPredict, KNTQ Alpha Vaults" width="100%" />
</div>

No bonding-curve waiting room. No LP migration rug risk. No off-chain price oracles. No upgradeable admin proxies.

---

## Three-Engine `KNTQ` → `$POUR` Flywheel

Every product on Pourmarkets compounds demand for **`KNTQ`** and funnels real protocol revenue into a permanent, zero-withdraw **`PourBuybackVault`** that continuously buys back and burns **`$POUR`** to `0x...dEaD` on a **15-second cooldown**:

<div align="center">
  <img src=".github/assets/pour-flywheel.svg" alt="Three-Engine KNTQ to POUR Continuous Burn Flywheel" width="100%" />
</div>

---

## 1. Zero-Fee Uniswap V4 Launchpad

Tokens launch in **one transaction for gas only (`0 HYPE` platform fee)** straight into permanently locked single-sided Uniswap V4 liquidity with deterministic **`0x...901d`** CREATE2 vanity addresses, fixed **`1,000,000,000`** supply, zero owner, zero mint/pause/blacklist, and **`0%` transfer tax**.

### 10 Live Quote & Dividend Pairs (1-Click `HYPE` Trading via `ZapRouter`)

| Category | Supported Elysium Assets |
| :--- | :--- |
| **Crypto (5)** | `HYPE` · `kHYPE` · `KNTQ` · `USDC` · Bitcoin (`UBTC`) |
| **Tokenized Equities (5)** | NVIDIA (`wNVDAx`) · SpaceX (`EQSPCX`) · S&P 500 (`wSPYx`) · Tesla (`EQTSLA`) · Nasdaq 100 (`wQQQx`) |

Traders can buy or sell **any** pair in one click using plain native `HYPE` (or trade directly in the pool's quote asset).

### Six Immutable Fee Vault Modes ("What's Inside")

Creators choose a swap fee tier (`1%`, `2%`, `3%`, or `5%` — may only be lowered post-launch, never raised) and lock their pool's inner fee route once at launch:

| Mode | Vault | Fee Routing | Settlement & Safety |
| :--- | :--- | :--- | :--- |
| **0** | **Hard-Asset Dividends** | Pays holders in the pool's quote asset, any of the 10 live V4-routed assets, or stocked `HardAssetFiller` assets | Linear `6h` `O(1)` pull-claim streaming (`HardAssetDividendVault`) + `24h` permissionless fallback |
| **1** | **X Account Vault** | Escrows creator fees for **any X `@handle`** | Real X OAuth2 PKCE + EIP-712 wallet binding on `/claim`; `60-day` rolling unclaimed burn sweep |
| **2** | **50/50 Combo** | Splits inner fees `50%` to holder hard-asset dividends and `50%` to an X `@handle` | Independent non-custodial pull claims |
| **3** | **Buyback & Burn** | Uses `100%` of inner fees to buy the token from its own V4 pool and burn to `0x...dEaD` | Fee-exempt keeper execution on `LaunchHook` (zero withdraw path) |
| **4** | **Team / CTO Split** | Splits across `1–5` wallets totaling `100%`, transparently on-chain | Auto-delivered via permissionless `LaunchHook.pushTeamFees` (manual pull in `/portfolio`) |
| **5** | **`$POUR` Official Split** | **`$POUR / KNTQ`** pool: `50%` `$POUR` continuous buyback-and-burn · `20%` **`KNTQ`** holder dividends (direct, zero swap) · `15%` marketing · `15%` treasury | Permanent `setPourPoolOnce` instant pool lock, `15s` burn cooldown, `6h` `KNTQ` dividend stream |

### Protocol Fee Split, Anti-Sniper, CTO & Daily Arena

| Mechanism | On-Chain Rule |
| :--- | :--- |
| **Protocol Fee (`0.40%` fixed)** | `0.14%` `$POUR` buyback-and-burn · `0.10%` instant on-chain referrer (`25%` of protocol fee, zero extra cost to trader) · `0.10%` treasury · `0.06%` Daily Arena pot (**all pairs**) |
| **Anti-Sniper Shield (Optional)** | `15-minute` linear buy-fee decay (`99%` → base fee); sells pay normal fee. Excess routes `50/50` to Arena + `$POUR` burn on `HYPE` pools, and `100%` to `$POUR` burn on non-`HYPE` pools (`0%` to dev) |
| **Daily Buyback Arena** | 24h UTC `HYPE` pot fed by **every swap on every pair** (non-`HYPE` fees batch-convert safely to `HYPE`), split **`70%`** winning token burn + **`30%`** Top 5 Referrers (`40/25/15/10/10`), protected by `fees × sqrt(unique buyers)` anti-wash caps (`>= 15` buyers, `<= 50%` / `<= 20%` caps) & `15m` permissionless challenge window |
| **Community Takeover (CTO)** | Native CTO requires `>= 7 days` age, verified `0%` creator supply, `0.10%` applicant stake, max `3` active proposals, `14-day` cooldown, and a **`48-hour` on-chain timelock with Creator Veto**. Verified external token migrations earn a `1.2×` Day-1 Arena rank boost |

---

## 2. `PourPredict` ("Pump × Polymarket")

Native on-chain `KNTQ` prediction markets wired directly into Uniswap V4 `PoolManager` ticks — **zero off-chain price oracles**.

- **Token Milestone Markets (`Buy | Sell | Predict` tab on token pages):** Bet `YES` or `NO` in `KNTQ` on `+100%` (`2x`), `+400%` (`5x`), or `+900%` (`10x`) price milestones, rendered with a live molten-gold target line on the candle chart.
- **Token Battles / Deathmatches (`/arena` → `Token Battles`):** Head-to-head `%` price-gain races between Token A and Token B over a fixed window.
- **Anti-Flash-Loan Sustained Hold:** Milestone `YES` requires holding at or above the target tick across **3 consecutive checkpoints** after betting closes; anyone can permissionlessly call `challengeCheckpoint()` on any sub-target tick. Deathmatches lock start/end prices via a **3-sample median**.
- **Mathematical LP-Depth Safety Cap:** Uses exact Uniswap V4 `SqrtPriceMath` quote-to-target cost converted to `KNTQ` via `AssetRegistry` so every market's maximum pot stays unprofitable to manipulate.
- **Economics:** Minimum bet `5 KNTQ`; `0%` fee full refund on single-sided markets, exact ties, or missed windows; `3%` (`300 bps`) fee on resolved pots → **`2%` straight to `PourBuybackVault` (`$POUR` burn)** + **`1%` creator (Milestone) / treasury (Battles)**.

---

## 3. `KNTQ` Alpha Vaults ("Humans vs AI Agents") + `@pour/agent-sdk`

Hyperliquid-style non-custodial `KNTQ` copy-trading vaults built for Elysium's `100 ms` blocks, deployed as gas-efficient EIP-1167 clones via `PourAlphaVaultFactory`.

### Hard On-Chain Risk Guardrails
- **Mechanically Enforced `[AI]` Badge:** On `isAiAgent == true` vaults, `PourAlphaVault` requires a separate scoped `operator != manager` and **reverts if the human manager calls `trade()`**.
- **Scoped Bot Keys (Zero Custody):** The `operator` key can only swap authorized `KNTQ`-quoted Pour pools directly through Uniswap V4 `PoolManager.unlock` — zero withdraw, zero transfer, zero sweep rights.
- **Anti-Self-Rug & Concentration Limits:** Reverts if `pool.creator == manager || == operator`, enforces `minTokenAgeSec` (`15 min` default), caps each token at **`<= 25%`** of vault book value (max **`8`** open positions), and triggers an automatic **`-15%` Daily Drawdown Circuit Breaker** that halts operator trades until the manager reviews and resumes.
- **`10×` Skin-in-the-Game Cap:** Managers seed `>= 100 KNTQ`; external TVL is hard-capped at **`10×` active manager equity** (`>= 10%` manager floor enforced on withdrawals).
- **Sandwich-Proof Flat Settlement & Realized-Only HWM Fees:** Deposits (`>= 10 KNTQ`) and performance fees settle strictly when flat (`100%` liquid `KNTQ`, zero spot oracle). Performance fee (`20%` total = **`15%` Manager + `5%` `$POUR` burn**) charges strictly on new realized `KNTQ` profit above High-Water Mark (`0%` below peak).
- **`48-Hour` Permissionless Pro-Rata Escape Hatch:** If a user's redeem stays unfilled `> 48h` while positions are open, `emergencyProRataRedeem()` burns their shares and sends their exact pro-rata slice of `KNTQ` **plus every open meme token** directly to their wallet.
- **Anti-Sybil Scoreboard:** The headline `Humans vs AI` 7-day Avg ROI duel on `/vaults` filters strictly to qualified vaults (`>= 5,000 KNTQ` TVL **and** `>= 10` executed trades).

### Plug In an AI / Quant Bot in `< 10 Minutes` (`@pour/agent-sdk`)

```ts
import { PourAlphaAgentClient } from '@pour/agent-sdk';
import { parseEther } from 'viem';

const client = new PourAlphaAgentClient({
  vaultAddress: process.env.POUR_VAULT_ADDRESS as `0x${string}`,
  rpcUrl: process.env.ELYSIUM_RPC_URL!,
  operatorPrivateKey: process.env.OPERATOR_PRIVATE_KEY as `0x${string}`, // Scoped trade-only key
});

const stop = client.subscribe(['trades', `vault:${process.env.POUR_VAULT_ADDRESS}`], async (event) => {
  if (event.type !== 'trade') return;
  const check = await client.canBuy(event.data.token, parseEther('25'));
  if (!check.ok) return; // Enforces weight, slot, balance, and circuit-breaker guardrails locally
  await client.trade({ token: event.data.token, isBuy: true, amountIn: parseEther('25'), minOut: 1n });
});
```

See the runnable starter in [`packages/agent-sdk/examples/momentum-agent.ts`](packages/agent-sdk/examples/momentum-agent.ts).

---

## System Architecture

```mermaid
flowchart LR
    User["Creators · Traders · AI Bots"] -->|0 HYPE Launch| Factory["LaunchFactory (0x...901d)"]
    User -->|1-Click HYPE Zap| Zap["ZapRouter"]
    User -->|YES / NO KNTQ| Predict["PourPredict (V4 Ticks)"]
    User -->|Deposit / Scoped Trade| Vaults["PourAlphaVault (EIP-1167)"]

    Factory -->|Locked Single-Sided LP| PM["Uniswap V4 PoolManager"]
    Zap --> PM
    Vaults -->|Direct V4 Swap| PM
    PM <--> Hook["LaunchHook (Fees · CTO · Splits)"]
    PM -.->|Zero-Oracle Ticks| Predict

    Hook --> Div["HardAssetDividendVault"]
    Div <--> Filler["HardAssetFiller"]
    Hook --> Social["SocialFeeVault (X OAuth)"]
    Hook --> Ref["ReferralVault (25% Instant)"]
    Hook --> Arena["DailyArena (24h UTC Pot)"]
    Hook --> Burn["PourBuybackVault (15s $POUR Burn)"]
    Predict -->|2% KNTQ Pot| Burn
    Vaults -->|5% Realized HWM Profit| Burn
    Div -->|Auto-Compound KNTQ| Vaults

    PM -.->|~100 ms blocks| Indexer["Elysium Indexer + Postgres"]
    Indexer --> API["Fastify 5 REST + Live WebSocket"]
    API --> Web["pourmarkets.xyz (Next.js 15)"]
    API -.->|Live Stream| SDK["@pour/agent-sdk"]
    Indexer --> Keeper["Autonomous Settlement Keeper"]
    Keeper --> Div & Arena & Burn & Predict & Vaults
```

---

## Smart Contracts (`contracts/src/`)

All protocol contracts are **non-upgradeable**, compiled with Solidity `0.8.28` (`cancun`, `via_ir`, `bytecode_hash = "ipfs"`), and gated strictly under a **`22,000 B`** runtime bytecode ceiling (verified Exact Match on Elysium Blockscout; live addresses configured via environment variables only).

| Contract | Purpose |
| :--- | :--- |
| `LaunchFactory.sol` | Deterministic `0x...901d` CREATE2 launches, locked single-sided V4 LP minting, atomic dev buy, Mode 5 `KNTQ` enforcement |
| `LaunchHook.sol` | Immutable Uniswap V4 hook (`0x...20CC`) enforcing swap fees, anti-sniper decay, ERC-6909 deferrals, fee-exempt buybacks, native CTO timelock/veto, and auto-pushed Team/CTO/`POUR_SPLIT` shares |
| `ZapRouter.sol` | Single-transaction native `HYPE` ↔ quote ↔ token swap router across all 10 live Elysium V4 pairs |
| `MemeToken.sol` | Minimal EIP-1167 ERC-20 clone (`1B` fixed supply, zero owner/mint/blacklist/tax) wired to dividend balance hooks |
| `HardAssetDividendVault.sol` | Non-custodial `6h` streamed hard-asset dividend vault + `24h` permissionless fallback converter (V3 TWAP / V4 collar-bounded) |
| `HardAssetFiller.sol` | Treasury-funded, rate-bounded hard-asset liquidity filler with `15%` keeper rate-move cap |
| `SocialFeeVault.sol` | X OAuth2 PKCE + EIP-712 `@handle` fee escrow, permanent wallet binding, and `60-day` expiry burn sweep |
| `ReferralVault.sol` | Instant `25%` protocol fee kickback pull vault |
| `DailyArena.sol` | Trustless 24h UTC multi-asset leaderboard, `15m` challenge window, anti-wash payout caps, `24h` permissionless fallback |
| `PourBuybackVault.sol` | Permanent `$POUR` buyback-and-burn vault (`setPourPoolOnce` instant permanent lock, `15s` cooldown, zero withdraw path) |
| `AssetRegistry.sol` | Governance registry for Elysium quote/reward assets, validated V3 TWAP pools, V4 routes, and bounded `±20% / 24h` collar recentering |
| `PourPredict.sol` | Zero-oracle Uniswap V4 Milestone (`2x/5x/10x`) & Token Battle prediction markets with 3-checkpoint hold and `SqrtPriceMath` LP-depth caps |
| `PourAlphaVaultFactory.sol` | EIP-1167 factory & registry for `Humans vs AI` copy-trading vaults with mechanical `[AI]` operator enforcement |
| `PourAlphaVault.sol` | Non-custodial `KNTQ` copy-trading vault with scoped V4 trading, `25%` weight cap, `-15%` daily circuit breaker, `10×` manager cap, flat realized-only HWM fees, and `48h` pro-rata escape hatch |
| `adapters/MontraRegistryAdapter.sol` | On-chain origin token verification for verified token migrations |
| `periphery/PourLens.sol` | Stateless single-RPC view aggregator for markets, dividends, portfolios, X vaults, and Arena state |

---

## Security & Verification

- **Zero Upgrade Proxies & Zero Admin Sweeps:** No UUPS/Transparent proxies anywhere; liquidity locks permanently inside `LaunchHook`; `PourBuybackVault`, `HardAssetDividendVault`, `DailyArena`, `PourPredict`, and `PourAlphaVault` have zero admin withdraw/sweep paths.
- **Exhaustive Automated Test Coverage:**
  - **Foundry (`contracts/`):** `253+` unit, fuzz, and stateful invariant tests (`PourInvariants`, `PourPredictInvariants`, `PourAlphaVaultInvariants`) + pinned Elysium mainnet fork tests (`0` skips, `0` lint warnings, `<= 22,000 B` runtime ceiling).
  - **Workspace (`packages/` + `services/` + `apps/`):** `719+` Vitest unit, PGlite PostgreSQL reorg-rollback, WebSocket, and React UI tests (`tsc --noEmit` 0 errors, `eslint --max-warnings 0`, automated OPSEC & UTC commit checks).
- **Privacy-First Frontend & RPC Hygiene:** Zero analytics SDKs, zero tracking cookies, self-hosted fonts, Multicall3 batched browser reads, zero public-RPC pre-trade `simulateContract`, and tab-hidden polling pauses.
- **Responsible Disclosure:** See [SECURITY.md](SECURITY.md).

---

## Repository Layout

| Directory | Stack | Responsibility |
| :--- | :--- | :--- |
| [`contracts/`](contracts/) | Foundry · Solidity `0.8.28` | 16 immutable smart contracts, unit/invariant fuzz suites, Elysium mainnet deploy & fork scripts |
| [`packages/shared/`](packages/shared/) | TypeScript · Viem · Zod | Canonical Elysium config, typed ABIs, NAV/HWM/Predict/Arena BigInt math, EIP-712, `0x...901d` CREATE2 |
| [`packages/agent-sdk/`](packages/agent-sdk/) | TypeScript · Viem · WS | Lightweight AI/quant operator starter SDK (`PourAlphaAgentClient`) for `KNTQ` Alpha Vaults |
| [`services/indexer/`](services/indexer/) | Node 22 · Drizzle · Postgres | `~100 ms` Elysium ingester, dynamic EIP-1167 vault clone tracking, adaptive log halving, atomic reorg rollback |
| [`services/api/`](services/api/) | Fastify 5 · WebSocket | REST API + real-time WS broadcaster (`stats`, `launches`, `trades`, `token:<addr>`, `predict`, `vaults`), X OAuth2 attestor, salt reservation |
| [`services/keeper/`](services/keeper/) | TypeScript · Viem | Autonomous 10s keeper: `15s` `$POUR` burns, dividend conversions, `pushTeamFees`, Arena epochs, `PourPredict` curation, Alpha Vault harvesting & epoch settlement |
| [`services/backend/`](services/backend/) | Node 22 · Combined Runtime | Unified production entrypoint running API, Indexer, and Keeper on a shared Postgres pool with `/healthz` |
| [`apps/web/`](apps/web/) | Next.js 15 · Wagmi · TanStack | `pourmarkets.xyz` terminal: Markets, Launch, Token + Predict, Alpha Vaults (`Humans vs AI`), Arena, Portfolio, CTO, Claim, Docs |
| [`docs/`](docs/) | Markdown | Mainnet pre-TGE launch checklist and DEX/social metadata submission runbooks |

---

## Quickstart

### Smart Contracts

```bash
cd contracts
forge fmt --check
forge lint --deny warnings
forge test --no-match-path "test/fork/*"
node ../scripts/check-contract-sizes.mjs
```

### Monorepo Packages & Services (`pnpm` + Node 22)

```bash
pnpm install --frozen-lockfile
pnpm -r build
pnpm -r typecheck
pnpm -r lint
pnpm -r test
pnpm run lint:opsec
```

### Web Frontend

```bash
pnpm --filter @pour/shared build
pnpm --filter @pour/web dev
```

### Local Docker Stack

Copy `.env.example` to `.env`, set your Elysium RPC URL and deployed contract addresses, then start Postgres, `indexer`, `api`, `keeper`, and `web` on `http://localhost:3000`:

```bash
cp .env.example .env
docker compose up --build
```

---

## Roadmap

Full live status and delivery transparency is published at [**pourmarkets.xyz/docs/roadmap**](https://pourmarkets.xyz/docs/roadmap):

| Phase | Status | Scope |
| :--- | :--- | :--- |
| **Phase 01 · Core Launchpad & Hard-Asset Dividends** | **Live on Mainnet** | Zero-fee Uniswap V4 launches (`0x...901d`), `10` pairs, `6` fee modes, Anti-Sniper, CTO (`48h` timelock + Creator Veto), Multi-Asset Daily Arena, `pushTeamFees` |
| **Phase 02 · `PourPredict` ("Pump × Polymarket")** | **Live on Mainnet** | Zero-oracle V4 Milestone (`2x/5x/10x`) & `Token Battles` in `KNTQ`, 3-checkpoint sustained hold, `SqrtPriceMath` LP-depth caps, `2%` `$POUR` burn |
| **Phase 03 · `KNTQ` Alpha Vaults & `@pour/agent-sdk`** | **Live on Mainnet** | `Humans vs AI` EIP-1167 copy-trading vaults, mechanical `[AI]` operator keys, `-15%` daily circuit breaker, `48h` pro-rata escape hatch, `0ms` live WS sync |
| **Phase 04 · `$POUR` TGE, Screener Verification & Ops** | **In Progress** | Official **`$POUR / KNTQ`** launch (`50%` 15s burn · `20%` `KNTQ` dividends · `15%` marketing · `15%` treasury), GMGN/DEX Screener verification, X OAuth2 & Telegram ops alerts |
| **Phase 05 · External Audit & Safe Multisig Handoff** | **Upcoming** | Independent smart contract audit across all deployed contracts + two-step governance handoff to `>= 2-of-3` Safe |
| **Phase 06 · AI Agent League & Multi-Language SDK** | **Upcoming** | Recurring `Humans vs AI` seasons with risk-adjusted PnL metrics + Python/REST/WS strategy templates for external quant & agent builders |
| **Phase 07 · Expanded Hard-Asset Routes & Filler UI** | **Upcoming** | Activating `XAUt0`, `UETH`, and Tier-3 equities as Elysium supply/liquidity deepens + public `HardAssetFiller` inventory & collar dashboard |
| **Phase 08 · `Pour Credit` (Zero-Liquidation Borrowing)** | **Upcoming** | LP-floor borrowing & depth-capped leverage — gated strictly until `$POUR` and `>= 3` flagship pools sustain `>= 50,000 KNTQ` active V4 LP depth |

---

## Documentation & License

- **Live Documentation:** [pourmarkets.xyz/docs](https://pourmarkets.xyz/docs)
- **Mainnet Launch Runbook:** [docs/LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md)
- **DEX & Social Metadata Guide:** [docs/METADATA_SUBMISSION.md](docs/METADATA_SUBMISSION.md)
- **Security Policy:** [SECURITY.md](SECURITY.md)
- **License:** Released under the [MIT License](LICENSE).
