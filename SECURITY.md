# Security Policy

## Architecture & Trust Model

POUR is designed around an immutable, walk-away smart contract architecture on Kinetiq Elysium (Chain ID `99901`):

- **Non-Upgradeable Core & Modules:** Launched `MemeToken` clones, `LaunchHook`, `LaunchFactory`, `ZapRouter`, liquidity locks, fee vaults, `PourPredict`, `PourAlphaVault`, and `PourAlphaVaultFactory` are all immutable with zero proxy upgrade hooks, zero emergency pause switches, and zero admin fund-drain paths.
- **Non-Custodial Settlement & Claims:** User dividend claims, referral claims, social handle fee claims, Daily Arena settlement, 24-hour emergency dividend/Arena conversion fallbacks, `PourPredict` checkpoint challenges/finalization/claims, and `PourAlphaVault` 48-hour pro-rata escape hatches (`emergencyProRataRedeem`) all operate permissionlessly on-chain.
- **Scoped Execution & Hard Guardrails:**
  - Protocol buybacks (`PourBuybackVault` and `LaunchHook` Mode 3 buyback-and-burn) are strictly non-custodial with zero withdraw path and on-chain collar/TWAP slippage floors.
  - `PourPredict` reads Uniswap V4 `PoolManager` ticks directly with zero off-chain price oracles, enforcing 3-checkpoint sustained hold (Milestones), 3-sample median ticks (Token Battles), and `SqrtPriceMath` LP-depth pot caps.
  - `PourAlphaVault` enforces mechanical `[AI]` operator separation (`operator != manager`), zero-custody scoped V4 trading, `<= 25%` single-token concentration caps, a `-15%` daily drawdown circuit breaker, `10x` manager skin-in-the-game caps, and flat-only realized High-Water Mark performance fees.
- **Explicit Scope:** All protocol contracts under `contracts/src/` deployed to Kinetiq Elysium (`99901`) are in scope. Third-party dependencies (`contracts/lib/`), frontend clients, `@pour/agent-sdk`, and off-chain indexers are tracked separately unless they impact on-chain fund safety or EIP-712 signature verification.

## Reporting a Vulnerability

Please report suspected smart contract or cryptographic vulnerabilities privately to:

- **Email:** `security@pourmarkets.xyz`

Include the following details so the engineering team can reproduce and triage the report promptly:

1. Affected contract(s), function(s), and commit hash or deployed Elysium address.
2. Clear description of the vulnerability class, preconditions, and potential impact.
3. Minimal Foundry proof-of-concept test or reproduction steps.

Do not open public GitHub issues, pull requests, or social posts for undisclosed vulnerabilities.

## Disclosure Process

- We acknowledge reports within 24 hours and provide an initial severity assessment within 72 hours.
- Because deployed contracts are immutable, verified findings are triaged for immediate mitigation on new deployments, operational safeguards (such as frontend/keeper protections where applicable), and coordinated public disclosure once mitigations are in place.
