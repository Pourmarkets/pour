# Security Policy

## Architecture & Trust Model

POUR is designed around an immutable, walk-away smart contract architecture on Kinetiq Elysium (Chain ID `99901`):

- **Non-Upgradeable Core:** Launched token contracts, pool hook logic, liquidity locks, and fee vaults are immutable and contain no proxy upgrade hooks, emergency pause switches, or admin fund-drain paths.
- **Permissionless Settlement:** Dividend distribution, buyback execution, referral claims, social handle fee claims, and daily arena settlement operate on-chain without custodian control over user balances.
- **Explicit Scope:** Core contracts under `contracts/src/` deployed to Kinetiq Elysium (`99901`) are in scope. Third-party dependencies (`contracts/lib/`), frontend clients, and off-chain indexers are tracked separately unless they impact on-chain fund safety or EIP-712 signature verification.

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
- Because deployed core contracts are immutable, verified findings are triaged for immediate mitigation on new deployments, operational safeguards (such as frontend/keeper protections where applicable), and coordinated public disclosure once mitigations are in place.
