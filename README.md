<div align="center">

# POUR

**Hard-Asset Social Token Launchpad on Kinetiq Elysium (`99901`)**

*Zero launch fee. Permanently locked Uniswap V4 liquidity. Real-asset holder dividends & verifiable X-handle fee escrow.*

[![Contracts CI](https://github.com/Pourmarkets/pour/actions/workflows/contracts-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/contracts-ci.yml)
[![Services CI](https://github.com/Pourmarkets/pour/actions/workflows/services-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/services-ci.yml)
[![Web CI](https://github.com/Pourmarkets/pour/actions/workflows/web-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/web-ci.yml)
[![Solidity](https://img.shields.io/badge/Solidity-0.8.28-363636?logo=solidity)](contracts/foundry.toml)
[![Network](https://img.shields.io/badge/Elysium-99901-D4951A)](packages/shared/src/chain.ts)
[![License: MIT](https://img.shields.io/badge/License-MIT-0F766E)](LICENSE)

[**Launch App**](https://pourmarkets.xyz) · [**Documentation**](https://pourmarkets.xyz/docs) · [**Security Policy**](SECURITY.md) · [**Launch Checklist**](docs/LAUNCH_CHECKLIST.md)

</div>

---

## Why POUR

POUR deploys tokens directly into **permanently locked single-sided Uniswap V4 pools** on Kinetiq Elysium (`99901`) with deterministic **`0x...901d`** CREATE2 addresses, **0 HYPE** launch fee, single-click native `HYPE` zap trading across 10 quote assets, and immutable on-chain fee vaults.

No bonding-curve waiting room. No migration rug risk. No upgrade proxies.

## Architecture

```mermaid
flowchart LR
    Creator["Creator / Trader"] -->|0 HYPE Launch| Factory["LaunchFactory (CREATE2 0x...901d)"]
    Creator -->|1-Click HYPE Zap| Zap["ZapRouter"]
    Factory -->|Single-Sided LP| PM["Uniswap V4 PoolManager"]
    Zap --> PM
    PM <--> Hook["LaunchHook (Fees + Team/CTO Splits)"]
    Hook --> Div["HardAssetDividendVault"]
    Div <--> Filler["HardAssetFiller"]
    Hook --> Social["SocialFeeVault (X Escrow)"]
    Hook --> Ref["ReferralVault (25% Instant)"]
    Hook --> Arena["DailyArena (24h UTC Pot)"]
    Hook --> Burn["PourBuybackVault ($POUR Burn)"]
    PM -.->|~100 ms blocks| Indexer["Elysium Indexer + Postgres"]
    Indexer --> API["Fastify REST + WebSocket"]
    API --> Web["pourmarkets.xyz (Next.js 15)"]
    Indexer --> Keeper["Settlement Keeper"]
    Keeper --> Div
    Keeper --> Arena
    Keeper --> Burn
```

## Composable Fee Vaults

Every token locks its creator fee route immutably at launch across one of six non-custodial vault modes:

| Mode | Vault | Creator Fee Routing | Claim / Settlement |
| :--- | :--- | :--- | :--- |
| **0** | **Hard-Asset Dividends** | Pays holders in the token's own pair asset, any of the 10 live Uniswap V4 routed assets (`HYPE`, `USDC`, `kHYPE`, `KNTQ`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`) with zero filler inventory, or any stocked `HardAssetFiller` asset with a fresh live rate. Additional pre-registered assets (`UETH`, `XAUt0`, `EQANT`, `EQNVDA`, `EQSPY`, `EQQQQ`, `EQAAPL`, `EQAMZN`, `EQGOOG`, `EQMETA`, `EQMSFT`, `EQMU`) stay hidden on `/launch` until stocked with a fresh rate or given a live swap route | Linearly streamed pro-rata `O(1)` pull claims (`HardAssetDividendVault`) |
| **1** | **X Creator Vault** | Escrows creator fees to any `@handle` on X | Self-custodial wallet binding via EIP-712 attestation; 60-day unclaimed burn fallback |
| **2** | **50/50 Combo** | Splits creator fees `50%` to holder hard-asset dividends and `50%` to an X `@handle` | Both pull-claim vaults settle independently |
| **3** | **Buyback & Burn** | Uses `100%` of creator fees to buy the token from its own V4 pool and burn to `0x...dEaD` | Keeper-executed, fee-exempt, non-custodial execution on `LaunchHook` (zero withdraw path) |
| **4** | **Team / CTO Split** | Splits creator fees across 1–5 wallets totaling `100%` | Auto-delivered via permissionless `LaunchHook.pushTeamFees` (manual pull claims also available in `/portfolio` via `LaunchHook.claimTeamFees`) |
| **5** | **POUR Split (50/20/15/15)** | Paired with `KNTQ`: routes `50%` to `$POUR` buyback-and-burn (`PourBuybackVault`, buying `$POUR` directly with `KNTQ`), `20%` to `KNTQ` holder dividends (`HardAssetDividendVault`, zero swap), `15%` marketing wallet, `15%` treasury wallet | Immutable wallets receive `KNTQ` auto-delivered via permissionless `LaunchHook.pushTeamFees` (manual pull via `LaunchHook.claimTeamFees` in `/portfolio` also available); `KNTQ` dividends stream over 6h |

> **Filler Conversion Scope:** Assets routed through `HardAssetFiller` convert from `HYPE` and `USDC` pools and are offered on `/launch` only while stocked with a fresh on-chain rate (first wave: `UBTC`, `EQTSLA`, `EQSPCX`, `wNVDAx`, `wSPYx`, `wQQQx`).

## Fee Economics & Fairness

| Parameter | Configuration |
| :--- | :--- |
| **Launch Fee** | `0 HYPE` (gas only; fixed `1,000,000,000` token supply) |
| **Swap Fee Tiers** | `1.00%` · `2.00%` · `3.00%` · `5.00%` (creators may only lower fees post-launch, never raise) |
| **Protocol Fee** | Fixed `0.40%` (`40 bps`): split across `35%` `$POUR` buyback-and-burn (`0.14%`), `25%` instant on-chain referrer kickbacks (`0.10%`), `25%` treasury (`0.10%`), and `15%` Daily Buyback Arena pot (`0.06%` across **all pairs**; non-HYPE Arena shares accrue per quote asset and convert to `HYPE` in safe batches). Unreferred swaps split the `0.10%` referral share 50/50 between Arena and `$POUR` burn across all pairs. Direct same-wallet self-referrals are blocked; a second-wallet self-referral collects the `0.10%` referrer share for an effective `0.30%` protocol fee |
| **Anti-Sniper Shield** | Optional 15-minute launch decay (`99%` → base fee on buys) with rounding-up dust protection; `sniperExcess` routes 50/50 to the Daily Arena pot and `$POUR` burn on HYPE pools, and 100% to `$POUR` burn on non-HYPE pools (0% to token creator or holders) |
| **Daily Buyback Arena** | 24h UTC leaderboard funded by **all pairs** (non-HYPE quote shares accrue per asset and convert to `HYPE` in safe batches `>= 0.05 HYPE`, gas `<= 5%`, swept shortly before UTC midnight so eligible volume credits the closing day; small non-HYPE balances below the minimum roll into the next day's Arena; 24h permissionless fallback for both asset conversions and queued winner buybacks), settled via a permissionless 15-minute challenge window with strict anti-wash-trade payout caps (`≤ 50%` winning token converted HYPE fees, `≤ 20%` top-5 referrers) |
| **Montra CTO Migration** | Verified on-chain via `MontraRegistryAdapter` for a transparent `1.2x` Day-1 Arena ranking boost |

## Security & Immutability

- **Non-Upgradeable Contracts:** Zero UUPS/transparent proxies across the entire protocol. Liquidity positions lock permanently in `LaunchHook` with no withdraw or pause backdoors.
- **MEV & Flash-Loan Hardening:** Linear dividend reward streaming (`HardAssetDividendVault`), rounding-up Exact-In fee math (`LaunchHook`), bounded keeper clips with `HardAssetFiller` rate ceilings on normal conversions, bounded 24-hour emergency dividend fallback (`HardAssetDividendVault.emergencyConvertWithTwap`: 30-minute Uniswap V3 TWAP on V3 routes; stocked fresh `HardAssetFiller` when available or direct Uniswap V4 swap bounded by governance rate collars / V3 TWAP and max impact cap on V4 routes), and fee-exempt protocol buyback paths.
- **Privacy-First App & Infrastructure:** Zero analytics SDKs, zero tracking cookies, `localStorage`-only wallet state, `Referrer-Policy: no-referrer`, redacted API request logs, and self-hosted fonts.
- **Verification & Governance:** Two-step governance transfers (supporting plain-wallet launch with optional later handoff to a Safe multisig; `LaunchHook` treasury is immutable at deploy), optional `POUR_REQUIRE_SAFE=true` deployment gate, 24-hour timelocked OAuth attestor and dividend-vault keeper rotations (with instant emergency revoke), invariant fuzzing, and live Elysium fork dry-runs. See [SECURITY.md](SECURITY.md) to report vulnerabilities.

## Smart Contracts (`contracts/src/`)

| Contract | Purpose |
| :--- | :--- |
| `LaunchFactory.sol` | Deterministic `0x...901d` CREATE2 deployment, single-sided V4 LP minting, optional dev buy |
| `LaunchHook.sol` | Uniswap V4 hook enforcing swap fees, anti-sniper decay, ERC-6909 deferrals, fee-exempt buybacks, and on-chain Team/CTO & `POUR_SPLIT` fee splits (permissionless `pushTeamFees` auto-delivery + `claimTeamFees`) |
| `ZapRouter.sol` | Single-transaction native `HYPE` buy/sell router across all 10 live Elysium V4 direct quote assets (`HYPE`, `USDC`, `kHYPE`, `KNTQ`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`) |
| `MemeToken.sol` | Minimal EIP-1167 ERC-20 clone wired to `HardAssetDividendVault` balance hooks |
| `HardAssetDividendVault.sol` | Non-custodial streamed pro-rata hard-asset dividend accumulator & 24-hour emergency fallback converter (V3 TWAP / V4 collar-bounded) |
| `HardAssetFiller.sol` | Treasury-funded, rate-bounded hard-asset liquidity filler for thin-pool dividend conversions |
| `SocialFeeVault.sol` | EIP-712 X-handle fee escrow, permanent wallet binding, and 60-day expiry sweep |
| `ReferralVault.sol` | Same-block `25%` protocol fee kickback pull vault |
| `DailyArena.sol` | Trustless 24h UTC leaderboard, 15-minute challenge window, and anti-wash payout caps |
| `PourBuybackVault.sol` | Automated `$POUR` buyback-and-burn treasury vault (one-time permanent `setPourPoolOnce` instant pool lock, `15s` clip cooldown) |
| `AssetRegistry.sol` | Governance registry for the 22 canonical Elysium assets (10 live V4 direct quotes: `HYPE`, `USDC`, `kHYPE`, `KNTQ`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`; 22 dividend rewards), 90 Uniswap V4 conversion routes, and bounded price collars (`recenterCollarBounds`: max 20% center move, once per 24h, never widens) |
| `adapters/MontraRegistryAdapter.sol` | Trustless on-chain verification of Montra origin tokens for CTO migrations |
| `periphery/PourLens.sol` | Stateless single-RPC view aggregator for markets, dividends, portfolios, X vaults, and Arena state |

## Repository Layout

| Directory | Stack | Responsibility |
| :--- | :--- | :--- |
| [`contracts/`](contracts/) | Foundry · Solidity `0.8.28` | 13 smart contracts, unit/invariant fuzz suites, live Elysium fork scripts |
| [`packages/shared/`](packages/shared/) | TypeScript · Viem · Zod | Canonical Elysium config, typed ABIs, fee/arena math, EIP-712, `0x...901d` CREATE2 |
| [`services/indexer/`](services/indexer/) | Node 22 · Drizzle · Postgres | ~100 ms blocks Elysium event ingester, 11-table schema, adaptive log halving, atomic reorg rollback |
| [`services/api/`](services/api/) | Fastify 5 · WebSocket | REST + live WebSocket broadcaster, image validator, X OAuth2 PKCE attestor, salt reservation |
| [`services/keeper/`](services/keeper/) | TypeScript · Viem | Arena settlement, clipped dividend conversions, ERC-6909 flusher, `$POUR` buybacks |
| [`services/backend/`](services/backend/) | Node 22 · Combined Runtime | Unified production entrypoint running API, Indexer, and Keeper in one process with a shared Postgres pool and `/healthz` readiness probe |
| [`apps/web/`](apps/web/) | Next.js 15 · Wagmi · WebGL Hero Canvas | `pourmarkets.xyz` web app: Markets, Launch, Token Terminal, Portfolio, Arena, Fees, Claim, CTO, Docs |
| [`docs/`](docs/) | Markdown | Mainnet pre-TGE launch checklist and DEX/social metadata submission guides |

## Quickstart

### Smart Contracts

```bash
cd contracts
forge fmt --check
forge build --sizes
forge test -vv
```

### Monorepo Packages & Services (`pnpm` + Node 22)

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm run lint:opsec
```

### Web Frontend

```bash
pnpm --filter @pour/shared build
pnpm --filter @pour/web dev
```

### Local Docker Stack

Copy `.env.example` to `.env`, set your Elysium RPC endpoint and deployed contract addresses, then boot Postgres, `indexer`, `api`, `keeper`, and `web` on `http://localhost:3000`:

```bash
cp .env.example .env
docker compose up --build
```

## Documentation & Operations

- **User & Protocol Guide:** [pourmarkets.xyz/docs](https://pourmarkets.xyz/docs)
- **Mainnet Launch Runbook:** [docs/LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md)
- **DEX & Social Metadata Guide:** [docs/METADATA_SUBMISSION.md](docs/METADATA_SUBMISSION.md)
- **Vulnerability Disclosure:** [SECURITY.md](SECURITY.md)

## License

Released under the [MIT License](LICENSE).
