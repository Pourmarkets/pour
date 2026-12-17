// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../AssetRegistry.sol";
import {DailyArena} from "../DailyArena.sol";
import {HardAssetDividendVault} from "../HardAssetDividendVault.sol";
import {LaunchFactory} from "../LaunchFactory.sol";
import {LaunchHook} from "../LaunchHook.sol";
import {PourBuybackVault} from "../PourBuybackVault.sol";
import {ReferralVault} from "../ReferralVault.sol";
import {SocialFeeVault} from "../SocialFeeVault.sol";
import {
    AssetConfig,
    PairRoute,
    PoolConfig,
    RouteVenue,
    SplitRecipient,
    VaultMode
} from "../interfaces/IPourInterfaces.sol";
import {PourErrors} from "../libraries/PourErrors.sol";

/// @title PourLens
/// @notice Stateless read-only view aggregator batching POUR protocol state into single-RPC snapshots.
/// @dev Strictly immutable and non-custodial: holds no funds, exposes no state-mutating entrypoints, and has no owner.
contract PourLens {
    /// @notice Canonical burn address tracked across token and protocol buyback-and-burns.
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @notice Initial anti-sniper buy fee in basis points at `t = 0` (`99%`).
    uint16 public constant SNIPER_START_FEE_BPS = 9900;

    /// @notice Linear anti-sniper decay window in seconds (`15` minutes).
    uint256 public constant SNIPER_DECAY_DURATION = 900;

    /// @notice Hard-asset dividend snapshot for a single launched token.
    struct TokenDividendView {
        bool registered;
        address quoteAsset;
        address rewardAsset;
        uint256 accRewardPerShare;
        uint256 eligibleSupply;
        uint256 pendingQuote;
        uint256 totalConverted;
        uint256 totalClaimed;
        uint40 lastConvertAt;
        uint40 firstPendingSince;
        bool emergencyReady;
    }

    /// @notice Unified on-chain state snapshot for a launched POUR token and its locked Uniswap V4 pool.
    struct TokenOverview {
        bool exists;
        address token;
        bytes32 poolId;
        PoolConfig config;
        PoolKey poolKey;
        uint160 sqrtPriceX96;
        int24 tick;
        uint128 liquidity;
        uint16 effectiveBuyFeeBps;
        uint256 totalSupply;
        uint256 deadBalance;
        uint256 totalTokenBurned;
        uint256 tokenBuybackPending;
        uint40 lastTokenBuybackAt;
        uint256 pendingPoolCreatorFees;
        address ctoOriginAddress;
        TokenDividendView dividend;
        SplitRecipient[] teamSplits;
    }

    /// @notice Per-token balance and pending dividend summary for a single account.
    struct AccountTokenPosition {
        address token;
        uint256 balance;
        uint256 pendingDividend;
        address dividendRewardAsset;
        bool dividendExcluded;
    }

    /// @notice Per-quote-asset pull-claim balances for a single account across referral and team vaults.
    struct AccountAssetClaims {
        address asset;
        uint256 referralClaimable;
        uint256 pendingDeferredReferral;
        uint256 teamClaimable;
    }

    /// @notice Batched portfolio and claimable balances for an account.
    struct AccountPortfolio {
        address account;
        uint256 nativeBalance;
        uint256 arenaClaimablePrize;
        AccountTokenPosition[] tokenPositions;
        AccountAssetClaims[] assetClaims;
    }

    /// @notice Per-token scoring metrics for a Daily Arena epoch.
    struct ArenaTokenMetric {
        address token;
        uint256 fees;
        uint256 uniqueBuyers;
        bool ctoBoost;
        uint256 score;
        bool eligible;
    }

    /// @notice Per-referrer scoring metrics for a Daily Arena epoch.
    struct ArenaReferrerMetric {
        address referrer;
        uint256 fees;
        uint256 uniqueUsers;
        uint256 score;
        bool eligible;
    }

    /// @notice Unified Daily Arena epoch state, leaderboard, and candidate metrics.
    struct ArenaSnapshot {
        uint256 epoch;
        uint256 currentEpoch;
        uint256 epochStart;
        uint256 epochEnd;
        uint256 challengeWindowEnd;
        uint256 epochPot;
        uint256 pendingHookArenaPot;
        bool finalized;
        bool challengeWindowOpen;
        bool canFinalize;
        address leadingToken;
        uint256 leadingTokenScore;
        address[5] topReferrers;
        uint256[5] topReferrerScores;
        ArenaTokenMetric[] tokens;
        ArenaReferrerMetric[] referrers;
    }

    /// @notice Batch query tuple identifying an X-handle social fee escrow bucket.
    struct XVaultQuery {
        address token;
        bytes32 handleHash;
        address quoteAsset;
    }

    /// @notice Unified escrow and binding state for an X-handle social fee bucket.
    struct XVaultOverview {
        address token;
        bytes32 handleHash;
        address quoteAsset;
        address boundWallet;
        uint256 boundXUserId;
        uint256 nonce;
        uint256 unclaimed;
        uint256 firstAccruedAt;
        uint256 expiresAt;
        bool isExpired;
    }

    /// @notice Per-quote-asset deferred and accumulated protocol balances.
    struct ProtocolQuoteBalance {
        address asset;
        uint256 pendingHookPourFees;
        uint256 pendingHookTreasuryFees;
        uint256 pourPendingErc20;
        uint256 referralTotalUnclaimed;
        uint256 treasuryClaimable;
    }

    /// @notice Global protocol telemetry snapshot across factory, arena, buyback vault, and registry.
    struct ProtocolSnapshot {
        uint256 totalLaunches;
        uint256 vanitySuffix;
        uint256 vanityMask;
        uint256 currentEpoch;
        uint256 currentEpochPot;
        uint256 totalArenaClaimablePrizes;
        bool pourConfigLocked;
        address pourToken;
        bytes32 pourPoolId;
        address pourBuybackRouter;
        uint256 pourPendingHype;
        uint256 pourTotalHypeSpent;
        uint256 pourTotalBurned;
        uint128 pourMaxClipHype;
        uint32 pourCooldownSeconds;
        uint40 pourLastBurnAt;
        address[] configuredAssets;
        ProtocolQuoteBalance[] quoteBalances;
    }

    /// @notice Canonical Uniswap V4 `PoolManager`.
    IPoolManager public immutable poolManager;

    /// @notice Canonical POUR `AssetRegistry`.
    AssetRegistry public immutable assetRegistry;

    /// @notice Canonical POUR `LaunchFactory`.
    LaunchFactory public immutable launchFactory;

    /// @notice Canonical POUR `LaunchHook`.
    LaunchHook public immutable launchHook;

    /// @notice Canonical POUR `HardAssetDividendVault`.
    HardAssetDividendVault public immutable dividendVault;

    /// @notice Canonical POUR `SocialFeeVault`.
    SocialFeeVault public immutable socialFeeVault;

    /// @notice Canonical POUR `ReferralVault`.
    ReferralVault public immutable referralVault;

    /// @notice Canonical POUR `DailyArena`.
    DailyArena public immutable dailyArena;

    /// @notice Canonical POUR `PourBuybackVault`.
    PourBuybackVault public immutable pourBuybackVault;

    /// @notice Deploys `PourLens` bound immutably to the canonical POUR protocol contracts.
    constructor(
        address poolManager_,
        address assetRegistry_,
        address launchFactory_,
        address launchHook_,
        address dividendVault_,
        address socialFeeVault_,
        address referralVault_,
        address dailyArena_,
        address pourBuybackVault_
    ) {
        _requireContract(poolManager_);
        _requireContract(assetRegistry_);
        _requireContract(launchFactory_);
        _requireContract(launchHook_);
        _requireContract(dividendVault_);
        _requireContract(socialFeeVault_);
        _requireContract(referralVault_);
        _requireContract(dailyArena_);
        _requireContract(pourBuybackVault_);

        poolManager = IPoolManager(poolManager_);
        assetRegistry = AssetRegistry(assetRegistry_);
        launchFactory = LaunchFactory(launchFactory_);
        launchHook = LaunchHook(payable(launchHook_));
        dividendVault = HardAssetDividendVault(payable(dividendVault_));
        socialFeeVault = SocialFeeVault(socialFeeVault_);
        referralVault = ReferralVault(referralVault_);
        dailyArena = DailyArena(dailyArena_);
        pourBuybackVault = PourBuybackVault(payable(pourBuybackVault_));
    }

    /// @notice Computes the active buy swap fee in basis points matching `LaunchHook` linear anti-sniper decay.
    /// @param baseFeeBps Pool's configured `totalFeeBps`.
    /// @param launchedAt Pool launch Unix timestamp.
    /// @param antiSniperEnabled Whether the 15-minute anti-sniper fee curve is enabled on this pool.
    /// @param timestamp Evaluation Unix timestamp.
    /// @return Effective buy fee in basis points.
    function computeEffectiveBuyFeeBps(uint16 baseFeeBps, uint40 launchedAt, bool antiSniperEnabled, uint256 timestamp)
        public
        pure
        returns (uint16)
    {
        if (!antiSniperEnabled || baseFeeBps >= SNIPER_START_FEE_BPS) {
            return baseFeeBps;
        }
        uint256 launchTs = uint256(launchedAt);
        if (timestamp <= launchTs) {
            return SNIPER_START_FEE_BPS;
        }
        uint256 decayEnd = launchTs + SNIPER_DECAY_DURATION;
        if (timestamp >= decayEnd) {
            return baseFeeBps;
        }
        uint256 remaining = decayEnd - timestamp;
        uint256 excessBps = ((uint256(SNIPER_START_FEE_BPS - baseFeeBps)) * remaining) / SNIPER_DECAY_DURATION;
        // `excessBps <= SNIPER_START_FEE_BPS - baseFeeBps <= 9900`, so `uint16` cannot truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        return baseFeeBps + uint16(excessBps);
    }

    /// @notice Returns the unified on-chain state snapshot for a single token.
    /// @dev Safely returns `exists = false` with zeroed fields for unregistered tokens, EOAs, or `address(0)`.
    /// @param token Launched `MemeToken` address to inspect.
    function getTokenOverview(address token) public view returns (TokenOverview memory viewData) {
        viewData.token = token;
        if (token == address(0)) {
            return viewData;
        }

        // Read-only periphery view batched across callers by `getTokensOverview`.
        // forge-lint: disable-next-line(calls-loop)
        PoolId pid = launchHook.tokenToPoolId(token);
        bytes32 rawPid = PoolId.unwrap(pid);
        // forge-lint: disable-next-line(calls-loop)
        if (rawPid == bytes32(0) || !launchHook.poolAuthorized(pid)) {
            return viewData;
        }

        PoolConfig memory cfg = _readPoolConfig(pid);
        PoolKey memory key = _readPoolKey(pid);
        (uint160 sqrtPriceX96, int24 tick,,) = StateLibrary.getSlot0(poolManager, pid);

        viewData.exists = true;
        viewData.poolId = rawPid;
        viewData.config = cfg;
        viewData.poolKey = key;
        viewData.sqrtPriceX96 = sqrtPriceX96;
        viewData.tick = tick;
        viewData.liquidity = StateLibrary.getLiquidity(poolManager, pid);
        // Read-only lens state reads; invoked inside batched periphery view loops.
        // forge-lint: disable-next-line(calls-loop)
        viewData.effectiveBuyFeeBps = launchHook.devBuyBypass(pid)
            ? cfg.totalFeeBps
            : computeEffectiveBuyFeeBps(cfg.totalFeeBps, cfg.launchedAt, cfg.antiSniperEnabled, block.timestamp);
        viewData.totalSupply = _safeTotalSupply(token);
        viewData.deadBalance = _safeBalanceOf(token, DEAD_ADDRESS);
        // forge-lint: disable-next-line(calls-loop)
        viewData.totalTokenBurned = launchHook.totalTokenBurned(token);
        // forge-lint: disable-next-line(calls-loop)
        viewData.tokenBuybackPending = launchHook.tokenBuybackPending(token, cfg.quoteAsset);
        // forge-lint: disable-next-line(calls-loop)
        viewData.lastTokenBuybackAt = launchHook.lastTokenBuybackAt(token);
        // forge-lint: disable-next-line(calls-loop)
        viewData.pendingPoolCreatorFees = launchHook.pendingPoolCreatorFees(pid);
        // forge-lint: disable-next-line(calls-loop)
        viewData.ctoOriginAddress = launchFactory.tokenCtoOrigin(token);
        viewData.dividend = _readDividendView(token);
        // forge-lint: disable-next-line(calls-loop)
        viewData.teamSplits = launchHook.getTeamSplits(pid);
    }

    /// @notice Returns unified token snapshots across an arbitrary list of token addresses in one RPC call.
    /// @param tokens Ordered list of token addresses to inspect.
    function getTokensOverview(address[] calldata tokens) external view returns (TokenOverview[] memory views) {
        uint256 len = tokens.length;
        views = new TokenOverview[](len);
        for (uint256 i; i < len; ++i) {
            views[i] = getTokenOverview(tokens[i]);
        }
    }

    /// @notice Returns an account's balances, pending dividends, referral claims, team claims, and arena prizes.
    /// @param account Wallet address to query.
    /// @param tokens Token addresses for balance and pending dividend lookup.
    /// @param quoteAssets Quote asset addresses (`address(0)` for native `HYPE`) for referral and team claim lookup.
    function getAccountPortfolio(address account, address[] calldata tokens, address[] calldata quoteAssets)
        external
        view
        returns (AccountPortfolio memory portfolio)
    {
        portfolio.account = account;
        portfolio.nativeBalance = account.balance;
        portfolio.arenaClaimablePrize = dailyArena.claimablePrizes(account);

        uint256 tokenLen = tokens.length;
        AccountTokenPosition[] memory positions = new AccountTokenPosition[](tokenLen);
        for (uint256 i; i < tokenLen; ++i) {
            address token = tokens[i];
            // Read-only batched lens query; only `rewardAsset` and `registered` are needed per position.
            // forge-lint: disable-next-line(calls-loop, unused-return)
            (, address rewardAsset,,,,,,,, bool registered) = dividendVault.tokenStates(token);
            positions[i] = AccountTokenPosition({
                token: token,
                balance: _safeBalanceOf(token, account),
                // forge-lint: disable-next-line(calls-loop)
                pendingDividend: dividendVault.pendingReward(token, account),
                dividendRewardAsset: registered ? rewardAsset : address(0),
                // forge-lint: disable-next-line(calls-loop)
                dividendExcluded: dividendVault.isExcluded(token, account)
            });
        }
        portfolio.tokenPositions = positions;

        uint256 assetLen = quoteAssets.length;
        AccountAssetClaims[] memory claims = new AccountAssetClaims[](assetLen);
        for (uint256 i; i < assetLen; ++i) {
            address asset = quoteAssets[i];
            claims[i] = AccountAssetClaims({
                asset: asset,
                // Read-only batched lens queries for account portfolio claims.
                // forge-lint: disable-next-line(calls-loop)
                referralClaimable: referralVault.claimable(account, asset),
                // forge-lint: disable-next-line(calls-loop)
                pendingDeferredReferral: launchHook.pendingReferralFees(account, asset),
                // forge-lint: disable-next-line(calls-loop)
                teamClaimable: launchHook.teamClaimable(account, asset)
            });
        }
        portfolio.assetClaims = claims;
    }

    /// @notice Returns a complete Daily Arena snapshot for `epoch` alongside candidate token and referrer scores.
    /// @param epoch Target UTC epoch identifier (`block.timestamp / 1 days`).
    /// @param candidateTokens Token addresses to score for `epoch`.
    /// @param candidateReferrers Referrer addresses to score for `epoch`.
    function getArenaSnapshot(uint256 epoch, address[] calldata candidateTokens, address[] calldata candidateReferrers)
        external
        view
        returns (ArenaSnapshot memory snapshot)
    {
        uint256 duration = dailyArena.EPOCH_DURATION();
        uint256 challengeWindow = dailyArena.CHALLENGE_WINDOW();
        if (epoch >= (type(uint256).max - challengeWindow) / duration) {
            revert PourErrors.InvalidClipConfig();
        }

        uint256 epochStart = epoch * duration;
        uint256 epochEnd = epochStart + duration;
        uint256 challengeWindowEnd = epochEnd + challengeWindow;
        bool finalized = dailyArena.epochFinalized(epoch);

        snapshot.epoch = epoch;
        snapshot.currentEpoch = dailyArena.currentEpoch();
        snapshot.epochStart = epochStart;
        snapshot.epochEnd = epochEnd;
        snapshot.challengeWindowEnd = challengeWindowEnd;
        snapshot.epochPot = dailyArena.epochPot(epoch);
        snapshot.pendingHookArenaPot = launchHook.pendingArenaPot(epoch);
        snapshot.finalized = finalized;
        // Read-only UI snapshot mirroring DailyArena epoch and challenge window timestamps.
        // forge-lint: disable-next-line(block-timestamp)
        snapshot.challengeWindowOpen = block.timestamp >= epochEnd && block.timestamp < challengeWindowEnd;
        // forge-lint: disable-next-line(block-timestamp)
        snapshot.canFinalize = !finalized && block.timestamp >= challengeWindowEnd;
        snapshot.leadingToken = dailyArena.leadingToken(epoch);
        snapshot.leadingTokenScore = dailyArena.leadingTokenScore(epoch);

        address[5] memory board = dailyArena.getTopReferrers(epoch);
        snapshot.topReferrers = board;
        for (uint256 i; i < 5; ++i) {
            address ref = board[i];
            if (ref != address(0)) {
                // Read-only batched lens query across the 5 leaderboard slots.
                // forge-lint: disable-next-line(calls-loop)
                snapshot.topReferrerScores[i] = dailyArena.referrerScore(epoch, ref);
            }
        }

        uint256 tokenLen = candidateTokens.length;
        ArenaTokenMetric[] memory tokenMetrics = new ArenaTokenMetric[](tokenLen);
        for (uint256 i; i < tokenLen; ++i) {
            address token = candidateTokens[i];
            // Read-only batched lens queries for arena token candidates.
            // forge-lint: disable-next-line(calls-loop)
            uint256 score = dailyArena.tokenScore(epoch, token);
            tokenMetrics[i] = ArenaTokenMetric({
                token: token,
                // forge-lint: disable-next-line(calls-loop)
                fees: dailyArena.epochTokenFees(epoch, token),
                // forge-lint: disable-next-line(calls-loop)
                uniqueBuyers: dailyArena.epochTokenUniqueBuyers(epoch, token),
                // forge-lint: disable-next-line(calls-loop)
                ctoBoost: dailyArena.epochTokenCtoBoost(epoch, token),
                score: score,
                eligible: score > 0
            });
        }
        snapshot.tokens = tokenMetrics;

        uint256 refLen = candidateReferrers.length;
        ArenaReferrerMetric[] memory refMetrics = new ArenaReferrerMetric[](refLen);
        for (uint256 i; i < refLen; ++i) {
            address ref = candidateReferrers[i];
            // Read-only batched lens queries for arena referrer candidates.
            // forge-lint: disable-next-line(calls-loop)
            uint256 score = dailyArena.referrerScore(epoch, ref);
            refMetrics[i] = ArenaReferrerMetric({
                referrer: ref,
                // forge-lint: disable-next-line(calls-loop)
                fees: dailyArena.epochRefFees(epoch, ref),
                // forge-lint: disable-next-line(calls-loop)
                uniqueUsers: dailyArena.epochRefUniqueUsers(epoch, ref),
                score: score,
                eligible: score > 0
            });
        }
        snapshot.referrers = refMetrics;
    }

    /// @notice Returns escrow, wallet binding, and 60-day expiry state for a single X-handle vault bucket.
    /// @param token Launched token address.
    /// @param handleHash `keccak256` hash of the normalized X handle.
    /// @param quoteAsset Quote currency (`address(0)` for native `HYPE`).
    function getXVaultOverview(address token, bytes32 handleHash, address quoteAsset)
        public
        view
        returns (XVaultOverview memory overview)
    {
        // Read-only batched lens queries invoked by `getXVaultsOverview`.
        // forge-lint: disable-next-line(calls-loop)
        address bound = socialFeeVault.boundWallet(handleHash);
        // forge-lint: disable-next-line(calls-loop)
        uint256 firstAt = socialFeeVault.firstAccruedAt(token, handleHash);
        // forge-lint: disable-next-line(calls-loop)
        uint256 expiresAt = firstAt == 0 ? 0 : firstAt + socialFeeVault.UNCLAIMED_EXPIRY();

        overview = XVaultOverview({
            token: token,
            handleHash: handleHash,
            quoteAsset: quoteAsset,
            boundWallet: bound,
            // forge-lint: disable-next-line(calls-loop)
            boundXUserId: socialFeeVault.boundXUserId(handleHash),
            // forge-lint: disable-next-line(calls-loop)
            nonce: socialFeeVault.nonces(handleHash),
            // forge-lint: disable-next-line(calls-loop)
            unclaimed: socialFeeVault.unclaimed(token, handleHash, quoteAsset),
            firstAccruedAt: firstAt,
            expiresAt: expiresAt,
            // Read-only expiry flag mirroring SocialFeeVault's 60-day expiry window.
            // forge-lint: disable-next-line(block-timestamp)
            isExpired: bound == address(0) && expiresAt != 0 && block.timestamp >= expiresAt
        });
    }

    /// @notice Returns batched escrow and binding state for multiple X-handle vault queries.
    /// @param queries Ordered list of `(token, handleHash, quoteAsset)` tuples.
    function getXVaultsOverview(XVaultQuery[] calldata queries)
        external
        view
        returns (XVaultOverview[] memory overviews)
    {
        uint256 len = queries.length;
        overviews = new XVaultOverview[](len);
        for (uint256 i; i < len; ++i) {
            XVaultQuery calldata q = queries[i];
            overviews[i] = getXVaultOverview(q.token, q.handleHash, q.quoteAsset);
        }
    }

    /// @notice Returns global protocol telemetry across factory, arena, buyback vault, and per-quote pending fees.
    /// @param quoteAssets Quote assets (`address(0)` for native `HYPE`) to include in `quoteBalances`.
    function getProtocolSnapshot(address[] calldata quoteAssets)
        external
        view
        returns (ProtocolSnapshot memory snapshot)
    {
        uint256 currEpoch = dailyArena.currentEpoch();
        address treasuryAddr = launchHook.treasury();

        snapshot.totalLaunches = launchFactory.totalLaunches();
        snapshot.vanitySuffix = launchFactory.vanitySuffix();
        snapshot.vanityMask = launchFactory.vanityMask();
        snapshot.currentEpoch = currEpoch;
        snapshot.currentEpochPot = dailyArena.epochPot(currEpoch);
        snapshot.totalArenaClaimablePrizes = dailyArena.totalClaimablePrizes();

        snapshot.pourConfigLocked = pourBuybackVault.configLocked();
        snapshot.pourToken = pourBuybackVault.pourToken();
        snapshot.pourPoolId = pourBuybackVault.pourPoolId();
        snapshot.pourBuybackRouter = pourBuybackVault.buybackRouter();
        snapshot.pourPendingHype = pourBuybackVault.pendingHype();
        snapshot.pourTotalHypeSpent = pourBuybackVault.totalHypeSpent();
        snapshot.pourTotalBurned = pourBuybackVault.totalPourBurned();
        snapshot.pourMaxClipHype = pourBuybackVault.maxClipHype();
        snapshot.pourCooldownSeconds = pourBuybackVault.cooldownSeconds();
        snapshot.pourLastBurnAt = pourBuybackVault.lastBurnAt();
        snapshot.configuredAssets = assetRegistry.configuredAssets();

        uint256 len = quoteAssets.length;
        ProtocolQuoteBalance[] memory balances = new ProtocolQuoteBalance[](len);
        for (uint256 i; i < len; ++i) {
            address asset = quoteAssets[i];
            balances[i] = ProtocolQuoteBalance({
                asset: asset,
                // Read-only batched protocol telemetry queries across quote assets.
                // forge-lint: disable-next-line(calls-loop)
                pendingHookPourFees: launchHook.pendingPourFees(asset),
                // forge-lint: disable-next-line(calls-loop)
                pendingHookTreasuryFees: launchHook.pendingTreasuryFees(asset),
                pourPendingErc20: asset == address(0)
                    // forge-lint: disable-next-line(calls-loop)
                    ? pourBuybackVault.pendingHype()
                    // forge-lint: disable-next-line(calls-loop)
                    : pourBuybackVault.pendingErc20(asset),
                // forge-lint: disable-next-line(calls-loop)
                referralTotalUnclaimed: referralVault.totalUnclaimed(asset),
                // forge-lint: disable-next-line(calls-loop)
                treasuryClaimable: launchHook.teamClaimable(treasuryAddr, asset)
            });
        }
        snapshot.quoteBalances = balances;
    }

    /// @notice Returns `AssetRegistry` configurations across multiple assets in a single call.
    /// @param assets Ordered list of asset addresses (`address(0)` denotes native `HYPE`).
    function getAssetConfigs(address[] calldata assets) external view returns (AssetConfig[] memory configs) {
        uint256 len = assets.length;
        configs = new AssetConfig[](len);
        for (uint256 i; i < len; ++i) {
            // Read-only batched lens query across configured assets.
            // forge-lint: disable-next-line(calls-loop)
            configs[i] = assetRegistry.getAssetConfig(assets[i]);
        }
    }

    /// @dev Reads `PoolConfig` for `pid` from `launchHook`.
    function _readPoolConfig(PoolId pid) internal view returns (PoolConfig memory cfg) {
        (
            address token,
            address quoteAsset,
            address creator,
            uint40 launchedAt,
            uint16 totalFeeBps,
            bool feeLocked,
            bool antiSniperEnabled,
            bool isCto,
            bool tokenIsCurrency0,
            VaultMode vaultMode,
            address dividendRewardAsset,
            bytes32 xHandleHash
            // Read-only helper invoked inside `getTokensOverview` batch loop.
            // forge-lint: disable-next-line(calls-loop)
        ) = launchHook.poolConfigs(pid);

        cfg = PoolConfig({
            token: token,
            quoteAsset: quoteAsset,
            creator: creator,
            launchedAt: launchedAt,
            totalFeeBps: totalFeeBps,
            feeLocked: feeLocked,
            antiSniperEnabled: antiSniperEnabled,
            isCto: isCto,
            tokenIsCurrency0: tokenIsCurrency0,
            vaultMode: vaultMode,
            dividendRewardAsset: dividendRewardAsset,
            xHandleHash: xHandleHash
        });
    }

    /// @dev Reads `PoolKey` for `pid` from `launchHook`.
    function _readPoolKey(PoolId pid) internal view returns (PoolKey memory key) {
        // Read-only helper invoked inside `getTokensOverview` batch loop.
        // forge-lint: disable-next-line(calls-loop)
        (Currency currency0, Currency currency1, uint24 fee, int24 tickSpacing, IHooks hooks) = launchHook.poolKeys(pid);
        key = PoolKey({currency0: currency0, currency1: currency1, fee: fee, tickSpacing: tickSpacing, hooks: hooks});
    }

    /// @dev Reads hard-asset dividend vault state and computes emergency TWAP readiness for `token`.
    function _readDividendView(address token) internal view returns (TokenDividendView memory divView) {
        (
            address quoteAsset,
            address rewardAsset,
            uint256 accRewardPerShare,
            uint256 eligibleSupply,
            uint256 pendingQuote,
            uint256 totalConverted,
            uint256 totalClaimed,
            uint40 lastConvertAt,
            uint40 firstPendingSince,
            bool registered
            // Read-only helper invoked inside `getTokensOverview` batch loop.
            // forge-lint: disable-next-line(calls-loop)
        ) = dividendVault.tokenStates(token);

        bool emergencyReady = registered && eligibleSupply > 0 && firstPendingSince != 0
            // Read-only emergency readiness check mirroring vault 24h stall window.
            // forge-lint: disable-next-line(calls-loop, block-timestamp)
            && block.timestamp >= uint256(firstPendingSince) + dividendVault.EMERGENCY_STALL_WINDOW();

        if (emergencyReady) {
            // Read-only batched lens reads for emergency route validation.
            // forge-lint: disable-next-line(calls-loop)
            AssetConfig memory quoteCfg = assetRegistry.getAssetConfig(quoteAsset);
            // forge-lint: disable-next-line(calls-loop)
            AssetConfig memory rewardCfg = assetRegistry.getAssetConfig(rewardAsset);
            PairRoute memory route;
            if (quoteAsset != rewardAsset) {
                // forge-lint: disable-next-line(calls-loop)
                route = assetRegistry.getPairRoute(quoteAsset, rewardAsset);
            }
            uint128 effectiveMaxClip = route.maxClipQuote != 0 && route.maxClipQuote < quoteCfg.maxClipQuote
                ? route.maxClipQuote
                : quoteCfg.maxClipQuote;
            bool clipValid = quoteCfg.minConvertAmount > 0 && effectiveMaxClip >= quoteCfg.minConvertAmount
                && pendingQuote >= quoteCfg.minConvertAmount;
            bool cooldownElapsed =
            // Read-only cooldown check mirroring vault conversion cooldown.
            // forge-lint: disable-next-line(block-timestamp)
                lastConvertAt == 0 || block.timestamp >= uint256(lastConvertAt) + uint256(rewardCfg.cooldownSeconds);
            bool routeValid = true;
            if (quoteAsset != rewardAsset) {
                if (route.venue == RouteVenue.V3) {
                    routeValid = route.twapPool != address(0) && route.v3FeeTier != 0;
                } else if (route.venue == RouteVenue.V4) {
                    // forge-lint: disable-next-line(calls-loop)
                    address fillerAddr = address(dividendVault.filler());
                    if (rewardAsset == address(0) || fillerAddr == address(0)) {
                        routeValid = false;
                    } else {
                        (
                            uint256 rateE18,
                            uint40 updatedAt,
                            uint32 maxAge,
                            // Read-only rate freshness check; spread field is unused for readiness boolean.
                            // forge-lint: disable-next-line(calls-loop, unused-return)
                        ) = dividendVault.filler().rates(quoteAsset, rewardAsset);
                        // forge-lint: disable-next-line(block-timestamp)
                        routeValid = rateE18 > 0 && block.timestamp <= uint256(updatedAt) + uint256(maxAge)
                            && _safeBalanceOf(rewardAsset, fillerAddr) > 0;
                    }
                } else {
                    routeValid = false;
                }
            }
            emergencyReady = clipValid && cooldownElapsed && routeValid;
        }

        divView = TokenDividendView({
            registered: registered,
            quoteAsset: quoteAsset,
            rewardAsset: rewardAsset,
            accRewardPerShare: accRewardPerShare,
            eligibleSupply: eligibleSupply,
            pendingQuote: pendingQuote,
            totalConverted: totalConverted,
            totalClaimed: totalClaimed,
            lastConvertAt: lastConvertAt,
            firstPendingSince: firstPendingSince,
            emergencyReady: emergencyReady
        });
    }

    /// @dev Safely reads `IERC20.totalSupply()`, returning `0` if `token` has no bytecode, reverts, or returns `< 32` bytes.
    function _safeTotalSupply(address token) internal view returns (uint256) {
        if (token == address(0) || token.code.length == 0) return 0;
        // Read-only staticcall used inside batched periphery view helpers.
        // forge-lint: disable-next-line(calls-loop)
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeCall(IERC20.totalSupply, ()));
        if (!ok || ret.length < 32) return 0;
        return abi.decode(ret, (uint256));
    }

    /// @dev Safely reads `IERC20.balanceOf(account)`, returning `0` if `token` has no bytecode, reverts, or returns `< 32` bytes.
    function _safeBalanceOf(address token, address account) internal view returns (uint256) {
        if (token == address(0) || token.code.length == 0) return 0;
        // Read-only staticcall used inside batched periphery view helpers.
        // forge-lint: disable-next-line(calls-loop)
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeCall(IERC20.balanceOf, (account)));
        if (!ok || ret.length < 32) return 0;
        return abi.decode(ret, (uint256));
    }

    /// @dev Ensures a required protocol dependency address is non-zero and holds deployed bytecode.
    function _requireContract(address target) internal view {
        if (target == address(0) || target.code.length == 0) revert PourErrors.ZeroAddress();
    }
}
