# POUR

[![Contracts CI](https://github.com/Pourmarkets/pour/actions/workflows/contracts-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/contracts-ci.yml)
[![Services CI](https://github.com/Pourmarkets/pour/actions/workflows/services-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/services-ci.yml)
[![Web CI](https://github.com/Pourmarkets/pour/actions/workflows/web-ci.yml/badge.svg)](https://github.com/Pourmarkets/pour/actions/workflows/web-ci.yml)

Hard-asset social token launchpad on Kinetiq Elysium (`99901`).

## Overview

POUR launches tokens directly into permanently locked Uniswap V4 liquidity pools on Elysium with deterministic `0x...901d` contract addresses, native `HYPE` 1-click zap routing, and composable fee vaults:

- **Hard-Asset Dividend Vault:** Routes swap fees into 15+ on-chain real-world and crypto assets (SpaceX `EQSPCX`, NVIDIA `wNVDAx`, Tesla `EQTSLA`, `UBTC`, `kHYPE`, `USDC`, plus S&P/Nasdaq ETFs and equities) distributed pro-rata on-chain (`O(1)` pull claims).
- **Social X-Handle Escrow:** Routes creator fees to any verified X handle via EIP-712 OAuth2 PKCE attestation with permanent self-custodial wallet binding and a 60-day unclaimed burn fallback.
- **Instant Web Referral Kickbacks:** Credits `25%` of protocol fees (`10 bps`) on-chain to referrers in the same block.
- **Daily `HYPE` Buyback Arena:** Allocates `15%` of protocol fees from native `HYPE` pools to a 24h UTC leaderboard settled via a trustless 15-minute challenge window and `<= 50%` / `<= 20%` anti-wash-trade payout caps.
- **Periphery & Adapters:** Includes `MontraRegistryAdapter` (trustless live Montra token verification for verified CTO launches) and `PourLens` (stateless single-RPC view aggregator for pools, dividends, portfolios, X vaults, and Daily Arena snapshots).

## Repository Structure

```text
contracts/          Foundry Solidity 0.8.28 smart contracts (11 core contracts, MontraRegistryAdapter, PourLens), invariant fuzzers, and live Elysium fork tests
packages/shared/    Canonical Elysium chain config, typed ABIs, fee/arena math, EIP-712, and 0x...901d CREATE2 utilities
services/indexer/   108ms Elysium event ingester, 11-table Drizzle Postgres schema, adaptive -32005 halving, and atomic reorg rollback
services/api/       Fastify 5 REST + WebSocket hub, cursor pagination, magic-byte image guard, X OAuth2 PKCE attestor, and salt reservation service
services/keeper/    Clipped dividend conversions, O(1) ERC-6909 flusher, Daily Arena settlement, $POUR burns, on-chain V3/V4 quoter, and low-gas ops alerts
apps/web/           Next.js 15 Light-First Sunlit Foundry web app (Explore, 0 HYPE Launch Wizard, Token Terminal, X Claim Vaults, Montra CTO Migrate, Daily Arena, 404)
docs/               Mainnet pre-TGE launch checklist and DEX/social metadata submission guides
```

## Development & Verification

### Smart Contracts (Foundry)

```bash
cd contracts
forge fmt --check
forge build --sizes
forge test -vv
```

### Monorepo Packages & Backend Services (`pnpm` + Node 22)

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm run lint:opsec
```

### Web Frontend (`@pour/web`)

```bash
pnpm --filter @pour/shared build
pnpm --filter @pour/web dev
pnpm --filter @pour/web lint
pnpm --filter @pour/web typecheck
pnpm --filter @pour/web test
pnpm --filter @pour/web build
```

### Local Docker Stack

Copy `.env.example` to `.env`, configure your RPC endpoint, deployed contract addresses, and `NEXT_PUBLIC_*` settings, then start PostgreSQL, `indexer`, `api`, `keeper`, and `web` (on port `3000`):

```bash
docker compose up --build
```

## Operations & Launch Docs

- Pre-TGE Testnet -> Mainnet deployment, `IMontraRegistry` adapter, Blockscout `Exact match`, and keeper `< 0.25 HYPE` alert verification: [docs/LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md)
- DEX Screener, GeckoTerminal, GMGN, and OpenGraph/X Card metadata verification: [docs/METADATA_SUBMISSION.md](docs/METADATA_SUBMISSION.md)

## License

MIT
