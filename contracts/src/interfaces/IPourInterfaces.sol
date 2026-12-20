// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

/// @notice Fee distribution mode selected at token launch and immutable for the lifetime of the pool.
enum VaultMode {
    HARD_ASSET_DIVIDEND,
    X_HANDLE_SOCIAL,
    COMBO_50_50,
    BUYBACK_BURN,
    TEAM_CTO_SPLIT,
    POUR_SPLIT
}

/// @notice Per-asset configuration stored in `AssetRegistry` for direct launch quotes and dividend rewards.
struct AssetConfig {
    /// @notice Whether this asset may be used directly as a pool launch quote currency.
    bool directQuoteEnabled;
    /// @notice Whether this asset may be selected as a hard-asset dividend reward currency.
    bool dividendRewardEnabled;
    /// @notice Initial full-range liquidity start tick when launching against this quote asset.
    int24 startTick;
    /// @notice Liquidity tick span for launches quoting in this asset.
    int24 lpRangeTicks;
    /// @notice Maximum allowed price impact in basis points during reward conversion (`<= 300`).
    uint16 maxImpactBps;
    /// @notice Minimum seconds between successive reward conversion clips.
    uint32 cooldownSeconds;
    /// @notice Minimum accrued quote amount required before triggering conversion.
    uint128 minConvertAmount;
    /// @notice Maximum quote amount converted in a single clip.
    uint128 maxClipQuote;
    /// @notice Optional Uniswap V3 pool used for the 24-hour emergency TWAP fallback oracle.
    address twapPool;
    /// @notice Uniswap V3 fee tier used to swap between this asset and `WHYPE` / quote.
    uint24 v3FeeTier;
}

/// @notice Per-asset conversion batching and slippage configuration stored in `DailyArena`.
struct ArenaAssetConfig {
    /// @notice Minimum estimated native `HYPE` batch value required before converting accrued ERC-20 pot fees.
    uint128 minBatchHype;
    /// @notice Maximum allowed gas cost as a share of converted `HYPE` value in basis points (`50..1000`).
    uint16 maxGasShareBps;
    /// @notice Maximum allowed price impact in basis points during asset-to-HYPE conversion (`10..300`).
    uint16 maxImpactBps;
}

/// @notice Execution venue configured for converting a `(quoteAsset, rewardAsset)` pair.
enum RouteVenue {
    NONE,
    V3,
    V4
}

/// @notice Full swap route configuration for converting `quoteAsset` into `rewardAsset`.
struct PairRoute {
    /// @notice Active swap venue (`NONE` defers to `HardAssetFiller`, `V3` uses `SwapRouter02`, `V4` uses `PoolManager`).
    RouteVenue venue;
    /// @notice Primary Uniswap V4 `PoolKey` for hop 1 (used when `venue == RouteVenue.V4`).
    PoolKey hop1;
    /// @notice True when a second Uniswap V4 hop is required (e.g. `USDC -> HYPE -> rewardAsset`).
    bool hasHop2;
    /// @notice Secondary Uniswap V4 `PoolKey` for hop 2 (used when `venue == RouteVenue.V4 && hasHop2`).
    PoolKey hop2;
    /// @notice Optional Uniswap V3 pool used for 30-minute emergency TWAP observations (when `venue == RouteVenue.V3`).
    address twapPool;
    /// @notice Uniswap V3 fee tier used to swap `quoteAsset` into `rewardAsset` (when `venue == RouteVenue.V3`).
    uint24 v3FeeTier;
    /// @notice Optional per-route quote clip cap (`0` defers to `quoteCfg.maxClipQuote`).
    uint128 maxClipQuote;
}

/// @notice Recipient allocation entry used when `VaultMode.TEAM_CTO_SPLIT` or `VaultMode.POUR_SPLIT` is active.
struct SplitRecipient {
    /// @notice Beneficiary wallet receiving a share of creator fees.
    address account;
    /// @notice Share of creator fees in basis points (`10_000` sum for `TEAM_CTO_SPLIT`; `1_500` each for `POUR_SPLIT`).
    uint16 bps;
}

/// @notice Parameters supplied to `LaunchFactory` when creating a new token and locked Uniswap V4 pool.
struct LaunchParams {
    /// @notice ERC-20 token name.
    string name;
    /// @notice ERC-20 token symbol.
    string symbol;
    /// @notice Quote asset address (`address(0)` denotes native `HYPE`).
    address quoteAsset;
    /// @notice Total swap fee tier in basis points (`100`, `200`, `300`, or `500`).
    uint16 totalFeeBps;
    /// @notice Enables the launch-window anti-sniper fee decay curve when true.
    bool antiSniperEnabled;
    /// @notice Creator fee routing mode for the pool.
    VaultMode vaultMode;
    /// @notice Hard-asset reward token (required for `HARD_ASSET_DIVIDEND`, `COMBO_50_50`, and `POUR_SPLIT` where it must match `pourQuoteAsset`).
    address dividendRewardAsset;
    /// @notice `keccak256` hash of the normalized X handle (required for `X_HANDLE_SOCIAL` and `COMBO_50_50`).
    bytes32 xHandleHash;
    /// @notice Fee split entries (length 1..5 summing to `10_000` for `TEAM_CTO_SPLIT`; length 2 `[marketing, treasury]` at `1_500` bps each for `POUR_SPLIT`).
    SplitRecipient[] teamSplits;
    /// @notice Optional verified Montra origin token address for a CTO launch.
    address ctoOriginAddress;
    /// @notice Vanity deployment salt chosen by the creator or pre-mined by the salt signer.
    bytes32 userSalt;
    /// @notice Empty for creator-bound 4-hex client mining; EIP-712 signature for pre-mined 5-6 hex salts.
    bytes saltSig;
    /// @notice Expiration timestamp for `saltSig` (ignored when `saltSig.length == 0`).
    uint256 saltDeadline;
    /// @notice Optional atomic developer buy amount denominated in `quoteAsset` (`<= 10%` token supply).
    uint256 devBuyQuote;
    /// @notice Minimum token output required for the atomic developer buy.
    uint256 minDevTokensOut;
}

/// @notice On-chain configuration tracked by `LaunchHook` for each authorized POUR pool.
struct PoolConfig {
    /// @notice Launched `MemeToken` clone address.
    address token;
    /// @notice Pool quote asset (`address(0)` for native `HYPE`).
    address quoteAsset;
    /// @notice Launch creator address.
    address creator;
    /// @notice Block timestamp when the pool was initialized.
    uint40 launchedAt;
    /// @notice Current total swap fee in basis points.
    uint16 totalFeeBps;
    /// @notice True once the creator permanently locks `totalFeeBps` against further reductions.
    bool feeLocked;
    /// @notice Whether launch-window anti-sniper decay was enabled at creation.
    bool antiSniperEnabled;
    /// @notice Whether this launch is a verified Montra CTO pool.
    bool isCto;
    /// @notice True when `token` is `currency0` in the sorted Uniswap V4 `PoolKey`.
    bool tokenIsCurrency0;
    /// @notice Creator fee routing mode for this pool.
    VaultMode vaultMode;
    /// @notice Reward token distributed by `HardAssetDividendVault` (when applicable).
    address dividendRewardAsset;
    /// @notice Escrowed X handle hash in `SocialFeeVault` (when applicable).
    bytes32 xHandleHash;
}

/// @notice Pending timelocked native community takeover (CTO) proposal stored per pool in `LaunchHook`.
struct PendingCtoTakeover {
    /// @notice Proposed replacement creator wallet (and primary lead for `TEAM_CTO_SPLIT`).
    address proposedLead;
    /// @notice Unix timestamp when governance submitted the proposal.
    uint40 proposedAt;
    /// @notice Earliest unix timestamp when governance may execute the takeover after the 48-hour timelock.
    uint40 executableAt;
    /// @notice True while the proposal awaits execution, veto, or cancellation.
    bool active;
}

/// @title IAssetRegistry
/// @notice Read-only interface to the canonical quote and hard-asset reward registry.
interface IAssetRegistry {
    /// @notice Returns the full configuration for `asset`.
    function getAssetConfig(address asset) external view returns (AssetConfig memory);

    /// @notice Returns true if `asset` is enabled as a direct launch quote currency.
    function isDirectQuoteEnabled(address asset) external view returns (bool);

    /// @notice Returns true if `asset` is enabled as a hard-asset dividend reward currency.
    function isDividendRewardEnabled(address asset) external view returns (bool);

    /// @notice Returns the configured swap route for converting `quoteAsset` into `rewardAsset`.
    function getPairRoute(address quoteAsset, address rewardAsset) external view returns (PairRoute memory);

    /// @notice Returns the canonical wrapped native `HYPE` (`WHYPE`) token address.
    function whype() external view returns (address);

    /// @notice Returns the governance-bounded `[minRateE18, maxRateE18]` collar and last re-center timestamp for a pair.
    function getCollarBounds(address quoteAsset, address rewardAsset)
        external
        view
        returns (uint256 minRateE18, uint256 maxRateE18, uint40 lastRecenteredAt);
}

/// @title IDividendHook
/// @notice Transfer callback invoked by `MemeToken` to keep dividend accounting synchronized.
interface IDividendHook {
    /// @notice Notifies the dividend vault of a token balance change between `from` and `to`.
    function onTokenTransfer(address from, address to, uint256 value) external;
}

/// @title IMemeToken
/// @notice Minimal initialization interface for EIP-1167 `MemeToken` clones.
interface IMemeToken {
    /// @notice Initializes a freshly cloned token, minting fixed supply to `initialHolder`.
    function initialize(string calldata name, string calldata symbol, address initialHolder, address dividendVault)
        external;
}

/// @title IReferralVault
/// @notice Pull-based escrow vault for instant on-chain referral kickbacks.
interface IReferralVault {
    /// @notice Credits `amount` of `asset` (`address(0)` for native `HYPE`) to `referrer`.
    function credit(address referrer, address asset, uint256 amount) external payable;

    /// @notice One-time wiring setter authorizing the canonical `LaunchHook`.
    function setHookOnce(address hook) external;
}

/// @title ISocialFeeVault
/// @notice Escrow vault holding creator fees for verified X handles with permanent wallet binding.
interface ISocialFeeVault {
    /// @notice Credits `amount` of `quoteAsset` accrued by `token` to `handleHash`.
    function credit(address token, bytes32 handleHash, address quoteAsset, uint256 amount) external payable;

    /// @notice One-time wiring setter authorizing the canonical `LaunchHook`.
    function setHookOnce(address hook) external;
}

/// @title IHardAssetFiller
/// @notice Slippage-bounded swap adapter converting accrued quote fees into hard-asset rewards.
interface IHardAssetFiller {
    /// @notice Returns the stored reference exchange rate, freshness window, and spread for a pair.
    function rates(address quoteAsset, address rewardAsset)
        external
        view
        returns (uint256 rewardPerQuoteE18, uint40 updatedAt, uint32 maxAge, uint16 spreadBps);

    /// @notice Returns the governance-enforced `[minRateE18, maxRateE18]` safety collar for a pair.
    function rateBounds(address quoteAsset, address rewardAsset)
        external
        view
        returns (uint256 minRateE18, uint256 maxRateE18);

    /// @notice Swaps `quoteIn` of `quoteAsset` into at least `minRewardOut` of `rewardAsset`.
    function fillQuoteToAsset(address quoteAsset, address rewardAsset, uint256 quoteIn, uint256 minRewardOut)
        external
        payable
        returns (uint256 rewardOut);
}

/// @title IHardAssetDividendVault
/// @notice `O(1)` pull-claim dividend distributor funded by pool swap fees converted into hard assets.
interface IHardAssetDividendVault {
    /// @notice Registers a launched token, its quote/reward pair, and excluded addresses (e.g., `PoolManager`, burn).
    function registerToken(address token, address quoteAsset, address rewardAsset, address[] calldata excludedAddresses)
        external;

    /// @notice Accrues `amount` of quote fees for `token` pending conversion into its reward asset.
    function accrueQuote(address token, uint256 amount) external payable;

    /// @notice Synchronizes holder dividend accounting on token transfer.
    function onTokenTransfer(address from, address to, uint256 amount) external;

    /// @notice One-time wiring setter authorizing `LaunchFactory` and `LaunchHook`.
    function setFactoryAndHookOnce(address factory, address hook) external;
}

/// @title IDailyArena
/// @notice Daily 24-hour UTC `HYPE` buyback leaderboard with a 15-minute permissionless challenge window.
interface IDailyArena {
    /// @notice Records a native `HYPE` pool swap and deposits `potContributionHype` into the active epoch pot.
    function recordHypeSwap(
        address token,
        address buyer,
        address referrer,
        uint256 buyHypeVolume,
        uint256 protocolFeeHype,
        uint256 potContributionHype,
        bool isCtoDayOne
    ) external payable;

    /// @notice Records a non-HYPE ERC-20 pool swap and deposits `potContributionAsset` into the pending asset pot.
    function recordAssetSwap(
        address asset,
        address token,
        address buyer,
        address referrer,
        uint256 buyQuoteVolume,
        uint256 protocolFeeAsset,
        uint256 potContributionAsset,
        bool isCtoDayOne
    ) external;

    /// @notice Credits deferred native `HYPE` pot contributions directly to `epoch` (or `currentEpoch()` if finalized).
    function creditEpochPot(uint256 epoch) external payable;

    /// @notice Credits deferred ERC-20 pot contributions for `asset` redeemed from `PoolManager`.
    function creditAssetPot(address asset, uint256 amount) external;

    /// @notice One-time wiring setter authorizing the canonical `LaunchHook`.
    function setHookOnce(address hook) external;
}

/// @title IPourBuybackVault
/// @notice Accumulator that routes protocol revenue into perpetual buyback-and-burn of the protocol token.
interface IPourBuybackVault {
    /// @notice Accrues `amount` of `asset` (`address(0)` for native `HYPE`) toward protocol buybacks.
    function accrueFee(address asset, uint256 amount) external payable;

    /// @notice One-time wiring setter authorizing the canonical `LaunchHook` for fee-exempt protocol buybacks.
    function setHookOnce(address hook) external;

    /// @notice Proposes the protocol token and its authorized Uniswap V4 pool subject to a 48-hour timelock.
    function proposePourPool(address pourToken, bytes32 poolId) external;

    /// @notice Permanently locks the proposed protocol token and pool once the 48-hour timelock elapses.
    function executePourPool() external;

    /// @notice Cancels a pending protocol token pool proposal prior to execution.
    function cancelPourPoolProposal() external;
}

/// @title ILaunchHook
/// @notice Canonical Uniswap V4 hook enforcing POUR launch registration, fee routing, and buybacks.
interface ILaunchHook {
    /// @notice Registers a newly launched pool configuration and optional team/CTO fee splits.
    function registerPool(PoolKey calldata key, PoolConfig calldata cfg, SplitRecipient[] calldata splits) external;

    /// @notice Toggles the atomic developer-buy fee bypass flag for `poolId` during launch execution.
    function setDevBuyBypass(bytes32 poolId, bool active) external;

    /// @notice Adds permanent initial liquidity owned by the hook for a newly registered pool.
    function addInitialLiquidity(PoolKey calldata key, int24 tickLower, int24 tickUpper, int256 liquidityDelta)
        external
        payable
        returns (BalanceDelta callerDelta);

    /// @notice Accrues `amount` of `quoteAsset` to buy back and burn `token`.
    function accrueTokenBuyback(address token, address quoteAsset, uint256 amount) external payable;

    /// @notice Executes a fee-exempt `quoteAsset -> pourToken` buyback-and-burn directly to `DEAD_ADDRESS`.
    function executePourBuybackBurn(bytes32 poolId, address pourToken, uint256 quoteAmount, uint256 minPourOut)
        external
        payable
        returns (uint256 pourOut);

    /// @notice One-time wiring setter authorizing the canonical `LaunchFactory`.
    function setLaunchFactoryOnce(address factory) external;

    /// @notice One-time wiring setter authorizing the canonical `ZapRouter` to forward payer addresses in `hookData`.
    function setZapRouterOnce(address router) external;

    /// @notice Returns the canonical `LaunchFactory` bound to this hook.
    function launchFactory() external view returns (address);

    /// @notice Returns the canonical `ZapRouter` bound to this hook.
    function zapRouter() external view returns (address);

    /// @notice Returns true if `poolId` was registered through `launchFactory`.
    function poolAuthorized(PoolId poolId) external view returns (bool);

    /// @notice Returns the authorized `PoolId` for a launched `token`.
    function tokenToPoolId(address token) external view returns (PoolId);

    /// @notice Returns the stored immutable configuration for `poolId`.
    function poolConfigs(PoolId poolId)
        external
        view
        returns (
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
        );
}

/// @title IMontraRegistry
/// @notice External registry verifying Montra origin tokens eligible for POUR CTO launches.
/// @dev Elysium fork tests verify the live `isRegistered(address)` selector against the deployed registry (`0xf1e2...`).
interface IMontraRegistry {
    /// @notice Returns true if `token` is a registered Montra origin token.
    function isRegistered(address token) external view returns (bool);
}

/// @title ISwapRouter02
/// @notice Minimal Uniswap V3 `SwapRouter02` single-hop swap interface (selector `0x04e45aaf`, no `deadline` field).
interface ISwapRouter02 {
    /// @notice Parameters for a `SwapRouter02` exact-input single-pool swap (omits V1 `deadline`).
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    /// @notice Returns the canonical Uniswap V3 factory used by `SwapRouter02`.
    function factory() external view returns (address);

    /// @notice Swaps `amountIn` of `tokenIn` for as much as possible of `tokenOut` along a single V3 pool.
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title IUniswapV3FactoryMinimal
/// @notice Minimal Uniswap V3 factory interface queried to confirm canonical TWAP pool deployment.
interface IUniswapV3FactoryMinimal {
    /// @notice Returns the deployed pool address for `(tokenA, tokenB, fee)`, or `address(0)` if none exists.
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool);
}

/// @title IUniswapV3PoolOracleMinimal
/// @notice Minimal Uniswap V3 pool interface queried to validate pair tokens, fee tier, price init, and TWAP cardinality.
interface IUniswapV3PoolOracleMinimal {
    /// @notice Returns the lower sorted pool token address.
    function token0() external view returns (address);

    /// @notice Returns the higher sorted pool token address.
    function token1() external view returns (address);

    /// @notice Returns the pool swap fee tier in hundredths of a bip.
    function fee() external view returns (uint24);

    /// @notice Returns current pool price, tick, and oracle observation cardinality metadata.
    function slot0()
        external
        view
        returns (
            uint160 sqrtPriceX96,
            int24 tick,
            uint16 observationIndex,
            uint16 observationCardinality,
            uint16 observationCardinalityNext,
            uint8 feeProtocol,
            bool unlocked
        );
}

/// @title IWHYPE
/// @notice Minimal wrapped native `HYPE` interface for wrapping and unwrapping native gas tokens.
interface IWHYPE {
    /// @notice Wraps `msg.value` native `HYPE` into `WHYPE`.
    function deposit() external payable;

    /// @notice Unwraps `amount` `WHYPE` back into native `HYPE`.
    function withdraw(uint256 amount) external;
}
