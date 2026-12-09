# POUR

Hard-asset social token launchpad on Kinetiq Elysium (`99901`).

## Overview

POUR launches tokens directly into permanently locked Uniswap V4 liquidity pools on Elysium with deterministic `0x...901d` contract addresses, native `HYPE` 1-click zap routing, and composable fee vaults:

- **Hard-Asset Dividend Vault:** Routes swap fees into 20+ on-chain real-world and crypto assets (Gold, Silver, SpaceX, tokenized equities, `kHYPE`, `UBTC`, `USDC`) distributed pro-rata on-chain (`O(1)` pull claims).
- **Social X-Handle Escrow:** Routes creator fees to any verified X handle via EIP-712 OAuth attestation with permanent self-custodial wallet binding and a 60-day unclaimed burn fallback.
- **Instant Web Referral Kickbacks:** Credits `25%` of protocol fees (`10 bps`) on-chain to referrers in the same block.
- **Daily `HYPE` Buyback Arena:** Allocates `15%` of protocol fees from native `HYPE` pools to a 24h UTC leaderboard settled via a trustless 15-minute challenge window and `<= 50%` / `<= 20%` anti-wash-trade payout caps.

## Repository Structure

```text
contracts/          Foundry Solidity 0.8.28 smart contracts, invariant fuzzers, and Elysium fork tests
packages/shared/    Canonical Elysium chain config, typed ABIs, fee/arena math, EIP-712, and 0x...901d CREATE2 utilities
services/indexer/   108ms Elysium event ingester, 11-table Drizzle Postgres schema, adaptive -32005 halving, and atomic reorg rollback
services/api/       Fastify 5 REST + WebSocket hub, cursor pagination, magic-byte image guard, X OAuth2 PKCE attestor, and salt reservation service
services/keeper/    Clipped dividend conversions, O(1) ERC-6909 flusher, Daily Arena settlement, $POUR burns, on-chain V3/V4 quoter, and low-gas ops alerts
apps/               Next.js web application
```

## Development & Verification

### Smart Contracts (Foundry)

```bash
cd contracts
forge fmt --check
forge build --sizes
forge test -vv
```

### Backend & Shared Packages (`pnpm` + Node 22)

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm run lint:opsec
```

### Local Docker Stack

Copy `.env.example` to `.env`, configure your RPC endpoint and deployed contract addresses, then start PostgreSQL and all services:

```bash
docker compose up --build
```

## License

MIT
