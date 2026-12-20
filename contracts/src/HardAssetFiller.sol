// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IAssetRegistry, IHardAssetFiller} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title HardAssetFiller
/// @notice Treasury-funded inventory filler for slippage-bounded conversions into thin hard assets (e.g., Gold, Silver).
/// @dev Strictly holds idle Treasury inventory and never custodies user dividend balances.
contract HardAssetFiller is IHardAssetFiller, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Hard protocol ceiling on filler spread in basis points (3%).
    uint16 public constant MAX_SPREAD_BPS = 300;

    /// @notice Maximum relative move a keeper may apply to an existing non-zero rate per update (15%).
    uint16 public constant MAX_KEEPER_RATE_MOVE_BPS = 1500;

    /// @dev Basis points denominator (100%).
    uint256 private constant BPS_DENOMINATOR = 10_000;

    /// @dev Fixed-point precision for `rewardPerQuoteE18` exchange rates.
    uint256 private constant RATE_PRECISION = 1e18;

    /// @notice Reference exchange rate and freshness window for a `(quoteAsset, rewardAsset)` pair.
    struct RateConfig {
        /// @notice Gross reward token units per `1e18` units of quote asset.
        uint256 rewardPerQuoteE18;
        /// @notice Unix timestamp when this rate was last updated.
        uint40 updatedAt;
        /// @notice Maximum age in seconds before this rate is considered stale.
        uint32 maxAge;
        /// @notice Execution spread deducted from gross output in basis points (`<= MAX_SPREAD_BPS`).
        uint16 spreadBps;
    }

    /// @notice Governance-enforced `[minRateE18, maxRateE18]` safety collar for keeper rate updates.
    struct RateBounds {
        /// @notice Minimum permitted `rewardPerQuoteE18` exchange rate.
        uint256 minRateE18;
        /// @notice Maximum permitted `rewardPerQuoteE18` exchange rate.
        uint256 maxRateE18;
    }

    /// @notice Immutable deployer authorized to perform one-time `dividendVault` binding.
    address public immutable deployer;

    /// @notice Immutable Treasury address receiving all swapped quote proceeds and managing idle inventory.
    address public immutable treasury;

    /// @notice Active governance address authorized to manage keeper rotation and two-step governance transfers.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Keeper address authorized to refresh bounded reference exchange rates.
    address public keeper;

    /// @notice Canonical `HardAssetDividendVault` authorized to invoke `fillQuoteToAsset`.
    address public dividendVault;

    /// @notice Optional canonical `AssetRegistry` supplying bounded re-centerable price collars.
    IAssetRegistry public assetRegistry;

    /// @notice Configured exchange rate per `(quoteAsset, rewardAsset)` pair (`address(0)` denotes native `HYPE`).
    mapping(address quoteAsset => mapping(address rewardAsset => RateConfig)) public rates;

    /// @notice Governance-configured rate bounds per `(quoteAsset, rewardAsset)` pair.
    mapping(address quoteAsset => mapping(address rewardAsset => RateBounds)) public rateBounds;

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted when governance updates the authorized rate-setting keeper.
    event KeeperUpdated(address indexed previousKeeper, address indexed newKeeper);

    /// @notice Emitted once when the canonical `HardAssetDividendVault` is permanently bound.
    event DividendVaultSet(address indexed vault);

    /// @notice Emitted once when the canonical `AssetRegistry` is permanently bound for bounded collars.
    event AssetRegistrySet(address indexed registry);

    /// @notice Emitted whenever governance configures or updates keeper rate bounds for a pair.
    event RateBoundsUpdated(
        address indexed quoteAsset, address indexed rewardAsset, uint256 minRateE18, uint256 maxRateE18
    );

    /// @notice Emitted whenever a pair's reference exchange rate and spread are refreshed.
    event RateUpdated(
        address indexed quoteAsset,
        address indexed rewardAsset,
        uint256 rewardPerQuoteE18,
        uint32 maxAge,
        uint16 spreadBps
    );

    /// @notice Emitted whenever `dividendVault` fills a quote-to-reward conversion from inventory.
    event Filled(address indexed quoteAsset, address indexed rewardAsset, uint256 quoteIn, uint256 rewardOut);

    /// @notice Emitted whenever `treasury` withdraws idle inventory for rebalancing.
    event InventoryWithdrawn(address indexed token, address indexed treasury, uint256 amount);

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys the filler with initial governance, Treasury, and keeper addresses.
    /// @param governance_ Non-zero address granted governance authority.
    /// @param treasury_ Non-zero Treasury address receiving quote proceeds and managing idle inventory.
    /// @param keeper_ Non-zero keeper address authorized to publish bounded rates.
    constructor(address governance_, address treasury_, address keeper_) {
        if (governance_ == address(0) || treasury_ == address(0) || keeper_ == address(0)) {
            revert PourErrors.ZeroAddress();
        }

        deployer = msg.sender;
        governance = governance_;
        treasury = treasury_;
        keeper = keeper_;

        emit GovernanceTransferred(address(0), governance_);
        emit KeeperUpdated(address(0), keeper_);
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

    /// @notice Rotates the keeper address authorized to refresh reference rates.
    /// @param newKeeper Non-zero replacement keeper address.
    function setKeeper(address newKeeper) external onlyGovernance {
        if (newKeeper == address(0)) revert PourErrors.ZeroAddress();
        address previousKeeper = keeper;
        keeper = newKeeper;
        emit KeeperUpdated(previousKeeper, newKeeper);
    }

    /// @notice Permanently binds the canonical `HardAssetDividendVault` authorized to execute fills.
    /// @param vault Non-zero `HardAssetDividendVault` address.
    function setDividendVaultOnce(address vault) external {
        if (msg.sender != deployer && msg.sender != governance) revert PourErrors.Unauthorized();
        if (dividendVault != address(0)) revert PourErrors.ConfigLocked();
        if (vault == address(0)) revert PourErrors.ZeroAddress();

        dividendVault = vault;
        emit DividendVaultSet(vault);
    }

    /// @notice Permanently binds the canonical `AssetRegistry` supplying bounded collars for rate validation.
    /// @param registry Non-zero `AssetRegistry` address.
    function setAssetRegistryOnce(address registry) external {
        if (msg.sender != deployer && msg.sender != governance) revert PourErrors.Unauthorized();
        if (address(assetRegistry) != address(0)) revert PourErrors.ConfigLocked();
        if (registry == address(0) || registry.code.length == 0) revert PourErrors.ZeroAddress();

        assetRegistry = IAssetRegistry(registry);
        emit AssetRegistrySet(registry);
    }

    /// @notice Returns the effective `[minRateE18, maxRateE18]` collar, preferring `assetRegistry` when initialized.
    function effectiveRateBounds(address quoteAsset, address rewardAsset)
        public
        view
        returns (uint256 minRateE18, uint256 maxRateE18)
    {
        if (address(assetRegistry) != address(0)) {
            // Only min/max bounds are needed; lastRecenteredAt is unused during rate validation.
            // forge-lint: disable-next-line(unused-return)
            (minRateE18, maxRateE18,) = assetRegistry.getCollarBounds(quoteAsset, rewardAsset);
            if (minRateE18 != 0) return (minRateE18, maxRateE18);
        }
        RateBounds memory localBounds = rateBounds[quoteAsset][rewardAsset];
        return (localBounds.minRateE18, localBounds.maxRateE18);
    }

    /// @notice Configures the governance-enforced `[minRateE18, maxRateE18]` collar for keeper rate updates.
    /// @dev Locked once `assetRegistry` owns an initialized collar for the pair (use `AssetRegistry.recenterCollarBounds`).
    /// @param quoteAsset Quote currency address (`address(0)` denotes native `HYPE`).
    /// @param rewardAsset ERC-20 hard-asset reward token address.
    /// @param minRateE18 Minimum allowed `rewardPerQuoteE18` value (non-zero).
    /// @param maxRateE18 Maximum allowed `rewardPerQuoteE18` value (`>= minRateE18`).
    function setRateBounds(address quoteAsset, address rewardAsset, uint256 minRateE18, uint256 maxRateE18)
        external
        onlyGovernance
    {
        if (rewardAsset == address(0)) revert PourErrors.ZeroAddress();
        if (minRateE18 == 0 || maxRateE18 < minRateE18) revert PourErrors.InvalidImpactCap();
        if (address(assetRegistry) != address(0)) {
            // Only minRateE18 is needed to check whether `AssetRegistry` owns this pair's collar.
            // forge-lint: disable-next-line(unused-return)
            (uint256 regMin,,) = assetRegistry.getCollarBounds(quoteAsset, rewardAsset);
            if (regMin != 0) revert PourErrors.ConfigLocked();
        }

        rateBounds[quoteAsset][rewardAsset] = RateBounds({minRateE18: minRateE18, maxRateE18: maxRateE18});

        emit RateBoundsUpdated(quoteAsset, rewardAsset, minRateE18, maxRateE18);
    }

    /// @notice Publishes a fresh bounded exchange rate for converting `quoteAsset` into `rewardAsset`.
    /// @param quoteAsset Quote currency address (`address(0)` denotes native `HYPE`).
    /// @param rewardAsset ERC-20 hard-asset reward token address.
    /// @param rewardPerQuoteE18 Gross reward units per `1e18` units of `quoteAsset`.
    /// @param maxAge Maximum validity duration in seconds for this rate quote.
    /// @param spreadBps Spread deducted from gross output in basis points (`<= MAX_SPREAD_BPS`).
    function setRate(
        address quoteAsset,
        address rewardAsset,
        uint256 rewardPerQuoteE18,
        uint32 maxAge,
        uint16 spreadBps
    ) external {
        if (msg.sender != keeper && msg.sender != governance) revert PourErrors.Unauthorized();
        if (rewardAsset == address(0)) revert PourErrors.ZeroAddress();
        if (rewardPerQuoteE18 == 0 || maxAge == 0) revert PourErrors.ZeroAmount();
        if (spreadBps > MAX_SPREAD_BPS) revert PourErrors.InvalidImpactCap();

        (uint256 minRateE18, uint256 maxRateE18) = effectiveRateBounds(quoteAsset, rewardAsset);
        if (minRateE18 == 0 || rewardPerQuoteE18 < minRateE18 || rewardPerQuoteE18 > maxRateE18) {
            revert PourErrors.InvalidImpactCap();
        }

        if (msg.sender == keeper && msg.sender != governance) {
            uint256 prevRate = rates[quoteAsset][rewardAsset].rewardPerQuoteE18;
            if (prevRate > 0) {
                uint256 delta =
                    rewardPerQuoteE18 > prevRate ? rewardPerQuoteE18 - prevRate : prevRate - rewardPerQuoteE18;
                if (delta > FullMath.mulDiv(prevRate, MAX_KEEPER_RATE_MOVE_BPS, BPS_DENOMINATOR)) {
                    revert PourErrors.InvalidImpactCap();
                }
            }
        }

        rates[quoteAsset][rewardAsset] = RateConfig({
            rewardPerQuoteE18: rewardPerQuoteE18,
            // uint40 unix timestamp will not overflow for >34,000 years.
            // forge-lint: disable-next-line(unsafe-typecast)
            updatedAt: uint40(block.timestamp),
            maxAge: maxAge,
            spreadBps: spreadBps
        });

        emit RateUpdated(quoteAsset, rewardAsset, rewardPerQuoteE18, maxAge, spreadBps);
    }

    /// @inheritdoc IHardAssetFiller
    function fillQuoteToAsset(address quoteAsset, address rewardAsset, uint256 quoteIn, uint256 minRewardOut)
        external
        payable
        override
        nonReentrant
        returns (uint256 rewardOut)
    {
        address vault = dividendVault;
        if (vault == address(0) || msg.sender != vault) revert PourErrors.Unauthorized();
        if (quoteIn == 0) revert PourErrors.ZeroAmount();

        RateConfig memory rate = rates[quoteAsset][rewardAsset];
        // Rate staleness window is minutes/hours, far larger than validator clock jitter.
        // forge-lint: disable-next-line(block-timestamp)
        if (rate.rewardPerQuoteE18 == 0 || block.timestamp > uint256(rate.updatedAt) + uint256(rate.maxAge)) {
            revert PourErrors.InsufficientLiquidity();
        }

        (uint256 minRateE18, uint256 maxRateE18) = effectiveRateBounds(quoteAsset, rewardAsset);
        if (minRateE18 != 0 && (rate.rewardPerQuoteE18 < minRateE18 || rate.rewardPerQuoteE18 > maxRateE18)) {
            revert PourErrors.InvalidImpactCap();
        }

        uint256 netFactor = BPS_DENOMINATOR - uint256(rate.spreadBps);
        if (rate.rewardPerQuoteE18 <= type(uint256).max / BPS_DENOMINATOR) {
            rewardOut = FullMath.mulDiv(quoteIn, rate.rewardPerQuoteE18 * netFactor, RATE_PRECISION * BPS_DENOMINATOR);
        } else {
            uint256 grossOut = FullMath.mulDiv(quoteIn, rate.rewardPerQuoteE18, RATE_PRECISION);
            rewardOut = FullMath.mulDiv(grossOut, netFactor, BPS_DENOMINATOR);
        }

        if (rewardOut == 0 || rewardOut < minRewardOut) revert PourErrors.SlippageExceeded();
        if (IERC20(rewardAsset).balanceOf(address(this)) < rewardOut) revert PourErrors.InsufficientLiquidity();

        emit Filled(quoteAsset, rewardAsset, quoteIn, rewardOut);

        if (quoteAsset == address(0)) {
            if (msg.value != quoteIn) revert PourErrors.ValueMismatch();
            (bool ok,) = treasury.call{value: quoteIn}("");
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            if (msg.value != 0) revert PourErrors.ValueMismatch();
            IERC20(quoteAsset).safeTransferFrom(msg.sender, treasury, quoteIn);
        }

        IERC20(rewardAsset).safeTransfer(msg.sender, rewardOut);
    }

    /// @notice Withdraws idle Treasury inventory from this filler for float rebalancing.
    /// @param token Asset address to withdraw (`address(0)` denotes native `HYPE`).
    /// @param amount Quantity of `token` to transfer back to `treasury`.
    function withdrawInventory(address token, uint256 amount) external nonReentrant {
        if (msg.sender != treasury) revert PourErrors.Unauthorized();
        if (amount == 0) revert PourErrors.ZeroAmount();

        emit InventoryWithdrawn(token, treasury, amount);

        if (token == address(0)) {
            (bool ok,) = treasury.call{value: amount}("");
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(treasury, amount);
        }
    }
}
