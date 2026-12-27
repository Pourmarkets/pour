# POUR Pre-TGE & Mainnet Launch Checklist

Complete operational checklist for deploying, verifying, and launching **POUR** across **Kinetiq Elysium Testnet (`99801`)** and **Kinetiq Elysium Mainnet (`99901`)**.

---

## 1. Pre-Deployment Configuration & Wallet Roles

### Mainnet (`99901`) Three-Wallet Setup
Mainnet deploys with three plain wallets by default (no Safe multisig required):
- **Deployer / Governance wallet:** broadcasts `DeployPour.s.sol` (`DEPLOYER_PRIVATE_KEY`) and serves as `POUR_GOVERNANCE`. Because `deployer == POUR_GOVERNANCE`, the deploy script executes the full governance setup (all 22 `AssetRegistry` configs, all 90 live Uniswap V4 dividend routes across 5 batches of 18, and all `HardAssetFiller` rate bounds) directly inside the deploy run. Setting the `$POUR` buyback pool uses a one-time permanent instant lock (`PourBuybackVault.setPourPoolOnce(pourToken, poolId)` — no 48-hour wait, `15s` buyback cooldown).
- **Treasury wallet (`POUR_TREASURY`):** receives protocol treasury fee share (auto-delivered via permissionless `LaunchHook.pushTeamFees`, with manual pull claims also available in `/portfolio` via `LaunchHook.claimTeamFees`) and `HardAssetFiller` quote proceeds, and funds `HardAssetFiller` directly via `FundFiller.s.sol`.
- **Operational Hot Wallets (Separate Keys Recommended for Production):** Instead of sharing a single hot key across all three roles, provision dedicated wallets for `POUR_KEEPER` (dividend conversions, filler rate updates within 15% per-update cap, `$POUR` buybacks, Daily Arena settlement), `POUR_OAUTH_ATTESTOR` (EIP-712 X-claim attestations), and `POUR_SALT_SIGNER` (pre-mined `0x...901d` salt reservations) so a compromise in one service cannot escalate across the others.
- **If a hot key leaks:** Rehearse both emergency revocations prior to mainnet go-live: call `SocialFeeVault.emergencyRevokeAttestor()` from `POUR_GOVERNANCE` to halt new X-handle attestations immediately (bound handles keep claiming via `claimBound`), and call `HardAssetDividendVault.emergencyRevokeKeeper()` from `POUR_GOVERNANCE` to halt keeper conversions immediately (the permissionless 24-hour `emergencyConvertWithTwap` fallback stays live). Rotate the compromised role to a fresh wallet, then call `scheduleAttestorRotation(newWallet)` / `proposeKeeper(newWallet)` and execute after the 24-hour timelock (`executeAttestorRotation` / `executeKeeperRotation`).

> **Recommended Safe Multisig Handoff (Before `$POUR` Launch):** Setting `POUR_REQUIRE_SAFE=true` opts into `>= 2-of-3` Safe v1.4.1 verification for `POUR_GOVERNANCE` and `POUR_TREASURY`. If launching initially with plain wallets, transfer governance across all governed contracts (`AssetRegistry`, `SocialFeeVault`, `HardAssetFiller`, `HardAssetDividendVault`, `PourBuybackVault`, `LaunchHook`, `LaunchFactory`) to a `>= 2-of-3` Safe using the built-in two-step `transferGovernance` -> `acceptGovernance` flow **before** launching `$POUR`. Note that `LaunchHook`'s `treasury` address is immutable and set once at deploy.

### Testnet (`99801`) Staging Gate
- Provision a dedicated **keyed RPC endpoint** (`ELYSIUM_TESTNET_RPC_URL` / `RPC_URL`) for `contracts`, `services/indexer`, `services/api`, and `services/keeper`.
- Configure `DEPLOYER_PRIVATE_KEY` and role addresses (`POUR_GOVERNANCE`, `POUR_TREASURY`, `POUR_KEEPER`, `POUR_OAUTH_ATTESTOR`, `POUR_SALT_SIGNER`; on testnet `99801` omitted role addresses default to the deployer).
- Confirm Testnet external dependencies (`POUR_POOL_MANAGER`, `POUR_SWAP_ROUTER_02`, `POUR_WHYPE`, `POUR_MONTRA_REGISTRY`) all have deployed bytecode on `99801`.

### Mainnet (`99901`) Deployment Checks (`DeployPour.s.sol`)
- **Role & Code Checks:** `DeployPour` rejects any zero role address, logs every resolved role with `(EOA)` or `(contract)`, and verifies deployed bytecode on `PoolManager`, `SwapRouter02`, `WHYPE`, and the Montra registry. Safe threshold checks (`_requireSafeThreshold`) run only when `POUR_REQUIRE_SAFE=true` (default `false`).
- **Trustless `MontraRegistryAdapter` Auto-Deployment:**
  - The canonical Elysium contract at `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` (`MontraProtocolDirectory`) is a key-value contract directory and does **not** implement `IMontraRegistry.isRegistered(address) -> bool` (selector `0xc3c5a547`).
  - `contracts/src/adapters/MontraRegistryAdapter.sol` bridges `LaunchFactory` to the live Montra Protocol Directory and Montra Lens (`tokenView(address)` + `isKnownHook(address)` verification) with zero admin keys.
  - When `POUR_MONTRA_REGISTRY` is omitted on Mainnet `99901`, `DeployPour.s.sol` automatically deploys `MontraRegistryAdapter` bound to `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` (or `POUR_MONTRA_DIRECTORY` if overridden) and enforces `_requireMontraRegistryInterface` via static-calling `isRegistered(address(1))`.
- **Stateless `PourLens` View Aggregator:**
  - `DeployPour.s.sol` also deploys `contracts/src/periphery/PourLens.sol`, batching token pool state (`StateLibrary.getSlot0` / `getLiquidity`), active anti-sniper fee decay, dividends, X-handle vaults, Daily Arena leaderboards, and account portfolios into single-RPC view calls.

---

## 2. Contract Deployment (`99801` -> `99901`) & Wiring Verification

### Canonical Elysium (`99901`) Infrastructure Defaults
| Component | Address |
| --- | --- |
| Uniswap V4 `PoolManager` | `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1` |
| Uniswap V3 `SwapRouter02` | `0x2d01411773c8C24805306E89A41F7855C3c4Fe65` |
| Uniswap V3 `UniswapV3Factory` | `0x1707327F626496A7b5b3872e7E4d2879Df7d7a9f` |
| `WHYPE` | `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` |
| Arachnid Deterministic Deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` |
| `Multicall3` | `0xcA11bde05977b3631167028862bE2a173976CA11` |
| Safe v1.4.1 L2 Singleton | `0x29fcB43b46531BcA003ddC8FCB67FFE91900C762` |
| Montra Protocol Directory | `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` |

### Deployment Steps
1. Dry-run deployment simulation against a fork of the target network:
   ```bash
   forge script script/DeployPour.s.sol:DeployPour --rpc-url "$RPC_URL" -vvvv
   ```
2. Broadcast on Testnet (`99801`) first, record all 12 deployed addresses (11 core contracts + `PourLens`, plus `MontraRegistryAdapter` on Mainnet), and run end-to-end launch, buy/sell zap, X claim, and arena smoke tests.
3. Broadcast on Mainnet (`99901`) using your configured role wallets (`POUR_GOVERNANCE` = deployer wallet, `POUR_TREASURY` = treasury wallet, and dedicated operational wallets for `POUR_KEEPER`, `POUR_OAUTH_ATTESTOR`, and `POUR_SALT_SIGNER` as recommended in Section 1; a single shared operational hot wallet is acceptable only for minimal staging or initial three-wallet bring-up; omitting `POUR_MONTRA_REGISTRY` auto-deploys `MontraRegistryAdapter` and `POUR_REQUIRE_SAFE` defaults to `false`):
   ```bash
   forge script script/DeployPour.s.sol:DeployPour --rpc-url "$ELYSIUM_RPC_URL" --broadcast --slow -vvvv
   ```
4. **Post-Deploy On-Chain Verification (Required Gate):** Immediately after Step 3, export the 13 deployed contract addresses (`POUR_MONTRA_REGISTRY`, `POUR_ASSET_REGISTRY`, `POUR_MEME_TOKEN_IMPL`, `POUR_REFERRAL_VAULT`, `POUR_SOCIAL_FEE_VAULT`, `POUR_HARD_ASSET_FILLER`, `POUR_HARD_ASSET_DIVIDEND_VAULT`, `POUR_DAILY_ARENA`, `POUR_POUR_BUYBACK_VAULT`, `POUR_LAUNCH_HOOK`, `POUR_LAUNCH_FACTORY`, `POUR_ZAP_ROUTER`, `POUR_LENS`) along with the three role addresses and run `VerifyDeployment.s.sol` read-only against the target RPC:
   ```bash
   forge script script/VerifyDeployment.s.sol:VerifyDeployment --rpc-url "$ELYSIUM_RPC_URL" -vv
   ```
   The script reads back every deployed contract's bytecode, `LaunchHook` permission flags, governance/keeper/treasury/attestor/salt-signer roles, cross-contract wiring, all 22 `AssetRegistry` configs (10 live V4 direct quotes + 12 reward-only assets), all 90 Uniswap V4 routes and their live pool liquidity, and all 40 `HardAssetFiller` rate bounds, failing loudly on any mismatch. Do not point services or the web app at the deployment until `VerifyDeployment` prints `=== POUR Deployment Verification PASSED ===`.
5. **Governance Setup (Applied Automatically When `deployer == POUR_GOVERNANCE`):** When deploying with the three-wallet setup (`POUR_GOVERNANCE` = deployer), `DeployPour` executes all governance setup calls on-chain inside Step 3 with no follow-up transactions needed. Only if you deploy with a separate external governance wallet or Safe (`deployer != POUR_GOVERNANCE`) must you execute the printed setup transactions from `POUR_GOVERNANCE` (once `$POUR` launches through `LaunchFactory`, call `PourBuybackVault.setPourPoolOnce(pourToken, poolId)` once to immediately and permanently lock buybacks with the `15s` cooldown):
   - **Tx 1:** `AssetRegistry.setAssetConfigsBatch(assets, configs)`: seeds all **22** canonical Tier 1-3 Elysium assets (`HYPE`, `KNTQ`, `USDC`, `kHYPE`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`, `EQAAPL`, `EQAMZN`, `EQGOOG`, `EQMETA`, `EQMSFT`, `EQMU`, `XAUt0`, `UETH`, `EQNVDA`, `EQANT`, `EQSPY`, `EQQQQ`).
   - **Tx 2-Tx 3:** `HardAssetFiller.setRateBounds` for `HYPE -> XAUt0` and `USDC -> XAUt0`.
   - **Tx 4-Tx 8:** `HardAssetFiller.setRateBounds` for `HYPE -> UETH`, `HYPE -> EQNVDA`, `HYPE -> EQANT`, `HYPE -> EQSPY`, and `HYPE -> EQQQQ`.
   - **Tx 9-Tx 13:** `HardAssetFiller.setRateBounds` for `USDC -> UETH`, `USDC -> EQNVDA`, `USDC -> EQANT`, `USDC -> EQSPY`, and `USDC -> EQQQQ`.
   - **Tx 14-Tx 18 (5 batches of 18 = 90 routes):** `AssetRegistry.setPairRoutesBatch(quotes, rewards, routes)` configures all 90 live 1-hop and 2-hop Uniswap V4 conversion routes across the 10 live quote assets (`HYPE`, `USDC`, `kHYPE`, `KNTQ`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`) with per-route `<1%` impact `maxClipQuote` caps.
   - **Tx 19-Tx 46:** `HardAssetFiller.setRateBounds` for Bitcoin (`UBTC`), core crypto (`KNTQ`, `kHYPE`), Tier-2 equities (`wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`), and Tier-3 equities (`EQAAPL`, `EQAMZN`, `EQGOOG`, `EQMETA`, `EQMSFT`, `EQMU`) from both `HYPE` and `USDC` (used for filler-only assets and optional V4 emergency fallback).
6. Configure any additional future Uniswap V4 or V3 routes via `AssetRegistry.setPairRoute(quote, reward, route)` if deep pools launch for additional pairs.
7. Optionally fund `HardAssetFiller` with Treasury inventory (see **Section 2b** below) for filler-only assets (`UETH`, Tier-3 equities) or optional V4 emergency fallback; V4-routed assets (`kHYPE`, `KNTQ`, `USDC`, `wSPYx`, `wNVDAx`, `wQQQx`, `EQSPCX`, `EQTSLA`, `UBTC`) swap automatically through Uniswap V4 with zero filler inventory.

### 2b. `HardAssetFiller` Inventory Operations
- **V4 Emergency Reserve Float:** While V4-routed main assets (`UBTC`, `EQTSLA`, `EQSPCX`, `wNVDAx`, `wSPYx`, `wQQQx`, `kHYPE`, `KNTQ`, `USDC`) swap automatically through Uniswap V4 during normal operation, operators should keep a small reserve float in `HardAssetFiller` for the live main assets so the permissionless 24-hour `emergencyConvertWithTwap` fallback remains actionable if a public V4 pool loses liquidity.
- **First-Wave Stocking (`contracts/script/FundFiller.s.sol`):** Stock the 6 live day-one main dividend assets (`UBTC`, `EQTSLA`, `EQSPCX`, `wNVDAx`, `wSPYx`, `wQQQx`) by setting `POUR_HARD_ASSET_FILLER`, `TREASURY_PRIVATE_KEY`, and per-asset token amounts (`FUND_UBTC`, `FUND_EQTSLA`, `FUND_EQSPCX`, `FUND_WNVDAX`, `FUND_WSPYX`, `FUND_WQQQX` in human token units, e.g. `0.05`, `2.5`; omit `FUND_XAUT0` while `XAUt0` has zero live supply on Elysium `99901`):
  ```bash
  # Direct mode from the plain treasury wallet (sends ERC-20 transfers directly):
  forge script script/FundFiller.s.sol:FundFiller --rpc-url "$ELYSIUM_RPC_URL" --broadcast -vv

  # Optional Safe output mode if using an external Treasury Safe later:
  # FUND_FILLER_PRINT_SAFE_TXS=true forge script script/FundFiller.s.sol:FundFiller --rpc-url "$ELYSIUM_RPC_URL" -vv
  ```
  Unstocked assets (0 balance) are automatically skipped by the keeper and never receive a published rate until funded.
- **Monitoring & Top-Ups:** `services/keeper` logs a low-stock warning whenever an asset's balance covers fewer than `FILLER_LOW_STOCK_DAYS` (default `3`) days of indexed `HardAssetFiller.Filled` volume (or when a main asset sits at `0` balance with no fills yet). The same figures are exposed read-only at `GET /v1/filler/status`. To top up any asset, re-run `FundFiller.s.sol` from the treasury wallet with only the target `FUND_*` variables set.
- **Quote Proceeds Go Directly to Treasury:** `HardAssetFiller` never retains `HYPE` or `USDC` paid in by dividend fills; `fillQuoteToAsset` forwards every quote payment directly to `POUR_TREASURY` atomically inside the fill transaction.
- **Withdrawing Idle Inventory:** To pull excess or idle stock back to `POUR_TREASURY` (or disable an asset), call `HardAssetFiller.withdrawInventory(tokenAddress, amount)` from `POUR_TREASURY`. Once an asset's balance reaches `0`, the keeper stops refreshing its rate automatically.

---

## 3. Blockscout `Exact match` Verification

All contract verifications on Elysium Blockscout MUST use the exact compiler profile in `contracts/foundry.toml`:

| Setting | Required Value |
| --- | --- |
| Solidity Version | `0.8.28` |
| EVM Version | `cancun` |
| Bytecode Hash | `ipfs` |
| Optimizer | `enabled = true`, `runs = 200` |
| IR Pipeline | `via_ir = true` |

Verify every deployed contract (`MontraRegistryAdapter`, `AssetRegistry`, `MemeToken`, `ReferralVault`, `SocialFeeVault`, `HardAssetFiller`, `HardAssetDividendVault`, `DailyArenaLib`, `DailyArena`, `PourBuybackVault`, `LaunchHookFeeRouter`, `LaunchHook`, `LaunchFactory`, `ZapRouter`, `PourLens`):

```bash
forge verify-contract \
  --chain-id 99901 \
  --verifier blockscout \
  --verifier-url "https://elysium.kinetiq.xyz/api/" \
  --compiler-version 0.8.28 \
  --num-of-optimizations 200 \
  --via-ir \
  --evm-version cancun \
  <DEPLOYED_ADDRESS> \
  src/<ContractFile>.sol:<ContractName> \
  --constructor-args $(cast abi-encode "constructor(...)" ...)
```

Confirm each Blockscout UI page displays **`Exact match`** (not `Partial match`) and exposes Read/Write contract tabs for permissionless user actions (`ZapRouter.buyExactHype`, `ZapRouter.sellExactMeme`, `HardAssetDividendVault.claim`, `SocialFeeVault.claimWithAttestation`, `SocialFeeVault.claimBound`, `ReferralVault.claim`, `DailyArena.proposeTokenWinner`, `DailyArena.proposeTopReferrer`, `DailyArena.finalizeEpoch`).

---

## 4. Backend, Keeper, Indexer & Web Production Readiness

### Keyed RPC & Environment Checks
- Confirm `NODE_ENV=production` services (`services/indexer`, `services/api`, `services/keeper`) point to a **keyed EVM RPC** (never public endpoints unless `ALLOW_PUBLIC_RPC=true` is explicitly intended for non-critical testing).
- Populate all `NEXT_PUBLIC_*_ADDRESS` (including `NEXT_PUBLIC_POUR_LENS_ADDRESS` from `DeployPour`'s `PourLens:` output), `NEXT_PUBLIC_CHAIN_ID`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_RPC_URL`, and `NEXT_PUBLIC_SITE_URL` variables prior to building `@pour/web` (`next build` inlines `NEXT_PUBLIC_*` at build time).
- Verify `/health` on `services/api`, WebSocket `/ws` live frames (`stats`, `arena`, `launches`, `token:<address>`), and Postgres schema synchronization (`services/indexer`).

### Vanity Salt Pool & Optional X OAuth2 PKCE
- Confirm `/v1/salts/stats` reports an active reserve of unused `0x...901d` salts for the live `(LaunchFactory, MemeToken)` pair and verify `/v1/salts/reserve` issues valid EIP-712 `SaltReservation` signatures.
- **Optional for Day-1 launch:** X OAuth2 credentials (`X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REDIRECT_URI`) can be added later without blocking launch; accrued X vault fees remain safely escrowed on-chain until configured. When enabled, confirm the X OAuth2 callback URL matches `X_REDIRECT_URI`, `SocialFeeVault.oauthAttestor()` matches `OAUTH_ATTESTOR_PRIVATE_KEY`, and authorize URL responses strictly resolve to `https://x.com/` or `https://twitter.com/`.

### Keeper Low-Gas `< 0.25 HYPE` Ops Alert Verification
- Set `TELEGRAM_OPS_BOT_TOKEN`, `TELEGRAM_OPS_CHAT_ID`, `LOW_GAS_THRESHOLD_HYPE=0.25`, and `LOW_GAS_ALERT_COOLDOWN_MS=1800000` in the `keeper` environment (`DRY_RUN=false` in live ops).
- Verify startup keeper gas check behavior (`services/keeper/src/alerts.ts`):
  1. Temporarily set a test threshold above current keeper balance on staging (or run `LowGasAlerter.checkBalance` in dry verification) and confirm Telegram receives `[POUR Keeper Ops] LOW GAS WARNING on chain <chainId>: <keeperAddress> has <balance> HYPE (< 0.25 HYPE)`.
  2. Top up keeper gas wallet above `0.25 HYPE` and confirm Telegram receives `[POUR Keeper Ops] RECOVERED on chain <chainId>`.
  3. Restore `LOW_GAS_THRESHOLD_HYPE=0.25` before mainnet go-live.

---

## 5. Day-1 Showcase Launch Checklist

- [ ] **Wallet & RPC Check:** Connect wallet on **Kinetiq Elysium (`99901`)** with live `RPC_URL` and confirm zero preview-mode banners appear in `apps/web`.
- [ ] **Vanity Salt Reservation:** Open `/launch` and confirm a fresh server-signed `0x...901d` EIP-712 salt reserves with an active expiration countdown.
- [ ] **Hard Asset Pair & Reward Selection:** Verify `/launch` offers all 10 live V4 direct-quote pairs (`HYPE`, `USDC`, `kHYPE`, `KNTQ`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`) when their on-chain V4 pools hold liquidity, and `VaultModeSelector` offers the pair asset plus all 9 other live V4-routed dividend assets with zero filler stock while hiding unstocked filler-only assets (`UETH`, `EQANT`, `EQNVDA`, `XAUt0`, Tier-3 equities) until funded with a fresh rate.
- [ ] **Dedicated `$POUR` Launch & Verification:** Launch `$POUR` from a dedicated **non-governance** wallet via `contracts/script/LaunchPour.s.sol` and verify the deployed pool, `POUR_SPLIT` routing, and buyback parameters via `contracts/script/VerifyPourLaunch.s.sol` before locking the pool permanently via `PourBuybackVault.setPourPoolOnce(pourToken, poolId)` (instant one-time lock, `15s` buyback cooldown).
- [ ] **Emergency Revoke Rehearsal:** On staging/testnet, rehearse `SocialFeeVault.emergencyRevokeAttestor()` and `HardAssetDividendVault.emergencyRevokeKeeper()` (plus `proposeKeeper` -> 24h wait -> `executeKeeperRotation` and `cancelKeeperProposal`).
- [ ] **POUR Split (Vault Mode 5) Verification:** Confirm launching with `VaultMode.POUR_SPLIT` requires `KNTQ` (`quoteAsset = LaunchFactory.pourQuoteAsset()`), two distinct non-zero wallets (`marketing != treasury`) at `1,500 bps` each, locks `dividendRewardAsset = KNTQ`, supports optional HYPE dev buy zap (`POUR_DEV_BUY_HYPE`), and routes creator fees `50%` to `PourBuybackVault` (buying back `$POUR` with `KNTQ`), `20%` to `HardAssetDividendVault` (`KNTQ` dividends, zero swap), `15%` to marketing, and `15%` to treasury (auto-delivered in `KNTQ` via permissionless `LaunchHook.pushTeamFees`, with manual pull claims also available in `/portfolio` via `LaunchHook.claimTeamFees`).
- [ ] **Launch + Metadata Image:** Execute `LaunchFactory.launch` (optional dev buy <= 10% supply / `100,000,000` tokens), confirm signed `PUT /v1/tokens/:addr/image` PNG/JPEG/WebP upload succeeds cleanly, and verify `/token/<address>` opens with immutable `imageUrl`.
- [ ] **Anti-Sniper Window Check:** During the initial 15-minute post-launch decay window, confirm `ZapTradePanel` displays the amber `Sniper Protection Active` badge with live decaying fee percentage and exact countdown.
- [ ] **Trade, Dividend, Social & Arena Flow:** Execute >= `0.25 HYPE` test swaps, verify `HardAssetDividendVault`, `ReferralVault`, and `SocialFeeVault` live balances update via indexer + `/ws`, and verify Daily Arena leaderboard tracking starts immediately.
- [ ] **404 & Security Headers:** Request a non-existent path (`/does-not-exist`) to confirm the 404 page renders with `Back home` and `See live markets`, and verify `X-Content-Type-Options: nosniff` + `X-Frame-Options: DENY` headers on all routes.

---

## 6. Deploy on Railway

POUR is structured to run within Railway's 3-service Free Plan (`postgres`, `backend`, `web`) using `services/backend/railway.json` and `apps/web/railway.json`.

### Service Layout & Deploy Order
1. **`postgres` (Railway PostgreSQL):** Provision first. Copy the internal/public `DATABASE_URL` reference into `backend`.
2. **Database Migrations:** Run the Drizzle schema push against the Railway Postgres instance once `DATABASE_URL` is available:
   ```bash
   DATABASE_URL="<RAILWAY_DATABASE_URL>" pnpm --filter @pour/indexer db:push
   ```
3. **`backend` (`services/backend/Dockerfile` + `services/backend/railway.json`):** Runs API, Indexer, and Keeper inside one Node 22 process (`--max-old-space-size=320`) with a shared Postgres pool (`max: 6`), shared viem client per RPC URL, and `/healthz` readiness check (DB + RPC).
   - **Pre-launch (before mainnet contracts deploy):** `NODE_ENV=production`, `CHAIN_ID=99901`, `DATABASE_URL` (linked from `postgres`), `RPC_URL`, `ALLOW_PUBLIC_RPC`, `ALLOW_UNCONFIGURED_CONTRACTS=true`, `CORS_ORIGINS`, `TRUST_PROXY=1`, `BACKEND_RUN_API=true`, `BACKEND_RUN_INDEXER=false`, `BACKEND_RUN_KEEPER=false`. Leave all contract address variables and private keys empty.
   - **Mainnet go-live:** Add `START_BLOCK`, `POOL_MANAGER_ADDRESS`, `ASSET_REGISTRY_ADDRESS`, `MEME_TOKEN_IMPL_ADDRESS`, `REFERRAL_VAULT_ADDRESS`, `SOCIAL_FEE_VAULT_ADDRESS`, `HARD_ASSET_FILLER_ADDRESS`, `HARD_ASSET_DIVIDEND_VAULT_ADDRESS`, `DAILY_ARENA_ADDRESS`, `POUR_BUYBACK_VAULT_ADDRESS`, `LAUNCH_HOOK_ADDRESS`, `LAUNCH_FACTORY_ADDRESS`, `ZAP_ROUTER_ADDRESS`, `POUR_TOKEN_ADDRESS`, plus secrets added by hand (`KEEPER_PRIVATE_KEY`, `SALT_SIGNER_PRIVATE_KEY`, `OAUTH_ATTESTOR_PRIVATE_KEY`, optional day-one `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REDIRECT_URI`, optional `TELEGRAM_OPS_BOT_TOKEN`, `TELEGRAM_OPS_CHAT_ID`), set `ALLOW_UNCONFIGURED_CONTRACTS=false`, `ALLOW_PUBLIC_RPC=false` (with keyed `RPC_URL`), `DRY_RUN=false`, and enable `BACKEND_RUN_INDEXER=true`, `BACKEND_RUN_KEEPER=true`.
4. **`web` (`apps/web/Dockerfile` + `apps/web/railway.json`):** Next.js standalone server honoring Railway's `PORT` and reading API/WS URLs strictly from env.
   - **Pre-launch:** `NEXT_PUBLIC_APP_LIVE=false`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_CHAIN_ID=99901`, `NEXT_PUBLIC_API_URL` (optional). Home (`/`), Fees (`/fees`), and Docs (`/docs`, `/docs/[slug]`) stay live while `/markets`, `/launch`, `/arena`, `/claim`, `/cto`, `/portfolio`, `/token/[address]`, and wallet actions render an "Opening soon" gate (`OpeningSoonGate`) with zero Pour contract RPC calls.
   - **Mainnet go-live:** Set `NEXT_PUBLIC_APP_LIVE=true`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` (optional, derived from API URL), `NEXT_PUBLIC_RPC_URL`, `NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS`, `NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS`, `NEXT_PUBLIC_ZAP_ROUTER_ADDRESS`, `NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS`, `NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS`, `NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS`, `NEXT_PUBLIC_DAILY_ARENA_ADDRESS`, `NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS`, `NEXT_PUBLIC_POUR_LENS_ADDRESS`, then redeploy so Next.js bakes them into the bundle.

### Isolating the Keeper / Upgrading to Hobby Plan
To isolate hot keys and prevent CPU/memory spikes on the public API, run the keeper as a **dedicated Railway service** (`BACKEND_RUN_API=false`, `BACKEND_RUN_INDEXER=false`, `BACKEND_RUN_KEEPER=true`) so `KEEPER_PRIVATE_KEY` is never loaded in the HTTP API process (`OAUTH_ATTESTOR_PRIVATE_KEY` and `SALT_SIGNER_PRIVATE_KEY` stay solely on the API service; optionally set `DISABLE_ONDEMAND_SALT_MINING=true` on the API service once the pre-mined pool is populated). When traffic grows past Free Plan limits (512 MB RAM / 1 vCPU / idle sleep), upgrade to Railway Hobby and split all three services from the same image using only environment toggles:
- **API service:** `BACKEND_RUN_API=true`, `BACKEND_RUN_INDEXER=false`, `BACKEND_RUN_KEEPER=false`
- **Indexer service:** `BACKEND_RUN_API=false`, `BACKEND_RUN_INDEXER=true`, `BACKEND_RUN_KEEPER=false`
- **Keeper service:** `BACKEND_RUN_API=false`, `BACKEND_RUN_INDEXER=false`, `BACKEND_RUN_KEEPER=true`

