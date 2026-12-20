// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {
    AssetConfig,
    IAssetRegistry,
    IUniswapV3FactoryMinimal,
    IUniswapV3PoolOracleMinimal,
    PairRoute,
    RouteVenue
} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title AssetRegistry
/// @notice Canonical registry of launch quote currencies, hard-asset dividend rewards, swap routes, and slippage bounds.
contract AssetRegistry is IAssetRegistry {
    using PoolIdLibrary for PoolKey;

    /// @notice Hard protocol ceiling on per-clip price impact during hard-asset conversion (3%).
    uint16 public constant MAX_IMPACT_BPS = 300;

    /// @notice Minimum Uniswap V3 oracle observation cardinality required when registering a TWAP pool.
    uint16 public constant MIN_TWAP_OBSERVATION_CARDINALITY = 10;

    /// @notice Maximum relative center shift permitted per governance collar re-center call (20%).
    uint16 public constant MAX_COLLAR_RECENTER_MOVE_BPS = 2000;

    /// @notice Minimum elapsed seconds required between consecutive collar re-center calls per pair (24 hours).
    uint32 public constant COLLAR_RECENTER_COOLDOWN = 24 hours;

    /// @dev Basis points denominator (100%).
    uint256 private constant BPS_DENOMINATOR = 10_000;

    /// @notice Governance-bounded `[minRateE18, maxRateE18]` price collar and re-center cooldown state.
    struct CollarBounds {
        uint256 minRateE18;
        uint256 maxRateE18;
        uint40 lastRecenteredAt;
    }

    /// @notice Canonical Uniswap V4 `PoolManager` queried when validating V4 route pool keys.
    IPoolManager public immutable poolManager;

    /// @notice Canonical Uniswap V3 factory queried when validating V3 TWAP pool addresses.
    address public immutable v3Factory;

    /// @notice Canonical wrapped native `HYPE` token used to normalize `address(0)` in V3 pool checks.
    address public immutable whype;

    /// @notice Active governance address authorized to configure assets, routes, and transfer control.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @dev Per-asset configuration keyed by token address (`address(0)` denotes native `HYPE`).
    mapping(address asset => AssetConfig config) private _configs;

    /// @dev Tracks whether an asset has already been recorded in `_configuredAssets`.
    mapping(address asset => bool tracked) private _isConfigured;

    /// @dev Deduplicated list of all configured asset addresses for on-chain enumeration.
    address[] private _configuredAssets;

    /// @dev Per-pair swap routing configuration keyed by `(quoteAsset, rewardAsset)`.
    mapping(address quoteAsset => mapping(address rewardAsset => PairRoute route)) private _pairRoutes;

    /// @dev Per-pair bounded price collar keyed by `(quoteAsset, rewardAsset)` (`rewardPerQuoteE18`).
    mapping(address quoteAsset => mapping(address rewardAsset => CollarBounds bounds)) private _collarBounds;

    /// @notice Emitted once when governance seeds the initial `[minRateE18, maxRateE18]` collar for a pair.
    event CollarBoundsInitialized(
        address indexed quoteAsset, address indexed rewardAsset, uint256 minRateE18, uint256 maxRateE18
    );

    /// @notice Emitted whenever governance re-centers an existing price collar within the 20%/24h no-widening guard.
    event CollarBoundsRecentered(
        address indexed quoteAsset,
        address indexed rewardAsset,
        uint256 oldMinRateE18,
        uint256 oldMaxRateE18,
        uint256 newMinRateE18,
        uint256 newMaxRateE18
    );

    /// @notice Emitted whenever an asset's quote, reward, or slippage configuration is updated.
    event AssetConfigured(
        address indexed asset, bool directQuoteEnabled, bool dividendRewardEnabled, uint16 maxImpactBps
    );

    /// @notice Emitted whenever a `(quoteAsset, rewardAsset)` swap route is configured or cleared.
    event PairRouteConfigured(
        address indexed quoteAsset,
        address indexed rewardAsset,
        RouteVenue venue,
        bytes32 hop1PoolId,
        bytes32 hop2PoolId,
        address twapPool,
        uint24 v3FeeTier,
        uint128 maxClipQuote
    );

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys the registry with governance, Uniswap V4 `PoolManager`, Uniswap V3 factory, and `WHYPE`.
    /// @param governance_ Non-zero address granted initial governance authority.
    /// @param poolManager_ Non-zero Uniswap V4 `PoolManager` address used to verify V4 routes on-chain.
    /// @param v3Factory_ Non-zero Uniswap V3 factory address used to verify TWAP pool authenticity on-chain.
    /// @param whype_ Non-zero wrapped native `HYPE` address used to normalize `address(0)` for V3 checks.
    constructor(address governance_, address poolManager_, address v3Factory_, address whype_) {
        if (governance_ == address(0) || poolManager_ == address(0) || v3Factory_ == address(0) || whype_ == address(0))
        {
            revert PourErrors.ZeroAddress();
        }
        governance = governance_;
        poolManager = IPoolManager(poolManager_);
        v3Factory = v3Factory_;
        whype = whype_;
        emit GovernanceTransferred(address(0), governance_);
    }

    /// @notice Starts a two-step governance transfer to `newGovernance`.
    /// @param newGovernance Non-zero address that must call `acceptGovernance` to complete transfer.
    function transferGovernance(address newGovernance) external onlyGovernance {
        if (newGovernance == address(0)) revert PourErrors.ZeroAddress();
        pendingGovernance = newGovernance;
        emit GovernanceTransferStarted(governance, newGovernance);
    }

    /// @notice Completes a pending two-step governance transfer.
    function acceptGovernance() external {
        address newGovernance = pendingGovernance;
        if (newGovernance == address(0) || msg.sender != newGovernance) revert PourErrors.Unauthorized();
        address previousGovernance = governance;
        governance = newGovernance;
        delete pendingGovernance;
        emit GovernanceTransferred(previousGovernance, newGovernance);
    }

    /// @notice Configures quote eligibility, dividend reward eligibility, and clip bounds for `asset`.
    /// @param asset Token address (`address(0)` denotes native `HYPE`).
    /// @param cfg Validated asset configuration parameters.
    function setAssetConfig(address asset, AssetConfig calldata cfg) external onlyGovernance {
        _setAssetConfig(asset, cfg);
    }

    /// @notice Configures multiple assets in a single governance transaction.
    /// @param assets Token addresses (`address(0)` denotes native `HYPE`).
    /// @param cfgs Matching array of validated asset configurations.
    function setAssetConfigsBatch(address[] calldata assets, AssetConfig[] calldata cfgs) external onlyGovernance {
        uint256 len = assets.length;
        if (len != cfgs.length) revert PourErrors.InvalidClipConfig();
        for (uint256 i; i < len; ++i) {
            _setAssetConfig(assets[i], cfgs[i]);
        }
    }

    /// @notice Configures or clears the swap route for converting `quoteAsset` into `rewardAsset`.
    /// @dev For `RouteVenue.V4`, validates on chain that every `PoolKey` is hookless, canonically sorted,
    ///      initialized with active liquidity on `poolManager`, and connects `quoteAsset` to `rewardAsset`.
    /// @param quoteAsset Launch quote currency (`address(0)` denotes native `HYPE`).
    /// @param rewardAsset Hard-asset dividend reward currency (`address(0)` denotes native `HYPE`).
    /// @param route Validated route specification (`RouteVenue.NONE` clears the route).
    function setPairRoute(address quoteAsset, address rewardAsset, PairRoute calldata route) external onlyGovernance {
        _setPairRoute(quoteAsset, rewardAsset, route);
    }

    /// @notice Configures or clears multiple swap routes in a single governance transaction.
    /// @param quoteAssets Ordered launch quote currencies.
    /// @param rewardAssets Ordered target reward currencies matching `quoteAssets`.
    /// @param routes Ordered validated route specifications matching `quoteAssets`.
    function setPairRoutesBatch(
        address[] calldata quoteAssets,
        address[] calldata rewardAssets,
        PairRoute[] calldata routes
    ) external onlyGovernance {
        uint256 len = quoteAssets.length;
        if (len != rewardAssets.length || len != routes.length) revert PourErrors.InvalidRoute();
        for (uint256 i; i < len; ++i) {
            _setPairRoute(quoteAssets[i], rewardAssets[i], routes[i]);
        }
    }

    /// @dev Validates and stores a single swap route entry.
    function _setPairRoute(address quoteAsset, address rewardAsset, PairRoute calldata route) internal {
        if (route.venue == RouteVenue.NONE) {
            delete _pairRoutes[quoteAsset][rewardAsset];
            emit PairRouteConfigured(quoteAsset, rewardAsset, RouteVenue.NONE, bytes32(0), bytes32(0), address(0), 0, 0);
            return;
        }

        // Batch route updates must revert atomically if any entry fails validation.
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (quoteAsset == rewardAsset) revert PourErrors.InvalidRoute();

        if (route.venue == RouteVenue.V3) {
            if (route.hasHop2 || !_isEmptyPoolKey(route.hop1) || !_isEmptyPoolKey(route.hop2)) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert PourErrors.InvalidRoute();
            }
            if (route.twapPool == address(0) && route.v3FeeTier == 0) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert PourErrors.InvalidRoute();
            }
            if (!_isValidV3FeeTier(route.v3FeeTier)) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert PourErrors.InvalidRoute();
            }
            if (route.twapPool != address(0)) {
                uint24 effectiveFee = route.v3FeeTier != 0
                    ? route.v3FeeTier
                    : (quoteAsset == address(0) ? _configs[rewardAsset].v3FeeTier : 0);
                _validateV3TwapPool(route.twapPool, quoteAsset, rewardAsset, effectiveFee);
            }

            _pairRoutes[quoteAsset][rewardAsset] = route;
            emit PairRouteConfigured(
                quoteAsset,
                rewardAsset,
                RouteVenue.V3,
                bytes32(0),
                bytes32(0),
                route.twapPool,
                route.v3FeeTier,
                route.maxClipQuote
            );
            return;
        }

        if (route.venue == RouteVenue.V4) {
            if (route.twapPool != address(0) || route.v3FeeTier != 0) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert PourErrors.InvalidRoute();
            }

            bytes32 hop1Id = _validateV4Pool(route.hop1);
            bytes32 hop2Id = bytes32(0);

            if (!route.hasHop2) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (!_isEmptyPoolKey(route.hop2)) revert PourErrors.InvalidRoute();
                if (_otherCurrency(route.hop1, quoteAsset) != rewardAsset) {
                    // forge-lint: disable-next-line(require-revert-in-loop)
                    revert PourErrors.InvalidRoute();
                }
            } else {
                hop2Id = _validateV4Pool(route.hop2);
                address mid = _otherCurrency(route.hop1, quoteAsset);
                if (mid == rewardAsset || _otherCurrency(route.hop2, mid) != rewardAsset) {
                    // forge-lint: disable-next-line(require-revert-in-loop)
                    revert PourErrors.InvalidRoute();
                }
            }

            _pairRoutes[quoteAsset][rewardAsset] = route;
            emit PairRouteConfigured(
                quoteAsset, rewardAsset, RouteVenue.V4, hop1Id, hop2Id, address(0), 0, route.maxClipQuote
            );
            return;
        }

        // forge-lint: disable-next-line(require-revert-in-loop)
        revert PourErrors.InvalidRoute();
    }

    /// @inheritdoc IAssetRegistry
    function getAssetConfig(address asset) external view override returns (AssetConfig memory) {
        return _configs[asset];
    }

    /// @inheritdoc IAssetRegistry
    function getPairRoute(address quoteAsset, address rewardAsset)
        external
        view
        override
        returns (PairRoute memory route)
    {
        route = _pairRoutes[quoteAsset][rewardAsset];

        // Only native `HYPE` (`address(0)`) falls back to `rewardAsset`'s legacy V3 fields when no V4 route exists.
        if (quoteAsset == address(0)) {
            AssetConfig storage rewardCfg = _configs[rewardAsset];
            if (route.venue == RouteVenue.NONE) {
                if (rewardCfg.twapPool != address(0) || rewardCfg.v3FeeTier != 0) {
                    route.venue = RouteVenue.V3;
                    route.twapPool = rewardCfg.twapPool;
                    route.v3FeeTier = rewardCfg.v3FeeTier;
                }
            } else if (route.venue == RouteVenue.V3) {
                if (route.twapPool == address(0)) {
                    route.twapPool = rewardCfg.twapPool;
                }
                if (route.v3FeeTier == 0) {
                    route.v3FeeTier = rewardCfg.v3FeeTier;
                }
            }
        }
    }

    /// @inheritdoc IAssetRegistry
    function isDirectQuoteEnabled(address asset) external view override returns (bool) {
        return _configs[asset].directQuoteEnabled;
    }

    /// @inheritdoc IAssetRegistry
    function isDividendRewardEnabled(address asset) external view override returns (bool) {
        return _configs[asset].dividendRewardEnabled;
    }

    /// @notice Returns every asset address that has been configured at least once.
    function configuredAssets() external view returns (address[] memory) {
        return _configuredAssets;
    }

    /// @inheritdoc IAssetRegistry
    function getCollarBounds(address quoteAsset, address rewardAsset)
        external
        view
        override
        returns (uint256 minRateE18, uint256 maxRateE18, uint40 lastRecenteredAt)
    {
        CollarBounds storage b = _collarBounds[quoteAsset][rewardAsset];
        return (b.minRateE18, b.maxRateE18, b.lastRecenteredAt);
    }

    /// @notice Seeds the one-time initial `[minRateE18, maxRateE18]` price collar for `(quoteAsset, rewardAsset)`.
    /// @dev Subsequent moves must go through `recenterCollarBounds` (max 20% center move, once per 24h, never widens).
    function setInitialCollarBounds(address quoteAsset, address rewardAsset, uint256 minRateE18, uint256 maxRateE18)
        external
        onlyGovernance
    {
        _setInitialCollarBounds(quoteAsset, rewardAsset, minRateE18, maxRateE18);
    }

    /// @notice Seeds multiple initial price collars in a single governance transaction.
    function setInitialCollarBoundsBatch(
        address[] calldata quoteAssets,
        address[] calldata rewardAssets,
        uint256[] calldata minRatesE18,
        uint256[] calldata maxRatesE18
    ) external onlyGovernance {
        uint256 len = quoteAssets.length;
        if (len != rewardAssets.length || len != minRatesE18.length || len != maxRatesE18.length) {
            revert PourErrors.InvalidClipConfig();
        }
        for (uint256 i; i < len; ++i) {
            _setInitialCollarBounds(quoteAssets[i], rewardAssets[i], minRatesE18[i], maxRatesE18[i]);
        }
    }

    /// @notice Re-centers an existing price collar by at most 20% per call, at most once per 24h, without widening the band.
    /// @param quoteAsset Quote currency address (`address(0)` denotes native `HYPE`).
    /// @param rewardAsset Non-zero reward currency address.
    /// @param newMinRateE18 New lower `rewardPerQuoteE18` bound (strictly non-zero).
    /// @param newMaxRateE18 New upper `rewardPerQuoteE18` bound (`>= newMinRateE18`, relative band `<=` previous band).
    function recenterCollarBounds(address quoteAsset, address rewardAsset, uint256 newMinRateE18, uint256 newMaxRateE18)
        external
        onlyGovernance
    {
        CollarBounds storage b = _collarBounds[quoteAsset][rewardAsset];
        uint256 oldMin = b.minRateE18;
        uint256 oldMax = b.maxRateE18;
        if (oldMin == 0) revert PourErrors.InvalidRoute();
        if (newMinRateE18 == 0 || newMaxRateE18 < newMinRateE18) revert PourErrors.InvalidImpactCap();

        // 24-hour governance re-center cooldown tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (b.lastRecenteredAt != 0 && block.timestamp < uint256(b.lastRecenteredAt) + COLLAR_RECENTER_COOLDOWN) {
            revert PourErrors.CooldownActive();
        }

        uint256 oldCenter = Math.average(oldMin, oldMax);
        uint256 newCenter = Math.average(newMinRateE18, newMaxRateE18);
        uint256 centerDelta = newCenter > oldCenter ? newCenter - oldCenter : oldCenter - newCenter;
        uint256 maxCenterMove = FullMath.mulDiv(oldCenter, MAX_COLLAR_RECENTER_MOVE_BPS, BPS_DENOMINATOR);
        if (centerDelta > maxCenterMove) revert PourErrors.InvalidImpactCap();

        // Strictly forbid widening the relative band (`newMax / newMin <= oldMax / oldMin`).
        if (FullMath.mulDivRoundingUp(newMaxRateE18, oldMin, newMinRateE18) > oldMax) {
            revert PourErrors.InvalidImpactCap();
        }

        b.minRateE18 = newMinRateE18;
        b.maxRateE18 = newMaxRateE18;
        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        b.lastRecenteredAt = uint40(block.timestamp);

        emit CollarBoundsRecentered(quoteAsset, rewardAsset, oldMin, oldMax, newMinRateE18, newMaxRateE18);
    }

    function _setInitialCollarBounds(address quoteAsset, address rewardAsset, uint256 minRateE18, uint256 maxRateE18)
        internal
    {
        // Batch collar seeding must revert atomically if any entry is invalid or already initialized.
        // forge-lint: disable-start(require-revert-in-loop)
        if (rewardAsset == address(0)) revert PourErrors.ZeroAddress();
        if (minRateE18 == 0 || maxRateE18 < minRateE18) revert PourErrors.InvalidImpactCap();
        CollarBounds storage b = _collarBounds[quoteAsset][rewardAsset];
        if (b.minRateE18 != 0) revert PourErrors.AlreadyInitialized();
        // forge-lint: disable-end(require-revert-in-loop)

        b.minRateE18 = minRateE18;
        b.maxRateE18 = maxRateE18;
        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        b.lastRecenteredAt = uint40(block.timestamp);

        emit CollarBoundsInitialized(quoteAsset, rewardAsset, minRateE18, maxRateE18);
    }

    /// @dev Validates and persists a single asset configuration.
    function _setAssetConfig(address asset, AssetConfig calldata cfg) internal {
        // Batch config updates must revert atomically if any entry violates safety caps.
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (cfg.maxImpactBps == 0 || cfg.maxImpactBps > MAX_IMPACT_BPS) revert PourErrors.InvalidImpactCap();
        if (cfg.minConvertAmount == 0 || cfg.maxClipQuote < cfg.minConvertAmount) {
            // forge-lint: disable-next-line(require-revert-in-loop)
            revert PourErrors.InvalidClipConfig();
        }
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (cfg.directQuoteEnabled && cfg.lpRangeTicks <= 0) revert PourErrors.InvalidClipConfig();
        // forge-lint: disable-next-line(require-revert-in-loop)
        if (!_isValidV3FeeTier(cfg.v3FeeTier)) revert PourErrors.InvalidRoute();
        if (cfg.twapPool != address(0)) {
            _validateV3TwapPool(cfg.twapPool, address(0), asset, cfg.v3FeeTier);
        }

        _configs[asset] = cfg;
        if (!_isConfigured[asset]) {
            _isConfigured[asset] = true;
            _configuredAssets.push(asset);
        }

        emit AssetConfigured(asset, cfg.directQuoteEnabled, cfg.dividendRewardEnabled, cfg.maxImpactBps);
    }

    /// @dev Returns true when `feeTier` is zero (unset) or a canonical Uniswap V3 fee tier.
    function _isValidV3FeeTier(uint24 feeTier) internal pure returns (bool) {
        return feeTier == 0 || feeTier == 100 || feeTier == 500 || feeTier == 3000 || feeTier == 10_000;
    }

    /// @dev Verifies a Uniswap V3 TWAP pool belongs to `v3Factory`, matches `(quoteAsset, rewardAsset, v3FeeTier)`,
    ///      is initialized, and holds at least `MIN_TWAP_OBSERVATION_CARDINALITY` observations.
    function _validateV3TwapPool(address twapPool, address quoteAsset, address rewardAsset, uint24 v3FeeTier)
        internal
        view
    {
        // Batch config and route registration must query factory/pool state per entry and revert atomically on failure.
        // forge-lint: disable-start(require-revert-in-loop, calls-loop)
        address tokenA = quoteAsset == address(0) ? whype : quoteAsset;
        address tokenB = rewardAsset == address(0) ? whype : rewardAsset;
        if (tokenA == tokenB || v3FeeTier == 0 || twapPool.code.length == 0) {
            revert PourErrors.InvalidRoute();
        }

        try IUniswapV3FactoryMinimal(v3Factory).getPool(tokenA, tokenB, v3FeeTier) returns (address factoryPool) {
            if (factoryPool != twapPool) revert PourErrors.InvalidRoute();
        } catch {
            revert PourErrors.InvalidRoute();
        }

        IUniswapV3PoolOracleMinimal pool = IUniswapV3PoolOracleMinimal(twapPool);
        address t0 = address(0);
        address t1 = address(0);
        uint24 poolFee = 0;
        uint160 sqrtPriceX96 = 0;
        uint16 observationCardinality = 0;

        try pool.token0() returns (address token0_) {
            t0 = token0_;
        } catch {
            revert PourErrors.InvalidRoute();
        }
        try pool.token1() returns (address token1_) {
            t1 = token1_;
        } catch {
            revert PourErrors.InvalidRoute();
        }
        try pool.fee() returns (uint24 fee_) {
            poolFee = fee_;
        } catch {
            revert PourErrors.InvalidRoute();
        }
        if (!((t0 == tokenA && t1 == tokenB) || (t0 == tokenB && t1 == tokenA)) || poolFee != v3FeeTier) {
            revert PourErrors.InvalidRoute();
        }

        // Only sqrtPriceX96 and observationCardinality from slot0 are needed for TWAP pool validation.
        // forge-lint: disable-next-line(unused-return)
        try pool.slot0() returns (uint160 sqrtPriceX96_, int24, uint16, uint16 cardinality_, uint16, uint8, bool) {
            sqrtPriceX96 = sqrtPriceX96_;
            observationCardinality = cardinality_;
        } catch {
            revert PourErrors.InvalidRoute();
        }
        if (sqrtPriceX96 == 0) revert PourErrors.InvalidRoute();
        if (observationCardinality < MIN_TWAP_OBSERVATION_CARDINALITY) {
            revert PourErrors.InsufficientTwapCardinality();
        }
        // forge-lint: disable-end(require-revert-in-loop, calls-loop)
    }

    /// @dev Verifies a Uniswap V4 `PoolKey` is hookless, sorted, initialized, and has active liquidity on `poolManager`.
    function _validateV4Pool(PoolKey calldata key) internal view returns (bytes32 rawPoolId) {
        // Batch route registration must revert atomically when any V4 pool fails on-chain liveness checks.
        // forge-lint: disable-start(require-revert-in-loop)
        if (address(key.hooks) != address(0)) revert PourErrors.InvalidRoute();
        if (key.tickSpacing <= 0) revert PourErrors.InvalidRoute();
        if (Currency.unwrap(key.currency0) >= Currency.unwrap(key.currency1)) revert PourErrors.InvalidRoute();

        PoolKey memory memKey = key;
        PoolId pid = memKey.toId();
        rawPoolId = PoolId.unwrap(pid);

        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(poolManager, pid);
        if (sqrtPriceX96 == 0) revert PourErrors.InvalidRoute();

        uint128 liquidity = StateLibrary.getLiquidity(poolManager, pid);
        if (liquidity == 0) revert PourErrors.InvalidRoute();
        // forge-lint: disable-end(require-revert-in-loop)
    }

    /// @dev Returns the counterparty currency in `key` given `asset`, reverting if `asset` is not in `key`.
    function _otherCurrency(PoolKey calldata key, address asset) internal pure returns (address) {
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        if (c0 == asset) return c1;
        if (c1 == asset) return c0;
        // Batch route registration must revert atomically on disconnected hops.
        // forge-lint: disable-next-line(require-revert-in-loop)
        revert PourErrors.InvalidRoute();
    }

    /// @dev Returns true when every field of a `PoolKey` is zeroed.
    function _isEmptyPoolKey(PoolKey calldata key) internal pure returns (bool) {
        return Currency.unwrap(key.currency0) == address(0) && Currency.unwrap(key.currency1) == address(0)
            && key.fee == 0 && key.tickSpacing == 0 && address(key.hooks) == address(0);
    }
}
