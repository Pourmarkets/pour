// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {
    ArenaAssetConfig,
    AssetConfig,
    IAssetRegistry,
    IHardAssetFiller,
    ILaunchHook,
    IPourBuybackVault,
    ISwapRouter02,
    IWHYPE,
    PairRoute,
    RouteVenue
} from "./interfaces/IPourInterfaces.sol";
import {DailyArenaLib} from "./libraries/DailyArenaLib.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title PourBuybackVault
/// @notice Immutable walk-away accumulator that converts protocol fees to native `HYPE` and burns `$POUR`.
/// @dev Strictly omits any owner or governance withdraw/sweep function; funds can only flow to `DEAD_ADDRESS` burns.
contract PourBuybackVault is IPourBuybackVault, IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using CurrencyLibrary for Currency;

    /// @notice Canonical burn address verified on-chain for every protocol token buyback-and-burn.
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @notice Mandatory timelock delay before a proposed `$POUR` pool or buyback router takes effect.
    uint256 public constant CONFIG_TIMELOCK = 48 hours;

    /// @notice Canonical asset registry supplying clip bounds and Uniswap V4/V3 routes for ERC-20 fees.
    IAssetRegistry public immutable assetRegistry;

    /// @notice Canonical Uniswap V4 `PoolManager` used to convert accrued ERC-20 fees directly into native `HYPE`.
    IPoolManager public immutable poolManager;

    /// @notice Uniswap V3 `SwapRouter02` fallback used to convert accrued ERC-20 fees into `WHYPE`.
    ISwapRouter02 public immutable swapRouter;

    /// @notice Wrapped native `HYPE` contract unwrapped after V3 or direct `WHYPE` fee conversions.
    IWHYPE public immutable whype;

    /// @notice Immutable deployer authorized to bind `launchHook` strictly once.
    address public immutable deployer;

    /// @dev Transient guard authenticating `unlockCallback` strictly during an in-flight `poolManager.unlock`.
    bool private transient _unlockInFlight;

    /// @notice Active governance address authorized to rotate `keeper`, tune clip bounds, and bind the pool once.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Authorized keeper allowed to invoke bounded fee conversions and clipped burns (never withdrawals).
    address public keeper;

    /// @notice Canonical `LaunchHook` executing fee-exempt native `HYPE -> $POUR` buyback-and-burns.
    address public launchHook;

    /// @notice Permanently true after `executePourPool` locks `pourToken` and `pourPoolId`.
    bool public configLocked;

    /// @notice Protocol token permanently targeted for buyback-and-burn.
    address public pourToken;

    /// @notice Uniswap V4 pool identifier permanently bound for `$POUR` buybacks.
    bytes32 public pourPoolId;

    /// @notice Quote asset of the permanently locked `$POUR` pool (`address(0)` for HYPE, or e.g. `KNTQ`).
    address public pourQuoteAsset;

    /// @notice Proposed protocol token pending completion of the 48-hour timelock.
    address public pendingPourToken;

    /// @notice Proposed Uniswap V4 pool identifier pending completion of the 48-hour timelock.
    bytes32 public pendingPourPoolId;

    /// @notice Earliest timestamp when `pendingPourToken` / `pendingPourPoolId` may be locked.
    uint256 public pourPoolReadyAt;

    /// @notice Maximum native `HYPE` spent in a single clipped buyback-and-burn execution.
    uint128 public maxClipHype;

    /// @notice Minimum seconds required between consecutive buyback-and-burn clips.
    uint32 public cooldownSeconds;

    /// @notice Unix timestamp of the most recent buyback-and-burn clip (`0` prior to first burn).
    uint40 public lastBurnAt;

    /// @notice Accrued native `HYPE` available for clipped protocol token buyback-and-burn.
    uint256 public pendingHype;

    /// @notice Cumulative native `HYPE` spent across all protocol buyback-and-burn clips.
    uint256 public totalHypeSpent;

    /// @notice Cumulative ERC-20 `pourQuoteAsset` spent across all non-HYPE `$POUR` buyback-and-burn clips.
    uint256 public totalPourQuoteSpent;

    /// @notice Cumulative `$POUR` balance delta verified at `DEAD_ADDRESS` across all burns.
    uint256 public totalPourBurned;

    /// @notice Accrued ERC-20 protocol fees awaiting keeper conversion into native `HYPE`.
    mapping(address asset => uint256) public pendingErc20;

    /// @notice Unix timestamp of the most recent non-`WHYPE` ERC-20 conversion clip per asset (`0` prior to first clip).
    mapping(address asset => uint40) public lastConvertAt;

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted when governance rotates the authorized buyback keeper.
    event KeeperUpdated(address indexed previousKeeper, address indexed newKeeper);

    /// @notice Emitted when governance updates the buyback clip ceiling or burn cooldown.
    event BurnParamsUpdated(uint128 maxClipHype, uint32 cooldownSeconds);

    /// @notice Emitted once when the canonical `LaunchHook` is permanently bound for fee-exempt buybacks.
    event HookSet(address indexed hook);

    /// @notice Emitted when governance proposes the `$POUR` token and authorized V4 pool subject to the 48-hour timelock.
    event PourPoolProposed(address indexed pourToken, bytes32 indexed poolId, uint256 readyAt);

    /// @notice Emitted when governance cancels a pending `$POUR` pool proposal.
    event PourPoolProposalCancelled(address indexed pourToken, bytes32 indexed poolId);

    /// @notice Emitted once when the protocol token and V4 pool identifier are permanently locked.
    event PourPoolLocked(address indexed pourToken, bytes32 indexed poolId);

    /// @notice Emitted whenever protocol fees accrue in native `HYPE` (`address(0)`) or an ERC-20 quote asset.
    event FeeAccrued(address indexed asset, address indexed sender, uint256 amount);

    /// @notice Emitted whenever the keeper converts an ERC-20 fee clip into native `HYPE`.
    event Erc20ConvertedToHype(address indexed asset, uint256 clipAmount, uint256 hypeReceived);

    /// @notice Emitted whenever the keeper converts native `HYPE` into `pourQuoteAsset` for `$POUR` buybacks.
    event HypeConvertedToPourQuote(address indexed quoteAsset, uint256 hypeClip, uint256 quoteReceived);

    /// @notice Emitted whenever a clipped buyback-and-burn delivers verified `$POUR` to `DEAD_ADDRESS`.
    event PourBuybackBurned(address indexed pourToken, bytes32 indexed poolId, uint256 hypeSpent, uint256 pourBurned);

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys the pre-TGE walk-away buyback vault with immutable swap dependencies and burn bounds.
    /// @param governance_ Non-zero address granted initial governance authority.
    /// @param keeper_ Non-zero keeper address authorized to run bounded conversions and burns.
    /// @param assetRegistry_ Non-zero `AssetRegistry` address.
    /// @param poolManager_ Non-zero Uniswap V4 `PoolManager` address.
    /// @param swapRouter_ Non-zero Uniswap V3 `SwapRouter02` address.
    /// @param whype_ Non-zero `WHYPE` contract address.
    /// @param maxClipHype_ Non-zero maximum native `HYPE` spent per buyback clip.
    /// @param cooldownSeconds_ Non-zero minimum seconds between buyback clips.
    constructor(
        address governance_,
        address keeper_,
        address assetRegistry_,
        address poolManager_,
        address swapRouter_,
        address whype_,
        uint128 maxClipHype_,
        uint32 cooldownSeconds_
    ) {
        if (
            governance_ == address(0) || keeper_ == address(0) || assetRegistry_ == address(0)
                || poolManager_ == address(0) || swapRouter_ == address(0) || whype_ == address(0)
        ) {
            revert PourErrors.ZeroAddress();
        }
        if (maxClipHype_ == 0 || cooldownSeconds_ == 0) revert PourErrors.InvalidClipConfig();

        deployer = msg.sender;
        governance = governance_;
        keeper = keeper_;
        assetRegistry = IAssetRegistry(assetRegistry_);
        poolManager = IPoolManager(poolManager_);
        swapRouter = ISwapRouter02(swapRouter_);
        whype = IWHYPE(whype_);
        maxClipHype = maxClipHype_;
        cooldownSeconds = cooldownSeconds_;

        emit GovernanceTransferred(address(0), governance_);
        emit KeeperUpdated(address(0), keeper_);
        emit BurnParamsUpdated(maxClipHype_, cooldownSeconds_);
    }

    /// @notice Accepts native `HYPE` strictly from `whype` unwraps or `poolManager` V4 swap settlements.
    receive() external payable {
        if (msg.sender != address(whype) && msg.sender != address(poolManager)) revert PourErrors.Unauthorized();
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

    /// @notice Rotates the authorized keeper address for bounded conversions and clipped burns.
    /// @param newKeeper Non-zero replacement keeper address.
    function setKeeper(address newKeeper) external onlyGovernance {
        if (newKeeper == address(0)) revert PourErrors.ZeroAddress();
        address previousKeeper = keeper;
        keeper = newKeeper;
        emit KeeperUpdated(previousKeeper, newKeeper);
    }

    /// @notice Updates the clipped burn ceiling and cooldown interval (both strictly non-zero).
    /// @param maxClipHype_ Maximum native `HYPE` spent per buyback clip.
    /// @param cooldownSeconds_ Minimum seconds elapsed between consecutive clips.
    function setBurnParams(uint128 maxClipHype_, uint32 cooldownSeconds_) external onlyGovernance {
        if (maxClipHype_ == 0 || cooldownSeconds_ == 0) revert PourErrors.InvalidClipConfig();
        maxClipHype = maxClipHype_;
        cooldownSeconds = cooldownSeconds_;
        emit BurnParamsUpdated(maxClipHype_, cooldownSeconds_);
    }

    /// @inheritdoc IPourBuybackVault
    function setHookOnce(address hook) external override {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (launchHook != address(0)) revert PourErrors.ConfigLocked();
        if (hook == address(0) || hook.code.length == 0) revert PourErrors.ZeroAddress();

        launchHook = hook;
        emit HookSet(hook);
    }

    /// @inheritdoc IPourBuybackVault
    // `_validatePourPool` enforces non-zero `pourToken_` and factory/hook authorization.
    // forge-lint: disable-next-line(missing-zero-check)
    function proposePourPool(address pourToken_, bytes32 poolId_) external override onlyGovernance {
        if (configLocked) revert PourErrors.ConfigLocked();
        // Quote asset is stored only when `executePourPool` permanently locks the pool.
        // forge-lint: disable-next-line(unused-return)
        _validatePourPool(pourToken_, poolId_);

        uint256 readyAt = block.timestamp + CONFIG_TIMELOCK;
        pendingPourToken = pourToken_;
        pendingPourPoolId = poolId_;
        pourPoolReadyAt = readyAt;

        emit PourPoolProposed(pourToken_, poolId_, readyAt);
    }

    /// @inheritdoc IPourBuybackVault
    function executePourPool() external override onlyGovernance {
        if (configLocked) revert PourErrors.ConfigLocked();
        address token = pendingPourToken;
        bytes32 poolId = pendingPourPoolId;
        if (token == address(0) || poolId == bytes32(0)) revert PourErrors.ZeroAddress();
        // 48-hour timelock is unaffected by minor block timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < pourPoolReadyAt) revert PourErrors.CooldownActive();

        address quoteAsset = _validatePourPool(token, poolId);

        pourToken = token;
        pourPoolId = poolId;
        pourQuoteAsset = quoteAsset;
        configLocked = true;

        delete pendingPourToken;
        delete pendingPourPoolId;
        delete pourPoolReadyAt;

        emit PourPoolLocked(token, poolId);
    }

    /// @inheritdoc IPourBuybackVault
    function cancelPourPoolProposal() external override onlyGovernance {
        address token = pendingPourToken;
        bytes32 poolId = pendingPourPoolId;
        if (token == address(0)) revert PourErrors.ZeroAddress();

        delete pendingPourToken;
        delete pendingPourPoolId;
        delete pourPoolReadyAt;

        emit PourPoolProposalCancelled(token, poolId);
    }

    /// @dev Verifies `pourToken_` was launched through `LaunchFactory` and `poolId_` is an authorized pool on `launchHook`.
    function _validatePourPool(address pourToken_, bytes32 poolId_) internal view returns (address cfgQuote) {
        address hook = launchHook;
        if (hook == address(0) || pourToken_ == address(0) || pourToken_.code.length == 0 || poolId_ == bytes32(0)) {
            revert PourErrors.ZeroAddress();
        }
        if (ILaunchHook(hook).launchFactory() == address(0)) revert PourErrors.PoolNotAuthorized();

        PoolId id = PoolId.wrap(poolId_);
        if (!ILaunchHook(hook).poolAuthorized(id)) revert PourErrors.PoolNotAuthorized();
        if (PoolId.unwrap(ILaunchHook(hook).tokenToPoolId(pourToken_)) != poolId_) {
            revert PourErrors.PoolNotAuthorized();
        }

        // Remaining PoolConfig tuple fields are intentionally ignored during token/quote validation.
        // forge-lint: disable-next-line(unused-return)
        (address cfgToken, address quote,,,,,,,,,,) = ILaunchHook(hook).poolConfigs(id);
        if (cfgToken != pourToken_) revert PourErrors.PoolNotAuthorized();
        if (quote != address(0) && !assetRegistry.isDirectQuoteEnabled(quote)) revert PourErrors.PoolNotAuthorized();
        cfgQuote = quote;
    }

    /// @inheritdoc IPourBuybackVault
    /// @dev Native `HYPE` accrual performs zero external calls and intentionally permits reentrant fee routing from
    ///      `LaunchHook` during `executeBuybackBurn` swaps on the protocol token's own Uniswap V4 pool.
    function accrueFee(address asset, uint256 amount) external payable override {
        if (amount == 0) revert PourErrors.ZeroAmount();

        uint256 credited;
        if (asset == address(0)) {
            if (msg.value != amount) revert PourErrors.ValueMismatch();
            pendingHype += amount;
            credited = amount;
        } else {
            credited = _accrueErc20Fee(asset, amount);
        }

        emit FeeAccrued(asset, msg.sender, credited);
    }

    /// @dev Pulls and credits an ERC-20 fee under `nonReentrant` since `safeTransferFrom` executes untrusted token code.
    function _accrueErc20Fee(address asset, uint256 amount) internal nonReentrant returns (uint256 credited) {
        if (msg.value != 0) revert PourErrors.ValueMismatch();
        uint256 balBefore = IERC20(asset).balanceOf(address(this));
        IERC20(asset).safeTransferFrom(msg.sender, address(this), amount);
        credited = IERC20(asset).balanceOf(address(this)) - balBefore;
        if (credited == 0) revert PourErrors.ZeroAmount();
        pendingErc20[asset] += credited;
    }

    /// @notice Converts a bounded clip of accrued ERC-20 fees into native `HYPE` via `SwapRouter02` and `WHYPE`.
    /// @dev Direct `WHYPE` 1:1 unwraps have zero price impact and bypass `AssetRegistry` clip and cooldown gates.
    /// @param asset Non-zero ERC-20 fee asset address.
    /// @param clipAmount Exact ERC-20 clip amount (`0 < clipAmount <= pendingErc20[asset]`, plus `maxClipQuote` for swaps).
    /// @param minHypeOut Minimum native `HYPE` received after swap and unwrap (strictly non-zero).
    /// @param deadline Unix timestamp after which the conversion reverts.
    function convertErc20ToHype(address asset, uint256 clipAmount, uint256 minHypeOut, uint256 deadline)
        external
        nonReentrant
        onlyKeeper
    {
        // Transaction deadline check is bounded by keeper execution window.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (asset == address(0)) revert PourErrors.ZeroAddress();
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (clipAmount > pendingErc20[asset]) revert PourErrors.InvalidClipConfig();
        if (minHypeOut == 0) revert PourErrors.SlippageExceeded();

        uint256 whypeToUnwrap;
        if (asset == address(whype)) {
            pendingErc20[asset] -= clipAmount;
            whypeToUnwrap = clipAmount;
        } else {
            AssetConfig memory assetCfg = assetRegistry.getAssetConfig(asset);
            PairRoute memory route = assetRegistry.getPairRoute(asset, address(0));
            uint256 effectiveMaxClip = assetCfg.maxClipQuote;
            if (route.maxClipQuote != 0 && (effectiveMaxClip == 0 || route.maxClipQuote < effectiveMaxClip)) {
                effectiveMaxClip = route.maxClipQuote;
            }
            if (effectiveMaxClip == 0) revert PourErrors.InvalidClipConfig();
            if (clipAmount > effectiveMaxClip) revert PourErrors.ExceedsMaxClip();

            uint40 lastConvert = lastConvertAt[asset];
            if (
                lastConvert != 0 && assetCfg.cooldownSeconds != 0
                    // Conversion cooldown is measured in minutes and tolerates minor timestamp drift.
                    // forge-lint: disable-next-line(block-timestamp)
                    && block.timestamp < uint256(lastConvert) + uint256(assetCfg.cooldownSeconds)
            ) {
                revert PourErrors.CooldownActive();
            }

            if (route.venue == RouteVenue.V4) {
                // Only `safeMinHypeOut` is needed; spot output is already incorporated into `safeMinHypeOut`.
                // forge-lint: disable-start(unused-return)
                (uint256 safeMinHypeOut,) = DailyArenaLib.quoteSafeAssetToHypeMinOut(
                    assetRegistry,
                    poolManager,
                    IHardAssetFiller(address(0)),
                    asset,
                    clipAmount,
                    ArenaAssetConfig({minBatchHype: 0, maxGasShareBps: 0, maxImpactBps: assetCfg.maxImpactBps})
                );
                // forge-lint: disable-end(unused-return)
                uint256 effectiveMinHypeOut = Math.max(safeMinHypeOut, minHypeOut);

                pendingErc20[asset] -= clipAmount;
                // uint40 unix timestamp will not overflow for >34,000 years.
                // forge-lint: disable-next-line(unsafe-typecast)
                lastConvertAt[asset] = uint40(block.timestamp);

                uint256 v4Received = _swapViaV4(asset, address(0), route, clipAmount, effectiveMinHypeOut);
                pendingHype += v4Received;
                // Emitted under `nonReentrant` after V4 swap settles exact `v4Received` native HYPE.
                // forge-lint: disable-next-line(reentrancy-events)
                emit Erc20ConvertedToHype(asset, clipAmount, v4Received);
                return;
            }

            uint24 v3FeeTier = route.venue == RouteVenue.V3 ? route.v3FeeTier : 0;
            if (v3FeeTier == 0) {
                v3FeeTier = assetCfg.v3FeeTier;
            }
            if (v3FeeTier == 0) revert PourErrors.InsufficientLiquidity();

            pendingErc20[asset] -= clipAmount;
            // uint40 unix timestamp will not overflow for >34,000 years.
            // forge-lint: disable-next-line(unsafe-typecast)
            lastConvertAt[asset] = uint40(block.timestamp);

            uint256 assetBefore = IERC20(asset).balanceOf(address(this));
            uint256 whypeBefore = IERC20(address(whype)).balanceOf(address(this));
            IERC20(asset).forceApprove(address(swapRouter), clipAmount);
            // Exact received WHYPE is verified via balance delta below to defend against fee/partial fills.
            // forge-lint: disable-start(unused-return)
            swapRouter.exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: asset,
                    tokenOut: address(whype),
                    fee: v3FeeTier,
                    recipient: address(this),
                    amountIn: clipAmount,
                    amountOutMinimum: minHypeOut,
                    sqrtPriceLimitX96: 0
                })
            );
            // forge-lint: disable-end(unused-return)
            IERC20(asset).forceApprove(address(swapRouter), 0);

            // Guard against Uniswap V3 partial fills stranding unconsumed ERC-20 fees in the vault.
            uint256 assetAfter = IERC20(asset).balanceOf(address(this));
            if (assetAfter > assetBefore || assetBefore - assetAfter != clipAmount) {
                revert PourErrors.InsufficientLiquidity();
            }

            whypeToUnwrap = IERC20(address(whype)).balanceOf(address(this)) - whypeBefore;
            if (whypeToUnwrap < minHypeOut) revert PourErrors.SlippageExceeded();
        }

        uint256 nativeBefore = address(this).balance;
        // Protected by `nonReentrant`; balance delta measures exact unwrapped native HYPE.
        // forge-lint: disable-next-line(reentrancy-balance)
        whype.withdraw(whypeToUnwrap);
        uint256 received = address(this).balance - nativeBefore;
        if (received < minHypeOut) revert PourErrors.SlippageExceeded();

        pendingHype += received;
        // Emitted under `nonReentrant` after swap and unwrap settle exact `received` HYPE.
        // forge-lint: disable-next-line(reentrancy-events)
        emit Erc20ConvertedToHype(asset, clipAmount, received);
    }

    /// @notice Converts a bounded clip of accrued native `HYPE` into `pourQuoteAsset` via Uniswap V4.
    /// @param clipAmount Exact native `HYPE` clip amount (`0 < clipAmount <= min(pendingHype, effectiveMaxClip)`).
    /// @param minQuoteOut Minimum `pourQuoteAsset` received after swap (strictly non-zero).
    /// @param deadline Unix timestamp after which the conversion reverts.
    function convertHypeToPourQuote(uint256 clipAmount, uint256 minQuoteOut, uint256 deadline)
        external
        nonReentrant
        onlyKeeper
    {
        address quoteAsset = pourQuoteAsset;
        if (!configLocked || quoteAsset == address(0)) revert PourErrors.PoolNotAuthorized();
        // Transaction deadline check is bounded by keeper execution window.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (clipAmount > pendingHype) revert PourErrors.ExceedsPending();
        if (minQuoteOut == 0) revert PourErrors.SlippageExceeded();

        PairRoute memory route = assetRegistry.getPairRoute(address(0), quoteAsset);
        if (route.venue != RouteVenue.V4) revert PourErrors.InvalidRoute();

        uint256 effectiveMaxClip = maxClipHype;
        if (route.maxClipQuote != 0 && route.maxClipQuote < effectiveMaxClip) {
            effectiveMaxClip = route.maxClipQuote;
        }
        if (effectiveMaxClip == 0) revert PourErrors.InvalidClipConfig();
        if (clipAmount > effectiveMaxClip) revert PourErrors.ExceedsMaxClip();

        uint40 lastConvert = lastConvertAt[address(0)];
        if (
            lastConvert != 0 && cooldownSeconds != 0
                // Conversion cooldown is measured in minutes and tolerates minor timestamp drift.
                // forge-lint: disable-next-line(block-timestamp)
                && block.timestamp < uint256(lastConvert) + uint256(cooldownSeconds)
        ) {
            revert PourErrors.CooldownActive();
        }

        AssetConfig memory quoteCfg = assetRegistry.getAssetConfig(quoteAsset);
        // Only `safeMinQuoteOut` is needed; spot output is already incorporated into `safeMinQuoteOut`.
        // forge-lint: disable-start(unused-return)
        (uint256 safeMinQuoteOut,) = DailyArenaLib.quoteSafeHypeToAssetMinOut(
            assetRegistry, poolManager, IHardAssetFiller(address(0)), quoteAsset, clipAmount, quoteCfg.maxImpactBps
        );
        // forge-lint: disable-end(unused-return)
        uint256 effectiveMinQuoteOut = Math.max(safeMinQuoteOut, minQuoteOut);

        pendingHype -= clipAmount;
        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        lastConvertAt[address(0)] = uint40(block.timestamp);

        uint256 received = _swapViaV4(address(0), quoteAsset, route, clipAmount, effectiveMinQuoteOut);
        pendingErc20[quoteAsset] += received;

        // Emitted under `nonReentrant` after V4 swap settles exact `received` quote tokens.
        // forge-lint: disable-next-line(reentrancy-events)
        emit HypeConvertedToPourQuote(quoteAsset, clipAmount, received);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_unlockInFlight) revert PourErrors.Unauthorized();
        // Transient single-transaction callback flag; emitting an event per swap would waste gas.
        // forge-lint: disable-next-line(missing-events-access-control)
        _unlockInFlight = false;

        (address tokenIn, address tokenOut, PairRoute memory route, uint256 amountIn) =
            abi.decode(data, (address, address, PairRoute, uint256));

        (address outAsset, uint256 amountOut) = _swapSingleV4Hop(route.hop1, tokenIn, amountIn);
        if (route.hasHop2) {
            (outAsset, amountOut) = _swapSingleV4Hop(route.hop2, outAsset, amountOut);
        }
        if (outAsset != tokenOut) revert PourErrors.InvalidRoute();

        if (tokenIn == address(0)) {
            poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
            if (poolManager.settle{value: amountIn}() != amountIn) revert PourErrors.InsufficientLiquidity();
        } else {
            Currency inCurrency = Currency.wrap(tokenIn);
            poolManager.sync(inCurrency);
            IERC20(tokenIn).safeTransfer(address(poolManager), amountIn);
            if (poolManager.settle() != amountIn) revert PourErrors.InsufficientLiquidity();
        }

        poolManager.take(Currency.wrap(tokenOut), address(this), amountOut);
        return abi.encode(amountOut);
    }

    /// @dev Converts `clipAmount` of `tokenIn` into `tokenOut` through one or two hookless V4 pools.
    function _swapViaV4(address tokenIn, address tokenOut, PairRoute memory route, uint256 clipAmount, uint256 minOut)
        internal
        returns (uint256 received)
    {
        uint256 inBefore = tokenIn == address(0) ? address(this).balance : IERC20(tokenIn).balanceOf(address(this));
        uint256 outBefore = tokenOut == address(0) ? address(this).balance : IERC20(tokenOut).balanceOf(address(this));

        _unlockInFlight = true;
        // Protected by `nonReentrant`; post-unlock balance delta verifies exact received output.
        // forge-lint: disable-next-line(reentrancy-balance)
        bytes memory res = poolManager.unlock(abi.encode(tokenIn, tokenOut, route, clipAmount));
        _unlockInFlight = false;

        uint256 swapOut = abi.decode(res, (uint256));
        uint256 inAfter = tokenIn == address(0) ? address(this).balance : IERC20(tokenIn).balanceOf(address(this));
        if (inAfter > inBefore || inBefore - inAfter != clipAmount) {
            revert PourErrors.InsufficientLiquidity();
        }
        uint256 outAfter = tokenOut == address(0) ? address(this).balance : IERC20(tokenOut).balanceOf(address(this));
        received = outAfter - outBefore;
        if (received < minOut || swapOut < minOut) revert PourErrors.SlippageExceeded();
    }

    /// @dev Executes a single exact-input hop inside `unlockCallback` and verifies full input consumption.
    function _swapSingleV4Hop(PoolKey memory key, address tokenIn, uint256 amountIn)
        internal
        returns (address tokenOut, uint256 amountOut)
    {
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        bool zeroForOne;
        if (tokenIn == c0) {
            zeroForOne = true;
            tokenOut = c1;
        } else if (tokenIn == c1) {
            zeroForOne = false;
            tokenOut = c0;
        } else {
            revert PourErrors.InvalidRoute();
        }

        BalanceDelta delta = poolManager.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );

        int128 inputDelta = zeroForOne ? delta.amount0() : delta.amount1();
        int128 outputDelta = zeroForOne ? delta.amount1() : delta.amount0();
        if (inputDelta >= 0 || outputDelta <= 0) revert PourErrors.InsufficientLiquidity();
        // Sign checks above guarantee `-int256(inputDelta) > 0` and `int256(outputDelta) > 0`.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (uint256(-int256(inputDelta)) != amountIn) revert PourErrors.InsufficientLiquidity();
        // forge-lint: disable-next-line(unsafe-typecast)
        amountOut = uint256(int256(outputDelta));
    }

    /// @notice Executes a clipped `pourQuoteAsset -> $POUR` buyback-and-burn, verifying exact `DEAD_ADDRESS` delta.
    /// @param clipAmount Exact `pourQuoteAsset` clip amount (`0 < clipAmount <= min(pending, maxClip)`).
    /// @param minPourOut Minimum `$POUR` balance increase verified at `DEAD_ADDRESS` (strictly non-zero).
    /// @param deadline Unix timestamp after which execution reverts.
    function executeBuybackBurn(uint256 clipAmount, uint256 minPourOut, uint256 deadline)
        external
        nonReentrant
        onlyKeeper
    {
        if (!configLocked) revert PourErrors.PoolNotAuthorized();
        // Keeper deadline and cooldown windows tolerate minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (clipAmount == 0) revert PourErrors.ZeroAmount();

        address quoteAsset = pourQuoteAsset;
        if (quoteAsset == address(0)) {
            if (clipAmount > pendingHype) revert PourErrors.ExceedsPending();
            if (clipAmount > maxClipHype) revert PourErrors.ExceedsMaxClip();
        } else {
            if (clipAmount > pendingErc20[quoteAsset]) revert PourErrors.ExceedsPending();
            AssetConfig memory qCfg = assetRegistry.getAssetConfig(quoteAsset);
            if (qCfg.maxClipQuote == 0) revert PourErrors.InvalidClipConfig();
            if (clipAmount > qCfg.maxClipQuote) revert PourErrors.ExceedsMaxClip();
        }

        uint40 lastBurn = lastBurnAt;
        // forge-lint: disable-next-line(block-timestamp)
        if (lastBurn != 0 && block.timestamp < uint256(lastBurn) + uint256(cooldownSeconds)) {
            revert PourErrors.CooldownActive();
        }
        if (minPourOut == 0) revert PourErrors.SlippageExceeded();

        address token = pourToken;
        bytes32 poolId = pourPoolId;
        address hook = launchHook;
        if (hook == address(0)) revert PourErrors.ZeroAddress();

        uint256 deadBefore = IERC20(token).balanceOf(DEAD_ADDRESS);
        uint256 reportedBurned;

        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        lastBurnAt = uint40(block.timestamp);

        if (quoteAsset == address(0)) {
            pendingHype -= clipAmount;
            totalHypeSpent += clipAmount;
            reportedBurned =
                ILaunchHook(hook).executePourBuybackBurn{value: clipAmount}(poolId, token, clipAmount, minPourOut);
        } else {
            pendingErc20[quoteAsset] -= clipAmount;
            totalPourQuoteSpent += clipAmount;
            IERC20(quoteAsset).forceApprove(hook, clipAmount);
            reportedBurned = ILaunchHook(hook).executePourBuybackBurn(poolId, token, clipAmount, minPourOut);
            IERC20(quoteAsset).forceApprove(hook, 0);
        }

        uint256 burned = IERC20(token).balanceOf(DEAD_ADDRESS) - deadBefore;
        if (burned < minPourOut || reportedBurned < minPourOut) revert PourErrors.SlippageExceeded();

        totalPourBurned += burned;
        // Emitted under `nonReentrant` once exact `DEAD_ADDRESS` burn delta is measured.
        // forge-lint: disable-next-line(reentrancy-events)
        emit PourBuybackBurned(token, poolId, clipAmount, burned);
    }
}
