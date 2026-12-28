// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {VaultMode} from "./IPourInterfaces.sol";

/// @notice Minimal read-only view of live `LaunchHook` state consumed by `PourAlphaVault`.
interface ILaunchHookAlpha {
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

/// @notice Minimal claim interface for live `HardAssetDividendVault`.
interface IHardAssetDividendVaultClaim {
    /// @notice Claims the caller's pending dividend rewards for `token`.
    function claim(address token) external;
}

/// @title IPourAlphaVault
/// @notice Interface for EIP-1167 KNTQ-denominated copy-trading alpha vaults.
interface IPourAlphaVault {
    error AlreadyInitialized();
    error Unauthorized();
    error ZeroAddress();
    error ZeroAmount();
    error InvalidAiOperator();
    error ExactTransferRequired();
    error DepositBelowMinimum();
    error NothingToCancel();
    error NothingToClaim();
    error NothingToRedeem();
    error InsufficientShares();
    error ZeroShares();
    error SharesLocked();
    error ManagerFloorViolated();
    error PositionsStillOpen();
    error EmergencyExitNotReady();
    error DeadlineExpired();
    error OperatorPaused();
    error PoolNotAuthorized();
    error UnsupportedQuoteAsset();
    error UnsupportedDividendAsset();
    error SelfCreatedTokenForbidden();
    error TokenTooYoung();
    error InsufficientTradingKntq();
    error InsufficientTokenBalance();
    error MaxOpenPositionsReached();
    error MaxTokenWeightExceeded();
    error SlippageExceeded();
    error InvalidPoolKey();
    error SwapSettlementMismatch();

    event VaultInitialized(
        address indexed manager,
        address indexed operator,
        bool isAiAgent,
        string name,
        uint256 managerSeedKntq,
        uint16 maxTokenWeightBps,
        uint16 dailyDrawdownLimitBps,
        uint32 minTokenAgeSec
    );
    event DepositRequested(address indexed user, uint256 amount, uint256 totalPending);
    event DepositCancelled(address indexed user, uint256 amount);
    event RedeemRequested(address indexed user, uint256 shares, uint256 totalPendingShares);
    event RedeemCancelled(address indexed user, uint256 shares);
    event EpochSettled(
        uint256 indexed epochId,
        uint256 navPerShare,
        uint256 highWaterMarkNavPerShare,
        uint256 tradingKntq,
        uint256 totalShares,
        uint256 managerFeeKntq,
        uint256 burnFeeKntq,
        uint256 depositsFilledKntq,
        uint256 redemptionsFilledKntq
    );
    event RedeemClaimed(address indexed user, uint256 kntqOut);
    event ManagerFeesClaimed(address indexed manager, uint256 kntqOut);
    event EmergencyProRataRedeemed(
        address indexed user, uint256 sharesBurned, uint256 kntqOut, uint256 positionsSliced
    );
    event OperatorPausedByDrawdown(
        uint256 dayStartEquityKntq, uint256 currentBookEquityKntq, uint16 dailyDrawdownLimitBps
    );
    event VaultTradeExecuted(
        address indexed caller,
        address indexed token,
        bool isBuy,
        uint256 amountIn,
        uint256 amountOut,
        uint256 tradingKntqAfter,
        uint256 openPositionsCount
    );
    event DividendsHarvested(address indexed token, uint256 kntqHarvested, uint256 tradingKntqAfter);
    event OperatorUpdated(address indexed oldOperator, address indexed newOperator);
    event OperatorResumed(address indexed manager, uint256 resetEquityKntq);

    function initialize(
        address manager_,
        address factory_,
        address kntq_,
        address poolManager_,
        address launchHook_,
        address dividendVault_,
        address buybackVault_,
        string calldata name_,
        bool isAiAgent_,
        address operator_,
        uint256 managerSeedKntq_,
        uint16 maxTokenWeightBps_,
        uint16 dailyDrawdownLimitBps_,
        uint32 minTokenAgeSec_
    ) external;

    function requestDeposit(uint256 kntqAmount) external;
    function cancelDeposit() external;
    function requestRedeem(uint256 shares) external;
    function cancelRedeem() external;
    function settleEpoch() external;
    function claimRedeem() external returns (uint256 kntqOut);
    function claimManagerFees() external returns (uint256 kntqOut);
    function emergencyProRataRedeem() external;
    function trade(address token, bool isBuy, uint256 amountIn, uint256 minOut, uint256 deadline) external;
    function harvestDividends(address token) external;
    function setOperator(address newOperator) external;
    function resumeOperator() external;
    function getOpenPositions() external view returns (address[] memory);
    function navPerShare() external view returns (uint256);
    function canSettleEpoch() external view returns (bool);
    function pendingQueueLengths() external view returns (uint256 deposits, uint256 redeems);
}

/// @title IPourAlphaVaultFactory
/// @notice Factory deploying isolated EIP-1167 `PourAlphaVault` clones with zero admin sweep authority.
interface IPourAlphaVaultFactory {
    error Unauthorized();
    error ZeroAddress();
    error InvalidParams();
    error InvalidAiOperator();
    error CreationPaused();
    error ExactTransferRequired();

    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);
    event CreationPausedUpdated(bool paused);
    event VaultCreated(
        address indexed vault,
        address indexed manager,
        address indexed operator,
        bool isAiAgent,
        string name,
        uint256 managerSeedKntq,
        uint16 maxTokenWeightBps,
        uint16 dailyDrawdownLimitBps,
        uint32 minTokenAgeSec
    );

    function createVault(
        string calldata name,
        bool isAiAgent,
        address operator,
        uint256 managerSeedKntq,
        uint16 maxTokenWeightBps,
        uint16 dailyDrawdownLimitBps,
        uint32 minTokenAgeSec
    ) external returns (address vault);

    function transferGovernance(address newGovernance) external;
    function acceptGovernance() external;
    function setCreationPaused(bool paused) external;
    function isVault(address vault) external view returns (bool);
    function vaultCount() external view returns (uint256);
    function vaultAt(uint256 index) external view returns (address);
}
