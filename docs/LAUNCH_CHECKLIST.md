# POUR Pre-TGE & Mainnet Launch Checklist

Complete operational checklist and live status tracker for deploying, verifying, and operating **POUR** across **Kinetiq Elysium Testnet (`99801`)** and **Kinetiq Elysium Mainnet (`99901`)**.

---

## 0. Current Mainnet Status Snapshot (`99901`)

| Layer / Milestone | Status | Notes |
| --- | --- | --- |
| Core Launchpad Suite (v5 — 13 contracts incl. `LaunchFactory`, `LaunchHook`, `ZapRouter`, `PourBuybackVault`, `PourLens`, `MontraRegistryAdapter`) | **LIVE & VERIFIED** | Exact Match on Blockscout; `VerifyDeployment.s.sol` passed; `setPourPoolOnce` (`15s` burn cooldown) + `pushTeamFees` active |
| `PourPredict` (Zero-Oracle V4 Milestone & Token Battle Markets) | **LIVE & VERIFIED** | Exact Match on Blockscout; wired into `v5` Railway `backend` & `web` (`/token` Predict tab + `/arena` Token Battles) |
| `KNTQ` Alpha Vaults (`PourAlphaVault` EIP-1167 impl + `PourAlphaVaultFactory` + `@pour/agent-sdk`) | **LIVE & VERIFIED** | Exact Match on Blockscout; live E2E mainnet proof completed (creation, guardrails, keeper deposit settlement, V4 buy/sell); live on `/vaults` |
| Unified Multi-Deployment Indexer, Real-Time WS & Multicall3 Web Terminal | **LIVE** | All active deployments indexed at `0` lag (`/healthz` `freshnessState: "live"`); `0ms` WS swap prepend; zero public-RPC pre-trade simulation |
| Official `$POUR / KNTQ` TGE (`LaunchPour.s.sol` -> `SetPourPool.s.sol` -> `VerifyPourLaunch.s.sol`) | **IN PROGRESS** | Scripts & fork tests ready; awaiting final non-governance launcher, marketing, and treasury wallet confirmation |
| External Screener Verification (GMGN, DEX Screener, GeckoTerminal) | **IN PROGRESS** | Submission packet prepared with v5 `PoolKey` (`fee=0`, `tickSpacing=200`), Topic0 hashes, and all 10 quote decimals |
| X OAuth2 Live Binding & Telegram Ops Alerts | **IN PROGRESS** | Code live; X OAuth credentials and `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` to be finalized in Railway |
| External Security Audit & Safe Multisig Handoff | **UPCOMING** | Full third-party audit + two-step `transferGovernance` -> `acceptGovernance` to `>= 2-of-3` Safe |
| `Pour Credit` (Zero-Liquidation LP-Floor Borrowing) | **UPCOMING** | Gated until `$POUR` and `>= 3` flagship pools sustain `>= 50,000 KNTQ` active V4 LP depth |

---

## 1. Pre-Deployment Configuration & Wallet Roles

### Mainnet (`99901`) Three-Wallet Setup
Mainnet deploys with three plain wallets by default (no Safe multisig required):
- **Deployer / Governance wallet:** broadcasts `DeployPour.s.sol`, `DeployPredict.s.sol`, and `DeployAlphaVaults.s.sol` (`DEPLOYER_PRIVATE_KEY`) and serves as `POUR_GOVERNANCE`. Because `deployer == POUR_GOVERNANCE`, `DeployPour.s.sol` executes the full governance setup (all 22 `AssetRegistry` configs, all 90 live Uniswap V4 dividend routes across 5 batches of 18, and all `HardAssetFiller` rate bounds) directly inside the deploy run. Setting the `$POUR` buyback pool uses a one-time permanent instant lock (`PourBuybackVault.setPourPoolOnce(pourToken, poolId)` — no 48-hour wait, `15s` buyback cooldown).
- **Treasury wallet (`POUR_TREASURY`):** receives protocol treasury fee share (auto-delivered via permissionless `LaunchHook.pushTeamFees`, with manual pull claims also available in `/portfolio` via `LaunchHook.claimTeamFees`), `PourPredict` battle protocol fees, and `HardAssetFiller` quote proceeds, and funds `HardAssetFiller` directly via `FundFiller.s.sol`.
- **Operational Hot Wallets (Separate Keys Recommended for Production):** Provision dedicated wallets for `POUR_KEEPER` (dividend conversions, filler rate updates within 15% per-update cap, `$POUR` buybacks, Daily Arena settlement, `pushTeamFees`, `PourPredict` checkpointing/finalization, and `PourAlphaVault` flat settlement/harvesting), `POUR_OAUTH_ATTESTOR` (EIP-712 X-claim attestations), and `POUR_SALT_SIGNER` (pre-mined `0x...901d` salt reservations) so a compromise in one service cannot escalate across the others.
- **If a hot key leaks:** Rehearse both emergency revocations prior to mainnet go-live: call `SocialFeeVault.emergencyRevokeAttestor()` from `POUR_GOVERNANCE` to halt new X-handle attestations immediately (bound handles keep claiming via `claimBound`), and call `HardAssetDividendVault.emergencyRevokeKeeper()` from `POUR_GOVERNANCE` to halt keeper conversions immediately (the permissionless 24-hour `emergencyConvertWithTwap` fallback stays live). Rotate the compromised role to a fresh wallet, then call `scheduleAttestorRotation(newWallet)` / `proposeKeeper(newWallet)` and execute after the 24-hour timelock (`executeAttestorRotation` / `executeKeeperRotation`).

> **Recommended Safe Multisig Handoff:** Setting `POUR_REQUIRE_SAFE=true` opts into `>= 2-of-3` Safe v1.4.1 verification for `POUR_GOVERNANCE` and `POUR_TREASURY`. When transitioning from plain wallets, transfer governance across all governed contracts (`AssetRegistry`, `SocialFeeVault`, `HardAssetFiller`, `HardAssetDividendVault`, `PourBuybackVault`, `LaunchHook`, `LaunchFactory`, `PourPredict`, `PourAlphaVaultFactory`) to a `>= 2-of-3` Safe using the built-in two-step `transferGovernance` -> `acceptGovernance` flow. Note that `LaunchHook`'s `treasury` address is immutable and set once at deploy.

### Testnet (`99801`) Staging Gate
- Provision a dedicated **keyed RPC endpoint** (`ELYSIUM_TESTNET_RPC_URL` / `RPC_URL`) for `contracts`, `services/indexer`, `services/api`, and `services/keeper`.
- Configure `DEPLOYER_PRIVATE_KEY` and role addresses (`POUR_GOVERNANCE`, `POUR_TREASURY`, `POUR_KEEPER`, `POUR_OAUTH_ATTESTOR`, `POUR_SALT_SIGNER`; on testnet `99801` omitted role addresses default to the deployer).
- Confirm Testnet external dependencies (`POUR_POOL_MANAGER`, `POUR_SWAP_ROUTER_02`, `POUR_WHYPE`, `POUR_MONTRA_REGISTRY`) all have deployed bytecode on `99801`.

### Mainnet (`99901`) Deployment Checks (`DeployPour.s.sol`)
- **Role & Code Checks:** `DeployPour` rejects any zero role address, logs every resolved role with `(EOA)` or `(contract)`, and verifies deployed bytecode on `PoolManager`, `SwapRouter02`, `UniswapV3Factory`, `WHYPE`, and the migration registry. Safe threshold checks (`_requireSafeThreshold`) run only when `POUR_REQUIRE_SAFE=true` (default `false`).
- **Trustless `MontraRegistryAdapter` Auto-Deployment:**
  - The canonical Elysium contract at `0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7` (`MontraProtocolDirectory`) is a key-value contract directory and does **not** implement `IMontraRegistry.isRegistered(address) -> bool` (selector `0xc3c5a547`).
  - `contracts/src/adapters/MontraRegistryAdapter.sol` bridges `LaunchFactory` to the live Protocol Directory and Lens (`tokenView(address)` + `isKnownHook(address)` verification) with zero admin keys.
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

### Core Suite Deployment Steps
1. Dry-run deployment simulation against a fork of the target network:
   ```bash
   forge script script/DeployPour.s.sol:DeployPour --rpc-url "$RPC_URL" -vvvv
   ```
2. Broadcast on Testnet (`99801`) first, record all deployed addresses, and run end-to-end launch, buy/sell zap, X claim, and arena smoke tests.
3. Broadcast on Mainnet (`99901`) using your configured role wallets:
   ```bash
   forge script script/DeployPour.s.sol:DeployPour --rpc-url "$ELYSIUM_RPC_URL" --broadcast --slow -vvvv
   ```
4. **Post-Deploy On-Chain Verification (Required Gate):** Export the 13 core contract addresses (`POUR_MONTRA_REGISTRY`, `POUR_ASSET_REGISTRY`, `POUR_MEME_TOKEN_IMPL`, `POUR_REFERRAL_VAULT`, `POUR_SOCIAL_FEE_VAULT`, `POUR_HARD_ASSET_FILLER`, `POUR_HARD_ASSET_DIVIDEND_VAULT`, `POUR_DAILY_ARENA`, `POUR_POUR_BUYBACK_VAULT`, `POUR_LAUNCH_HOOK`, `POUR_LAUNCH_FACTORY`, `POUR_ZAP_ROUTER`, `POUR_LENS`) plus role addresses and run `VerifyDeployment.s.sol`:
   ```bash
   forge script script/VerifyDeployment.s.sol:VerifyDeployment --rpc-url "$ELYSIUM_RPC_URL" -vv
   ```
   Do not point services or the web app at the deployment until `VerifyDeployment` prints `=== POUR Deployment Verification PASSED ===`.
5. **Additive Ecosystem Modules (Zero Edits to Core Suite):**
   - **Phase 1 — `PourPredict`:** Deploy via `contracts/script/DeployPredict.s.sol` (wired to live `PoolManager`, `LaunchHook`, `AssetRegistry`, `PourBuybackVault`, `KNTQ`, `POUR_GOVERNANCE`, `POUR_TREASURY`) and verify Exact Match on Blockscout.
   - **Phase 2 — `KNTQ` Alpha Vaults:** Deploy `PourAlphaVault` (EIP-1167 implementation) + `PourAlphaVaultFactory` via `contracts/script/DeployAlphaVaults.s.sol` (wired to live `PoolManager`, `LaunchHook`, `HardAssetDividendVault`, `PourBuybackVault`, `KNTQ`, `POUR_GOVERNANCE`) and verify both Exact Match on Blockscout.
6. **Governance Setup (Applied Automatically When `deployer == POUR_GOVERNANCE`):** When deploying with the three-wallet setup (`POUR_GOVERNANCE` = deployer), `DeployPour` executes all governance setup calls on-chain inside Step 3 with no follow-up transactions needed:
   - All **22** canonical Tier 1-3 Elysium assets in `AssetRegistry` (10 live V4 direct quotes + 12 reward-only assets).
   - All **90** live 1-hop and 2-hop Uniswap V4 conversion routes across the 10 live quote assets with per-route `<1%` impact `maxClipQuote` caps.
   - All **40+** `HardAssetFiller` rate bounds (with bounded `±20% / 24h` governance collar recentering for assets without a V3 TWAP pool).
7. Optionally fund `HardAssetFiller` with Treasury inventory (see **Section 2b** below) for filler-only assets (`UETH`, Tier-3 equities) or optional V4 emergency fallback; V4-routed assets (`kHYPE`, `KNTQ`, `USDC`, `wSPYx`, `wNVDAx`, `wQQQx`, `EQSPCX`, `EQTSLA`, `UBTC`) swap automatically through Uniswap V4 with zero filler inventory.

### 2b. `HardAssetFiller` Inventory Operations
- **V4 Emergency Reserve Float:** While V4-routed main assets (`UBTC`, `EQTSLA`, `EQSPCX`, `wNVDAx`, `wSPYx`, `wQQQx`, `kHYPE`, `KNTQ`, `USDC`) swap automatically through Uniswap V4 during normal operation, operators may keep a small reserve float in `HardAssetFiller` so the permissionless 24-hour `emergencyConvertWithTwap` fallback can fill directly if a public V4 pool loses liquidity.
- **First-Wave Stocking (`contracts/script/FundFiller.s.sol`):** Stock the 6 live day-one main dividend assets (`UBTC`, `EQTSLA`, `EQSPCX`, `wNVDAx`, `wSPYx`, `wQQQx`) by setting `POUR_HARD_ASSET_FILLER`, `TREASURY_PRIVATE_KEY`, and per-asset token amounts (`FUND_UBTC`, `FUND_EQTSLA`, `FUND_EQSPCX`, `FUND_WNVDAX`, `FUND_WSPYX`, `FUND_WQQQX` in human token units; omit `FUND_XAUT0` while `XAUt0` has zero live supply on Elysium `99901`):
  ```bash
  forge script script/FundFiller.s.sol:FundFiller --rpc-url "$ELYSIUM_RPC_URL" --broadcast -vv
  ```
- **Monitoring & Top-Ups:** `services/keeper` logs a low-stock warning whenever an asset's balance covers fewer than `FILLER_LOW_STOCK_DAYS` (default `3`) days of indexed `HardAssetFiller.Filled` volume. The same figures are exposed read-only at `GET /v1/filler/status`.
- **Quote Proceeds Go Directly to Treasury:** `HardAssetFiller` never retains `HYPE` or `USDC` paid in by dividend fills; `fillQuoteToAsset` forwards every quote payment directly to `POUR_TREASURY` atomically inside the fill transaction.
- **Withdrawing Idle Inventory:** Call `HardAssetFiller.withdrawInventory(tokenAddress, amount)` from `POUR_TREASURY`. Once an asset's balance reaches `0`, the keeper stops refreshing its rate automatically.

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

Verify every deployed contract (`MontraRegistryAdapter`, `AssetRegistry`, `MemeToken`, `ReferralVault`, `SocialFeeVault`, `HardAssetFiller`, `HardAssetDividendVault`, `DailyArenaLib`, `DailyArena`, `PourBuybackVault`, `LaunchHookFeeRouter`, `LaunchHook`, `LaunchFactory`, `ZapRouter`, `PourLens`, `PourPredict`, `PourAlphaVault`, `PourAlphaVaultFactory`):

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

Confirm each Blockscout UI page displays **`Exact match`** (not `Partial match`) and exposes Read/Write contract tabs for permissionless user actions (`ZapRouter.buyExactHype`, `ZapRouter.sellExactMeme`, `HardAssetDividendVault.claim`, `SocialFeeVault.claimWithAttestation`, `SocialFeeVault.claimBound`, `ReferralVault.claim`, `DailyArena.proposeTokenWinner`, `DailyArena.finalizeEpoch`, `PourPredict.bet`, `PourPredict.claim`, `PourPredict.challengeCheckpoint`, `PourAlphaVault.requestDeposit`, `PourAlphaVault.requestRedeem`, `PourAlphaVault.emergencyProRataRedeem`).

---

## 4. Backend, Keeper, Indexer & Web Production Readiness

### Keyed RPC, Multi-Deployment Config & Environment Checks
- Confirm `NODE_ENV=production` services (`services/indexer`, `services/api`, `services/keeper`) point to a **keyed EVM RPC** (or set `ALLOW_PUBLIC_RPC=true` explicitly when operating on Elysium's public RPC with adaptive log halving and Multicall3 read batching enabled).
- Configure `POUR_DEPLOYMENTS_JSON` (backend) and `NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON` (web) containing all active mainnet deployments (`gen-a`, `gen-b`, and default `v5` including `pourPredict` and `pourAlphaVaultFactory`), plus matching fallback `NEXT_PUBLIC_*_ADDRESS` env vars prior to building `@pour/web`.
- Verify `/healthz` on `services/api` returns `freshnessState: "live"` across every deployment, WebSocket `/ws` live frames (`stats`, `arena`, `launches`, `trades`, `token:<address>`, `predict`, `vaults`), and Postgres schema synchronization (`pnpm --filter @pour/indexer db:push`).

### Vanity Salt Pool & Optional X OAuth2 PKCE
- Confirm `/v1/salts/stats` reports an active reserve of unused `0x...901d` salts for the live `(LaunchFactory, MemeToken)` pair and verify `/v1/salts/reserve` issues valid EIP-712 `SaltReservation` signatures.
- **X OAuth2 PKCE (`X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REDIRECT_URI`):** Accrued X vault fees remain safely escrowed on-chain while credentials are finalized. When active, confirm `SocialFeeVault.oauthAttestor()` matches `OAUTH_ATTESTOR_PRIVATE_KEY` and authorize URLs strictly resolve to `https://x.com/` or `https://twitter.com/`.

### Keeper Defaults & Telegram Ops Alert Verification
- Recommended keeper production settings:
  - `KEEPER_LOOP_INTERVAL_MS=10000`
  - `KEEPER_MIN_BURN_HYPE_WEI=75000000000000000` (`0.075 HYPE` equivalent)
  - `KEEPER_MIN_PUSH_HYPE_WEI=50000000000000000` (`0.05 HYPE` equivalent)
  - `LOW_GAS_THRESHOLD_HYPE=0.25`
  - `KEEPER_STALL_ALERT_SECONDS=21600` (`6h`)
- Set `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID` (or `TELEGRAM_OPS_BOT_TOKEN` & `TELEGRAM_OPS_CHAT_ID`) in Railway `backend` (`DRY_RUN=false`) to enable live Telegram alerts for low keeper gas, 6h keeper stalls, 48h Arena/buyback stalls, 5% collar-edge proximity (`[ALERT][price]`), and `CtoTakeoverProposed` events.

---

## 5. Production Launch & Pre-`$POUR` TGE Checklist

### Completed on Mainnet (`99901`)
- [x] **Core v5 Deploy & Exact Match Verification:** All 13 core contracts deployed, verified `Exact match` on Blockscout, and passed `VerifyDeployment.s.sol`.
- [x] **Multi-Deployment Live Sync:** Unified indexer/API/web serving all active deployments at `0` block lag (`/healthz` `live`), with `0ms` live WebSocket swap sync and Multicall3 RPC batching.
- [x] **Vanity Salt Reservation & 10 Live Pairs:** `/launch` reserves fresh server-signed `0x...901d` EIP-712 salts and exposes all 10 live V4 quote/dividend pairs while hiding unstocked filler-only assets.
- [x] **`PourPredict` Live & Verified:** Deployed, Blockscout `Exact match`, wired into `/token` (`Buy | Sell | Predict` + live chart target line) and `/arena` (`Token Battles`).
- [x] **`KNTQ` Alpha Vaults Live & On-Chain E2E Proven:** Deployed, Blockscout `Exact match`, live `[AI]` vault created and proven on mainnet (guardrails, keeper auto-settlement, direct V4 buy & sell, zero console/network errors on Desktop & Mobile).
- [x] **Security Headers & 404 Handling:** Verified `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, zero analytics/tracking scripts, and zero `data:` URIs in SSR HTML.

### Remaining Before / At Official `$POUR` TGE
- [ ] **Telegram Ops Alerts Wired:** Add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` to Railway `backend` and verify startup + low-gas test alert delivery.
- [ ] **Official `$POUR / KNTQ` Launch (`LaunchPour.s.sol`):** Run dry-run first, confirm non-governance launcher wallet, distinct `POUR_MARKETING_WALLET` & `POUR_TREASURY_WALLET` (`!= governance`, `!= keeper`), optional atomic `POUR_DEV_BUY_HYPE`, then execute with `CONFIRM_POUR_LAUNCH=yes`.
- [ ] **Instant Permanent Buyback Lock (`SetPourPool.s.sol`):** Immediately after `$POUR` launch, run `SetPourPool.s.sol` from `POUR_GOVERNANCE` (`CONFIRM_SET_POUR_POOL=yes`) to call `PourBuybackVault.setPourPoolOnce(pourToken, poolId)` (locks `15s` continuous burn permanently).
- [ ] **Post-TGE Verification (`VerifyPourLaunch.s.sol`):** Confirm `quote == KNTQ`, `dividendRewardAsset == KNTQ`, `50/20/15/15` split, `configLocked == true`, `cooldownSeconds == 15`, and `PUSH`/`claim` flow on live `$POUR`.
- [ ] **GMGN, DEX Screener & GeckoTerminal Verification:** Complete submission review so all `0x...901d` tokens display verified badges and accurate Uniswap V4 hook metrics.
- [ ] **External Security Audit & Safe Multisig Handoff:** Complete third-party audit and migrate governance via two-step `transferGovernance` -> `acceptGovernance` to a `>= 2-of-3` Safe.

---

## 6. Deploy on Railway

POUR runs across 3 Railway services (`postgres`, `backend`, `web`) using `services/backend/railway.json` and `apps/web/railway.json`.

### Service Layout & Deploy Order
1. **`postgres` (Railway PostgreSQL):** Provision first. Copy the internal `DATABASE_URL` reference into `backend`. Close any temporary public TCP proxy immediately after schema migrations and verify `{"proxies": []}`.
2. **Database Migrations:** Push Drizzle schema changes (including core tables, `predict_*` tables, and `alpha_vault_*` tables):
   ```bash
   DATABASE_URL="<RAILWAY_DATABASE_URL>" pnpm --filter @pour/indexer db:push
   ```
3. **`backend` (`services/backend/Dockerfile` + `services/backend/railway.json`):** Runs API, Indexer, and Keeper inside one Node 22 process (`--max-old-space-size=320`) with a shared Postgres pool (`max: 6`), shared viem Multicall3 client per RPC URL, and `/healthz` readiness check (DB + RPC + per-deployment lag).
   - **Key Production Env Vars:** `NODE_ENV=production`, `CHAIN_ID=99901`, `DATABASE_URL`, `RPC_URL`, `POUR_DEPLOYMENTS_JSON` (with `pourPredict` and `pourAlphaVaultFactory` wired on default deployment), `POUR_TOKEN_ADDRESS` (once launched), `KEEPER_LOOP_INTERVAL_MS=10000`, `KEEPER_MIN_BURN_HYPE_WEI=75000000000000000`, `KEEPER_MIN_PUSH_HYPE_WEI=50000000000000000`, `LOW_GAS_THRESHOLD_HYPE=0.25`, `KEEPER_STALL_ALERT_SECONDS=21600`, `CORS_ORIGINS`, `TRUST_PROXY=1`, `DRY_RUN=false`, `BACKEND_RUN_API=true`, `BACKEND_RUN_INDEXER=true`, `BACKEND_RUN_KEEPER=true`, plus secrets (`KEEPER_PRIVATE_KEY`, `SALT_SIGNER_PRIVATE_KEY`, `OAUTH_ATTESTOR_PRIVATE_KEY`, `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REDIRECT_URI`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`).
4. **`web` (`apps/web/Dockerfile` + `apps/web/railway.json`):** Next.js standalone server honoring Railway's `PORT` and reading API/WS/deployment config strictly from env.
   - **Key Production Env Vars:** `NEXT_PUBLIC_APP_LIVE=true`, `NEXT_PUBLIC_SITE_URL=https://pourmarkets.xyz`, `NEXT_PUBLIC_CHAIN_ID=99901`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_RPC_URL`, `NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON` (including `pourPredict` and `pourAlphaVaultFactory`), plus matching `NEXT_PUBLIC_*_ADDRESS` fallbacks (`NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS`, `NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS`, `NEXT_PUBLIC_ZAP_ROUTER_ADDRESS`, `NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS`, `NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS`, `NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS`, `NEXT_PUBLIC_DAILY_ARENA_ADDRESS`, `NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS`, `NEXT_PUBLIC_POUR_LENS_ADDRESS`, `NEXT_PUBLIC_POUR_PREDICT_ADDRESS`, `NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS`).

### Isolating the Keeper / Scaling Services
To isolate hot keys and prevent CPU/memory spikes on the public API, split API, Indexer, and Keeper into separate Railway services from the same Docker image using only environment toggles:
- **API service:** `BACKEND_RUN_API=true`, `BACKEND_RUN_INDEXER=false`, `BACKEND_RUN_KEEPER=false`
- **Indexer service:** `BACKEND_RUN_API=false`, `BACKEND_RUN_INDEXER=true`, `BACKEND_RUN_KEEPER=false`
- **Keeper service:** `BACKEND_RUN_API=false`, `BACKEND_RUN_INDEXER=false`, `BACKEND_RUN_KEEPER=true`
