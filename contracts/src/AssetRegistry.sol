// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AssetConfig, IAssetRegistry, PairRoute} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title AssetRegistry
/// @notice Canonical registry of launch quote currencies, hard-asset dividend rewards, and slippage bounds.
contract AssetRegistry is IAssetRegistry {
    /// @notice Hard protocol ceiling on per-clip price impact during hard-asset conversion (3%).
    uint16 public constant MAX_IMPACT_BPS = 300;

    /// @notice Active governance address authorized to configure assets and transfer control.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @dev Per-asset configuration keyed by token address (`address(0)` denotes native `HYPE`).
    mapping(address asset => AssetConfig config) private _configs;

    /// @dev Tracks whether an asset has already been recorded in `_configuredAssets`.
    mapping(address asset => bool tracked) private _isConfigured;

    /// @dev Deduplicated list of all configured asset addresses for on-chain enumeration.
    address[] private _configuredAssets;

    /// @dev Per-pair Uniswap V3 routing configuration keyed by `(quoteAsset, rewardAsset)`.
    mapping(address quoteAsset => mapping(address rewardAsset => PairRoute route)) private _pairRoutes;

    /// @notice Emitted whenever an asset's quote, reward, or slippage configuration is updated.
    event AssetConfigured(
        address indexed asset, bool directQuoteEnabled, bool dividendRewardEnabled, uint16 maxImpactBps
    );

    /// @notice Emitted whenever a `(quoteAsset, rewardAsset)` Uniswap V3 pair route is updated.
    event PairRouteConfigured(
        address indexed quoteAsset, address indexed rewardAsset, address twapPool, uint24 v3FeeTier
    );

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys the registry with an initial governance address.
    /// @param governance_ Non-zero address granted initial governance authority.
    constructor(address governance_) {
        if (governance_ == address(0)) revert PourErrors.ZeroAddress();
        governance = governance_;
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
        if (msg.sender != newGovernance) revert PourErrors.Unauthorized();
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

    /// @notice Configures the Uniswap V3 TWAP pool and swap fee tier for a `(quoteAsset, rewardAsset)` pair.
    /// @param quoteAsset Launch quote currency (`address(0)` denotes native `HYPE`).
    /// @param rewardAsset Hard-asset dividend reward currency (`address(0)` denotes native `HYPE`).
    /// @param twapPool Optional Uniswap V3 pool used for 30-minute emergency TWAP observations.
    /// @param v3FeeTier Uniswap V3 fee tier used to route swaps for this pair.
    function setPairRoute(address quoteAsset, address rewardAsset, address twapPool, uint24 v3FeeTier)
        external
        onlyGovernance
    {
        _pairRoutes[quoteAsset][rewardAsset] = PairRoute({twapPool: twapPool, v3FeeTier: v3FeeTier});
        emit PairRouteConfigured(quoteAsset, rewardAsset, twapPool, v3FeeTier);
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
        returns (address twapPool, uint24 v3FeeTier)
    {
        PairRoute memory route = _pairRoutes[quoteAsset][rewardAsset];
        twapPool = route.twapPool;
        v3FeeTier = route.v3FeeTier;

        // Only native `HYPE` (`address(0)`) falls back to `rewardAsset`'s default V3 configuration per field.
        if (quoteAsset == address(0)) {
            AssetConfig storage rewardCfg = _configs[rewardAsset];
            if (twapPool == address(0)) {
                twapPool = rewardCfg.twapPool;
            }
            if (v3FeeTier == 0) {
                v3FeeTier = rewardCfg.v3FeeTier;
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
        if (cfg.maxImpactBps == 0 || cfg.maxImpactBps > MAX_IMPACT_BPS) revert PourErrors.InvalidImpactCap();
        if (cfg.minConvertAmount == 0 || cfg.maxClipQuote < cfg.minConvertAmount) {
            revert PourErrors.InvalidClipConfig();
        }
        if (cfg.directQuoteEnabled && cfg.lpRangeTicks <= 0) revert PourErrors.InvalidClipConfig();

        _configs[asset] = cfg;
        if (!_isConfigured[asset]) {
            _isConfigured[asset] = true;
            _configuredAssets.push(asset);
        }

        emit AssetConfigured(asset, cfg.directQuoteEnabled, cfg.dividendRewardEnabled, cfg.maxImpactBps);
    }
}
