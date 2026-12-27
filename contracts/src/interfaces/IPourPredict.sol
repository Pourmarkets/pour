// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {VaultMode} from "./IPourInterfaces.sol";

/// @notice Minimal read-only view of live `LaunchHook` state consumed by `PourPredict`.
interface ILaunchHookPredict {
    /// @notice Returns the authorized `PoolId` for a launched `token`.
    function tokenToPoolId(address token) external view returns (PoolId);

    /// @notice Returns true if `poolId` was registered through `LaunchFactory`.
    function poolAuthorized(PoolId poolId) external view returns (bool);

    /// @notice Returns the stored Uniswap V4 `PoolKey` fields for `poolId`.
    function poolKeys(PoolId poolId)
        external
        view
        returns (Currency currency0, Currency currency1, uint24 fee, int24 tickSpacing, IHooks hooks);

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

/// @title IPourPredict
/// @notice Interface for standalone KNTQ-denominated milestone and token deathmatch parimutuel markets.
interface IPourPredict {
    /// @notice Market format supported by `PourPredict`.
    enum MarketKind {
        MILESTONE,
        DEATHMATCH
    }

    /// @notice Betting side within a market (`YES = tokenA`, `NO = tokenB` for `DEATHMATCH`).
    enum Side {
        NONE,
        YES,
        NO
    }

    /// @notice Finalized settlement outcome of a market.
    enum Outcome {
        UNRESOLVED,
        YES,
        NO,
        REFUND
    }

    /// @notice On-chain state of a single milestone or deathmatch market.
    struct Market {
        MarketKind kind;
        Outcome outcome;
        bool isToken0A;
        bool isToken0B;
        bool milestoneHit;
        bool startLocked;
        bool endLocked;
        uint8 hitCount;
        uint8 startSampleCount;
        uint8 endSampleCount;
        uint40 createdAt;
        uint40 betCloseAt;
        uint40 resolveAt;
        uint40 lastHitAt;
        uint40 lastStartSampleAt;
        uint40 lastEndSampleAt;
        int24 targetTick;
        int24 startTickA;
        int24 startTickB;
        int24 endTickA;
        int24 endTickB;
        address tokenA;
        address tokenB;
        address partnerRecipient;
        PoolId poolIdA;
        PoolId poolIdB;
        uint256 maxTotalPotKntq;
        uint256 yesPool;
        uint256 noPool;
        uint256 distributablePot;
    }

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when the caller lacks permission for the operation.
    error Unauthorized();

    /// @notice Thrown when a required address argument is zero.
    error ZeroAddress();

    /// @notice Thrown when a required amount argument is zero.
    error ZeroAmount();

    /// @notice Thrown when a market or risk configuration parameter is out of bounds.
    error InvalidParams();

    /// @notice Thrown when market creation is paused by governance.
    error CreationPaused();

    /// @notice Thrown when a referenced token does not map to an authorized `LaunchHook` pool.
    error PoolNotAuthorized();

    /// @notice Thrown when a deathmatch specifies the same token for both sides.
    error SameToken();

    /// @notice Thrown when a token already has an unresolved milestone market.
    error ActiveMilestoneExists();

    /// @notice Thrown when the global concurrent active deathmatch ceiling is reached.
    error MaxActiveDeathmatchesReached();

    /// @notice Thrown when active pool liquidity depth is below the configured KNTQ minimum.
    error InsufficientPoolDepth();

    /// @notice Thrown when `AssetRegistry` lacks a collar path converting the pool quote asset to `KNTQ`.
    error CollarNotConfigured();

    /// @notice Thrown when referencing a non-existent `marketId`.
    error MarketNotFound();

    /// @notice Thrown when calling a milestone-only function on a deathmatch market or vice versa.
    error InvalidMarketKind();

    /// @notice Thrown when betting on `Side.NONE`.
    error InvalidSide();

    /// @notice Thrown when acting on a market that has already resolved.
    error MarketAlreadyResolved();

    /// @notice Thrown when claiming from an unresolved market.
    error MarketNotResolved();

    /// @notice Thrown when placing a bet at or after `betCloseAt`.
    error BettingClosed();

    /// @notice Thrown when a bet is below `minBetKntq`.
    error BetBelowMinimum();

    /// @notice Thrown when a bet would push the market pot above `maxTotalPotKntq`.
    error PotCapExceeded();

    /// @notice Thrown when the transferred `KNTQ` balance delta does not equal the requested stake.
    error ExactTransferRequired();

    /// @notice Thrown when calling a checkpoint outside its valid time window.
    error CheckpointWindowClosed();

    /// @notice Thrown when calling consecutive checkpoints before `MIN_CHECKPOINT_GAP` elapses.
    error CheckpointCooldown();

    /// @notice Thrown when the live pool tick has not reached the milestone target tick.
    error TargetNotMet();

    /// @notice Thrown when challenging a milestone checkpoint while the live tick still satisfies the target.
    error TargetStillMet();

    /// @notice Thrown when challenging a milestone market with no active unconfirmed checkpoint streak.
    error NothingToChallenge();

    /// @notice Thrown when attempting to sample a milestone or deathmatch boundary that is already locked.
    error AlreadyLocked();

    /// @notice Thrown when sampling deathmatch end ticks before start ticks are locked.
    error StartNotLocked();

    /// @notice Thrown when attempting to resolve a market before its settlement condition is met.
    error MarketNotReadyToResolve();

    /// @notice Thrown when the caller has zero claimable winnings, refund, or partner fees.
    error NothingToClaim();

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    /// @notice Emitted when governance starts a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted when governance updates the authorized market curator.
    event CuratorUpdated(address indexed previousCurator, address indexed newCurator);

    /// @notice Emitted when governance updates the protocol treasury receiving deathmatch partner fees.
    event TreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);

    /// @notice Emitted when governance pauses or unpauses new market creation.
    event CreationPausedUpdated(bool paused);

    /// @notice Emitted when governance updates bounded fee, bet, depth, and pot ceiling parameters.
    event ParamsUpdated(
        uint16 feeBps, uint16 potDepthCapBps, uint256 minBetKntq, uint256 minDepthKntq, uint256 globalPotCeilingKntq
    );

    /// @notice Emitted when a new milestone market is created.
    event MilestoneMarketCreated(
        uint256 indexed marketId,
        address indexed token,
        PoolId indexed poolId,
        int24 startTick,
        int24 targetTick,
        uint40 betCloseAt,
        uint40 resolveAt,
        uint256 maxTotalPotKntq
    );

    /// @notice Emitted when a new token-vs-token deathmatch market is created.
    event DeathmatchMarketCreated(
        uint256 indexed marketId,
        address indexed tokenA,
        address indexed tokenB,
        uint40 betCloseAt,
        uint40 resolveAt,
        uint256 maxTotalPotKntq
    );

    /// @notice Emitted whenever a user places a KNTQ bet on a market.
    event BetPlaced(uint256 indexed marketId, address indexed bettor, Side side, uint256 amountKntq);

    /// @notice Emitted whenever a milestone target tick observation is recorded.
    event MilestoneCheckpointed(uint256 indexed marketId, uint8 hitCount, int24 liveTick, bool milestoneHit);

    /// @notice Emitted when a milestone checkpoint streak is reset because the live tick fell below target.
    event CheckpointReset(uint256 indexed marketId, int24 liveTick, address indexed challenger);

    /// @notice Emitted whenever a deathmatch start sample is recorded.
    event DeathmatchStartSampled(
        uint256 indexed marketId, uint8 sampleCount, int24 tickA, int24 tickB, bool startLocked
    );

    /// @notice Emitted whenever a deathmatch end sample is recorded.
    event DeathmatchEndSampled(uint256 indexed marketId, uint8 sampleCount, int24 tickA, int24 tickB, bool endLocked);

    /// @notice Emitted when a market resolves into `YES`, `NO`, or `REFUND`.
    event MarketResolved(
        uint256 indexed marketId, Outcome outcome, uint256 distributablePot, uint256 burnFee, uint256 partnerFee
    );

    /// @notice Emitted when a bettor claims winnings or a refund from a resolved market.
    event WinningsClaimed(uint256 indexed marketId, address indexed claimer, uint256 payoutKntq);

    /// @notice Emitted when a creator or treasury claims accrued partner fees.
    event PartnerFeesClaimed(address indexed recipient, uint256 amountKntq);

    /*//////////////////////////////////////////////////////////////
                              MARKET LIFECYCLE
    //////////////////////////////////////////////////////////////*/

    /// @notice Creates an upward price milestone market for an authorized POUR token.
    function createMilestoneMarket(address token, int24 targetTickOffset, uint32 betWindow, uint32 raceDuration)
        external
        returns (uint256 marketId);

    /// @notice Creates a relative-return deathmatch market between two distinct authorized POUR tokens.
    function createDeathmatchMarket(address tokenA, address tokenB, uint32 betWindow, uint32 raceDuration)
        external
        returns (uint256 marketId);

    /// @notice Places a `KNTQ` stake on `Side.YES` or `Side.NO` before `betCloseAt`.
    function bet(uint256 marketId, Side side, uint256 amountKntq) external;

    /// @notice Permissionlessly records a milestone hit when the live V4 pool tick meets or exceeds the target.
    function checkpoint(uint256 marketId) external;

    /// @notice Permissionlessly resets an incomplete milestone streak (`1` or `2` hits) if the live tick dropped below target.
    function challengeCheckpoint(uint256 marketId) external;

    /// @notice Permissionlessly records one of three spaced start samples for a deathmatch market.
    function checkpointStart(uint256 marketId) external;

    /// @notice Permissionlessly records one of three spaced end samples for a deathmatch market.
    function checkpointEnd(uint256 marketId) external;

    /// @notice Permissionlessly settles a market once its outcome or grace-refund condition is met.
    function resolve(uint256 marketId) external;

    /// @notice Pull-claims the caller's winning payout or full refund for a resolved market.
    function claim(uint256 marketId) external returns (uint256 payoutKntq);

    /// @notice Pull-claims the caller's accrued partner fees.
    function claimPartnerFees() external returns (uint256 amount);

    /// @notice Returns the full stored state of `marketId`.
    function getMarket(uint256 marketId) external view returns (Market memory);

    /*//////////////////////////////////////////////////////////////
                               GOVERNANCE
    //////////////////////////////////////////////////////////////*/

    /// @notice Starts a two-step governance transfer to `newGovernance`.
    function transferGovernance(address newGovernance) external;

    /// @notice Completes a pending two-step governance transfer.
    function acceptGovernance() external;

    /// @notice Updates the authorized curator permitted to create markets.
    function setCurator(address newCurator) external;

    /// @notice Updates the treasury wallet receiving deathmatch partner fees.
    function setTreasury(address newTreasury) external;

    /// @notice Pauses or unpauses creation of new markets (never blocks betting, checkpoints, resolution, or claims).
    function setCreationPaused(bool paused) external;

    /// @notice Updates bounded protocol risk and fee parameters.
    function setParams(
        uint16 feeBps_,
        uint16 potDepthCapBps_,
        uint256 minBetKntq_,
        uint256 minDepthKntq_,
        uint256 globalPotCeilingKntq_
    ) external;
}
