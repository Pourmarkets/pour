# POUR

Hard-asset social token launchpad on Kinetiq Elysium (`99901`).

## Overview

POUR launches tokens directly into permanently locked Uniswap V4 liquidity pools on Elysium with deterministic `0x...901d` contract addresses, native `HYPE` 1-click zap routing, and composable fee vaults:

- **Hard-Asset Dividend Vault:** Routes swap fees into 20+ on-chain real-world and crypto assets (Gold, Silver, SpaceX, tokenized equities, `kHYPE`, `UBTC`, `USDC`) distributed pro-rata on-chain (`O(1)` pull claims).
- **Social X-Handle Escrow:** Routes creator fees to any verified X handle via EIP-712 OAuth attestation with permanent self-custodial wallet binding and a 60-day unclaimed burn fallback.
- **Instant Web Referral Kickbacks:** Credits `25%` of protocol fees (`10 bps`) on-chain to referrers in the same block.
- **Daily `HYPE` Buyback Arena:** Allocates `15%` of protocol fees from native `HYPE` pools to a 24h UTC leaderboard settled via a trustless 15-minute challenge window and a `<= 50%` anti-wash-trade payout cap.

## Repository Structure

```text
contracts/   Foundry Solidity 0.8.28 smart contracts, invariant fuzzers, and Elysium fork tests
packages/    Shared chain configuration, ABIs, and fee accounting math
services/    Elysium 108ms indexer, REST/WebSocket API, and automated vault keeper
apps/        Next.js web application
```

## License

MIT
