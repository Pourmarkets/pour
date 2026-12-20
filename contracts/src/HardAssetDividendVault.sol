// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {
    AssetConfig,
    IAssetRegistry,
    IDividendHook,
    IHardAssetDividendVault,
    IHardAssetFiller,
    ISwapRouter02,
    IWHYPE,
    PairRoute,
    RouteVenue
} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @notice Minimal Uniswap V3 pool interface required for 30-minute emergency TWAP observations.
interface IUniswapV3PoolMinimal {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
}

/// @title HardAssetDividendVault
/// @notice Non-custodial `O(1)` pull-claim dividend vault distributing hard-asset rewards to eligible token holders.
/// @dev Strictly omits any administrative withdraw or sweep function over user dividend balances.
contract HardAssetDividendVault is IDividendHook, IHardAssetDividendVault, IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using CurrencyLibrary for Currency;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    /// @notice Fixed-point scaling factor for cumulative rewards per eligible token share (`1e36`).
    uint256 public constant ACC_PRECISION = 1e36;

    /// @notice Linear reward streaming window preventing single-block flash-loan dividend sniping (6 hours).
    uint256 public constant REWARD_STREAM_DURATION = 6 hours;

    /// @notice Stall duration after which any caller may trigger TWAP-bounded emergency conversion (24 hours).
    uint256 public constant EMERGENCY_STALL_WINDOW = 24 hours;

    /// @notice Lookback window in seconds queried on the Uniswap V3 pool for emergency TWAP pricing (30 minutes).
    uint32 public constant EMERGENCY_TWAP_SECONDS = 1800;

    /// @notice Mandatory timelock delay before a proposed keeper rotation can execute (24 hours).
    uint256 public constant KEEPER_ROTATION_TIMELOCK = 24 hours;

    /// @notice Canonical burn address excluded from dividend eligibility on every registered token.
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @dev Basis points denominator (100%).
    uint256 private constant BPS_DENOMINATOR = 10_000;

    /// @dev Fixed-point precision scaling for per-second reward streaming rates (`1e18`).
    uint256 private constant RATE_PRECISION = 1e18;

    /// @dev Hard protocol ceiling on TWAP price impact tolerance (3%).
    uint16 private constant MAX_IMPACT_BPS = 300;

    /// @notice Per-token dividend accounting and conversion state.
    struct TokenDividendState {
        /// @notice Pool quote currency accrued from swap fees (`address(0)` denotes native `HYPE`).
        address quoteAsset;
        /// @notice Hard-asset reward currency distributed to holders (`address(0)` denotes native `HYPE`).
        address rewardAsset;
        /// @notice Cumulative reward distributed per eligible token unit, scaled by `ACC_PRECISION`.
        uint256 accRewardPerShare;
        /// @notice Total token supply currently held by non-excluded addresses.
        uint256 eligibleSupply;
        /// @notice Accrued quote fees awaiting conversion into `rewardAsset`.
        uint256 pendingQuote;
        /// @notice Cumulative reward units distributed into `accRewardPerShare`.
        uint256 totalConverted;
        /// @notice Cumulative reward units claimed by holders.
        uint256 totalClaimed;
        /// @notice Unix timestamp of the most recent conversion clip.
        uint40 lastConvertAt;
        /// @notice Timestamp when `pendingQuote` first crossed `minConvertAmount` since the last conversion.
        uint40 firstPendingSince;
        /// @notice True once the token has been registered by `launchFactory`.
        bool registered;
    }

    /// @notice Linear Synthetix-style reward streaming state per token preventing single-block flash-loan sniping.
    struct RewardStream {
        /// @notice Linear emission rate in reward units per second, scaled by `RATE_PRECISION`.
        uint256 rewardRate;
        /// @notice Exact unstreamed reward remainder left in the active stream, scaled by `RATE_PRECISION`.
        uint256 remainingScaled;
        /// @notice Unix timestamp when the active linear reward stream completes.
        uint40 periodFinish;
        /// @notice Unix timestamp of the most recent pool accumulator synchronization.
        uint40 lastUpdateTime;
    }

    /// @notice Immutable deployer authorized to bind `launchFactory` and `launchHook` exactly once.
    address public immutable deployer;

    /// @notice Canonical asset registry defining clip bounds, cooldowns, and pair swap routes.
    IAssetRegistry public immutable assetRegistry;

    /// @notice Canonical Uniswap V4 `PoolManager` used for hookless single- and two-hop conversions.
    IPoolManager public immutable poolManager;

    /// @notice Uniswap V3 `SwapRouter02` used for bounded quote-to-reward conversions.
    ISwapRouter02 public immutable swapRouter;

    /// @notice Wrapped native `HYPE` contract used when wrapping/unwrapping around V3 router swaps.
    IWHYPE public immutable whype;

    /// @notice Treasury-funded inventory filler for thin Tier-3 hard assets and V4 emergency fallback.
    IHardAssetFiller public immutable filler;

    /// @dev Transient guard authenticating `unlockCallback` strictly during an in-flight `poolManager.unlock`.
    bool private transient _unlockInFlight;

    /// @notice Active governance address authorized to rotate `keeper` and transfer governance.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Authorized keeper allowed to trigger bounded conversions (never permitted to withdraw funds).
    address public keeper;

    /// @notice Pending keeper queued for activation after `KEEPER_ROTATION_TIMELOCK`.
    address public pendingKeeper;

    /// @notice Earliest timestamp when `pendingKeeper` may be activated via `executeKeeperRotation`.
    uint40 public keeperReadyAt;

    /// @notice Canonical `LaunchFactory` authorized to register newly launched tokens.
    address public launchFactory;

    /// @notice Canonical `LaunchHook` authorized to accrue swap quote fees.
    address public launchHook;

    /// @notice Dividend state tracked per registered `MemeToken` clone.
    mapping(address token => TokenDividendState) public tokenStates;

    /// @notice Active linear reward streaming schedule per registered `MemeToken` clone.
    mapping(address token => RewardStream) public rewardStreams;

    /// @notice Addresses permanently excluded from earning dividends for a given `token`.
    mapping(address token => mapping(address account => bool)) public isExcluded;

    /// @notice Mirrored non-excluded holder balances synchronized exclusively via `onTokenTransfer`.
    mapping(address token => mapping(address account => uint256)) public holderBalance;

    /// @notice Frozen earned rewards banked prior to holder balance changes.
    mapping(address token => mapping(address account => uint256)) public accruedRewards;

    /// @notice MasterChef-style reward debt (`(holderBalance * accRewardPerShare) / ACC_PRECISION`).
    mapping(address token => mapping(address account => uint256)) public rewardDebt;

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted when governance proposes a timelocked keeper replacement.
    event KeeperProposed(address indexed pendingKeeper, uint40 readyAt);

    /// @notice Emitted when governance cancels a pending keeper rotation proposal.
    event KeeperProposalCancelled(address indexed cancelledPendingKeeper);

    /// @notice Emitted when governance rotates or revokes the authorized conversion keeper.
    event KeeperUpdated(address indexed previousKeeper, address indexed newKeeper);

    /// @notice Emitted once when `launchFactory` and `launchHook` are permanently bound.
    event FactoryAndHookSet(address indexed factory, address indexed hook);

    /// @notice Emitted when `launchFactory` registers a newly launched token with its quote/reward pair.
    event TokenRegistered(address indexed token, address indexed quoteAsset, address indexed rewardAsset);

    /// @notice Emitted whenever `launchHook` deposits swap quote fees awaiting conversion.
    event QuoteAccrued(address indexed token, address indexed quoteAsset, uint256 amount, uint256 pendingQuote);

    /// @notice Emitted whenever accrued quote fees are converted and distributed to eligible holders.
    event DividendsDistributed(
        address indexed token,
        address indexed quoteAsset,
        address indexed rewardAsset,
        uint256 quoteClip,
        uint256 rewardDistributed,
        uint256 accRewardPerShare,
        bool isEmergency
    );

    /// @notice Emitted whenever a holder claims accrued hard-asset dividends.
    event DividendClaimed(address indexed token, address indexed account, address indexed rewardAsset, uint256 amount);

    /// @notice Emitted when the per-token solvency budget caps a holder claim below its accumulator-computed amount.
    event SolvencyCapApplied(address indexed token, address indexed account, uint256 requested, uint256 capped);

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys the dividend vault with immutable protocol dependencies and initial roles.
    /// @param governance_ Non-zero address granted governance authority over keeper rotation.
    /// @param keeper_ Non-zero keeper address authorized to execute bounded conversions.
    /// @param assetRegistry_ Non-zero `AssetRegistry` address.
    /// @param poolManager_ Non-zero Uniswap V4 `PoolManager` address.
    /// @param swapRouter_ Non-zero Uniswap V3 `SwapRouter02` address.
    /// @param whype_ Non-zero `WHYPE` contract address.
    /// @param filler_ Non-zero `HardAssetFiller` address.
    constructor(
        address governance_,
        address keeper_,
        address assetRegistry_,
        address poolManager_,
        address swapRouter_,
        address whype_,
        address filler_
    ) {
        if (
            governance_ == address(0) || keeper_ == address(0) || assetRegistry_ == address(0)
                || poolManager_ == address(0) || swapRouter_ == address(0) || whype_ == address(0)
                || filler_ == address(0)
        ) {
            revert PourErrors.ZeroAddress();
        }

        deployer = msg.sender;
        governance = governance_;
        keeper = keeper_;
        assetRegistry = IAssetRegistry(assetRegistry_);
        poolManager = IPoolManager(poolManager_);
        swapRouter = ISwapRouter02(swapRouter_);
        whype = IWHYPE(whype_);
        filler = IHardAssetFiller(filler_);

        emit GovernanceTransferred(address(0), governance_);
        emit KeeperUpdated(address(0), keeper_);
    }

    /// @notice Accepts native `HYPE` strictly from `whype` unwraps or `poolManager` V4 swap settlements.
    receive() external payable {
        if (msg.sender != address(whype) && msg.sender != address(poolManager)) {
            revert PourErrors.Unauthorized();
        }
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

    /// @notice Queues a replacement keeper subject to the mandatory 24-hour timelock.
    /// @param newKeeper Non-zero address proposed as the next conversion keeper.
    function proposeKeeper(address newKeeper) external onlyGovernance {
        if (newKeeper == address(0)) revert PourErrors.ZeroAddress();
        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint40 readyAt = uint40(block.timestamp + KEEPER_ROTATION_TIMELOCK);
        pendingKeeper = newKeeper;
        keeperReadyAt = readyAt;
        emit KeeperProposed(newKeeper, readyAt);
    }

    /// @notice Activates `pendingKeeper` once the 24-hour rotation timelock has elapsed.
    function executeKeeperRotation() external onlyGovernance {
        address newKeeper = pendingKeeper;
        if (newKeeper == address(0)) revert PourErrors.ZeroAddress();
        // 24-hour rotation timelock tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < keeperReadyAt) revert PourErrors.CooldownActive();
        address previousKeeper = keeper;
        keeper = newKeeper;
        delete pendingKeeper;
        delete keeperReadyAt;
        emit KeeperUpdated(previousKeeper, newKeeper);
    }

    /// @notice Cancels the currently queued keeper rotation proposal.
    function cancelKeeperProposal() external onlyGovernance {
        address cancelled = pendingKeeper;
        if (cancelled == address(0)) revert PourErrors.ZeroAddress();
        delete pendingKeeper;
        delete keeperReadyAt;
        emit KeeperProposalCancelled(cancelled);
    }

    /// @notice Immediately revokes the active keeper (and clears any pending proposal) to halt a leaked key.
    /// @dev Permissionless 24-hour `emergencyConvertWithTwap` fallback continues to operate unaffected.
    function emergencyRevokeKeeper() external onlyGovernance {
        address previousKeeper = keeper;
        keeper = address(0);
        delete pendingKeeper;
        delete keeperReadyAt;
        emit KeeperUpdated(previousKeeper, address(0));
    }

    /// @inheritdoc IHardAssetDividendVault
    function setFactoryAndHookOnce(address factory, address hook) external override {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (launchFactory != address(0) || launchHook != address(0)) revert PourErrors.ConfigLocked();
        if (factory == address(0) || hook == address(0)) revert PourErrors.ZeroAddress();

        launchFactory = factory;
        launchHook = hook;

        emit FactoryAndHookSet(factory, hook);
    }

    /// @inheritdoc IHardAssetDividendVault
    function registerToken(address token, address quoteAsset, address rewardAsset, address[] calldata excludedAddresses)
        external
        override
    {
        address factory = launchFactory;
        if (factory == address(0) || msg.sender != factory) revert PourErrors.Unauthorized();
        if (token == address(0)) revert PourErrors.ZeroAddress();

        TokenDividendState storage state = tokenStates[token];
        if (state.registered) revert PourErrors.AlreadyInitialized();

        state.quoteAsset = quoteAsset;
        state.rewardAsset = rewardAsset;
        state.registered = true;

        isExcluded[token][address(0)] = true;
        isExcluded[token][DEAD_ADDRESS] = true;
        isExcluded[token][address(this)] = true;
        isExcluded[token][token] = true;

        uint256 len = excludedAddresses.length;
        for (uint256 i; i < len; ++i) {
            isExcluded[token][excludedAddresses[i]] = true;
        }

        emit TokenRegistered(token, quoteAsset, rewardAsset);
    }

    /// @inheritdoc IHardAssetDividendVault
    function accrueQuote(address token, uint256 amount) external payable override nonReentrant {
        address hook = launchHook;
        if (hook == address(0) || msg.sender != hook) revert PourErrors.Unauthorized();

        TokenDividendState storage state = tokenStates[token];
        if (!state.registered) revert PourErrors.PoolNotAuthorized();
        if (amount == 0) revert PourErrors.ZeroAmount();

        uint256 received;
        address quoteAsset = state.quoteAsset;
        if (quoteAsset == address(0)) {
            if (msg.value != amount) revert PourErrors.ValueMismatch();
            received = amount;
        } else {
            if (msg.value != 0) revert PourErrors.ValueMismatch();
            uint256 balBefore = IERC20(quoteAsset).balanceOf(address(this));
            IERC20(quoteAsset).safeTransferFrom(msg.sender, address(this), amount);
            received = IERC20(quoteAsset).balanceOf(address(this)) - balBefore;
            if (received == 0) revert PourErrors.ZeroAmount();
        }

        uint256 newPending = state.pendingQuote + received;
        state.pendingQuote = newPending;

        AssetConfig memory quoteCfg = assetRegistry.getAssetConfig(quoteAsset);
        if (state.firstPendingSince == 0 && quoteCfg.minConvertAmount > 0 && newPending >= quoteCfg.minConvertAmount) {
            // uint40 unix timestamp will not overflow for >34,000 years.
            // forge-lint: disable-next-line(unsafe-typecast)
            state.firstPendingSince = uint40(block.timestamp);
        }

        emit QuoteAccrued(token, quoteAsset, received, newPending);
    }

    /// @inheritdoc IHardAssetDividendVault
    function onTokenTransfer(address from, address to, uint256 amount)
        external
        override(IDividendHook, IHardAssetDividendVault)
    {
        TokenDividendState storage state = tokenStates[msg.sender];
        if (!state.registered) revert PourErrors.Unauthorized();
        if (amount == 0 || from == to) return;

        uint256 acc = _syncPoolReward(msg.sender, state);

        if (!isExcluded[msg.sender][from]) {
            uint256 fromBal = holderBalance[msg.sender][from];
            uint256 accumulated = FullMath.mulDiv(fromBal, acc, ACC_PRECISION);
            uint256 debt = rewardDebt[msg.sender][from];
            if (accumulated > debt) {
                accruedRewards[msg.sender][from] += accumulated - debt;
            }

            uint256 newFromBal = fromBal - amount;
            holderBalance[msg.sender][from] = newFromBal;
            state.eligibleSupply -= amount;
            rewardDebt[msg.sender][from] = FullMath.mulDivRoundingUp(newFromBal, acc, ACC_PRECISION);
        }

        if (!isExcluded[msg.sender][to]) {
            uint256 toBal = holderBalance[msg.sender][to];
            uint256 accumulated = FullMath.mulDiv(toBal, acc, ACC_PRECISION);
            uint256 debt = rewardDebt[msg.sender][to];
            if (accumulated > debt) {
                accruedRewards[msg.sender][to] += accumulated - debt;
            }

            uint256 newToBal = toBal + amount;
            holderBalance[msg.sender][to] = newToBal;
            state.eligibleSupply += amount;
            rewardDebt[msg.sender][to] = FullMath.mulDivRoundingUp(newToBal, acc, ACC_PRECISION);
        }
    }

    /// @notice Converts a keeper-bounded clip of accrued quote fees into `rewardAsset` and distributes to eligible holders.
    /// @dev Execution venue is selected strictly from `AssetRegistry.getPairRoute` (`V4` -> `V3` -> `HardAssetFiller`).
    /// @param token Registered `MemeToken` address whose pending quote fees are being converted.
    /// @param clipAmount Quote amount to convert (`minConvertAmount <= clipAmount <= maxClipQuote`).
    /// @param minRewardOut Non-zero minimum reward tokens required from conversion.
    /// @param deadline Unix timestamp after which this keeper execution expires.
    function convertAndDistribute(address token, uint256 clipAmount, uint256 minRewardOut, uint256 deadline)
        external
        nonReentrant
    {
        if (msg.sender != keeper) revert PourErrors.Unauthorized();
        // Keeper deadline and cooldown checks tolerate minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();

        TokenDividendState storage state = tokenStates[token];
        if (!state.registered) revert PourErrors.PoolNotAuthorized();
        if (state.eligibleSupply == 0) revert PourErrors.ZeroEligibleSupply();

        address quoteAsset = state.quoteAsset;
        address rewardAsset = state.rewardAsset;
        AssetConfig memory quoteCfg = assetRegistry.getAssetConfig(quoteAsset);
        AssetConfig memory rewardCfg = assetRegistry.getAssetConfig(rewardAsset);
        PairRoute memory route;
        if (quoteAsset != rewardAsset) {
            route = assetRegistry.getPairRoute(quoteAsset, rewardAsset);
        }
        _validateClip(state, quoteCfg, route, clipAmount);

        if (
            state.lastConvertAt != 0
                // Conversion cooldown is measured in minutes and tolerates minor timestamp drift.
                // forge-lint: disable-next-line(block-timestamp)
                && block.timestamp < uint256(state.lastConvertAt) + uint256(rewardCfg.cooldownSeconds)
        ) {
            revert PourErrors.CooldownActive();
        }
        if (minRewardOut == 0) revert PourErrors.SlippageExceeded();

        _consumePendingClip(state, quoteCfg.minConvertAmount, clipAmount, true);

        uint256 received;
        if (quoteAsset == rewardAsset) {
            if (clipAmount < minRewardOut) revert PourErrors.SlippageExceeded();
            received = clipAmount;
        } else {
            if (route.venue == RouteVenue.V4) {
                received = _swapViaV4(quoteAsset, rewardAsset, route, clipAmount, minRewardOut);
            } else if (route.venue == RouteVenue.V3) {
                received = _swapViaRouter(quoteAsset, rewardAsset, route.v3FeeTier, clipAmount, minRewardOut);
            } else {
                received = _fillViaFiller(quoteAsset, rewardAsset, clipAmount, minRewardOut);
            }
        }

        _distribute(token, state, clipAmount, received, false);
    }

    /// @notice Permissionless fallback conversion after a 24-hour keeper stall.
    /// @dev Uses a 30-minute Uniswap V3 TWAP bound for `V3` routes; `V4` routes prefer a stocked fresh `HardAssetFiller`
    ///      and otherwise swap directly on V4 bounded by governance rate collars / V3 TWAP and `maxImpactBps`.
    /// @param token Registered `MemeToken` address with stalled pending quote fees.
    function emergencyConvertWithTwap(address token) external nonReentrant {
        TokenDividendState storage state = tokenStates[token];
        if (!state.registered) revert PourErrors.PoolNotAuthorized();
        if (state.eligibleSupply == 0) revert PourErrors.ZeroEligibleSupply();

        uint40 pendingSince = state.firstPendingSince;
        // 24-hour emergency stall window is unaffected by minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (pendingSince == 0 || block.timestamp < uint256(pendingSince) + EMERGENCY_STALL_WINDOW) {
            revert PourErrors.EmergencyNotReady();
        }

        address quoteAsset = state.quoteAsset;
        address rewardAsset = state.rewardAsset;
        AssetConfig memory quoteCfg = assetRegistry.getAssetConfig(quoteAsset);
        AssetConfig memory rewardCfg = assetRegistry.getAssetConfig(rewardAsset);
        PairRoute memory route;
        if (quoteAsset != rewardAsset) {
            route = assetRegistry.getPairRoute(quoteAsset, rewardAsset);
        }
        uint128 maxClip = _effectiveMaxClip(quoteCfg, route);

        if (quoteCfg.minConvertAmount == 0 || maxClip < quoteCfg.minConvertAmount) {
            revert PourErrors.InvalidClipConfig();
        }
        if (
            state.lastConvertAt != 0
                // Conversion cooldown is measured in minutes and tolerates minor timestamp drift.
                // forge-lint: disable-next-line(block-timestamp)
                && block.timestamp < uint256(state.lastConvertAt) + uint256(rewardCfg.cooldownSeconds)
        ) {
            revert PourErrors.CooldownActive();
        }

        uint256 clipAmount = Math.min(state.pendingQuote, uint256(maxClip));
        if (clipAmount < quoteCfg.minConvertAmount) revert PourErrors.InvalidClipConfig();

        _consumePendingClip(state, quoteCfg.minConvertAmount, clipAmount, false);

        uint256 received;
        if (quoteAsset == rewardAsset) {
            received = clipAmount;
        } else {
            if (route.venue == RouteVenue.V4) {
                bool filled;
                (filled, received) = _tryEmergencyFillViaFiller(quoteAsset, rewardAsset, clipAmount);
                if (!filled) {
                    uint256 minRewardOut =
                        _emergencyV4MinOut(quoteAsset, rewardAsset, quoteCfg, rewardCfg, route, clipAmount);
                    received = _swapViaV4(quoteAsset, rewardAsset, route, clipAmount, minRewardOut);
                }
            } else if (route.venue == RouteVenue.V3) {
                if (route.twapPool == address(0)) revert PourErrors.InsufficientLiquidity();
                if (rewardCfg.maxImpactBps == 0 || rewardCfg.maxImpactBps > MAX_IMPACT_BPS) {
                    revert PourErrors.InvalidImpactCap();
                }

                uint256 minRewardOut =
                    _quoteTwapMinOut(route.twapPool, quoteAsset, rewardAsset, clipAmount, rewardCfg.maxImpactBps);
                received = _swapViaRouter(quoteAsset, rewardAsset, route.v3FeeTier, clipAmount, minRewardOut);
            } else {
                revert PourErrors.InsufficientLiquidity();
            }
        }

        _distribute(token, state, clipAmount, received, true);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_unlockInFlight) revert PourErrors.Unauthorized();
        // Transient single-transaction callback flag; emitting an event per swap would waste gas.
        // forge-lint: disable-next-line(missing-events-access-control)
        _unlockInFlight = false;

        (address quoteAsset, address rewardAsset, PairRoute memory route, uint256 amountIn) =
            abi.decode(data, (address, address, PairRoute, uint256));

        (address outAsset, uint256 amountOut) = _swapSingleV4Hop(route.hop1, quoteAsset, amountIn);
        if (route.hasHop2) {
            (outAsset, amountOut) = _swapSingleV4Hop(route.hop2, outAsset, amountOut);
        }
        if (outAsset != rewardAsset) revert PourErrors.InvalidRoute();

        if (quoteAsset == address(0)) {
            poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
            if (poolManager.settle{value: amountIn}() != amountIn) revert PourErrors.InsufficientLiquidity();
        } else {
            Currency inCurrency = Currency.wrap(quoteAsset);
            poolManager.sync(inCurrency);
            IERC20(quoteAsset).safeTransfer(address(poolManager), amountIn);
            if (poolManager.settle() != amountIn) revert PourErrors.InsufficientLiquidity();
        }

        poolManager.take(Currency.wrap(rewardAsset), address(this), amountOut);
        return abi.encode(amountOut);
    }

    /// @notice Returns the total unclaimed hard-asset dividend owed to `account` for `token`.
    /// @param token Registered `MemeToken` address.
    /// @param account Holder wallet to query.
    /// @return Pending claimable reward amount denominated in `tokenStates[token].rewardAsset`.
    function pendingReward(address token, address account) public view returns (uint256) {
        TokenDividendState storage state = tokenStates[token];
        if (!state.registered || isExcluded[token][account]) return 0;

        (, uint256 deltaAcc,) = _pendingPoolDelta(token, state);
        uint256 acc = state.accRewardPerShare + deltaAcc;
        uint256 accumulated = FullMath.mulDiv(holderBalance[token][account], acc, ACC_PRECISION);
        uint256 debt = rewardDebt[token][account];
        uint256 unsettled = accumulated > debt ? accumulated - debt : 0;
        uint256 owed = accruedRewards[token][account] + unsettled;
        uint256 remainingBudget = state.totalConverted - state.totalClaimed;
        return owed > remainingBudget ? remainingBudget : owed;
    }

    /// @notice Claims the caller's full pending hard-asset dividend for `token`.
    /// @param token Registered `MemeToken` address.
    function claim(address token) external nonReentrant {
        uint256 owed = _claimSingle(token, msg.sender);
        if (owed == 0) revert PourErrors.NothingToClaim();
    }

    /// @notice Claims the caller's pending hard-asset dividends across multiple tokens in one transaction.
    /// @dev Safely skips empty or duplicate entries and reverts if nothing is claimable across `tokens`.
    /// @param tokens Ordered list of registered `MemeToken` addresses.
    function claimBatch(address[] calldata tokens) external nonReentrant {
        uint256 len = tokens.length;
        bool claimedAny = false;

        for (uint256 i; i < len; ++i) {
            uint256 owed = _claimSingle(tokens[i], msg.sender);
            if (owed > 0) {
                claimedAny = true;
            }
        }

        if (!claimedAny) revert PourErrors.NothingToClaim();
    }

    /// @dev Settles and transfers `account`'s pending reward for `token` using strict CEI and per-token solvency cap.
    function _claimSingle(address token, address account) internal returns (uint256 owed) {
        TokenDividendState storage state = tokenStates[token];
        if (!state.registered || isExcluded[token][account]) return 0;

        uint256 acc = _syncPoolReward(token, state);
        uint256 accumulated = FullMath.mulDiv(holderBalance[token][account], acc, ACC_PRECISION);
        uint256 debt = rewardDebt[token][account];
        uint256 unsettled = accumulated > debt ? accumulated - debt : 0;
        owed = accruedRewards[token][account] + unsettled;
        if (owed == 0) return 0;

        uint256 remainingBudget = state.totalConverted - state.totalClaimed;
        if (owed > remainingBudget) {
            // Emitted under `nonReentrant` prior to `_transferOut` in CEI order.
            // forge-lint: disable-next-line(reentrancy-events)
            emit SolvencyCapApplied(token, account, owed, remainingBudget);
            owed = remainingBudget;
        }
        if (owed == 0) return 0;

        accruedRewards[token][account] = 0;
        if (accumulated > debt) {
            rewardDebt[token][account] = accumulated;
        }
        state.totalClaimed += owed;

        address rewardAsset = state.rewardAsset;
        // Emitted under `nonReentrant` after state updates and before `_transferOut` (CEI).
        // forge-lint: disable-next-line(reentrancy-events)
        emit DividendClaimed(token, account, rewardAsset, owed);

        _transferOut(rewardAsset, account, owed);
    }

    /// @dev Computes effective clip ceiling `min(quoteCfg.maxClipQuote, route.maxClipQuote)` when a route cap is set.
    function _effectiveMaxClip(AssetConfig memory quoteCfg, PairRoute memory route) internal pure returns (uint128) {
        if (route.maxClipQuote != 0 && route.maxClipQuote < quoteCfg.maxClipQuote) {
            return route.maxClipQuote;
        }
        return quoteCfg.maxClipQuote;
    }

    /// @dev Validates clip bounds against the quote asset and route clip ceiling and accrued `pendingQuote`.
    function _validateClip(
        TokenDividendState storage state,
        AssetConfig memory quoteCfg,
        PairRoute memory route,
        uint256 clipAmount
    ) internal view {
        uint128 maxClip = _effectiveMaxClip(quoteCfg, route);
        if (quoteCfg.minConvertAmount == 0 || maxClip < quoteCfg.minConvertAmount) {
            revert PourErrors.InvalidClipConfig();
        }
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (clipAmount > maxClip) revert PourErrors.ExceedsMaxClip();
        if (clipAmount < quoteCfg.minConvertAmount || clipAmount > state.pendingQuote) {
            revert PourErrors.InvalidClipConfig();
        }
    }

    /// @dev Deducts `clipAmount` from `pendingQuote` and updates conversion timestamps prior to external calls (CEI).
    function _consumePendingClip(
        TokenDividendState storage state,
        uint128 minConvertAmount,
        uint256 clipAmount,
        bool refreshStallClock
    ) internal {
        uint256 remainingPending = state.pendingQuote - clipAmount;
        state.pendingQuote = remainingPending;
        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        state.lastConvertAt = uint40(block.timestamp);
        if (remainingPending < minConvertAmount) {
            state.firstPendingSince = 0;
        } else if (refreshStallClock) {
            // forge-lint: disable-next-line(unsafe-typecast)
            state.firstPendingSince = uint40(block.timestamp);
        }
    }

    /// @dev Converts `clipAmount` via `HardAssetFiller`, measuring exact received ERC-20 reward balance.
    function _fillViaFiller(address quoteAsset, address rewardAsset, uint256 clipAmount, uint256 minRewardOut)
        internal
        returns (uint256 received)
    {
        if (rewardAsset == address(0)) revert PourErrors.InsufficientLiquidity();

        uint256 balanceBefore = IERC20(rewardAsset).balanceOf(address(this));

        uint256 reportedOut;
        if (quoteAsset == address(0)) {
            reportedOut = filler.fillQuoteToAsset{value: clipAmount}(address(0), rewardAsset, clipAmount, minRewardOut);
        } else {
            IERC20(quoteAsset).forceApprove(address(filler), clipAmount);
            reportedOut = filler.fillQuoteToAsset(quoteAsset, rewardAsset, clipAmount, minRewardOut);
            IERC20(quoteAsset).forceApprove(address(filler), 0);
        }

        received = IERC20(rewardAsset).balanceOf(address(this)) - balanceBefore;
        if (received < minRewardOut || reportedOut < minRewardOut) revert PourErrors.SlippageExceeded();
    }

    /// @dev Executes an emergency fallback fill for a V4-routed asset when `filler` holds stock and a fresh rate.
    function _tryEmergencyFillViaFiller(address quoteAsset, address rewardAsset, uint256 clipAmount)
        internal
        returns (bool filled, uint256 received)
    {
        if (rewardAsset == address(0)) return (false, 0);
        (uint256 rateE18, uint40 updatedAt, uint32 maxAge, uint16 spreadBps) = filler.rates(quoteAsset, rewardAsset);
        // Filler rate staleness window is minutes/hours, unaffected by validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (rateE18 == 0 || block.timestamp > uint256(updatedAt) + uint256(maxAge) || spreadBps >= BPS_DENOMINATOR) {
            return (false, 0);
        }
        uint256 netFactor = BPS_DENOMINATOR - uint256(spreadBps);
        uint256 expectedOut = rateE18 <= type(uint256).max / BPS_DENOMINATOR
            ? FullMath.mulDiv(clipAmount, rateE18 * netFactor, RATE_PRECISION * BPS_DENOMINATOR)
            : FullMath.mulDiv(FullMath.mulDiv(clipAmount, rateE18, RATE_PRECISION), netFactor, BPS_DENOMINATOR);
        if (expectedOut == 0 || IERC20(rewardAsset).balanceOf(address(filler)) < expectedOut) {
            return (false, 0);
        }
        received = _fillViaFiller(quoteAsset, rewardAsset, clipAmount, expectedOut);
        return (true, received);
    }

    /// @dev Computes a flash-loan-resistant V4 emergency floor from governance rate collars or V3 TWAP plus live spot.
    function _emergencyV4MinOut(
        address quoteAsset,
        address rewardAsset,
        AssetConfig memory quoteCfg,
        AssetConfig memory rewardCfg,
        PairRoute memory route,
        uint256 clipAmount
    ) internal view returns (uint256 minRewardOut) {
        uint256 collarMinOut = 0;
        if (rewardAsset != address(0)) {
            // Only the lower rate collar is needed for the emergency output floor.
            // forge-lint: disable-next-line(unused-return)
            (uint256 minRateE18,) = filler.rateBounds(quoteAsset, rewardAsset);
            if (minRateE18 > 0) {
                collarMinOut = FullMath.mulDiv(clipAmount, minRateE18, RATE_PRECISION);
            }
        }

        address twapPool = quoteAsset == address(0)
            ? rewardCfg.twapPool
            : (rewardAsset == address(0) ? quoteCfg.twapPool : address(0));
        if (collarMinOut == 0 && twapPool == address(0)) revert PourErrors.EmergencyFallbackUnavailable();
        if (rewardCfg.maxImpactBps == 0 || rewardCfg.maxImpactBps > MAX_IMPACT_BPS) {
            revert PourErrors.InvalidImpactCap();
        }

        uint256 twapMinOut = 0;
        if (twapPool != address(0)) {
            twapMinOut = _quoteTwapMinOut(twapPool, quoteAsset, rewardAsset, clipAmount, rewardCfg.maxImpactBps);
        }
        if (collarMinOut == 0 && twapMinOut == 0) revert PourErrors.EmergencyFallbackUnavailable();

        uint256 v4SpotMinOut = _quoteV4SpotMinOut(quoteAsset, rewardAsset, route, clipAmount, rewardCfg.maxImpactBps);
        minRewardOut = Math.max(Math.max(collarMinOut, twapMinOut), v4SpotMinOut);
        if (minRewardOut == 0) revert PourErrors.EmergencyFallbackUnavailable();
    }

    /// @dev Computes an impact-discounted spot minimum across a 1- or 2-hop Uniswap V4 route.
    function _quoteV4SpotMinOut(
        address quoteAsset,
        address rewardAsset,
        PairRoute memory route,
        uint256 clipAmount,
        uint16 maxImpactBps
    ) internal view returns (uint256) {
        (address outAsset, uint256 spotOut) = _quoteV4HopSpot(route.hop1, quoteAsset, clipAmount);
        if (route.hasHop2) {
            (outAsset, spotOut) = _quoteV4HopSpot(route.hop2, outAsset, spotOut);
        }
        if (outAsset != rewardAsset) revert PourErrors.InvalidRoute();
        return FullMath.mulDiv(spotOut, BPS_DENOMINATOR - uint256(maxImpactBps), BPS_DENOMINATOR);
    }

    /// @dev Reads `slot0.sqrtPriceX96` for one V4 hop and quotes the theoretical spot output without fee or impact.
    function _quoteV4HopSpot(PoolKey memory key, address tokenIn, uint256 amountIn)
        internal
        view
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
        // Only `sqrtPriceX96` is needed for spot conversion bounds.
        // forge-lint: disable-next-line(unused-return)
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
        if (sqrtPriceX96 == 0) revert PourErrors.InsufficientLiquidity();
        amountOut = _quoteFromSqrtPriceX96(sqrtPriceX96, zeroForOne, amountIn);
    }

    /// @dev Converts `clipAmount` through one or two hookless Uniswap V4 pools via `poolManager.unlock`.
    function _swapViaV4(
        address quoteAsset,
        address rewardAsset,
        PairRoute memory route,
        uint256 clipAmount,
        uint256 minRewardOut
    ) internal returns (uint256 received) {
        uint256 outBefore = rewardAsset == address(0)
            ? address(this).balance
            : IERC20(rewardAsset).balanceOf(address(this));

        _unlockInFlight = true;
        // Protected by `nonReentrant`; post-unlock balance delta verifies exact received reward.
        // forge-lint: disable-next-line(reentrancy-balance)
        bytes memory res = poolManager.unlock(abi.encode(quoteAsset, rewardAsset, route, clipAmount));
        _unlockInFlight = false;

        uint256 swapOut = abi.decode(res, (uint256));
        uint256 outAfter =
            rewardAsset == address(0) ? address(this).balance : IERC20(rewardAsset).balanceOf(address(this));
        received = outAfter - outBefore;
        if (received < minRewardOut || swapOut < minRewardOut) revert PourErrors.SlippageExceeded();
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

    /// @dev Converts `clipAmount` via Uniswap V3 `SwapRouter02`, wrapping/unwrapping `WHYPE` for native `HYPE`.
    function _swapViaRouter(
        address quoteAsset,
        address rewardAsset,
        uint24 v3FeeTier,
        uint256 clipAmount,
        uint256 minRewardOut
    ) internal returns (uint256 received) {
        if (v3FeeTier == 0) revert PourErrors.InsufficientLiquidity();

        address tokenIn = quoteAsset == address(0) ? address(whype) : quoteAsset;
        address tokenOut = rewardAsset == address(0) ? address(whype) : rewardAsset;

        uint256 inBefore = IERC20(tokenIn).balanceOf(address(this));

        if (quoteAsset == address(0)) {
            whype.deposit{value: clipAmount}();
        }

        uint256 outBefore = IERC20(tokenOut).balanceOf(address(this));

        IERC20(tokenIn).forceApprove(address(swapRouter), clipAmount);
        // Exact received tokens are measured via balance delta below to defend against partial fills.
        // forge-lint: disable-start(unused-return)
        swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: v3FeeTier,
                recipient: address(this),
                amountIn: clipAmount,
                amountOutMinimum: minRewardOut,
                sqrtPriceLimitX96: 0
            })
        );
        // forge-lint: disable-end(unused-return)
        IERC20(tokenIn).forceApprove(address(swapRouter), 0);

        // Guard against Uniswap V3 partial fills stranding unconsumed input tokens in the vault.
        uint256 inAfter = IERC20(tokenIn).balanceOf(address(this));
        if (quoteAsset == address(0)) {
            if (inAfter != inBefore) revert PourErrors.InsufficientLiquidity();
        } else {
            if (inAfter > inBefore || inBefore - inAfter != clipAmount) revert PourErrors.InsufficientLiquidity();
        }

        uint256 tokenOutReceived = IERC20(tokenOut).balanceOf(address(this)) - outBefore;
        if (tokenOutReceived < minRewardOut) revert PourErrors.SlippageExceeded();

        if (rewardAsset == address(0)) {
            uint256 nativeBefore = address(this).balance;
            // Protected by `nonReentrant`; balance delta verifies exact unwrapped native HYPE.
            // forge-lint: disable-next-line(reentrancy-balance)
            whype.withdraw(tokenOutReceived);
            received = address(this).balance - nativeBefore;
            if (received < minRewardOut) revert PourErrors.SlippageExceeded();
        } else {
            received = tokenOutReceived;
        }
    }

    /// @dev Queries a 30-minute Uniswap V3 TWAP on `twapPool` and returns the slippage-bounded minimum reward output.
    function _quoteTwapMinOut(
        address twapPool,
        address quoteAsset,
        address rewardAsset,
        uint256 clipAmount,
        uint16 maxImpactBps
    ) internal view returns (uint256 minRewardOut) {
        address tokenIn = quoteAsset == address(0) ? address(whype) : quoteAsset;
        address tokenOut = rewardAsset == address(0) ? address(whype) : rewardAsset;

        address poolToken0 = IUniswapV3PoolMinimal(twapPool).token0();
        address poolToken1 = IUniswapV3PoolMinimal(twapPool).token1();

        bool zeroForOne;
        if (tokenIn == poolToken0 && tokenOut == poolToken1) {
            zeroForOne = true;
        } else if (tokenIn == poolToken1 && tokenOut == poolToken0) {
            zeroForOne = false;
        } else {
            revert PourErrors.InsufficientLiquidity();
        }

        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = EMERGENCY_TWAP_SECONDS;
        secondsAgos[1] = 0;

        // Second tuple return (`secondsPerLiquidityCumulativeX128s`) is unused for arithmetic TWAP.
        // forge-lint: disable-next-line(unused-return)
        (int56[] memory tickCumulatives,) = IUniswapV3PoolMinimal(twapPool).observe(secondsAgos);
        int56 tickCumulativesDelta = tickCumulatives[1] - tickCumulatives[0];
        int56 window = int56(uint56(EMERGENCY_TWAP_SECONDS));
        int56 arithmeticMeanTick = tickCumulativesDelta / window;
        // Round negative ticks toward negative infinity to match Uniswap V3 OracleLibrary semantics.
        if (tickCumulativesDelta < 0 && (tickCumulativesDelta % window != 0)) {
            arithmeticMeanTick--;
        }
        if (arithmeticMeanTick < int56(TickMath.MIN_TICK) || arithmeticMeanTick > int56(TickMath.MAX_TICK)) {
            revert PourErrors.InsufficientLiquidity();
        }

        // `arithmeticMeanTick` was explicitly bounded by `[TickMath.MIN_TICK, TickMath.MAX_TICK]` above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(int24(arithmeticMeanTick));
        uint256 expectedOut = _quoteFromSqrtPriceX96(sqrtPriceX96, zeroForOne, clipAmount);

        minRewardOut = FullMath.mulDiv(expectedOut, BPS_DENOMINATOR - uint256(maxImpactBps), BPS_DENOMINATOR);
        if (minRewardOut == 0) revert PourErrors.SlippageExceeded();
    }

    /// @dev Overflow-safe `sqrtPriceX96` conversion matching Uniswap V3/V4 Q96 fixed-point price scaling.
    function _quoteFromSqrtPriceX96(uint160 sqrtPriceX96, bool zeroForOne, uint256 amountIn)
        internal
        pure
        returns (uint256 expectedOut)
    {
        if (sqrtPriceX96 <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
            expectedOut = zeroForOne
                ? FullMath.mulDiv(amountIn, ratioX192, uint256(1) << 192)
                : FullMath.mulDiv(amountIn, uint256(1) << 192, ratioX192);
        } else {
            uint256 ratioX128 = FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, uint256(1) << 64);
            expectedOut = zeroForOne
                ? FullMath.mulDiv(amountIn, ratioX128, uint256(1) << 128)
                : FullMath.mulDiv(amountIn, uint256(1) << 128, ratioX128);
        }
    }

    /// @dev Computes elapsed streamed rewards and accumulator increment for `token` without mutating state.
    function _pendingPoolDelta(address token, TokenDividendState storage state)
        internal
        view
        returns (uint256 streamedScaled, uint256 deltaAcc, uint40 applicableTime)
    {
        RewardStream storage stream = rewardStreams[token];
        uint40 finish = stream.periodFinish;
        // 6-hour stream accrual tolerates minor timestamp drift; `block.timestamp < finish <= type(uint40).max`.
        // forge-lint: disable-next-line(block-timestamp, unsafe-typecast)
        applicableTime = block.timestamp < finish ? uint40(block.timestamp) : finish;
        if (applicableTime <= stream.lastUpdateTime) {
            return (0, 0, applicableTime);
        }

        uint256 remaining = stream.remainingScaled;
        uint256 supply = state.eligibleSupply;
        if (remaining == 0 || supply == 0) {
            return (0, 0, applicableTime);
        }

        uint256 linearStreamed = uint256(applicableTime - stream.lastUpdateTime) * stream.rewardRate;
        if (applicableTime == finish) {
            // Flush sub-rate division remainder at stream end without lump-summing zero-supply pauses.
            uint256 maxFlush = linearStreamed + REWARD_STREAM_DURATION;
            streamedScaled = remaining <= maxFlush ? remaining : linearStreamed;
        } else {
            streamedScaled = linearStreamed > remaining ? remaining : linearStreamed;
        }

        if (streamedScaled > 0) {
            deltaAcc = FullMath.mulDiv(streamedScaled, ACC_PRECISION / RATE_PRECISION, supply);
        }
    }

    /// @dev Synchronizes elapsed linear stream emissions into `state.accRewardPerShare`, preserving sub-wei
    ///      accumulator rounding dust inside `stream.remainingScaled` so it rolls into subsequent ticks and streams.
    function _syncPoolReward(address token, TokenDividendState storage state) internal returns (uint256 acc) {
        RewardStream storage stream = rewardStreams[token];
        (uint256 streamedScaled, uint256 deltaAcc, uint40 applicableTime) = _pendingPoolDelta(token, state);
        if (applicableTime > stream.lastUpdateTime) {
            if (deltaAcc > 0) {
                uint256 consumedScaled =
                    FullMath.mulDivRoundingUp(deltaAcc, state.eligibleSupply, ACC_PRECISION / RATE_PRECISION);
                stream.lastUpdateTime = applicableTime;
                stream.remainingScaled -= consumedScaled;
                state.accRewardPerShare += deltaAcc;
            } else if (streamedScaled == 0 || applicableTime == stream.periodFinish) {
                stream.lastUpdateTime = applicableTime;
            }
        }
        acc = state.accRewardPerShare;
    }

    /// @dev Streams `received` reward units linearly over `REWARD_STREAM_DURATION` and emits `DividendsDistributed`.
    function _distribute(
        address token,
        TokenDividendState storage state,
        uint256 clipAmount,
        uint256 received,
        bool isEmergency
    ) internal {
        if (state.eligibleSupply == 0) revert PourErrors.ZeroEligibleSupply();
        if (received == 0) revert PourErrors.ZeroAmount();

        uint256 acc = _syncPoolReward(token, state);

        RewardStream storage stream = rewardStreams[token];
        uint256 newRemainingScaled = stream.remainingScaled + (received * RATE_PRECISION);
        stream.remainingScaled = newRemainingScaled;
        stream.rewardRate = newRemainingScaled / REWARD_STREAM_DURATION;
        // uint40 unix timestamps will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        stream.lastUpdateTime = uint40(block.timestamp);
        // forge-lint: disable-next-line(unsafe-typecast)
        stream.periodFinish = uint40(block.timestamp + REWARD_STREAM_DURATION);

        state.totalConverted += received;

        // Emitted under `nonReentrant` once swap/fill settles exact `received` reward tokens.
        // forge-lint: disable-next-line(reentrancy-events)
        emit DividendsDistributed(token, state.quoteAsset, state.rewardAsset, clipAmount, received, acc, isEmergency);
    }

    /// @dev Transfers `amount` of native `HYPE` (`address(0)`) or an ERC-20 token to `recipient`.
    function _transferOut(address asset, address recipient, uint256 amount) internal {
        if (asset == address(0)) {
            // Self-claim payout to `msg.sender` under `nonReentrant`; atomic revert protects caller balance.
            // forge-lint: disable-next-line(calls-loop, arbitrary-send-eth)
            (bool ok,) = recipient.call{value: amount}("");
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            IERC20(asset).safeTransfer(recipient, amount);
        }
    }
}
