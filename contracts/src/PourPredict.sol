// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IAssetRegistry, IPourBuybackVault} from "./interfaces/IPourInterfaces.sol";
import {ILaunchHookPredict, IPourPredict} from "./interfaces/IPourPredict.sol";

/// @title PourPredict
/// @notice Standalone KNTQ-denominated milestone and token deathmatch parimutuel markets integrated with POUR v5.
/// @dev Strictly omits any admin sweep or withdrawal function; user funds exit only via claims or protocol fee routing.
contract PourPredict is IPourPredict, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @dev Basis points denominator (`100%`).
    uint256 private constant BPS_DENOMINATOR = 10_000;

    /// @dev Fixed-point precision for `AssetRegistry` exchange rate collars (`1e18`).
    uint256 private constant RATE_PRECISION = 1e18;

    /// @dev Default protocol fee in basis points (`3%`).
    uint16 private constant DEFAULT_FEE_BPS = 300;

    /// @notice Hard governance ceiling on protocol fee in basis points (`5%`).
    uint16 public constant MAX_FEE_BPS = 500;

    /// @dev Default LP-depth pot cap share in basis points (`25%` of exact pool move cost).
    uint16 private constant DEFAULT_POT_DEPTH_CAP_BPS = 2500;

    /// @notice Hard governance ceiling on LP-depth pot cap share in basis points (`50%`).
    uint16 public constant MAX_POT_DEPTH_CAP_BPS = 5000;

    /// @dev Default minimum single bet in `KNTQ`.
    uint256 private constant DEFAULT_MIN_BET_KNTQ = 5 ether;

    /// @dev Minimum upward tick offset permitted for milestone markets.
    int24 private constant MIN_TARGET_TICK_OFFSET = 1000;

    /// @dev Maximum upward tick offset permitted for milestone markets.
    int24 private constant MAX_TARGET_TICK_OFFSET = 50_000;

    /// @dev Exact `+20%` upward tick offset used to size deathmatch LP-depth pot caps.
    int24 private constant DEATHMATCH_DEPTH_TICK_OFFSET = 1823;

    /// @dev Minimum betting window duration in seconds (1 minute).
    uint32 private constant MIN_BET_WINDOW = 60;

    /// @dev Maximum betting window duration in seconds (24 hours).
    uint32 private constant MAX_BET_WINDOW = 86_400;

    /// @dev Minimum race duration in seconds (5 minutes).
    uint32 private constant MIN_RACE_DURATION = 300;

    /// @dev Maximum race duration in seconds (24 hours).
    uint32 private constant MAX_RACE_DURATION = 86_400;

    /// @notice Maximum simultaneous unresolved deathmatch markets.
    uint256 public constant MAX_ACTIVE_DEATHMATCHES = 20;

    /// @notice Number of consecutive milestone hits or median samples required per boundary.
    uint8 public constant REQUIRED_SAMPLES = 3;

    /// @notice Minimum seconds between consecutive milestone hits or deathmatch samples.
    uint256 public constant MIN_CHECKPOINT_GAP = 60;

    /// @notice Grace window after `betCloseAt` to complete deathmatch start sampling before refund.
    uint256 public constant START_GRACE = 15 minutes;

    /// @notice Grace window after `resolveAt` to complete deathmatch end sampling before refund.
    uint256 public constant END_GRACE = 30 minutes;

    /// @dev Packed 3-sample tick buffer for deathmatch start or end median calculation.
    struct SampleBuffer {
        int24 a0;
        int24 a1;
        int24 a2;
        int24 b0;
        int24 b1;
        int24 b2;
    }

    /// @dev Transient stack-reduction struct returned by pool depth inspection.
    struct PoolDepthSnapshot {
        PoolId poolId;
        bool isToken0;
        address creator;
        int24 startTick;
        int24 targetTick;
        uint256 moveCostKntq;
    }

    /// @notice Canonical `KNTQ` betting and settlement ERC-20 token.
    IERC20 public immutable kntq;

    /// @notice Canonical live `LaunchHook` supplying authorized pools, pool keys, and creator metadata.
    ILaunchHookPredict public immutable launchHook;

    /// @notice Canonical Uniswap V4 `PoolManager` read via `StateLibrary` for live ticks and active liquidity.
    IPoolManager public immutable poolManager;

    /// @notice Canonical `AssetRegistry` supplying governance-bounded collars for quote-to-KNTQ conversion.
    IAssetRegistry public immutable assetRegistry;

    /// @notice Canonical `PourBuybackVault` receiving `2/3` of resolved market fees in `KNTQ`.
    IPourBuybackVault public immutable pourBuybackVault;

    /// @notice Active governance address authorized to tune bounded parameters, pause creation, and transfer control.
    address public governance;

    /// @notice Pending governance address nominated for two-step transfer.
    address public pendingGovernance;

    /// @notice Authorized market curator permitted to open milestone and deathmatch markets.
    address public curator;

    /// @notice Protocol treasury address receiving `1/3` partner fee share on resolved deathmatch markets.
    address public treasury;

    /// @notice When true, new market creation is paused while existing markets remain fully live and claimable.
    bool public creationPaused;

    /// @notice Protocol fee charged on resolved two-sided non-refund pots in basis points (`<= MAX_FEE_BPS`).
    uint16 public feeBps;

    /// @notice Share of exact pool LP move cost used to cap market total pot in basis points (`<= MAX_POT_DEPTH_CAP_BPS`).
    uint16 public potDepthCapBps;

    /// @notice Minimum stake per bet in `KNTQ`.
    uint256 public minBetKntq;

    /// @notice Minimum required pool move cost in `KNTQ` for market creation eligibility.
    uint256 public minDepthKntq;

    /// @notice Global ceiling on any single market's `maxTotalPotKntq`.
    uint256 public globalPotCeilingKntq;

    /// @notice Next market identifier to assign (starts at `1`).
    uint256 public nextMarketId;

    /// @notice Current count of unresolved deathmatch markets.
    uint256 public activeDeathmatches;

    /// @notice Active unresolved milestone market ID for a token (`0` if none).
    mapping(address token => uint256 marketId) public activeMilestoneMarket;

    /// @notice User `YES` (or `tokenA`) `KNTQ` stake per market.
    mapping(uint256 marketId => mapping(address user => uint256 stake)) public yesStakes;

    /// @notice User `NO` (or `tokenB`) `KNTQ` stake per market.
    mapping(uint256 marketId => mapping(address user => uint256 stake)) public noStakes;

    /// @notice Pull-claimable partner fees accrued to pool creators (milestones) and treasury (deathmatches).
    mapping(address recipient => uint256 amount) public feeClaimable;

    /// @dev Stored market records keyed by `marketId`.
    mapping(uint256 marketId => Market market) private _markets;

    /// @dev Stored 3-sample start tick buffers for deathmatch markets.
    mapping(uint256 marketId => SampleBuffer buffer) private _startSamples;

    /// @dev Stored 3-sample end tick buffers for deathmatch markets.
    mapping(uint256 marketId => SampleBuffer buffer) private _endSamples;

    modifier onlyGovernance() {
        if (msg.sender != governance) revert Unauthorized();
        _;
    }

    modifier onlyCuratorOrGovernance() {
        if (msg.sender != curator && msg.sender != governance) revert Unauthorized();
        _;
    }

    /// @notice Deploys `PourPredict` wired to live POUR v5 infrastructure with bounded initial risk parameters.
    /// @param governance_ Non-zero governance wallet.
    /// @param curator_ Non-zero curator wallet authorized to open markets.
    /// @param treasury_ Non-zero treasury wallet receiving deathmatch partner fees.
    /// @param kntq_ Non-zero `KNTQ` ERC-20 token address.
    /// @param launchHook_ Non-zero live `LaunchHook` address.
    /// @param poolManager_ Non-zero Uniswap V4 `PoolManager` address.
    /// @param assetRegistry_ Non-zero live `AssetRegistry` address.
    /// @param pourBuybackVault_ Non-zero live `PourBuybackVault` address.
    /// @param minDepthKntq_ Minimum LP move cost in `KNTQ` required to open a market.
    /// @param globalPotCeilingKntq_ Global maximum total pot cap in `KNTQ`.
    constructor(
        address governance_,
        address curator_,
        address treasury_,
        address kntq_,
        address launchHook_,
        address poolManager_,
        address assetRegistry_,
        address pourBuybackVault_,
        uint256 minDepthKntq_,
        uint256 globalPotCeilingKntq_
    ) {
        if (
            governance_ == address(0) || curator_ == address(0) || treasury_ == address(0) || kntq_ == address(0)
                || launchHook_ == address(0) || poolManager_ == address(0) || assetRegistry_ == address(0)
                || pourBuybackVault_ == address(0)
        ) {
            revert ZeroAddress();
        }
        if (minDepthKntq_ == 0 || globalPotCeilingKntq_ < DEFAULT_MIN_BET_KNTQ * 2) revert InvalidParams();

        governance = governance_;
        curator = curator_;
        treasury = treasury_;
        kntq = IERC20(kntq_);
        launchHook = ILaunchHookPredict(launchHook_);
        poolManager = IPoolManager(poolManager_);
        assetRegistry = IAssetRegistry(assetRegistry_);
        pourBuybackVault = IPourBuybackVault(pourBuybackVault_);

        feeBps = DEFAULT_FEE_BPS;
        potDepthCapBps = DEFAULT_POT_DEPTH_CAP_BPS;
        minBetKntq = DEFAULT_MIN_BET_KNTQ;
        minDepthKntq = minDepthKntq_;
        globalPotCeilingKntq = globalPotCeilingKntq_;
        nextMarketId = 1;

        emit GovernanceTransferred(address(0), governance_);
        emit CuratorUpdated(address(0), curator_);
        emit TreasuryUpdated(address(0), treasury_);
        emit ParamsUpdated(
            DEFAULT_FEE_BPS, DEFAULT_POT_DEPTH_CAP_BPS, DEFAULT_MIN_BET_KNTQ, minDepthKntq_, globalPotCeilingKntq_
        );
    }

    /*//////////////////////////////////////////////////////////////
                             MARKET CREATION
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourPredict
    function createMilestoneMarket(address token, int24 targetTickOffset, uint32 betWindow, uint32 raceDuration)
        external
        override
        onlyCuratorOrGovernance
        returns (uint256 marketId)
    {
        if (creationPaused) revert CreationPaused();
        if (targetTickOffset < MIN_TARGET_TICK_OFFSET || targetTickOffset > MAX_TARGET_TICK_OFFSET) {
            revert InvalidParams();
        }
        _validateDurations(betWindow, raceDuration);
        if (activeMilestoneMarket[token] != 0) revert ActiveMilestoneExists();

        PoolDepthSnapshot memory snap = _inspectPoolAndDepth(token, targetTickOffset);
        uint256 maxTotalPot = _computePotCap(snap.moveCostKntq);

        marketId = nextMarketId++;
        activeMilestoneMarket[token] = marketId;

        // uint40 timestamps will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint40 nowTs = uint40(block.timestamp);
        uint40 betCloseAt = nowTs + uint40(betWindow);
        uint40 resolveAt = betCloseAt + uint40(raceDuration);
        address partner = snap.creator != address(0) ? snap.creator : treasury;

        Market storage m = _markets[marketId];
        m.kind = MarketKind.MILESTONE;
        m.isToken0A = snap.isToken0;
        m.feeBps = feeBps;
        m.createdAt = nowTs;
        m.betCloseAt = betCloseAt;
        m.resolveAt = resolveAt;
        m.targetTick = snap.targetTick;
        m.startTickA = snap.startTick;
        m.tokenA = token;
        m.partnerRecipient = partner;
        m.poolIdA = snap.poolId;
        m.maxTotalPotKntq = maxTotalPot;

        emit MilestoneMarketCreated(
            marketId, token, snap.poolId, snap.startTick, snap.targetTick, betCloseAt, resolveAt, maxTotalPot
        );
    }

    /// @inheritdoc IPourPredict
    function createDeathmatchMarket(address tokenA, address tokenB, uint32 betWindow, uint32 raceDuration)
        external
        override
        onlyCuratorOrGovernance
        returns (uint256 marketId)
    {
        if (creationPaused) revert CreationPaused();
        if (tokenA == tokenB) revert SameToken();
        _validateDurations(betWindow, raceDuration);
        if (raceDuration <= START_GRACE) revert InvalidParams();
        if (activeDeathmatches >= MAX_ACTIVE_DEATHMATCHES) revert MaxActiveDeathmatchesReached();

        PoolDepthSnapshot memory snapA = _inspectPoolAndDepth(tokenA, DEATHMATCH_DEPTH_TICK_OFFSET);
        PoolDepthSnapshot memory snapB = _inspectPoolAndDepth(tokenB, DEATHMATCH_DEPTH_TICK_OFFSET);

        uint256 minMoveCost = Math.min(snapA.moveCostKntq, snapB.moveCostKntq);
        uint256 maxTotalPot = _computePotCap(minMoveCost);

        marketId = nextMarketId++;
        ++activeDeathmatches;

        // uint40 timestamps will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint40 nowTs = uint40(block.timestamp);
        uint40 betCloseAt = nowTs + uint40(betWindow);
        uint40 resolveAt = betCloseAt + uint40(raceDuration);

        Market storage m = _markets[marketId];
        m.kind = MarketKind.DEATHMATCH;
        m.isToken0A = snapA.isToken0;
        m.isToken0B = snapB.isToken0;
        m.feeBps = feeBps;
        m.createdAt = nowTs;
        m.betCloseAt = betCloseAt;
        m.resolveAt = resolveAt;
        m.tokenA = tokenA;
        m.tokenB = tokenB;
        m.partnerRecipient = treasury;
        m.poolIdA = snapA.poolId;
        m.poolIdB = snapB.poolId;
        m.maxTotalPotKntq = maxTotalPot;

        emit DeathmatchMarketCreated(marketId, tokenA, tokenB, betCloseAt, resolveAt, maxTotalPot);
    }

    /*//////////////////////////////////////////////////////////////
                          BETTING & CHECKPOINTS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourPredict
    function bet(uint256 marketId, Side side, uint256 amountKntq) external override nonReentrant {
        Market storage m = _requireMarket(marketId);
        if (side != Side.YES && side != Side.NO) revert InvalidSide();
        if (m.outcome != Outcome.UNRESOLVED) revert MarketAlreadyResolved();
        // Betting window spans minutes to hours, far exceeding validator clock jitter.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= m.betCloseAt) revert BettingClosed();
        if (amountKntq < minBetKntq) revert BetBelowMinimum();
        uint256 totalPot = m.yesPool + m.noPool;
        if (amountKntq > m.maxTotalPotKntq - totalPot) revert PotCapExceeded();
        uint256 nextSidePool = (side == Side.YES ? m.yesPool : m.noPool) + amountKntq;
        if (m.maxTotalPotKntq > minBetKntq && nextSidePool > m.maxTotalPotKntq - minBetKntq) {
            revert PotCapExceeded();
        }

        uint256 balBefore = kntq.balanceOf(address(this));
        kntq.safeTransferFrom(msg.sender, address(this), amountKntq);
        uint256 received = kntq.balanceOf(address(this)) - balBefore;
        if (received != amountKntq) revert ExactTransferRequired();

        if (side == Side.YES) {
            m.yesPool += amountKntq;
            yesStakes[marketId][msg.sender] += amountKntq;
        } else {
            m.noPool += amountKntq;
            noStakes[marketId][msg.sender] += amountKntq;
        }

        emit BetPlaced(marketId, msg.sender, side, amountKntq);
    }

    /// @inheritdoc IPourPredict
    function checkpoint(uint256 marketId) external override {
        Market storage m = _requireMarket(marketId);
        if (m.kind != MarketKind.MILESTONE) revert InvalidMarketKind();
        if (m.outcome != Outcome.UNRESOLVED) revert MarketAlreadyResolved();
        if (m.milestoneHit) revert AlreadyLocked();
        // Milestone race and 60s checkpoint gap far exceed minor block timestamp variance.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < m.betCloseAt || block.timestamp >= m.resolveAt) revert CheckpointWindowClosed();
        // forge-lint: disable-next-line(block-timestamp)
        if (m.hitCount > 0 && block.timestamp < uint256(m.lastHitAt) + MIN_CHECKPOINT_GAP) revert CheckpointCooldown();

        // Remaining slot0 tuple fields are unused for tick observation.
        // forge-lint: disable-next-line(unused-return)
        (, int24 liveTick,,) = StateLibrary.getSlot0(poolManager, m.poolIdA);
        bool targetMet = m.isToken0A ? (liveTick >= m.targetTick) : (liveTick <= m.targetTick);
        if (!targetMet) revert TargetNotMet();

        uint8 newCount = m.hitCount + 1;
        m.hitCount = newCount;
        // forge-lint: disable-next-line(unsafe-typecast)
        m.lastHitAt = uint40(block.timestamp);
        if (newCount == REQUIRED_SAMPLES) {
            m.milestoneHit = true;
        }

        emit MilestoneCheckpointed(marketId, newCount, liveTick, m.milestoneHit);
    }

    /// @inheritdoc IPourPredict
    function challengeCheckpoint(uint256 marketId) external override {
        Market storage m = _requireMarket(marketId);
        if (m.kind != MarketKind.MILESTONE) revert InvalidMarketKind();
        if (m.outcome != Outcome.UNRESOLVED) revert MarketAlreadyResolved();
        if (m.hitCount == 0 || m.hitCount >= REQUIRED_SAMPLES) revert NothingToChallenge();
        // Challenge window runs until resolveAt.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= m.resolveAt) revert CheckpointWindowClosed();

        // forge-lint: disable-next-line(unused-return)
        (, int24 liveTick,,) = StateLibrary.getSlot0(poolManager, m.poolIdA);
        bool belowTarget = m.isToken0A ? (liveTick < m.targetTick) : (liveTick > m.targetTick);
        if (!belowTarget) revert TargetStillMet();

        m.hitCount = 0;
        m.lastHitAt = 0;

        emit CheckpointReset(marketId, liveTick, msg.sender);
    }

    /// @inheritdoc IPourPredict
    function checkpointStart(uint256 marketId) external override {
        Market storage m = _requireMarket(marketId);
        if (m.kind != MarketKind.DEATHMATCH) revert InvalidMarketKind();
        if (m.outcome != Outcome.UNRESOLVED) revert MarketAlreadyResolved();
        if (m.startLocked) revert AlreadyLocked();
        // Start grace window (15m) and sample spacing (60s) tolerate validator clock drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < m.betCloseAt || block.timestamp > uint256(m.betCloseAt) + START_GRACE) {
            revert CheckpointWindowClosed();
        }
        // forge-lint: disable-next-line(block-timestamp)
        if (m.startSampleCount > 0 && block.timestamp < uint256(m.lastStartSampleAt) + MIN_CHECKPOINT_GAP) {
            revert CheckpointCooldown();
        }

        (uint8 newCount, int24 tickA, int24 tickB, bool locked, int24 medA, int24 medB) =
            _recordDeathmatchSample(_startSamples[marketId], m.startSampleCount, m.poolIdA, m.poolIdB);
        m.startSampleCount = newCount;
        // forge-lint: disable-next-line(unsafe-typecast)
        m.lastStartSampleAt = uint40(block.timestamp);
        if (locked) {
            m.startTickA = medA;
            m.startTickB = medB;
            m.startLocked = true;
        }

        emit DeathmatchStartSampled(marketId, newCount, tickA, tickB, locked);
    }

    /// @inheritdoc IPourPredict
    function checkpointEnd(uint256 marketId) external override {
        Market storage m = _requireMarket(marketId);
        if (m.kind != MarketKind.DEATHMATCH) revert InvalidMarketKind();
        if (m.outcome != Outcome.UNRESOLVED) revert MarketAlreadyResolved();
        if (!m.startLocked) revert StartNotLocked();
        if (m.endLocked) revert AlreadyLocked();
        // End grace window (30m) and sample spacing (60s) tolerate validator clock drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < m.resolveAt || block.timestamp > uint256(m.resolveAt) + END_GRACE) {
            revert CheckpointWindowClosed();
        }
        // forge-lint: disable-next-line(block-timestamp)
        if (m.endSampleCount > 0 && block.timestamp < uint256(m.lastEndSampleAt) + MIN_CHECKPOINT_GAP) {
            revert CheckpointCooldown();
        }

        (uint8 newCount, int24 tickA, int24 tickB, bool locked, int24 medA, int24 medB) =
            _recordDeathmatchSample(_endSamples[marketId], m.endSampleCount, m.poolIdA, m.poolIdB);
        m.endSampleCount = newCount;
        // forge-lint: disable-next-line(unsafe-typecast)
        m.lastEndSampleAt = uint40(block.timestamp);
        if (locked) {
            m.endTickA = medA;
            m.endTickB = medB;
            m.endLocked = true;
        }

        emit DeathmatchEndSampled(marketId, newCount, tickA, tickB, locked);
    }

    /*//////////////////////////////////////////////////////////////
                          RESOLUTION & CLAIMS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourPredict
    function resolve(uint256 marketId) external override nonReentrant {
        Market storage m = _requireMarket(marketId);
        if (m.outcome != Outcome.UNRESOLVED) revert MarketAlreadyResolved();

        Outcome outcome;
        if (m.kind == MarketKind.MILESTONE) {
            // Milestone settlement triggers immediately on 3rd hit or at resolveAt.
            // forge-lint: disable-next-line(block-timestamp)
            if (!m.milestoneHit && block.timestamp < m.resolveAt) revert MarketNotReadyToResolve();
            if (m.yesPool == 0 || m.noPool == 0) {
                outcome = Outcome.REFUND;
            } else {
                outcome = m.milestoneHit ? Outcome.YES : Outcome.NO;
            }
            activeMilestoneMarket[m.tokenA] = 0;
        } else {
            if (m.yesPool == 0 || m.noPool == 0) {
                // Single-sided deathmatches refund as soon as betting closes.
                // forge-lint: disable-next-line(block-timestamp)
                if (block.timestamp < m.betCloseAt) revert MarketNotReadyToResolve();
                outcome = Outcome.REFUND;
            } else if (!m.startLocked) {
                // Unstarted deathmatches refund strictly after START_GRACE elapses.
                // forge-lint: disable-next-line(block-timestamp)
                if (block.timestamp <= uint256(m.betCloseAt) + START_GRACE) revert MarketNotReadyToResolve();
                outcome = Outcome.REFUND;
            } else if (!m.endLocked) {
                // Unfinished deathmatches refund strictly after END_GRACE elapses.
                // forge-lint: disable-next-line(block-timestamp)
                if (block.timestamp <= uint256(m.resolveAt) + END_GRACE) revert MarketNotReadyToResolve();
                outcome = Outcome.REFUND;
            } else {
                int256 returnA =
                    m.isToken0A ? int256(m.endTickA) - int256(m.startTickA) : int256(m.startTickA) - int256(m.endTickA);
                int256 returnB =
                    m.isToken0B ? int256(m.endTickB) - int256(m.startTickB) : int256(m.startTickB) - int256(m.endTickB);
                if (returnA == returnB) {
                    outcome = Outcome.REFUND;
                } else {
                    outcome = returnA > returnB ? Outcome.YES : Outcome.NO;
                }
            }
            --activeDeathmatches;
        }

        m.outcome = outcome;
        uint256 totalPot = m.yesPool + m.noPool;

        if (outcome == Outcome.REFUND) {
            m.distributablePot = totalPot;
            emit MarketResolved(marketId, Outcome.REFUND, totalPot, 0, 0);
            return;
        }

        uint256 totalFee = Math.mulDiv(totalPot, m.feeBps, BPS_DENOMINATOR);
        uint256 burnFee = Math.mulDiv(totalFee, 2, 3);
        uint256 partnerFee = totalFee - burnFee;
        uint256 distributable = totalPot - totalFee;
        m.distributablePot = distributable;

        if (partnerFee > 0) {
            feeClaimable[m.partnerRecipient] += partnerFee;
        }

        emit MarketResolved(marketId, outcome, distributable, burnFee, partnerFee);

        if (burnFee > 0) {
            kntq.forceApprove(address(pourBuybackVault), burnFee);
            pourBuybackVault.accrueFee(address(kntq), burnFee);
        }
    }

    /// @inheritdoc IPourPredict
    function claim(uint256 marketId) external override nonReentrant returns (uint256 payoutKntq) {
        Market storage m = _requireMarket(marketId);
        Outcome outcome = m.outcome;
        if (outcome == Outcome.UNRESOLVED) revert MarketNotResolved();

        if (outcome == Outcome.REFUND) {
            payoutKntq = yesStakes[marketId][msg.sender] + noStakes[marketId][msg.sender];
            if (payoutKntq == 0) revert NothingToClaim();
            yesStakes[marketId][msg.sender] = 0;
            noStakes[marketId][msg.sender] = 0;
        } else {
            mapping(address user => uint256 stake) storage winningStakes =
                outcome == Outcome.YES ? yesStakes[marketId] : noStakes[marketId];
            uint256 winningPool = outcome == Outcome.YES ? m.yesPool : m.noPool;
            uint256 stake = winningStakes[msg.sender];
            if (stake == 0) revert NothingToClaim();
            winningStakes[msg.sender] = 0;
            payoutKntq = Math.mulDiv(stake, m.distributablePot, winningPool);
            if (payoutKntq == 0) revert NothingToClaim();
        }

        emit WinningsClaimed(marketId, msg.sender, payoutKntq);
        kntq.safeTransfer(msg.sender, payoutKntq);
    }

    /// @inheritdoc IPourPredict
    function claimPartnerFees() external override nonReentrant returns (uint256 amount) {
        amount = feeClaimable[msg.sender];
        if (amount == 0) revert NothingToClaim();
        feeClaimable[msg.sender] = 0;

        emit PartnerFeesClaimed(msg.sender, amount);
        kntq.safeTransfer(msg.sender, amount);
    }

    /// @inheritdoc IPourPredict
    function getMarket(uint256 marketId) external view override returns (Market memory) {
        return _requireMarket(marketId);
    }

    /*//////////////////////////////////////////////////////////////
                               GOVERNANCE
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourPredict
    function transferGovernance(address newGovernance) external override onlyGovernance {
        if (newGovernance == address(0)) revert ZeroAddress();
        pendingGovernance = newGovernance;
        emit GovernanceTransferStarted(governance, newGovernance);
    }

    /// @inheritdoc IPourPredict
    function acceptGovernance() external override {
        address newGovernance = pendingGovernance;
        if (newGovernance == address(0) || msg.sender != newGovernance) revert Unauthorized();
        address previousGovernance = governance;
        governance = newGovernance;
        delete pendingGovernance;
        emit GovernanceTransferred(previousGovernance, newGovernance);
    }

    /// @inheritdoc IPourPredict
    function setCurator(address newCurator) external override onlyGovernance {
        if (newCurator == address(0)) revert ZeroAddress();
        address previous = curator;
        curator = newCurator;
        emit CuratorUpdated(previous, newCurator);
    }

    /// @inheritdoc IPourPredict
    function setTreasury(address newTreasury) external override onlyGovernance {
        if (newTreasury == address(0)) revert ZeroAddress();
        address previous = treasury;
        treasury = newTreasury;
        emit TreasuryUpdated(previous, newTreasury);
    }

    /// @inheritdoc IPourPredict
    function setCreationPaused(bool paused) external override onlyGovernance {
        creationPaused = paused;
        emit CreationPausedUpdated(paused);
    }

    /// @inheritdoc IPourPredict
    function setParams(
        uint16 feeBps_,
        uint16 potDepthCapBps_,
        uint256 minBetKntq_,
        uint256 minDepthKntq_,
        uint256 globalPotCeilingKntq_
    ) external override onlyGovernance {
        if (
            feeBps_ > MAX_FEE_BPS || potDepthCapBps_ == 0 || potDepthCapBps_ > MAX_POT_DEPTH_CAP_BPS || minBetKntq_ == 0
                || minDepthKntq_ == 0 || globalPotCeilingKntq_ < minBetKntq_ * 2
        ) {
            revert InvalidParams();
        }
        feeBps = feeBps_;
        potDepthCapBps = potDepthCapBps_;
        minBetKntq = minBetKntq_;
        minDepthKntq = minDepthKntq_;
        globalPotCeilingKntq = globalPotCeilingKntq_;
        emit ParamsUpdated(feeBps_, potDepthCapBps_, minBetKntq_, minDepthKntq_, globalPotCeilingKntq_);
    }

    /*//////////////////////////////////////////////////////////////
                            INTERNAL HELPERS
    //////////////////////////////////////////////////////////////*/

    function _requireMarket(uint256 marketId) internal view returns (Market storage m) {
        if (marketId == 0 || marketId >= nextMarketId) revert MarketNotFound();
        m = _markets[marketId];
    }

    function _validateDurations(uint32 betWindow, uint32 raceDuration) internal pure {
        if (
            betWindow < MIN_BET_WINDOW || betWindow > MAX_BET_WINDOW || raceDuration < MIN_RACE_DURATION
                || raceDuration > MAX_RACE_DURATION
        ) {
            revert InvalidParams();
        }
    }

    function _computePotCap(uint256 moveCostKntq) internal view returns (uint256 maxTotalPot) {
        maxTotalPot = Math.min(globalPotCeilingKntq, Math.mulDiv(moveCostKntq, potDepthCapBps, BPS_DENOMINATOR));
        if (maxTotalPot < minBetKntq * 2) revert InsufficientPoolDepth();
    }

    function _inspectPoolAndDepth(address token, int24 tickOffset)
        internal
        view
        returns (PoolDepthSnapshot memory snap)
    {
        if (token == address(0)) revert ZeroAddress();
        PoolId poolId = launchHook.tokenToPoolId(token);
        if (!launchHook.poolAuthorized(poolId)) revert PoolNotAuthorized();

        // Only sorted pool currencies are needed to verify direction and quote asset.
        // forge-lint: disable-next-line(unused-return)
        (Currency c0, Currency c1,,,) = launchHook.poolKeys(poolId);
        address c0Addr = Currency.unwrap(c0);
        address c1Addr = Currency.unwrap(c1);
        bool isToken0 = c0Addr == token;
        if (!isToken0 && c1Addr != token) revert PoolNotAuthorized();
        address quoteAsset = isToken0 ? c1Addr : c0Addr;

        // Remaining PoolConfig tuple fields are unused here.
        // forge-lint: disable-next-line(unused-return)
        (address cfgToken,, address creator,,,,,,,,,) = launchHook.poolConfigs(poolId);
        if (cfgToken != token) revert PoolNotAuthorized();

        // Remaining slot0 tuple fields are unused for price/tick depth sizing.
        // forge-lint: disable-next-line(unused-return)
        (uint160 sqrtPriceX96, int24 startTick,,) = StateLibrary.getSlot0(poolManager, poolId);
        uint128 liquidity = StateLibrary.getLiquidity(poolManager, poolId);
        if (sqrtPriceX96 == 0 || liquidity == 0) revert InsufficientPoolDepth();

        int256 rawTarget = isToken0 ? int256(startTick) + int256(tickOffset) : int256(startTick) - int256(tickOffset);
        if (rawTarget < TickMath.MIN_TICK || rawTarget > TickMath.MAX_TICK) revert InvalidParams();
        // Bounds against TickMath.MIN_TICK..MAX_TICK (within int24) verified immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 targetTick = int24(rawTarget);
        uint160 targetSqrtPriceX96 = TickMath.getSqrtPriceAtTick(targetTick);

        uint256 quoteMoveAmount = isToken0
            ? SqrtPriceMath.getAmount1Delta(sqrtPriceX96, targetSqrtPriceX96, liquidity, false)
            : SqrtPriceMath.getAmount0Delta(targetSqrtPriceX96, sqrtPriceX96, liquidity, false);
        uint256 moveCostKntq = _quoteToKntq(quoteAsset, quoteMoveAmount);
        if (moveCostKntq < minDepthKntq) revert InsufficientPoolDepth();

        snap = PoolDepthSnapshot({
            poolId: poolId,
            isToken0: isToken0,
            creator: creator,
            startTick: startTick,
            targetTick: targetTick,
            moveCostKntq: moveCostKntq
        });
    }

    function _quoteToKntq(address quoteAsset, uint256 quoteAmount) internal view returns (uint256) {
        address kntqAddr = address(kntq);
        if (quoteAsset == kntqAddr) return quoteAmount;

        // Direct `(quoteAsset, kntq)` collar (includes native HYPE `address(0) -> KNTQ`).
        // forge-lint: disable-next-line(unused-return)
        (uint256 minDirect, uint256 maxDirect,) = assetRegistry.getCollarBounds(quoteAsset, kntqAddr);
        if (minDirect > 0 && maxDirect >= minDirect) {
            return Math.mulDiv(quoteAmount, Math.average(minDirect, maxDirect), RATE_PRECISION);
        }

        // Two-hop via native HYPE (`address(0) -> quoteAsset` and `address(0) -> KNTQ`).
        if (quoteAsset != address(0)) {
            // forge-lint: disable-next-line(unused-return)
            (uint256 minQ, uint256 maxQ,) = assetRegistry.getCollarBounds(address(0), quoteAsset);
            // forge-lint: disable-next-line(unused-return)
            (uint256 minK, uint256 maxK,) = assetRegistry.getCollarBounds(address(0), kntqAddr);
            if (minQ > 0 && maxQ >= minQ && minK > 0 && maxK >= minK) {
                return Math.mulDiv(quoteAmount, Math.average(minK, maxK), Math.average(minQ, maxQ));
            }
        }

        revert CollarNotConfigured();
    }

    function _recordDeathmatchSample(SampleBuffer storage buf, uint8 idx, PoolId poolIdA, PoolId poolIdB)
        internal
        returns (uint8 newCount, int24 tickA, int24 tickB, bool locked, int24 medA, int24 medB)
    {
        // forge-lint: disable-next-line(unused-return)
        (, tickA,,) = StateLibrary.getSlot0(poolManager, poolIdA);
        // forge-lint: disable-next-line(unused-return)
        (, tickB,,) = StateLibrary.getSlot0(poolManager, poolIdB);

        if (idx == 0) {
            buf.a0 = tickA;
            buf.b0 = tickB;
        } else if (idx == 1) {
            buf.a1 = tickA;
            buf.b1 = tickB;
        } else {
            buf.a2 = tickA;
            buf.b2 = tickB;
        }

        newCount = idx + 1;
        if (newCount == REQUIRED_SAMPLES) {
            medA = _median3(buf.a0, buf.a1, buf.a2);
            medB = _median3(buf.b0, buf.b1, buf.b2);
            locked = true;
        }
    }

    function _median3(int24 a, int24 b, int24 c) internal pure returns (int24) {
        if (a > b) (a, b) = (b, a);
        if (b > c) (b, c) = (c, b);
        if (a > b) (a, b) = (b, a);
        return b;
    }
}
