// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {
    ArenaAssetConfig,
    AssetConfig,
    IAssetRegistry,
    IDailyArena,
    IHardAssetFiller,
    ILaunchHook,
    PairRoute,
    RouteVenue
} from "./interfaces/IPourInterfaces.sol";
import {DailyArenaLib} from "./libraries/DailyArenaLib.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title DailyArena
/// @notice Daily 24-hour UTC multi-pair leaderboard with safe ERC-20-to-HYPE batch conversion and anti-wash caps.
/// @dev Strictly non-custodial: omits any administrative withdraw or sweep function over epoch pots or referrer prizes.
contract DailyArena is IDailyArena, IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Length of a single UTC arena epoch (24 hours).
    uint256 public constant EPOCH_DURATION = 1 days;

    /// @notice Trustless post-epoch challenge window for permissionless winner and referrer proposals (15 minutes).
    uint256 public constant CHALLENGE_WINDOW = 15 minutes;

    /// @notice Maximum future epoch lookahead permitted when pre-funding an arena pot (365 days).
    uint256 public constant MAX_FUND_EPOCH_LOOKAHEAD = 365;

    /// @notice Cumulative per-epoch native `HYPE` buy volume required to count a wallet as a unique buyer.
    uint256 public constant MIN_BUYER_THRESHOLD = 0.25 ether;

    /// @notice Minimum unique qualifying buyers required for a token to compete for the daily buyback prize.
    uint256 public constant MIN_UNIQUE_BUYERS_TOKEN = 15;

    /// @notice Minimum unique qualifying referred buyers required for a referrer to compete for top-5 prizes.
    uint256 public constant MIN_UNIQUE_USERS_REFERRER = 5;

    /// @notice Maximum share of the epoch pot allocated to the winning token's buyback-and-burn (70%).
    uint16 public constant WINNER_POT_BPS = 7000;

    /// @notice Maximum share of the epoch pot allocated to the top-5 referrer prize pool (30%).
    uint16 public constant REFERRER_POT_BPS = 3000;

    /// @notice Hard anti-wash-trade payout ceiling for the winning token buyback (50% of converted HYPE fees).
    uint16 public constant ANTI_WASH_CAP_BPS = 5000;

    /// @notice Hard anti-wash-trade payout ceiling for each top-5 referrer prize (20% of converted HYPE fees).
    /// @dev Ensures 25% instant referral + 50% token buyback + 20% arena referrer = 95% < 100% (-EV dual-dipping).
    uint16 public constant REF_ANTI_WASH_CAP_BPS = 2000;

    /// @notice Default minimum estimated native `HYPE` value required before converting accrued ERC-20 pot fees.
    uint128 public constant DEFAULT_ARENA_CONVERT_MIN_HYPE = 0.05 ether;

    /// @notice Hard lower bound for governance-configured `minBatchHype`.
    uint128 public constant MIN_ALLOWED_BATCH_HYPE = 0.005 ether;

    /// @notice Hard upper bound for governance-configured `minBatchHype`.
    uint128 public constant MAX_ALLOWED_BATCH_HYPE = 10 ether;

    /// @notice Default maximum gas cost share of converted `HYPE` value (`5%`).
    uint16 public constant DEFAULT_MAX_GAS_SHARE_BPS = 500;

    /// @notice Hard lower bound for governance-configured `maxGasShareBps` (`0.5%`).
    uint16 public constant MIN_ALLOWED_GAS_SHARE_BPS = 50;

    /// @notice Hard upper bound for governance-configured `maxGasShareBps` (`10%`).
    uint16 public constant MAX_ALLOWED_GAS_SHARE_BPS = 1000;

    /// @notice Default maximum allowed price impact for liquid asset-to-HYPE conversions (`1%`).
    uint16 public constant DEFAULT_MAX_IMPACT_BPS = 100;

    /// @notice Hard lower bound for governance-configured `maxImpactBps` (`0.1%`).
    uint16 public constant MIN_ALLOWED_IMPACT_BPS = 10;

    /// @notice Hard protocol ceiling for governance-configured `maxImpactBps` (`3%`).
    uint16 public constant HARD_MAX_IMPACT_BPS = 300;

    /// @notice Delay above `minBatchHype` after which any caller may trigger permissionless asset conversion (24h).
    uint256 public constant EMERGENCY_CONVERT_DELAY = 24 hours;

    /// @notice Conservative fixed gas estimate used to enforce the gas-share cap on asset-to-HYPE conversions.
    uint256 public constant ESTIMATED_CONVERT_GAS = 250_000;

    /// @notice Lookback window in seconds queried on optional Uniswap V3 pools for TWAP price floors (30 minutes).
    uint32 public constant TWAP_WINDOW = DailyArenaLib.TWAP_WINDOW;

    /// @dev Basis points denominator (100%).
    uint256 private constant BPS_DENOMINATOR = 10_000;

    /// @dev Fixed number of top referrer leaderboard slots.
    uint256 private constant TOP_REFERRER_SLOTS = 5;

    /// @notice Immutable deployer authorized to bind `launchHook` exactly once.
    address public immutable deployer;

    /// @notice Canonical asset registry supplying direct quote configs and V4 swap routes.
    IAssetRegistry public immutable assetRegistry;

    /// @notice Canonical Uniswap V4 `PoolManager` used for asset-to-HYPE conversions and winner buyback swaps.
    IPoolManager public immutable poolManager;

    /// @notice Canonical `HardAssetFiller` supplying governance rate collars for flash-loan-resistant price floors.
    IHardAssetFiller public immutable filler;

    /// @dev Transient guard authenticating `unlockCallback` strictly during an in-flight `poolManager.unlock`.
    bool private transient _unlockInFlight;

    /// @notice Active governance address authorized to tune per-asset arena configs and rotate keeper.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Authorized keeper executing batched asset-to-HYPE conversions and non-HYPE winner buyback dispatches.
    address public keeper;

    /// @notice Canonical `LaunchHook` authorized to record swaps and receive winning buybacks.
    address public launchHook;

    /// @notice Accumulated native `HYPE` prize pot per UTC epoch.
    mapping(uint256 epoch => uint256) public epochPot;

    /// @notice Whether `epoch` has already been finalized and settled.
    mapping(uint256 epoch => bool) public epochFinalized;

    /// @notice Currently leading token candidate for `epoch` during or after the challenge window.
    mapping(uint256 epoch => address) public leadingToken;

    /// @notice Cached score of `leadingToken[epoch]`.
    mapping(uint256 epoch => uint256) public leadingTokenScore;

    /// @notice Top-5 referrer leaderboard for `epoch`, sorted descending by `referrerScore`.
    mapping(uint256 epoch => address[5]) public topReferrers;

    /// @notice Cumulative native `HYPE` protocol fees generated by `token` during `epoch`.
    mapping(uint256 epoch => mapping(address token => uint256)) public epochTokenFees;

    /// @notice Number of unique wallets that bought at least `MIN_BUYER_THRESHOLD` of `token` during `epoch`.
    mapping(uint256 epoch => mapping(address token => uint256)) public epochTokenUniqueBuyers;

    /// @notice Whether `token` qualifies for the 1.2x day-one CTO ranking boost during `epoch` (ranking only).
    mapping(uint256 epoch => mapping(address token => bool)) public epochTokenCtoBoost;

    /// @notice Cumulative buy volume per `(epoch, token, buyer)` tracked until reaching `MIN_BUYER_THRESHOLD`.
    mapping(uint256 epoch => mapping(address token => mapping(address buyer => uint256))) public epochBuyerVolume;

    /// @notice Whether `buyer` has already been counted toward `epochTokenUniqueBuyers[epoch][token]`.
    mapping(uint256 epoch => mapping(address token => mapping(address buyer => bool))) public epochBuyerCounted;

    /// @notice Cumulative native `HYPE` protocol fees attributed to `ref` during `epoch`.
    mapping(uint256 epoch => mapping(address ref => uint256)) public epochRefFees;

    /// @notice Number of unique referred buyers that reached `MIN_BUYER_THRESHOLD` under `ref` during `epoch`.
    mapping(uint256 epoch => mapping(address ref => uint256)) public epochRefUniqueUsers;

    /// @notice Cumulative referred buy volume per `(epoch, ref, buyer)` tracked until reaching `MIN_BUYER_THRESHOLD`.
    mapping(uint256 epoch => mapping(address ref => mapping(address buyer => uint256))) public epochRefBuyerVolume;

    /// @notice Whether `buyer` has already been counted toward `epochRefUniqueUsers[epoch][ref]`.
    mapping(uint256 epoch => mapping(address ref => mapping(address buyer => bool))) public epochRefBuyerCounted;

    /// @notice Pull-claimable native `HYPE` referrer prize balance per address.
    mapping(address referrer => uint256) public claimablePrizes;

    /// @notice Aggregate unclaimed referrer prize liability held by this contract.
    uint256 public totalClaimablePrizes;

    /// @dev Per-asset conversion batching and slippage configuration (`minBatchHype == 0` uses protocol defaults).
    mapping(address asset => ArenaAssetConfig) internal _arenaAssetConfigs;

    /// @notice Accrued non-HYPE ERC-20 arena pot fees awaiting batched conversion into native `HYPE`.
    mapping(address asset => uint256) public pendingAssetPot;

    /// @notice Timestamp when `pendingAssetPot[asset]` first reached `minBatchHype` since the last conversion.
    mapping(address asset => uint40) public assetAboveMinSince;

    /// @notice Total raw `asset` converted into native `HYPE` during `epoch`.
    mapping(uint256 epoch => mapping(address asset => uint256)) public epochAssetConvertedIn;

    /// @notice Total native `HYPE` realized from converting `asset` during `epoch`.
    mapping(uint256 epoch => mapping(address asset => uint256)) public epochAssetConvertedHype;

    /// @notice Non-zero quote asset recorded for non-HYPE tokens (`address(0)` denotes native `HYPE` pairs).
    mapping(address token => address) public tokenQuoteAsset;

    /// @notice Cumulative raw non-HYPE protocol fees generated by `token` in `tokenQuoteAsset[token]` during `epoch`.
    mapping(uint256 epoch => mapping(address token => uint256)) public epochTokenAssetFees;

    /// @notice Cumulative raw non-HYPE protocol fees attributed to `ref` per `(epoch, ref, asset)`.
    mapping(uint256 epoch => mapping(address ref => mapping(address asset => uint256))) public epochRefAssetFees;

    /// @dev Deduplicated list of non-HYPE assets in which `ref` accrued fees during `epoch`.
    mapping(uint256 epoch => mapping(address ref => address[])) internal _epochRefAssets;

    /// @notice Native `HYPE` buyback prize queued for non-HYPE winning `token` pending quote conversion dispatch.
    mapping(address token => uint256) public pendingWinnerBuybackHype;

    /// @notice Timestamp when `pendingWinnerBuybackHype[token]` first became non-zero.
    mapping(address token => uint40) public winnerBuybackPendingSince;

    /// @notice Aggregate native `HYPE` reserved for queued non-HYPE winner buyback dispatches.
    uint256 public totalPendingWinnerBuybacks;

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted when governance rotates the authorized conversion keeper.
    event KeeperUpdated(address indexed previousKeeper, address indexed newKeeper);

    /// @notice Emitted once when the canonical `LaunchHook` is permanently bound.
    event HookSet(address indexed hook);

    /// @notice Emitted when governance configures per-asset batch conversion thresholds and impact caps.
    event ArenaAssetConfigUpdated(
        address indexed asset, uint128 minBatchHype, uint16 maxGasShareBps, uint16 maxImpactBps
    );

    /// @notice Emitted when an epoch pot receives a permissionless native `HYPE` top-up.
    event PotFunded(uint256 indexed epoch, address indexed funder, uint256 amount);

    /// @notice Emitted when `launchHook` credits deferred native `HYPE` pot funds for a specific epoch.
    event EpochPotCredited(uint256 indexed targetEpoch, uint256 indexed requestedEpoch, uint256 amount);

    /// @notice Emitted when `launchHook` credits deferred ERC-20 pot funds for `asset`.
    event AssetPotCredited(address indexed asset, uint256 amount);

    /// @notice Emitted whenever `launchHook` records a qualifying native `HYPE` swap.
    event HypeSwapRecorded(
        uint256 indexed epoch,
        address indexed token,
        address indexed buyer,
        address referrer,
        uint256 buyHypeVolume,
        uint256 protocolFeeHype,
        uint256 potContributionHype,
        bool isCtoDayOne
    );

    /// @notice Emitted whenever `launchHook` records a non-HYPE ERC-20 pool swap.
    event AssetSwapRecorded(
        uint256 indexed epoch,
        address indexed asset,
        address indexed token,
        address buyer,
        address referrer,
        uint256 buyQuoteVolume,
        uint256 buyHypeVolume,
        uint256 protocolFeeAsset,
        uint256 potContributionAsset,
        bool isCtoDayOne
    );

    /// @notice Emitted whenever accrued ERC-20 arena pot fees are converted into native `HYPE`.
    event ArenaAssetConverted(
        uint256 indexed epoch,
        address indexed asset,
        uint256 assetIn,
        uint256 hypeOut,
        uint256 minHypeOut,
        bool isEmergency
    );

    /// @notice Emitted when a higher-scoring token takes the lead during an epoch's challenge window.
    event TokenWinnerProposed(uint256 indexed epoch, address indexed token, uint256 score, address indexed proposer);

    /// @notice Emitted when a referrer enters the top-5 leaderboard during an epoch's challenge window.
    event TopReferrerProposed(
        uint256 indexed epoch, address indexed referrer, uint256 score, uint256 rank, address indexed proposer
    );

    /// @notice Emitted once when an epoch is finalized after its challenge window closes.
    event EpochFinalized(
        uint256 indexed epoch,
        address indexed winningToken,
        uint256 buybackAmount,
        uint256 referrerTotalAwarded,
        uint256 surplusRolledOver
    );

    /// @notice Emitted when a non-HYPE winning token's HYPE buyback prize is queued for safe quote conversion.
    event WinnerBuybackQueued(
        uint256 indexed epoch, address indexed winner, address indexed quoteAsset, uint256 hypeAmount
    );

    /// @notice Emitted when the keeper converts queued winner HYPE into `quoteAsset` and credits `LaunchHook`.
    event WinnerBuybackDispatched(
        address indexed winner, address indexed quoteAsset, uint256 hypeSpent, uint256 quoteReceived
    );

    /// @notice Emitted whenever a referrer pull-claims accrued native `HYPE` arena prizes.
    event PrizeClaimed(address indexed referrer, uint256 amount);

    modifier onlyGovernance() {
        _checkGovernance();
        _;
    }

    modifier onlyKeeper() {
        _checkKeeper();
        _;
    }

    /// @notice Deploys `DailyArena` with immutable protocol dependencies and initial governance/keeper roles.
    /// @param governance_ Non-zero address granted governance authority over per-asset config and keeper rotation.
    /// @param keeper_ Non-zero keeper address executing batched conversions and non-HYPE winner dispatches.
    /// @param assetRegistry_ Non-zero `AssetRegistry` contract address.
    /// @param poolManager_ Non-zero Uniswap V4 `PoolManager` contract address.
    /// @param filler_ Non-zero `HardAssetFiller` contract address supplying governance rate collars.
    constructor(address governance_, address keeper_, address assetRegistry_, address poolManager_, address filler_) {
        if (
            governance_ == address(0) || keeper_ == address(0) || assetRegistry_ == address(0)
                || poolManager_ == address(0) || filler_ == address(0)
        ) {
            revert PourErrors.ZeroAddress();
        }

        deployer = msg.sender;
        governance = governance_;
        keeper = keeper_;
        assetRegistry = IAssetRegistry(assetRegistry_);
        poolManager = IPoolManager(poolManager_);
        filler = IHardAssetFiller(filler_);

        emit GovernanceTransferred(address(0), governance_);
        emit KeeperUpdated(address(0), keeper_);
    }

    /// @notice Accepts native `HYPE` transfers strictly from `poolManager` during V4 swap settlement.
    receive() external payable {
        if (msg.sender != address(poolManager)) revert PourErrors.Unauthorized();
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

    /// @notice Rotates the authorized conversion and winner-dispatch keeper.
    /// @param newKeeper Non-zero replacement keeper address.
    function setKeeper(address newKeeper) external onlyGovernance {
        if (newKeeper == address(0)) revert PourErrors.ZeroAddress();
        address previousKeeper = keeper;
        keeper = newKeeper;
        emit KeeperUpdated(previousKeeper, newKeeper);
    }

    /// @inheritdoc IDailyArena
    function setHookOnce(address hook) external override {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (launchHook != address(0)) revert PourErrors.ConfigLocked();
        if (hook == address(0)) revert PourErrors.ZeroAddress();

        launchHook = hook;
        emit HookSet(hook);
    }

    /// @notice Returns the effective batch conversion configuration for `asset`, falling back to protocol defaults.
    /// @param asset Non-zero ERC-20 quote asset address.
    function getArenaAssetConfig(address asset) public view returns (ArenaAssetConfig memory cfg) {
        cfg = _arenaAssetConfigs[asset];
        if (cfg.minBatchHype == 0) {
            cfg = ArenaAssetConfig({
                minBatchHype: DEFAULT_ARENA_CONVERT_MIN_HYPE,
                maxGasShareBps: DEFAULT_MAX_GAS_SHARE_BPS,
                maxImpactBps: DEFAULT_MAX_IMPACT_BPS
            });
        }
    }

    /// @notice Updates per-asset conversion batching thresholds and impact cap within hard protocol bounds.
    /// @param asset Non-zero ERC-20 quote asset address.
    /// @param minBatchHype Minimum estimated `HYPE` batch value (`MIN_ALLOWED_BATCH_HYPE..MAX_ALLOWED_BATCH_HYPE`).
    /// @param maxGasShareBps Maximum estimated gas cost share in bps (`MIN_ALLOWED_GAS_SHARE_BPS..MAX_ALLOWED_GAS_SHARE_BPS`).
    /// @param maxImpactBps Maximum allowed price impact in bps (`MIN_ALLOWED_IMPACT_BPS..HARD_MAX_IMPACT_BPS`).
    function setArenaAssetConfig(address asset, uint128 minBatchHype, uint16 maxGasShareBps, uint16 maxImpactBps)
        external
        onlyGovernance
    {
        if (asset == address(0)) revert PourErrors.ZeroAddress();
        if (minBatchHype < MIN_ALLOWED_BATCH_HYPE || minBatchHype > MAX_ALLOWED_BATCH_HYPE) {
            revert PourErrors.InvalidClipConfig();
        }
        if (maxGasShareBps < MIN_ALLOWED_GAS_SHARE_BPS || maxGasShareBps > MAX_ALLOWED_GAS_SHARE_BPS) {
            revert PourErrors.InvalidClipConfig();
        }
        if (maxImpactBps < MIN_ALLOWED_IMPACT_BPS || maxImpactBps > HARD_MAX_IMPACT_BPS) {
            revert PourErrors.InvalidImpactCap();
        }

        _arenaAssetConfigs[asset] =
            ArenaAssetConfig({minBatchHype: minBatchHype, maxGasShareBps: maxGasShareBps, maxImpactBps: maxImpactBps});
        _startAboveMinClockIfEligible(asset);

        emit ArenaAssetConfigUpdated(asset, minBatchHype, maxGasShareBps, maxImpactBps);
    }

    /// @notice Returns the active UTC epoch identifier (`block.timestamp / 1 days`).
    function currentEpoch() public view returns (uint256) {
        return block.timestamp / EPOCH_DURATION;
    }

    /// @notice Returns the basis-points share of the referrer pool awarded to `rank` (`0..4`).
    /// @param rank Zero-indexed leaderboard slot (`0` = 40%, `1` = 25%, `2` = 15%, `3` = 10%, `4` = 10%).
    function referrerWeightBps(uint256 rank) public pure returns (uint16) {
        if (rank == 0) return 4000;
        if (rank == 1) return 2500;
        if (rank == 2) return 1500;
        if (rank == 3 || rank == 4) return 1000;
        return 0;
    }

    /// @notice Returns the full 5-slot top referrer leaderboard for `epoch`.
    /// @param epoch Target UTC epoch identifier.
    function getTopReferrers(uint256 epoch) external view returns (address[5] memory) {
        return topReferrers[epoch];
    }

    /// @notice Permissionlessly tops up `epoch`'s native `HYPE` pot for bonus seeding or sequencer rebates.
    /// @param epoch Current or bounded future unfinalized UTC epoch identifier (`<= currentEpoch() + 365`).
    function fundPot(uint256 epoch) external payable {
        if (msg.value == 0) revert PourErrors.ZeroAmount();
        if (epochFinalized[epoch]) revert PourErrors.EpochAlreadyFinalized();
        uint256 current = currentEpoch();
        if (epoch < current || epoch > current + MAX_FUND_EPOCH_LOOKAHEAD) revert PourErrors.ChallengeWindowClosed();

        epochPot[epoch] += msg.value;
        emit PotFunded(epoch, msg.sender, msg.value);
    }

    /// @inheritdoc IDailyArena
    function recordHypeSwap(
        address token,
        address buyer,
        address referrer,
        uint256 buyHypeVolume,
        uint256 protocolFeeHype,
        uint256 potContributionHype,
        bool isCtoDayOne
    ) external payable override nonReentrant {
        address hook = launchHook;
        if (hook == address(0) || msg.sender != hook) revert PourErrors.Unauthorized();
        if (token == address(0)) revert PourErrors.ZeroAddress();
        if (msg.value != potContributionHype) revert PourErrors.ValueMismatch();

        uint256 epoch = block.timestamp / EPOCH_DURATION;

        if (potContributionHype > 0) {
            epochPot[epoch] += potContributionHype;
        }
        if (protocolFeeHype > 0) {
            epochTokenFees[epoch][token] += protocolFeeHype;
        }
        if (isCtoDayOne) {
            epochTokenCtoBoost[epoch][token] = true;
        }

        _recordBuyerVolume(epoch, token, buyer, referrer, buyHypeVolume);

        if (referrer != address(0) && referrer != buyer && protocolFeeHype > 0) {
            epochRefFees[epoch][referrer] += protocolFeeHype;
        }

        emit HypeSwapRecorded(
            epoch, token, buyer, referrer, buyHypeVolume, protocolFeeHype, potContributionHype, isCtoDayOne
        );
    }

    /// @inheritdoc IDailyArena
    function recordAssetSwap(
        address asset,
        address token,
        address buyer,
        address referrer,
        uint256 buyQuoteVolume,
        uint256 protocolFeeAsset,
        uint256 potContributionAsset,
        bool isCtoDayOne
    ) external override nonReentrant {
        address hook = launchHook;
        if (hook == address(0) || msg.sender != hook) revert PourErrors.Unauthorized();
        if (asset == address(0) || token == address(0)) revert PourErrors.ZeroAddress();

        uint256 epoch = block.timestamp / EPOCH_DURATION;
        uint256 credited = 0;
        if (potContributionAsset > 0) {
            uint256 balBefore = IERC20(asset).balanceOf(address(this));
            IERC20(asset).safeTransferFrom(msg.sender, address(this), potContributionAsset);
            credited = IERC20(asset).balanceOf(address(this)) - balBefore;
            if (credited == 0) revert PourErrors.ZeroAmount();
            pendingAssetPot[asset] += credited;
            _startAboveMinClockIfEligible(asset);
        }

        if (tokenQuoteAsset[token] == address(0)) {
            tokenQuoteAsset[token] = asset;
        }
        if (protocolFeeAsset > 0) {
            epochTokenAssetFees[epoch][token] += protocolFeeAsset;
        }
        if (isCtoDayOne) {
            epochTokenCtoBoost[epoch][token] = true;
        }

        uint256 buyHypeVolume = buyQuoteVolume > 0
            ? DailyArenaLib.estimateHypeValue(assetRegistry, poolManager, filler, asset, buyQuoteVolume)
            : 0;
        _recordBuyerVolume(epoch, token, buyer, referrer, buyHypeVolume);

        if (referrer != address(0) && referrer != buyer && protocolFeeAsset > 0) {
            // 24-hour UTC epoch key lookup is unaffected by minor block timestamp drift.
            // forge-lint: disable-next-line(block-timestamp)
            if (epochRefAssetFees[epoch][referrer][asset] == 0) {
                _epochRefAssets[epoch][referrer].push(asset);
            }
            epochRefAssetFees[epoch][referrer][asset] += protocolFeeAsset;
        }

        // Emitted under `nonReentrant` after verified ERC-20 transfer delta and state updates.
        // forge-lint: disable-next-line(reentrancy-events)
        emit AssetSwapRecorded(
            epoch, asset, token, buyer, referrer, buyQuoteVolume, buyHypeVolume, protocolFeeAsset, credited, isCtoDayOne
        );
    }

    /// @inheritdoc IDailyArena
    function creditEpochPot(uint256 epoch) external payable override nonReentrant {
        address hook = launchHook;
        if (hook == address(0) || msg.sender != hook) revert PourErrors.Unauthorized();
        if (msg.value == 0) revert PourErrors.ZeroAmount();

        uint256 targetEpoch = epochFinalized[epoch] ? currentEpoch() : epoch;
        epochPot[targetEpoch] += msg.value;

        emit EpochPotCredited(targetEpoch, epoch, msg.value);
    }

    /// @inheritdoc IDailyArena
    function creditAssetPot(address asset, uint256 amount) external override nonReentrant {
        address hook = launchHook;
        if (hook == address(0) || msg.sender != hook) revert PourErrors.Unauthorized();
        if (asset == address(0)) revert PourErrors.ZeroAddress();
        if (amount == 0) revert PourErrors.ZeroAmount();

        uint256 balBefore = IERC20(asset).balanceOf(address(this));
        IERC20(asset).safeTransferFrom(msg.sender, address(this), amount);
        uint256 credited = IERC20(asset).balanceOf(address(this)) - balBefore;
        if (credited == 0) revert PourErrors.ZeroAmount();

        pendingAssetPot[asset] += credited;
        _startAboveMinClockIfEligible(asset);

        // Emitted under `nonReentrant` after verified ERC-20 transfer delta is credited.
        // forge-lint: disable-next-line(reentrancy-events)
        emit AssetPotCredited(asset, credited);
    }

    /// @notice Returns the total native `HYPE`-denominated protocol fees earned by `token` in `epoch`.
    /// @dev Non-HYPE fees strictly count pro-rata realized `HYPE` converted during `epoch` (0 if unconverted).
    function effectiveTokenFeesHype(uint256 epoch, address token) public view returns (uint256 totalHype) {
        totalHype = epochTokenFees[epoch][token];
        address q = tokenQuoteAsset[token];
        if (q != address(0)) {
            uint256 assetFees = epochTokenAssetFees[epoch][token];
            uint256 cIn = epochAssetConvertedIn[epoch][q];
            if (assetFees > 0 && cIn > 0) {
                totalHype += FullMath.mulDiv(assetFees, epochAssetConvertedHype[epoch][q], cIn);
            }
        }
    }

    /// @notice Returns the total native `HYPE`-denominated protocol fees attributed to `referrer` in `epoch`.
    /// @dev Non-HYPE fees strictly count pro-rata realized `HYPE` converted during `epoch` (0 if unconverted).
    function effectiveRefFeesHype(uint256 epoch, address referrer) public view returns (uint256 totalHype) {
        totalHype = epochRefFees[epoch][referrer];
        address[] storage assets = _epochRefAssets[epoch][referrer];
        uint256 len = assets.length;
        for (uint256 i; i < len; ++i) {
            address a = assets[i];
            uint256 cIn = epochAssetConvertedIn[epoch][a];
            if (cIn > 0) {
                totalHype += FullMath.mulDiv(
                    epochRefAssetFees[epoch][referrer][a], epochAssetConvertedHype[epoch][a], cIn
                );
            }
        }
    }

    /// @notice Computes the flash-loan-resistant minimum `HYPE` output and live V4 spot output for an ERC-20 clip.
    /// @dev Fails closed (`EmergencyFallbackUnavailable`) if neither governance collar nor V3 TWAP floor exists.
    /// @param asset Non-zero ERC-20 quote asset address.
    /// @param clipAmount Raw ERC-20 amount to convert into native `HYPE`.
    /// @return safeMinHypeOut Impact-bounded safe minimum `HYPE` output enforced on-chain.
    /// @return spotHypeOut Unimpacted theoretical V4 spot `HYPE` output.
    function quoteSafeAssetToHypeMinOut(address asset, uint256 clipAmount)
        public
        view
        returns (uint256 safeMinHypeOut, uint256 spotHypeOut)
    {
        return DailyArenaLib.quoteSafeAssetToHypeMinOut(
            assetRegistry, poolManager, filler, asset, clipAmount, getArenaAssetConfig(asset)
        );
    }

    /// @notice Computes the flash-loan-resistant minimum `asset` output and live V4 spot output for a `HYPE -> asset` clip.
    /// @dev Fails closed (`EmergencyFallbackUnavailable`) if neither governance collar nor V3 TWAP floor exists.
    /// @param asset Non-zero ERC-20 quote asset address.
    /// @param clipAmount Native `HYPE` amount to convert into `asset`.
    /// @return safeMinAssetOut Impact-bounded safe minimum `asset` output enforced on-chain.
    /// @return spotAssetOut Unimpacted theoretical V4 spot `asset` output.
    function quoteSafeHypeToAssetMinOut(address asset, uint256 clipAmount)
        public
        view
        returns (uint256 safeMinAssetOut, uint256 spotAssetOut)
    {
        return DailyArenaLib.quoteSafeHypeToAssetMinOut(
            assetRegistry, poolManager, filler, asset, clipAmount, getArenaAssetConfig(asset).maxImpactBps
        );
    }

    /// @notice Converts a bounded keeper clip of accrued ERC-20 pot fees into native `HYPE` for the current epoch.
    /// @param asset Non-zero ERC-20 quote asset address.
    /// @param clipAmount Raw ERC-20 amount to convert (`0 < clipAmount <= min(pendingAssetPot, effectiveMaxClip)`).
    /// @param minHypeOut Caller slippage floor (enforced via `max(safeMinHypeOut, minHypeOut)`).
    /// @param deadline Unix timestamp after which conversion reverts.
    function convertAssetToHype(address asset, uint256 clipAmount, uint256 minHypeOut, uint256 deadline)
        external
        nonReentrant
        onlyKeeper
    {
        // Keeper deadline check tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (asset == address(0)) revert PourErrors.ZeroAddress();
        if (minHypeOut == 0) revert PourErrors.SlippageExceeded();

        _convertAssetToHype(asset, clipAmount, minHypeOut, false);
    }

    /// @notice Permissionlessly converts stalled ERC-20 pot fees after 24h above `minBatchHype` using safe price floors.
    /// @param asset Non-zero ERC-20 quote asset address.
    function emergencyConvertAssetToHype(address asset) external nonReentrant {
        if (asset == address(0)) revert PourErrors.ZeroAddress();
        uint40 since = assetAboveMinSince[asset];
        // 24-hour emergency liveness delay is unaffected by minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (since == 0 || block.timestamp < uint256(since) + EMERGENCY_CONVERT_DELAY) {
            revert PourErrors.EmergencyNotReady();
        }

        _convertAssetToHype(asset, 0, 0, true);
    }

    /// @notice Computes the leaderboard ranking score for `token` in `epoch`.
    /// @dev Day-one CTO launches receive a 1.2x ranking multiplier that never increases the 50% fee payout cap.
    /// @param epoch Target UTC epoch identifier.
    /// @param token Launched token address.
    /// @return Ranking score, or `0` if `token` has fewer than `MIN_UNIQUE_BUYERS_TOKEN` qualifying buyers.
    function tokenScore(uint256 epoch, address token) public view returns (uint256) {
        uint256 buyers = epochTokenUniqueBuyers[epoch][token];
        if (buyers < MIN_UNIQUE_BUYERS_TOKEN) return 0;

        uint256 base = effectiveTokenFeesHype(epoch, token) * Math.sqrt(buyers);
        if (epochTokenCtoBoost[epoch][token]) {
            return (base * 12) / 10;
        }
        return base;
    }

    /// @notice Computes the leaderboard ranking score for `referrer` in `epoch`.
    /// @param epoch Target UTC epoch identifier.
    /// @param referrer Referrer wallet address.
    /// @return Ranking score, or `0` if `referrer` has fewer than `MIN_UNIQUE_USERS_REFERRER` qualifying buyers.
    function referrerScore(uint256 epoch, address referrer) public view returns (uint256) {
        uint256 users = epochRefUniqueUsers[epoch][referrer];
        if (users < MIN_UNIQUE_USERS_REFERRER) return 0;

        return effectiveRefFeesHype(epoch, referrer) * Math.sqrt(users);
    }

    /// @notice Proposes `token` as the winning token for `epoch` during its 15-minute challenge window.
    /// @param epoch Ended UTC epoch whose challenge window is currently active.
    /// @param token Candidate token address whose score strictly beats `leadingTokenScore[epoch]`.
    function proposeTokenWinner(uint256 epoch, address token) external {
        _requireChallengeWindowOpen(epoch);
        if (token == address(0)) revert PourErrors.ZeroAddress();

        uint256 score = tokenScore(epoch, token);
        if (score == 0) revert PourErrors.IneligibleCandidate();
        if (score <= leadingTokenScore[epoch]) revert PourErrors.ScoreNotHigher();

        leadingToken[epoch] = token;
        leadingTokenScore[epoch] = score;

        emit TokenWinnerProposed(epoch, token, score, msg.sender);
    }

    /// @notice Proposes `referrer` for inclusion in `epoch`'s sorted top-5 referrer leaderboard.
    /// @param epoch Ended UTC epoch whose challenge window is currently active.
    /// @param referrer Eligible referrer address not yet listed whose score beats an available or lower slot.
    function proposeTopReferrer(uint256 epoch, address referrer) external {
        _requireChallengeWindowOpen(epoch);
        if (referrer == address(0)) revert PourErrors.ZeroAddress();

        uint256 score = referrerScore(epoch, referrer);
        if (score == 0) revert PourErrors.IneligibleCandidate();

        address[5] storage board = topReferrers[epoch];
        for (uint256 i; i < TOP_REFERRER_SLOTS; ++i) {
            // Duplicate candidate rejection is bounded to 5 fixed leaderboard slots.
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (board[i] == referrer) revert PourErrors.ScoreNotHigher();
        }

        uint256 insertIdx = TOP_REFERRER_SLOTS;
        for (uint256 i; i < TOP_REFERRER_SLOTS; ++i) {
            address existing = board[i];
            if (existing == address(0) || score > referrerScore(epoch, existing)) {
                insertIdx = i;
                break;
            }
        }

        if (insertIdx == TOP_REFERRER_SLOTS) revert PourErrors.ScoreNotHigher();

        for (uint256 j = TOP_REFERRER_SLOTS - 1; j > insertIdx; --j) {
            board[j] = board[j - 1];
        }
        board[insertIdx] = referrer;

        emit TopReferrerProposed(epoch, referrer, score, insertIdx, msg.sender);
    }

    /// @notice Finalizes `epoch` once its challenge window closes, routing capped buybacks, prizes, and rollover.
    /// @param epoch UTC epoch identifier past `(epoch + 1) * EPOCH_DURATION + CHALLENGE_WINDOW`.
    function finalizeEpoch(uint256 epoch) external nonReentrant {
        uint256 epochEnd = (epoch + 1) * EPOCH_DURATION;
        // 24h epoch and 15m challenge window are coarse enough that block timestamp jitter is negligible.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < epochEnd) revert PourErrors.EpochNotEnded();
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < epochEnd + CHALLENGE_WINDOW) revert PourErrors.ChallengeWindowActive();
        if (epochFinalized[epoch]) revert PourErrors.EpochAlreadyFinalized();

        epochFinalized[epoch] = true;

        uint256 pot = epochPot[epoch];
        address winner = leadingToken[epoch];
        uint256 buybackAmount = 0;

        if (winner != address(0) && pot > 0) {
            uint256 maxBuyback = (pot * WINNER_POT_BPS) / BPS_DENOMINATOR;
            // Anti-wash cap strictly uses realized HYPE fees converted in `epoch`, never the CTO ranking multiplier.
            uint256 washCap = (effectiveTokenFeesHype(epoch, winner) * ANTI_WASH_CAP_BPS) / BPS_DENOMINATOR;
            buybackAmount = Math.min(maxBuyback, washCap);
        }

        uint256 refTotalAwarded = 0;
        if (pot > 0) {
            address[5] storage board = topReferrers[epoch];

            for (uint256 i; i < TOP_REFERRER_SLOTS; ++i) {
                address ref = board[i];
                if (ref == address(0)) break;

                uint256 slotShare =
                    (pot * REFERRER_POT_BPS * referrerWeightBps(i)) / (BPS_DENOMINATOR * BPS_DENOMINATOR);
                uint256 refCap = (effectiveRefFeesHype(epoch, ref) * REF_ANTI_WASH_CAP_BPS) / BPS_DENOMINATOR;
                uint256 award = Math.min(slotShare, refCap);
                if (award > 0) {
                    claimablePrizes[ref] += award;
                    totalClaimablePrizes += award;
                    refTotalAwarded += award;
                }
            }
        }

        uint256 spent = buybackAmount + refTotalAwarded;
        uint256 surplus = pot - spent;
        if (address(this).balance < totalClaimablePrizes + totalPendingWinnerBuybacks + buybackAmount) {
            revert PourErrors.InsufficientLiquidity();
        }
        if (surplus > 0) {
            // Always roll into the live unfinalized epoch (`>= epoch + 1`) to block post-window pot stuffing.
            uint256 rolloverEpoch = currentEpoch();
            epochPot[rolloverEpoch] += surplus;
        }

        emit EpochFinalized(epoch, winner, buybackAmount, refTotalAwarded, surplus);

        if (buybackAmount > 0) {
            address winnerQuote = tokenQuoteAsset[winner];
            if (winnerQuote == address(0)) {
                address hook = launchHook;
                if (hook == address(0)) revert PourErrors.ZeroAddress();
                // Sends buyback HYPE strictly to the governance-bound LaunchHook contract.
                // forge-lint: disable-next-line(arbitrary-send-eth)
                ILaunchHook(hook).accrueTokenBuyback{value: buybackAmount}(winner, address(0), buybackAmount);
            } else {
                pendingWinnerBuybackHype[winner] += buybackAmount;
                totalPendingWinnerBuybacks += buybackAmount;
                if (winnerBuybackPendingSince[winner] == 0) {
                    // uint40 unix timestamp will not overflow for >34,000 years.
                    // forge-lint: disable-next-line(unsafe-typecast)
                    winnerBuybackPendingSince[winner] = uint40(block.timestamp);
                }
                emit WinnerBuybackQueued(epoch, winner, winnerQuote, buybackAmount);
            }
        }
    }

    /// @notice Converts a keeper-bounded clip of queued winner `HYPE` into the winner's quote asset and credits `LaunchHook`.
    /// @dev Enforces `max(safeMinQuoteOut, minQuoteOut)` on-chain from governance collar / validated V3 TWAP and V4 spot.
    /// @param winner Non-HYPE winning token address with pending buyback `HYPE`.
    /// @param clipAmount Exact native `HYPE` amount to convert and dispatch.
    /// @param minQuoteOut Caller slippage floor (strictly non-zero; enforced via `max(safeMinQuoteOut, minQuoteOut)`).
    /// @param deadline Unix timestamp after which execution reverts.
    function dispatchWinnerBuyback(address winner, uint256 clipAmount, uint256 minQuoteOut, uint256 deadline)
        external
        nonReentrant
        onlyKeeper
    {
        // Keeper deadline check tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (winner == address(0)) revert PourErrors.ZeroAddress();
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (minQuoteOut == 0) revert PourErrors.SlippageExceeded();

        _dispatchWinnerBuyback(winner, clipAmount, minQuoteOut, false);
    }

    /// @notice Permissionlessly dispatches a stalled non-HYPE winner buyback after 24 hours pending using safe price floors.
    /// @param winner Non-HYPE winning token address whose buyback has been queued for at least `EMERGENCY_CONVERT_DELAY`.
    function emergencyDispatchWinnerBuyback(address winner) external nonReentrant {
        if (winner == address(0)) revert PourErrors.ZeroAddress();
        uint40 since = winnerBuybackPendingSince[winner];
        // 24-hour emergency liveness delay is unaffected by minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (since == 0 || block.timestamp < uint256(since) + EMERGENCY_CONVERT_DELAY) {
            revert PourErrors.EmergencyNotReady();
        }

        _dispatchWinnerBuyback(winner, 0, 0, true);
    }

    /// @dev Shared winner buyback conversion enforcing clip bounds and flash-loan-resistant HYPE -> quote price floor.
    function _dispatchWinnerBuyback(address winner, uint256 requestedClip, uint256 callerMinQuoteOut, bool isEmergency)
        internal
    {
        address winnerQuote = tokenQuoteAsset[winner];
        if (winnerQuote == address(0)) revert PourErrors.PoolNotAuthorized();

        uint256 pending = pendingWinnerBuybackHype[winner];
        if (pending == 0) revert PourErrors.ZeroAmount();

        PairRoute memory route = assetRegistry.getPairRoute(address(0), winnerQuote);
        if (route.venue != RouteVenue.V4) revert PourErrors.InvalidRoute();

        AssetConfig memory hypeCfg = assetRegistry.getAssetConfig(address(0));
        uint256 effectiveMaxClip = hypeCfg.maxClipQuote;
        if (route.maxClipQuote != 0 && (effectiveMaxClip == 0 || route.maxClipQuote < effectiveMaxClip)) {
            effectiveMaxClip = route.maxClipQuote;
        }
        if (effectiveMaxClip == 0) revert PourErrors.InvalidClipConfig();

        uint256 clipAmount = isEmergency ? Math.min(pending, effectiveMaxClip) : requestedClip;
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (clipAmount > pending) revert PourErrors.ExceedsPending();
        if (clipAmount > effectiveMaxClip) revert PourErrors.ExceedsMaxClip();

        // Only `safeMinQuoteOut` is needed; spot output is enforced inside `quoteSafeHypeToAssetMinOut`.
        // forge-lint: disable-start(unused-return)
        (uint256 safeMinQuoteOut,) = DailyArenaLib.quoteSafeHypeToAssetMinOut(
            assetRegistry, poolManager, filler, winnerQuote, clipAmount, getArenaAssetConfig(winnerQuote).maxImpactBps
        );
        // forge-lint: disable-end(unused-return)
        uint256 effectiveMinOut = Math.max(safeMinQuoteOut, callerMinQuoteOut);
        if (effectiveMinOut == 0) revert PourErrors.SlippageExceeded();

        address hook = launchHook;
        if (hook == address(0)) revert PourErrors.ZeroAddress();

        uint256 remaining = pending - clipAmount;
        pendingWinnerBuybackHype[winner] = remaining;
        totalPendingWinnerBuybacks -= clipAmount;
        if (remaining == 0) {
            winnerBuybackPendingSince[winner] = 0;
        } else if (!isEmergency) {
            // uint40 unix timestamp will not overflow for >34,000 years.
            // forge-lint: disable-next-line(unsafe-typecast)
            winnerBuybackPendingSince[winner] = uint40(block.timestamp);
        }

        uint256 quoteReceived = _swapViaV4(address(0), winnerQuote, route, clipAmount, effectiveMinOut);
        IERC20(winnerQuote).forceApprove(hook, quoteReceived);
        ILaunchHook(hook).accrueTokenBuyback(winner, winnerQuote, quoteReceived);
        IERC20(winnerQuote).forceApprove(hook, 0);

        // Emitted under `nonReentrant` once quote conversion and hook accrual settle.
        // forge-lint: disable-next-line(reentrancy-events)
        emit WinnerBuybackDispatched(winner, winnerQuote, clipAmount, quoteReceived);
    }

    /// @notice Pull-claims the caller's full accrued native `HYPE` referrer arena prize balance.
    function claimPrize() external nonReentrant {
        uint256 amount = claimablePrizes[msg.sender];
        if (amount == 0) revert PourErrors.NothingToClaim();

        claimablePrizes[msg.sender] = 0;
        totalClaimablePrizes -= amount;

        emit PrizeClaimed(msg.sender, amount);

        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert PourErrors.NativeTransferFailed();
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_unlockInFlight) revert PourErrors.Unauthorized();
        // Transient single-transaction callback flag; emitting an event per swap would waste gas.
        // forge-lint: disable-next-line(missing-events-access-control)
        _unlockInFlight = false;

        return DailyArenaLib.executeV4UnlockCallback(poolManager, data);
    }

    /// @dev Shared asset-to-HYPE batch conversion enforcing minimum batch size, gas-share cap, and safe price floor.
    function _convertAssetToHype(address asset, uint256 requestedClip, uint256 callerMinHypeOut, bool isEmergency)
        internal
    {
        AssetConfig memory assetCfg = assetRegistry.getAssetConfig(asset);
        PairRoute memory route = assetRegistry.getPairRoute(asset, address(0));
        if (route.venue != RouteVenue.V4) revert PourErrors.InvalidRoute();

        uint256 effectiveMaxClip = assetCfg.maxClipQuote;
        if (route.maxClipQuote != 0 && (effectiveMaxClip == 0 || route.maxClipQuote < effectiveMaxClip)) {
            effectiveMaxClip = route.maxClipQuote;
        }
        if (effectiveMaxClip == 0) revert PourErrors.InvalidClipConfig();

        uint256 pending = pendingAssetPot[asset];
        uint256 clipAmount = isEmergency ? Math.min(pending, effectiveMaxClip) : requestedClip;
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (clipAmount > pending) revert PourErrors.ExceedsPending();
        if (clipAmount > effectiveMaxClip) revert PourErrors.ExceedsMaxClip();

        ArenaAssetConfig memory cfg = getArenaAssetConfig(asset);
        (uint256 safeMinHypeOut, uint256 spotHypeOut) =
            DailyArenaLib.quoteSafeAssetToHypeMinOut(assetRegistry, poolManager, filler, asset, clipAmount, cfg);
        if (spotHypeOut < uint256(cfg.minBatchHype)) revert PourErrors.BatchBelowMinimum();
        if (tx.gasprice * ESTIMATED_CONVERT_GAS * BPS_DENOMINATOR > spotHypeOut * uint256(cfg.maxGasShareBps)) {
            revert PourErrors.GasCostTooHigh();
        }

        uint256 minOut = Math.max(safeMinHypeOut, callerMinHypeOut);
        if (minOut == 0) revert PourErrors.SlippageExceeded();

        pendingAssetPot[asset] = pending - clipAmount;

        uint256 hypeReceived = _swapViaV4(asset, address(0), route, clipAmount, minOut);
        if (tx.gasprice * ESTIMATED_CONVERT_GAS * BPS_DENOMINATOR > hypeReceived * uint256(cfg.maxGasShareBps)) {
            revert PourErrors.GasCostTooHigh();
        }

        uint256 epoch = currentEpoch();
        epochPot[epoch] += hypeReceived;
        epochAssetConvertedIn[epoch][asset] += clipAmount;
        epochAssetConvertedHype[epoch][asset] += hypeReceived;

        _updateAboveMinClockAfterConversion(asset, !isEmergency);

        // Emitted under `nonReentrant` once exact converted native HYPE is verified and credited.
        // forge-lint: disable-next-line(reentrancy-events)
        emit ArenaAssetConverted(epoch, asset, clipAmount, hypeReceived, minOut, isEmergency);
    }

    /// @dev Tracks per-epoch unique buyer and referred buyer volume thresholds (`MIN_BUYER_THRESHOLD`).
    function _recordBuyerVolume(uint256 epoch, address token, address buyer, address referrer, uint256 buyHypeVolume)
        internal
    {
        if (buyHypeVolume > 0 && buyer != address(0)) {
            if (!epochBuyerCounted[epoch][token][buyer]) {
                uint256 newVol = epochBuyerVolume[epoch][token][buyer] + buyHypeVolume;
                epochBuyerVolume[epoch][token][buyer] = newVol;
                if (newVol >= MIN_BUYER_THRESHOLD) {
                    epochBuyerCounted[epoch][token][buyer] = true;
                    unchecked {
                        ++epochTokenUniqueBuyers[epoch][token];
                    }
                }
            }

            if (referrer != address(0) && referrer != buyer && !epochRefBuyerCounted[epoch][referrer][buyer]) {
                uint256 newRefVol = epochRefBuyerVolume[epoch][referrer][buyer] + buyHypeVolume;
                epochRefBuyerVolume[epoch][referrer][buyer] = newRefVol;
                if (newRefVol >= MIN_BUYER_THRESHOLD) {
                    epochRefBuyerCounted[epoch][referrer][buyer] = true;
                    unchecked {
                        ++epochRefUniqueUsers[epoch][referrer];
                    }
                }
            }
        }
    }

    /// @dev Starts the 24-hour emergency liveness timer the first time `pendingAssetPot[asset]` crosses `minBatchHype`.
    ///      Never resets or clears an already-running timer so transient spot-price manipulation cannot stall liveness.
    function _startAboveMinClockIfEligible(address asset) internal {
        if (assetAboveMinSince[asset] != 0) return;
        uint256 pending = pendingAssetPot[asset];
        if (pending == 0) return;
        uint256 estSpotHype = DailyArenaLib.tryQuoteV4SpotToHype(assetRegistry, poolManager, asset, pending);
        ArenaAssetConfig memory cfg = getArenaAssetConfig(asset);
        if (estSpotHype >= uint256(cfg.minBatchHype)) {
            // uint40 unix timestamp will not overflow for >34,000 years.
            // forge-lint: disable-next-line(unsafe-typecast)
            assetAboveMinSince[asset] = uint40(block.timestamp);
        }
    }

    /// @dev Updates or clears the 24-hour emergency liveness timer strictly after a successful conversion succeeds.
    function _updateAboveMinClockAfterConversion(address asset, bool refreshIfStillAbove) internal {
        uint256 pending = pendingAssetPot[asset];
        uint256 estSpotHype =
            pending > 0 ? DailyArenaLib.tryQuoteV4SpotToHype(assetRegistry, poolManager, asset, pending) : 0;
        ArenaAssetConfig memory cfg = getArenaAssetConfig(asset);
        if (pending == 0 || estSpotHype < uint256(cfg.minBatchHype)) {
            if (assetAboveMinSince[asset] != 0) {
                assetAboveMinSince[asset] = 0;
            }
        } else if (refreshIfStillAbove || assetAboveMinSince[asset] == 0) {
            // uint40 unix timestamp will not overflow for >34,000 years.
            // forge-lint: disable-next-line(unsafe-typecast)
            assetAboveMinSince[asset] = uint40(block.timestamp);
        }
    }

    /// @dev Converts `clipAmount` of `tokenIn` into `tokenOut` through one or two hookless V4 pools.
    function _swapViaV4(address tokenIn, address tokenOut, PairRoute memory route, uint256 clipAmount, uint256 minOut)
        internal
        returns (uint256 received)
    {
        uint256 inBefore = tokenIn == address(0) ? address(this).balance : IERC20(tokenIn).balanceOf(address(this));
        uint256 outBefore = tokenOut == address(0) ? address(this).balance : IERC20(tokenOut).balanceOf(address(this));

        _unlockInFlight = true;
        // Protected by `nonReentrant`; post-unlock balance delta verifies exact input and output amounts.
        // forge-lint: disable-next-line(reentrancy-balance, reentrancy-no-eth)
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

    /// @dev Reverts unless `block.timestamp` lies inside `[epochEnd, epochEnd + CHALLENGE_WINDOW)`.
    function _requireChallengeWindowOpen(uint256 epoch) internal view {
        uint256 epochEnd = (epoch + 1) * EPOCH_DURATION;
        // 15-minute challenge window tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < epochEnd) revert PourErrors.EpochNotEnded();
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= epochEnd + CHALLENGE_WINDOW) revert PourErrors.ChallengeWindowClosed();
    }

    function _checkGovernance() internal view {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
    }

    function _checkKeeper() internal view {
        if (msg.sender != keeper) revert PourErrors.Unauthorized();
    }
}
