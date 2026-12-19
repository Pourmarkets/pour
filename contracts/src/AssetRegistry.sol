// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetConfig, IAssetRegistry, PairRoute, RouteVenue} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title AssetRegistry
/// @notice Canonical registry of launch quote currencies, hard-asset dividend rewards, swap routes, and slippage bounds.
contract AssetRegistry is IAssetRegistry {
    using PoolIdLibrary for PoolKey;

    /// @notice Hard protocol ceiling on per-clip price impact during hard-asset conversion (3%).
    uint16 public constant MAX_IMPACT_BPS = 300;

    /// @notice Canonical Uniswap V4 `PoolManager` queried when validating V4 route pool keys.
    IPoolManager public immutable poolManager;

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

    /// @notice Deploys the registry with an initial governance address and Uniswap V4 `PoolManager`.
    /// @param governance_ Non-zero address granted initial governance authority.
    /// @param poolManager_ Non-zero Uniswap V4 `PoolManager` address used to verify V4 routes on-chain.
    constructor(address governance_, address poolManager_) {
        if (governance_ == address(0) || poolManager_ == address(0)) revert PourErrors.ZeroAddress();
        governance = governance_;
        poolManager = IPoolManager(poolManager_);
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
            if (
                route.v3FeeTier != 0 && route.v3FeeTier != 100 && route.v3FeeTier != 500 && route.v3FeeTier != 3000
                    && route.v3FeeTier != 10_000
            ) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert PourErrors.InvalidRoute();
            }
            if (route.twapPool != address(0) && route.twapPool.code.length == 0) {
                // forge-lint: disable-next-line(require-revert-in-loop)
                revert PourErrors.InvalidRoute();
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

        _configs[asset] = cfg;
        if (!_isConfigured[asset]) {
            _isConfigured[asset] = true;
            _configuredAssets.push(asset);
        }

        emit AssetConfigured(asset, cfg.directQuoteEnabled, cfg.dividendRewardEnabled, cfg.maxImpactBps);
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
