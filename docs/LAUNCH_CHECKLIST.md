# POUR Pre-TGE & Mainnet Launch Checklist

Complete operational checklist for deploying, verifying, and launching **POUR** across **Kinetiq Elysium Testnet (`99801`)** and **Kinetiq Elysium Mainnet (`99901`)**.

---

## 1. Pre-Deployment Configuration & Multisig Gates

### Testnet (`99801`) Staging Gate
- Provision a dedicated **keyed RPC endpoint** (`ELYSIUM_TESTNET_RPC_URL` / `RPC_URL`) for `contracts`, `services/indexer`, `services/api`, and `services/keeper`.
- Configure dedicated operational keys (never reuse deployment EOAs across roles in production):
  - `DEPLOYER_PRIVATE_KEY` (broadcasts `DeployPour.s.sol` and runs one-time immutable wiring)
  - `POUR_KEEPER` (EOA funded with `HYPE` for dividend clips, `PourBuybackVault` burns, and Daily Arena finalization)
  - `POUR_OAUTH_ATTESTOR` (offline/KMS or isolated API signer whose public address matches `SocialFeeVault.oauthAttestor`)
  - `POUR_SALT_SIGNER` (signer matching `LaunchFactory.saltSigner` for pre-mined `0x...901d` CREATE2 salt reservations)
- Confirm Testnet external dependencies (`POUR_POOL_MANAGER`, `POUR_SWAP_ROUTER_02`, `POUR_WHYPE`, `POUR_MONTRA_REGISTRY`) all have deployed bytecode on `99801`.

### Mainnet (`99901`) Hard Gates (`DeployPour.s.sol`)
- **Multisig Enforcement (`>= 2-of-3` Safe v1.4.1):** `DeployPour._requireSafeThreshold` reverts unless **both** `POUR_GOVERNANCE` and `POUR_TREASURY` are deployed Safe multisigs returning `getThreshold() >= 2`, `getOwners().length >= 3`, and `threshold <= owners.length`.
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
3. Broadcast on Mainnet (`99901`) using the dedicated deployer key and verified `Safe` multisig inputs (omitting `POUR_MONTRA_REGISTRY` auto-deploys `MontraRegistryAdapter`):
   ```bash
   forge script script/DeployPour.s.sol:DeployPour --rpc-url "$ELYSIUM_RPC_URL" --broadcast --slow -vvvv
   ```
4. **Governance Safe Post-Deploy Queue:** When `deployer != POUR_GOVERNANCE`, execute Safe **Tx 1 through Tx 44** emitted by `DeployPour` from the Governance Safe:
   - **Tx 1:** `AssetRegistry.setAssetConfigsBatch(assets, configs)` — seeds all **22** canonical Tier 1–3 Elysium assets (`HYPE`, `KNTQ`, `USDC`, `kHYPE`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`, `EQAAPL`, `EQAMZN`, `EQGOOG`, `EQMETA`, `EQMSFT`, `EQMU`, `XAUt0`, `UETH`, `EQNVDA`, `EQANT`, `EQSPY`, `EQQQQ`).
   - **Tx 2:** `PourBuybackVault.setBuybackRouter(zapRouter)`.
   - **Tx 3–Tx 4:** `HardAssetFiller.setRateBounds` for `HYPE -> XAUt0` and `USDC -> XAUt0`.
   - **Tx 5–Tx 9:** `HardAssetFiller.setRateBounds` for `HYPE -> UETH`, `HYPE -> EQNVDA`, `HYPE -> EQANT`, `HYPE -> EQSPY`, and `HYPE -> EQQQQ`.
   - **Tx 10–Tx 14:** `HardAssetFiller.setRateBounds` for `USDC -> UETH`, `USDC -> EQNVDA`, `USDC -> EQANT`, `USDC -> EQSPY`, and `USDC -> EQQQQ`.
   - **Tx 15–Tx 16:** `AssetRegistry.setPairRoute` for live Uniswap V3 `WHYPE/USDC` (`0xDa1D723b149736fD1D33373D5596612070c9eFBc`, fee `500`) in both directions (`HYPE -> USDC` and `USDC -> HYPE`).
   - **Tx 17–Tx 18:** `HardAssetFiller.setRateBounds` for Bitcoin (`HYPE -> UBTC` and `USDC -> UBTC`).
   - **Tx 19–Tx 22:** `HardAssetFiller.setRateBounds` for V4-liquid core crypto (`HYPE -> KNTQ`, `USDC -> KNTQ`, `HYPE -> kHYPE`, `USDC -> kHYPE`).
   - **Tx 23–Tx 32:** `HardAssetFiller.setRateBounds` for Tier-2 stocks from `HYPE` and `USDC` (`wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`).
   - **Tx 33–Tx 44:** `HardAssetFiller.setRateBounds` for Tier-3 stocks from `HYPE` and `USDC` (`EQAAPL`, `EQAMZN`, `EQGOOG`, `EQMETA`, `EQMSFT`, `EQMU`).
5. Configure any additional future Uniswap V3 TWAP/swap routes on `AssetRegistry.setPairRoute(quote, reward, twapPool, v3FeeTier)` if deep V3 pools launch for additional pairs.
6. Fund `HardAssetFiller` with Treasury inventory for the first-wave main assets (see **Section 2b** below) so `services/keeper` automatically begins publishing live Uniswap V4 rates within the Tx 3–Tx 14 and Tx 17–Tx 44 governance collars.

### 2b. `HardAssetFiller` Inventory Operations
- **First-Wave Stocking (`contracts/script/FundFiller.s.sol`):** Stock the 6 live day-one main dividend assets (`UBTC`, `EQTSLA`, `EQSPCX`, `wNVDAx`, `wSPYx`, `wQQQx`) by setting `POUR_HARD_ASSET_FILLER` and per-asset token amounts (`FUND_UBTC`, `FUND_EQTSLA`, `FUND_EQSPCX`, `FUND_WNVDAX`, `FUND_WSPYX`, `FUND_WQQQX` in human token units, e.g. `0.05`, `2.5`; omit `FUND_XAUT0` while `XAUt0` has zero live supply on Elysium `99901`):
  ```bash
  # Mainnet Treasury Safe mode (prints numbered Safe transfer transactions + live HYPE valuation):
  FUND_FILLER_PRINT_SAFE_TXS=true \
  forge script script/FundFiller.s.sol:FundFiller --rpc-url "$ELYSIUM_RPC_URL" -vv
  ```
  Execute the printed ERC-20 `transfer(hardAssetFiller, rawAmount)` calls from the Treasury Safe. Unstocked assets (0 balance) are automatically skipped by the keeper and never receive a published rate until funded.
- **Monitoring & Top-Ups:** `services/keeper` logs a low-stock warning whenever an asset's balance covers fewer than `FILLER_LOW_STOCK_DAYS` (default `3`) days of indexed `HardAssetFiller.Filled` volume (or when a main asset sits at `0` balance with no fills yet). The same figures are exposed read-only at `GET /v1/filler/status`. To top up any asset, re-run `FundFiller.s.sol` with only the target `FUND_*` variables set and execute the generated Treasury Safe transfers.
- **Quote Proceeds Go Directly to Treasury:** `HardAssetFiller` never retains `HYPE` or `USDC` paid in by dividend fills — `fillQuoteToAsset` forwards every quote payment directly to `POUR_TREASURY` atomically inside the fill transaction.
- **Withdrawing Idle Inventory:** To pull excess or idle stock back to `POUR_TREASURY` (or disable an asset), execute `HardAssetFiller.withdrawInventory(tokenAddress, amount)` from the Treasury Safe. Once an asset's balance reaches `0`, the keeper stops refreshing its rate automatically.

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

Verify every deployed contract (`MontraRegistryAdapter`, `AssetRegistry`, `MemeToken`, `ReferralVault`, `SocialFeeVault`, `HardAssetFiller`, `HardAssetDividendVault`, `DailyArena`, `PourBuybackVault`, `LaunchHook`, `LaunchFactory`, `ZapRouter`, `PourLens`):

```bash
forge verify-contract \
  --chain-id 99901 \
  --verifier blockscout \
  --verifier-url "https://explorer.elysium.kinetiq.xyz/api/" \
  --compiler-version 0.8.28 \
  --num-of-optimizations 200 \
  --via-ir \
  --evm-version cancun \
  <DEPLOYED_ADDRESS> \
  src/<ContractFile>.sol:<ContractName> \
  --constructor-args $(cast abi-encode "constructor(...)" ...)
```

Confirm each Blockscout UI page displays **`Exact match`** (not `Partial match`) and exposes Read/Write contract tabs for permissionless user actions (`ZapRouter.buyWithHype`, `ZapRouter.sell`, `HardAssetDividendVault.claim`, `SocialFeeVault.claim`, `ReferralVault.claim`, `DailyArena.proposeTokenWinner`, `DailyArena.proposeTopReferrer`, `DailyArena.finalizeEpoch`).

---

## 4. Backend, Keeper, Indexer & Web Production Readiness

### Keyed RPC & Environment Checks
- Confirm `NODE_ENV=production` services (`services/indexer`, `services/api`, `services/keeper`) point to a **keyed EVM RPC** (never public endpoints unless `ALLOW_PUBLIC_RPC=true` is explicitly intended for non-critical testing).
- Populate all `NEXT_PUBLIC_*_ADDRESS`, `NEXT_PUBLIC_CHAIN_ID`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_RPC_URL`, and `NEXT_PUBLIC_SITE_URL` variables prior to building `@pour/web` (`next build` inlines `NEXT_PUBLIC_*` at build time).
- Verify `/health` on `services/api`, WebSocket `/ws` live frames (`stats`, `arena`, `launches`, `token:<address>`), and Postgres schema synchronization (`services/indexer`).

### Vanity Salt Pool & X OAuth2 PKCE
- Confirm `/v1/salts/stats` reports an active reserve of unused `0x...901d` salts for the live `(LaunchFactory, MemeToken)` pair and verify `/v1/salts/reserve` issues valid EIP-712 `SaltReservation` signatures.
- Confirm X OAuth2 app callback URL matches `X_REDIRECT_URI`, `SocialFeeVault.oauthAttestor()` matches `OAUTH_ATTESTOR_PRIVATE_KEY`, and authorize URL responses strictly resolve to `https://x.com/` or `https://twitter.com/`.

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
- [ ] **Hard Asset Reward Selection:** Verify `VaultModeSelector` shows the 21 live `AssetRegistry`-backed hard assets (`HYPE`, `KNTQ`, `USDC`, `kHYPE`, `UBTC`, `wNVDAx`, `EQSPCX`, `wSPYx`, `EQTSLA`, `wQQQx`, `EQAAPL`, `EQAMZN`, `EQGOOG`, `EQMETA`, `EQMSFT`, `EQMU`, `UETH`, `EQNVDA`, `EQANT`, `EQSPY`, `EQQQQ`) and keeps gold (`XAUt0`) hidden until it has non-zero supply and a live price source on Elysium.
- [ ] **POUR Split (Vault Mode 5) Verification:** Confirm launching with `VaultMode.POUR_SPLIT` requires two distinct non-zero wallets (`marketing != treasury`) at `1,500 bps` each, locks `dividendRewardAsset = address(0)` (`HYPE`), and routes creator fees `50%` to `PourBuybackVault`, `20%` to `HardAssetDividendVault`, `15%` to marketing, and `15%` to treasury (pull-claimable via `LaunchHook.claimTeamFees`).
- [ ] **Launch + Metadata Image:** Execute `LaunchFactory.launch` (optional dev buy <= 10% supply / `100,000,000` tokens), confirm signed `PUT /v1/tokens/:addr/image` PNG/JPEG/WebP upload succeeds cleanly, and verify `/token/<address>` opens with immutable `imageUrl`.
- [ ] **Anti-Sniper Window Check:** During the initial 15-minute post-launch decay window, confirm `ZapTradePanel` displays the amber `Sniper Protection Active` badge with live decaying fee percentage and exact countdown.
- [ ] **Trade, Dividend, Social & Arena Flow:** Execute >= `0.25 HYPE` test swaps, verify `HardAssetDividendVault`, `ReferralVault`, and `SocialFeeVault` live balances update via indexer + `/ws`, and verify Daily Arena leaderboard tracking starts immediately.
- [ ] **404 & Security Headers:** Request a non-existent path (`/does-not-exist`) to confirm the Sunlit Foundry 404 page renders with `Back to Explore`, and verify `X-Content-Type-Options: nosniff` + `X-Frame-Options: DENY` headers on all routes.
