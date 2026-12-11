// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {
    AssetConfig,
    IAssetRegistry,
    ILaunchHook,
    IProtoBuybackRouter,
    IProtoBuybackVault,
    ISwapRouter02,
    IWHYPE
} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title ProtoBuybackVault
/// @notice Immutable walk-away accumulator that converts protocol fees to native `HYPE` and burns `$POUR`.
/// @dev Strictly omits any owner or governance withdraw/sweep function; funds can only flow to `DEAD_ADDRESS` burns.
contract ProtoBuybackVault is IProtoBuybackVault, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Canonical burn address verified on-chain for every protocol token buyback-and-burn.
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @notice Canonical asset registry supplying clip bounds and Uniswap V3 routing tiers for ERC-20 fees.
    IAssetRegistry public immutable assetRegistry;

    /// @notice Uniswap V3 `SwapRouter02` used to convert accrued ERC-20 fees into `WHYPE`.
    ISwapRouter02 public immutable swapRouter;

    /// @notice Wrapped native `HYPE` contract unwrapped after ERC-20 fee conversions.
    IWHYPE public immutable whype;

    /// @notice Immutable deployer authorized to bind `launchHook` strictly once.
    address public immutable deployer;

    /// @notice Active governance address authorized to rotate `keeper`, tune clip bounds, and bind the pool once.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Authorized keeper allowed to invoke bounded fee conversions and clipped burns (never withdrawals).
    address public keeper;

    /// @notice Canonical `LaunchHook` executing fee-exempt native `HYPE -> $POUR` buyback-and-burns.
    address public launchHook;

    /// @notice Fallback V4 swap router executing `HYPE -> $POUR` burns (immutable once `configLocked` is true).
    address public buybackRouter;

    /// @notice Permanently true after `setProtoPoolOnce` locks `protoToken`, `protoPoolId`, and `buybackRouter`.
    bool public configLocked;

    /// @notice Protocol token permanently targeted for buyback-and-burn.
    address public protoToken;

    /// @notice Uniswap V4 pool identifier permanently bound for `$POUR` buybacks.
    bytes32 public protoPoolId;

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

    /// @notice Cumulative `$POUR` balance delta verified at `DEAD_ADDRESS` across all burns.
    uint256 public totalProtoBurned;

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

    /// @notice Emitted when governance updates the pre-TGE buyback swap router prior to permanent lock.
    event BuybackRouterUpdated(address indexed previousRouter, address indexed newRouter);

    /// @notice Emitted once when the protocol token, V4 pool identifier, and router are permanently locked.
    event ProtoPoolLocked(address indexed protoToken, bytes32 indexed poolId, address indexed buybackRouter);

    /// @notice Emitted whenever protocol fees accrue in native `HYPE` (`address(0)`) or an ERC-20 quote asset.
    event FeeAccrued(address indexed asset, address indexed sender, uint256 amount);

    /// @notice Emitted whenever the keeper converts an ERC-20 fee clip into native `HYPE`.
    event Erc20ConvertedToHype(address indexed asset, uint256 clipAmount, uint256 hypeReceived);

    /// @notice Emitted whenever a clipped buyback-and-burn delivers verified `$POUR` to `DEAD_ADDRESS`.
    event ProtoBuybackBurned(
        address indexed protoToken, bytes32 indexed poolId, uint256 hypeSpent, uint256 protoBurned
    );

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
    /// @param swapRouter_ Non-zero Uniswap V3 `SwapRouter02` address.
    /// @param whype_ Non-zero `WHYPE` contract address.
    /// @param maxClipHype_ Non-zero maximum native `HYPE` spent per buyback clip.
    /// @param cooldownSeconds_ Non-zero minimum seconds between buyback clips.
    constructor(
        address governance_,
        address keeper_,
        address assetRegistry_,
        address swapRouter_,
        address whype_,
        uint128 maxClipHype_,
        uint32 cooldownSeconds_
    ) {
        if (
            governance_ == address(0) || keeper_ == address(0) || assetRegistry_ == address(0)
                || swapRouter_ == address(0) || whype_ == address(0)
        ) {
            revert PourErrors.ZeroAddress();
        }
        if (maxClipHype_ == 0 || cooldownSeconds_ == 0) revert PourErrors.InvalidClipConfig();

        deployer = msg.sender;
        governance = governance_;
        keeper = keeper_;
        assetRegistry = IAssetRegistry(assetRegistry_);
        swapRouter = ISwapRouter02(swapRouter_);
        whype = IWHYPE(whype_);
        maxClipHype = maxClipHype_;
        cooldownSeconds = cooldownSeconds_;

        emit GovernanceTransferred(address(0), governance_);
        emit KeeperUpdated(address(0), keeper_);
        emit BurnParamsUpdated(maxClipHype_, cooldownSeconds_);
    }

    /// @notice Accepts native `HYPE` strictly from `whype` during `WHYPE.withdraw()` unwraps.
    receive() external payable {
        if (msg.sender != address(whype)) revert PourErrors.Unauthorized();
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

    /// @inheritdoc IProtoBuybackVault
    function setHookOnce(address hook) external override {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (launchHook != address(0)) revert PourErrors.ConfigLocked();
        if (hook == address(0) || hook.code.length == 0) revert PourErrors.ZeroAddress();

        launchHook = hook;
        emit HookSet(hook);
    }

    /// @notice Configures the V4 buyback swap router prior to permanent lock via `setProtoPoolOnce`.
    /// @param router_ Non-zero deployed contract implementing `IProtoBuybackRouter`.
    function setBuybackRouter(address router_) external onlyGovernance {
        if (configLocked) revert PourErrors.ConfigLocked();
        if (router_ == address(0) || router_.code.length == 0) revert PourErrors.ZeroAddress();

        address previousRouter = buybackRouter;
        buybackRouter = router_;
        emit BuybackRouterUpdated(previousRouter, router_);
    }

    /// @inheritdoc IProtoBuybackVault
    function setProtoPoolOnce(address protoToken_, bytes32 poolId_) external override onlyGovernance {
        if (configLocked) revert PourErrors.ConfigLocked();
        if (
            protoToken_ == address(0) || protoToken_.code.length == 0 || poolId_ == bytes32(0)
                || (buybackRouter == address(0) && launchHook == address(0))
        ) {
            revert PourErrors.ZeroAddress();
        }

        protoToken = protoToken_;
        protoPoolId = poolId_;
        configLocked = true;

        emit ProtoPoolLocked(protoToken_, poolId_, buybackRouter);
    }

    /// @inheritdoc IProtoBuybackVault
    /// @dev Native `HYPE` accrual performs zero external calls and intentionally permits reentrant fee routing from
    ///      `LaunchHook` during `executeBuybackBurn` swaps on the protocol token's own Uniswap V4 pool.
    function accrueFee(address asset, uint256 amount) external payable override {
        if (amount == 0) revert PourErrors.ZeroAmount();

        uint256 credited;
        if (asset == address(0)) {
            if (msg.value != amount) revert PourErrors.ZeroAmount();
            pendingHype += amount;
            credited = amount;
        } else {
            credited = _accrueErc20Fee(asset, amount);
        }

        emit FeeAccrued(asset, msg.sender, credited);
    }

    /// @dev Pulls and credits an ERC-20 fee under `nonReentrant` since `safeTransferFrom` executes untrusted token code.
    function _accrueErc20Fee(address asset, uint256 amount) internal nonReentrant returns (uint256 credited) {
        if (msg.value != 0) revert PourErrors.ZeroAmount();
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
        onlyKeeper
        nonReentrant
    {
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
            if (assetCfg.maxClipQuote == 0) revert PourErrors.InvalidClipConfig();
            if (clipAmount > assetCfg.maxClipQuote) revert PourErrors.ExceedsMaxClip();

            uint40 lastConvert = lastConvertAt[asset];
            if (
                lastConvert != 0 && assetCfg.cooldownSeconds != 0
                    && block.timestamp < uint256(lastConvert) + uint256(assetCfg.cooldownSeconds)
            ) {
                revert PourErrors.CooldownActive();
            }

            (, uint24 v3FeeTier) = assetRegistry.getPairRoute(asset, address(0));
            if (v3FeeTier == 0) {
                v3FeeTier = assetCfg.v3FeeTier;
            }
            if (v3FeeTier == 0) revert PourErrors.InsufficientLiquidity();

            pendingErc20[asset] -= clipAmount;
            lastConvertAt[asset] = uint40(block.timestamp);

            uint256 assetBefore = IERC20(asset).balanceOf(address(this));
            uint256 whypeBefore = IERC20(address(whype)).balanceOf(address(this));
            IERC20(asset).forceApprove(address(swapRouter), clipAmount);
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
        whype.withdraw(whypeToUnwrap);
        uint256 received = address(this).balance - nativeBefore;
        if (received < minHypeOut) revert PourErrors.SlippageExceeded();

        pendingHype += received;
        emit Erc20ConvertedToHype(asset, clipAmount, received);
    }

    /// @notice Executes a clipped native `HYPE -> $POUR` buyback-and-burn, verifying exact `DEAD_ADDRESS` delta.
    /// @param clipAmount Exact native `HYPE` clip amount (`0 < clipAmount <= min(pendingHype, maxClipHype)`).
    /// @param minProtoOut Minimum `$POUR` balance increase verified at `DEAD_ADDRESS` (strictly non-zero).
    /// @param deadline Unix timestamp after which execution reverts.
    function executeBuybackBurn(uint256 clipAmount, uint256 minProtoOut, uint256 deadline)
        external
        onlyKeeper
        nonReentrant
    {
        if (!configLocked) revert PourErrors.PoolNotAuthorized();
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (clipAmount == 0 || clipAmount > pendingHype) revert PourErrors.ZeroAmount();
        if (clipAmount > maxClipHype) revert PourErrors.ExceedsMaxClip();

        uint40 lastBurn = lastBurnAt;
        if (lastBurn != 0 && block.timestamp < uint256(lastBurn) + uint256(cooldownSeconds)) {
            revert PourErrors.CooldownActive();
        }
        if (minProtoOut == 0) revert PourErrors.SlippageExceeded();

        pendingHype -= clipAmount;
        lastBurnAt = uint40(block.timestamp);
        totalHypeSpent += clipAmount;

        address token = protoToken;
        bytes32 poolId = protoPoolId;
        uint256 deadBefore = IERC20(token).balanceOf(DEAD_ADDRESS);

        address hook = launchHook;
        if (hook != address(0)) {
            ILaunchHook(hook).executeProtoBuybackBurn{value: clipAmount}(poolId, token, minProtoOut);
        } else {
            IProtoBuybackRouter(buybackRouter).buyExactHypeToDead{value: clipAmount}(poolId, token, minProtoOut);
        }

        uint256 burned = IERC20(token).balanceOf(DEAD_ADDRESS) - deadBefore;
        if (burned < minProtoOut) revert PourErrors.SlippageExceeded();

        totalProtoBurned += burned;
        emit ProtoBuybackBurned(token, poolId, clipAmount, burned);
    }
}
