// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IPourBuybackVault, VaultMode} from "./interfaces/IPourInterfaces.sol";
import {IHardAssetDividendVaultClaim, ILaunchHookAlpha, IPourAlphaVault} from "./interfaces/IPourAlphaVault.sol";

/// @title PourAlphaVault
/// @notice Non-custodial EIP-1167 KNTQ copy-trading vault with segregated queues, flat-state HWM fees, and 48h escape hatch.
/// @dev Strictly omits share transfers and any admin/manager sweep or withdrawal over user funds.
contract PourAlphaVault is IPourAlphaVault, IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant VIRTUAL_SHARES = 1e3;
    uint256 public constant VIRTUAL_ASSETS = 1e3;
    uint256 public constant MIN_DEPOSIT_KNTQ = 10e18;
    uint256 public constant LOCKUP_DURATION = 24 hours;
    uint256 public constant EMERGENCY_EXIT_DELAY = 48 hours;
    uint256 public constant MAX_OPEN_POSITIONS = 8;
    uint256 public constant MAX_SETTLE_BATCH = 50;

    uint256 private constant BPS_DENOMINATOR = 10_000;
    uint256 private constant TOTAL_PERF_FEE_BPS = 2000; // 15% manager + 5% $POUR burn
    uint256 private constant NAV_PRECISION = 1e18;

    /// @dev Guard preventing direct initialization of the implementation or re-initialization of a clone.
    bool private _initialized;

    /// @dev Transient flag authenticating `unlockCallback` strictly during an in-flight `poolManager.unlock`.
    bool private transient _unlockInFlight;

    address public factory;
    address public kntq;
    address public poolManager;
    address public launchHook;
    address public dividendVault;
    address public buybackVault;

    address public manager;
    address public operator;
    bool public isAiAgent;
    bool public operatorPaused;
    string public name;

    uint16 public maxTokenWeightBps;
    uint16 public dailyDrawdownLimitBps;
    uint32 public minTokenAgeSec;

    uint256 public epochId;
    uint256 public tradeCount;
    uint256 public highWaterMarkNavPerShare;
    uint256 public lastDrawdownDay;
    uint256 public dayStartEquityKntq;

    uint256 public totalShares;
    uint256 public tradingKntq;
    uint256 public totalPendingDepositsKntq;
    uint256 public totalClaimableRedeemKntq;
    uint256 public managerFeeClaimable;

    mapping(address user => uint256) public sharesOf;
    mapping(address user => uint256) public shareUnlockAt;

    mapping(address user => uint256) public pendingDepositKntq;
    mapping(address user => bool) private _inDepositQueue;
    address[] private _depositQueue;
    uint256 private _depositHead;

    mapping(address user => uint256) public pendingRedeemShares;
    mapping(address user => uint256) public redeemRequestedAt;
    mapping(address user => bool) private _inRedeemQueue;
    address[] private _redeemQueue;
    uint256 private _redeemHead;

    mapping(address user => uint256) public claimableRedeemKntq;

    address[] public openPositions;
    mapping(address token => uint256) private _openPositionIndexPlusOne;
    mapping(address token => uint256) public positionCostBasisKntq;
    mapping(address token => uint256) public positionTokenBalance;
    uint256 public totalOpenCostBasisKntq;

    modifier onlyManager() {
        if (msg.sender != manager) revert Unauthorized();
        _;
    }

    /// @notice Locks the implementation contract so only factory-deployed clones can be initialized.
    constructor() {
        _initialized = true;
    }

    /// @inheritdoc IPourAlphaVault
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
        // `operator_` is intentionally optional for human vaults; `[AI]` vaults enforce non-zero != manager below.
        // forge-lint: disable-next-line(missing-zero-check)
        address operator_,
        uint256 managerSeedKntq_,
        uint16 maxTokenWeightBps_,
        uint16 dailyDrawdownLimitBps_,
        uint32 minTokenAgeSec_
    ) external override {
        if (_initialized) revert AlreadyInitialized();
        if (
            manager_ == address(0) || factory_ == address(0) || kntq_ == address(0) || poolManager_ == address(0)
                || launchHook_ == address(0) || dividendVault_ == address(0) || buybackVault_ == address(0)
        ) {
            revert ZeroAddress();
        }
        if (managerSeedKntq_ == 0) revert ZeroAmount();
        if (isAiAgent_ && (operator_ == address(0) || operator_ == manager_)) revert InvalidAiOperator();
        if (IERC20(kntq_).balanceOf(address(this)) < managerSeedKntq_) revert InsufficientTradingKntq();

        _initialized = true;
        factory = factory_;
        kntq = kntq_;
        poolManager = poolManager_;
        launchHook = launchHook_;
        dividendVault = dividendVault_;
        buybackVault = buybackVault_;
        manager = manager_;
        operator = operator_;
        isAiAgent = isAiAgent_;
        name = name_;
        maxTokenWeightBps = maxTokenWeightBps_;
        dailyDrawdownLimitBps = dailyDrawdownLimitBps_;
        minTokenAgeSec = minTokenAgeSec_;

        uint256 shares = Math.mulDiv(managerSeedKntq_, VIRTUAL_SHARES, VIRTUAL_ASSETS);
        totalShares = shares;
        sharesOf[manager_] = shares;
        // 24h lockup tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        shareUnlockAt[manager_] = block.timestamp + LOCKUP_DURATION;
        tradingKntq = managerSeedKntq_;
        highWaterMarkNavPerShare = _currentNavPerShare();
        // UTC day boundary tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        lastDrawdownDay = block.timestamp / 1 days;
        dayStartEquityKntq = managerSeedKntq_;

        emit VaultInitialized(
            manager_,
            operator_,
            isAiAgent_,
            name_,
            managerSeedKntq_,
            maxTokenWeightBps_,
            dailyDrawdownLimitBps_,
            minTokenAgeSec_
        );
    }

    /*//////////////////////////////////////////////////////////////
                         DEPOSIT & REDEEM QUEUES
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourAlphaVault
    function requestDeposit(uint256 kntqAmount) external override nonReentrant {
        if (kntqAmount == 0) revert ZeroAmount();
        uint256 newPending = pendingDepositKntq[msg.sender] + kntqAmount;
        if (newPending < MIN_DEPOSIT_KNTQ) revert DepositBelowMinimum();

        address token = kntq;
        uint256 balBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), kntqAmount);
        // Exact balance-delta check intentionally rejects fee-on-transfer tokens.
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (IERC20(token).balanceOf(address(this)) - balBefore != kntqAmount) revert ExactTransferRequired();

        pendingDepositKntq[msg.sender] = newPending;
        totalPendingDepositsKntq += kntqAmount;
        if (!_inDepositQueue[msg.sender]) {
            _inDepositQueue[msg.sender] = true;
            _depositQueue.push(msg.sender);
        }

        // Emitted under `nonReentrant` after exact balance-delta accounting update.
        // forge-lint: disable-next-line(reentrancy-events)
        emit DepositRequested(msg.sender, kntqAmount, newPending);
    }

    /// @inheritdoc IPourAlphaVault
    function cancelDeposit() external override nonReentrant {
        uint256 amt = pendingDepositKntq[msg.sender];
        if (amt == 0) revert NothingToCancel();

        pendingDepositKntq[msg.sender] = 0;
        totalPendingDepositsKntq -= amt;

        emit DepositCancelled(msg.sender, amt);
        IERC20(kntq).safeTransfer(msg.sender, amt);
    }

    /// @inheritdoc IPourAlphaVault
    function requestRedeem(uint256 shares) external override nonReentrant {
        if (shares == 0) revert ZeroAmount();
        uint256 active = sharesOf[msg.sender];
        if (shares > active) revert InsufficientShares();
        // 24h lockup tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < shareUnlockAt[msg.sender]) revert SharesLocked();

        if (msg.sender == manager && totalShares > active + pendingRedeemShares[manager]) {
            uint256 remainingManagerShares = active - shares;
            uint256 remainingTotalShares = totalShares - shares;
            if (remainingManagerShares * 10 < remainingTotalShares) revert ManagerFloorViolated();
        }

        sharesOf[msg.sender] = active - shares;
        uint256 existingPending = pendingRedeemShares[msg.sender];
        if (existingPending == 0) {
            // 48h emergency escape timer tolerates minor validator timestamp drift.
            // forge-lint: disable-next-line(block-timestamp)
            redeemRequestedAt[msg.sender] = block.timestamp;
        }
        uint256 newPending = existingPending + shares;
        pendingRedeemShares[msg.sender] = newPending;

        if (!_inRedeemQueue[msg.sender]) {
            _inRedeemQueue[msg.sender] = true;
            _redeemQueue.push(msg.sender);
        }

        emit RedeemRequested(msg.sender, shares, newPending);
    }

    /// @inheritdoc IPourAlphaVault
    function cancelRedeem() external override nonReentrant {
        uint256 shares = pendingRedeemShares[msg.sender];
        if (shares == 0) revert NothingToCancel();

        pendingRedeemShares[msg.sender] = 0;
        redeemRequestedAt[msg.sender] = 0;
        sharesOf[msg.sender] += shares;

        emit RedeemCancelled(msg.sender, shares);
    }

    /*//////////////////////////////////////////////////////////////
                        FLAT-STATE EPOCH SETTLEMENT
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourAlphaVault
    function settleEpoch() external override nonReentrant {
        if (openPositions.length != 0) revert PositionsStillOpen();

        (uint256 managerFeeKntq, uint256 burnFeeKntq) = _crystallizePerformanceFee();
        uint256 redemptionsFilledKntq = _processRedeemQueue();
        uint256 depositsFilledKntq = _processDepositQueue();

        uint256 newEpoch = ++epochId;
        emit EpochSettled(
            newEpoch,
            _currentNavPerShare(),
            highWaterMarkNavPerShare,
            tradingKntq,
            totalShares,
            managerFeeKntq,
            burnFeeKntq,
            depositsFilledKntq,
            redemptionsFilledKntq
        );

        // Route burn fee after all accounting state and events are finalized (strict CEI + `nonReentrant`).
        if (burnFeeKntq > 0) {
            address token = kntq;
            address bbv = buybackVault;
            IERC20(token).forceApprove(bbv, burnFeeKntq);
            IPourBuybackVault(bbv).accrueFee(token, burnFeeKntq);
            IERC20(token).forceApprove(bbv, 0);
        }
    }

    /// @dev Charges 20% HWM fee (15% manager claimable / 5% buyback burn) and re-anchors HWM post-fee.
    function _crystallizePerformanceFee() internal returns (uint256 managerFee, uint256 burnFee) {
        if (totalShares == 0) return (0, 0);

        uint256 currentNav = _currentNavPerShare();
        uint256 hwm = highWaterMarkNavPerShare;
        if (currentNav <= hwm) return (0, 0);

        uint256 gainPerShare = currentNav - hwm;
        uint256 grossProfit = Math.mulDiv(gainPerShare, totalShares, NAV_PRECISION);
        uint256 totalFee = Math.mulDiv(grossProfit, TOTAL_PERF_FEE_BPS, BPS_DENOMINATOR);
        uint256 preFeeTrading = tradingKntq;
        if (totalFee > preFeeTrading) {
            totalFee = preFeeTrading;
        }
        if (totalFee == 0) {
            highWaterMarkNavPerShare = currentNav;
            return (0, 0);
        }

        burnFee = totalFee / 4;
        managerFee = totalFee - burnFee;
        uint256 postFeeTrading = preFeeTrading - totalFee;
        tradingKntq = postFeeTrading;
        managerFeeClaimable += managerFee;
        // Scale proportionally so fee crystallization preserves the daily drawdown ratio after large gains.
        dayStartEquityKntq = preFeeTrading > 0 ? Math.mulDiv(dayStartEquityKntq, postFeeTrading, preFeeTrading) : 0;

        uint256 postFeeNav = _currentNavPerShare();
        if (postFeeNav > hwm) {
            highWaterMarkNavPerShare = postFeeNav;
        }
    }

    /// @dev Settles up to `MAX_SETTLE_BATCH` queued redemptions at current flat-state NAV.
    function _processRedeemQueue() internal returns (uint256 redemptionsFilledKntq) {
        uint256 head = _redeemHead;
        uint256 remaining = _redeemQueue.length - head;
        uint256 toVisit = remaining > MAX_SETTLE_BATCH ? MAX_SETTLE_BATCH : remaining;

        for (uint256 i; i < toVisit; ++i) {
            address user = _redeemQueue[head + i];
            uint256 shares = pendingRedeemShares[user];
            if (shares > 0) {
                uint256 totalBefore = totalShares;
                uint256 kntqOut = Math.mulDiv(shares, tradingKntq + VIRTUAL_ASSETS, totalBefore + VIRTUAL_SHARES);
                if (kntqOut > tradingKntq) {
                    kntqOut = tradingKntq;
                }
                uint256 totalAfter = totalBefore - shares;
                totalShares = totalAfter;
                tradingKntq -= kntqOut;
                claimableRedeemKntq[user] += kntqOut;
                totalClaimableRedeemKntq += kntqOut;
                pendingRedeemShares[user] = 0;
                redeemRequestedAt[user] = 0;
                // Proportional scaling preserves drawdown % across redemptions.
                dayStartEquityKntq = totalBefore > 0 ? Math.mulDiv(dayStartEquityKntq, totalAfter, totalBefore) : 0;
                redemptionsFilledKntq += kntqOut;
            }
            _inRedeemQueue[user] = false;
        }

        _redeemHead = head + toVisit;
    }

    /// @dev Settles up to `MAX_SETTLE_BATCH` queued deposits enforcing the 10x manager capacity cap for non-managers.
    function _processDepositQueue() internal returns (uint256 depositsFilledKntq) {
        uint256 head = _depositHead;
        uint256 remaining = _depositQueue.length - head;
        uint256 toVisit = remaining > MAX_SETTLE_BATCH ? MAX_SETTLE_BATCH : remaining;
        address mgr = manager;

        for (uint256 i; i < toVisit; ++i) {
            address user = _depositQueue[head + i];
            uint256 pending = pendingDepositKntq[user];
            if (pending == 0) {
                _inDepositQueue[user] = false;
                continue;
            }

            uint256 fillAmount = pending;
            if (user != mgr) {
                // Exclude exiting `pendingRedeemShares[mgr]` so batch-truncated redeems cannot inflate deposit capacity.
                uint256 managerShares = sharesOf[mgr];
                uint256 managerEquityKntq =
                    Math.mulDiv(managerShares, tradingKntq + VIRTUAL_ASSETS, totalShares + VIRTUAL_SHARES);
                uint256 maxAllowedTradingKntq = managerEquityKntq * 10;
                uint256 remainingCap = maxAllowedTradingKntq > tradingKntq ? maxAllowedTradingKntq - tradingKntq : 0;
                if (fillAmount > remainingCap) {
                    fillAmount = remainingCap;
                }
            }

            if (fillAmount > 0) {
                uint256 shares = Math.mulDiv(fillAmount, totalShares + VIRTUAL_SHARES, tradingKntq + VIRTUAL_ASSETS);
                sharesOf[user] += shares;
                totalShares += shares;
                tradingKntq += fillAmount;
                totalPendingDepositsKntq -= fillAmount;
                pendingDepositKntq[user] = pending - fillAmount;
                // 24h lockup tolerates minor validator timestamp drift.
                // forge-lint: disable-next-line(block-timestamp)
                shareUnlockAt[user] = block.timestamp + LOCKUP_DURATION;
                dayStartEquityKntq += fillAmount;
                depositsFilledKntq += fillAmount;
            }

            if (pendingDepositKntq[user] == 0) {
                _inDepositQueue[user] = false;
            } else {
                // Rotate partially filled or capped entries so a manager top-up behind them is never starved.
                _depositQueue.push(user);
            }
        }

        _depositHead = head + toVisit;
    }

    /*//////////////////////////////////////////////////////////////
                       PULL CLAIMS & 48H ESCAPE
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourAlphaVault
    function claimRedeem() external override nonReentrant returns (uint256 kntqOut) {
        kntqOut = claimableRedeemKntq[msg.sender];
        if (kntqOut == 0) revert NothingToClaim();

        claimableRedeemKntq[msg.sender] = 0;
        totalClaimableRedeemKntq -= kntqOut;

        emit RedeemClaimed(msg.sender, kntqOut);
        IERC20(kntq).safeTransfer(msg.sender, kntqOut);
    }

    /// @inheritdoc IPourAlphaVault
    function claimManagerFees() external override nonReentrant onlyManager returns (uint256 kntqOut) {
        kntqOut = managerFeeClaimable;
        if (kntqOut == 0) revert NothingToClaim();

        managerFeeClaimable = 0;

        emit ManagerFeesClaimed(msg.sender, kntqOut);
        IERC20(kntq).safeTransfer(msg.sender, kntqOut);
    }

    /// @inheritdoc IPourAlphaVault
    function emergencyProRataRedeem() external override nonReentrant {
        uint256 shares = pendingRedeemShares[msg.sender];
        if (shares == 0) revert NothingToRedeem();
        // 48h emergency escape delay tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < redeemRequestedAt[msg.sender] + EMERGENCY_EXIT_DELAY) revert EmergencyExitNotReady();

        uint256 totalBefore = totalShares;
        uint256 totalAfter = totalBefore - shares;
        totalShares = totalAfter;
        pendingRedeemShares[msg.sender] = 0;
        redeemRequestedAt[msg.sender] = 0;

        uint256 kntqSlice = Math.mulDiv(tradingKntq, shares, totalBefore);
        tradingKntq -= kntqSlice;
        dayStartEquityKntq = Math.mulDiv(dayStartEquityKntq, totalAfter, totalBefore);

        uint256 positionsSliced = 0;
        // Iterate backwards so swap-and-pop removals never skip an element; bounded by `MAX_OPEN_POSITIONS = 8`.
        for (uint256 i = openPositions.length; i > 0; --i) {
            address posToken = openPositions[i - 1];
            uint256 trackedBal = positionTokenBalance[posToken];
            // Loop is strictly bounded by `MAX_OPEN_POSITIONS = 8`.
            // forge-lint: disable-next-line(calls-loop)
            uint256 actualBal = IERC20(posToken).balanceOf(address(this));
            uint256 trackedSlice = Math.mulDiv(trackedBal, shares, totalBefore);
            uint256 tokenSlice = trackedSlice < actualBal ? trackedSlice : actualBal;
            uint256 costSlice = totalAfter == 0
                ? positionCostBasisKntq[posToken]
                : Math.mulDiv(positionCostBasisKntq[posToken], shares, totalBefore);
            uint256 newTrackedBal = totalAfter == 0 ? 0 : trackedBal - trackedSlice;
            positionTokenBalance[posToken] = newTrackedBal;
            positionCostBasisKntq[posToken] -= costSlice;
            totalOpenCostBasisKntq -= costSlice;

            if (tokenSlice > 0) {
                IERC20(posToken).safeTransfer(msg.sender, tokenSlice);
                ++positionsSliced;
            }
            if (newTrackedBal == 0) {
                _removeOpenPosition(posToken);
            }
        }

        if (kntqSlice > 0) {
            IERC20(kntq).safeTransfer(msg.sender, kntqSlice);
        }

        // Emitted under `nonReentrant` once pro-rata slices are finalized and transferred.
        // forge-lint: disable-next-line(reentrancy-events)
        emit EmergencyProRataRedeemed(msg.sender, shares, kntqSlice, positionsSliced);
    }

    /*//////////////////////////////////////////////////////////////
                      SCOPED V4 TRADING & DIVIDENDS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourAlphaVault
    function trade(address token, bool isBuy, uint256 amountIn, uint256 minOut, uint256 deadline)
        external
        override
        nonReentrant
    {
        // Transaction deadline check tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (amountIn == 0) revert ZeroAmount();
        if (operatorPaused) revert OperatorPaused();
        if (isAiAgent) {
            if (msg.sender != operator) revert Unauthorized();
        } else if (msg.sender != manager && msg.sender != operator) {
            revert Unauthorized();
        }

        // UTC day rollover tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        uint256 today = block.timestamp / 1 days;
        // forge-lint: disable-next-line(block-timestamp)
        if (today > lastDrawdownDay) {
            lastDrawdownDay = today;
            dayStartEquityKntq = tradingKntq + totalOpenCostBasisKntq;
        }

        (PoolKey memory key, bool tokenIsCurrency0) = _validatePool(token, isBuy);
        uint256 tokenBalBefore = IERC20(token).balanceOf(address(this));
        _checkTradeLimits(token, isBuy, amountIn, tokenBalBefore);

        bool zeroForOne = isBuy ? !tokenIsCurrency0 : tokenIsCurrency0;
        address tokenIn = isBuy ? kntq : token;
        address tokenOut = isBuy ? token : kntq;

        uint256 inBefore = isBuy ? IERC20(kntq).balanceOf(address(this)) : tokenBalBefore;
        uint256 outBefore = isBuy ? tokenBalBefore : IERC20(kntq).balanceOf(address(this));

        _unlockInFlight = true;
        // Protected by `nonReentrant` and `_unlockInFlight`; balance deltas verify exact settlement.
        // forge-lint: disable-next-line(reentrancy-balance,reentrancy-no-eth)
        bytes memory res = IPoolManager(poolManager).unlock(abi.encode(key, zeroForOne, tokenIn, tokenOut, amountIn));
        _unlockInFlight = false;

        (uint256 actualIn, uint256 actualOut) = abi.decode(res, (uint256, uint256));
        // Exact balance-delta checks verify PoolManager settlement without partial or taxed fills.
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (inBefore - IERC20(tokenIn).balanceOf(address(this)) != actualIn) revert SwapSettlementMismatch();
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (IERC20(tokenOut).balanceOf(address(this)) - outBefore != actualOut) revert SwapSettlementMismatch();
        if (actualOut < minOut) revert SlippageExceeded();

        _recordPostTradeAccounting(token, isBuy, actualIn, actualOut, tokenBalBefore);

        ++tradeCount;
        // Emitted under `nonReentrant` after swap settlement and post-trade accounting complete.
        // forge-lint: disable-next-line(reentrancy-events)
        emit VaultTradeExecuted(msg.sender, token, isBuy, actualIn, actualOut, tradingKntq, openPositions.length);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != poolManager || !_unlockInFlight) revert Unauthorized();
        // Transient single-transaction callback flag; event emission per swap would waste gas.
        // forge-lint: disable-next-line(missing-events-access-control)
        _unlockInFlight = false;

        (PoolKey memory key, bool zeroForOne, address tokenIn, address tokenOut, uint256 amountIn) =
            abi.decode(data, (PoolKey, bool, address, address, uint256));

        IPoolManager pm = IPoolManager(poolManager);
        BalanceDelta delta = pm.swap(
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
        if (inputDelta >= 0 || outputDelta <= 0) revert SlippageExceeded();

        // Sign checks above guarantee positive casts.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 actualIn = uint256(-int256(inputDelta));
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 actualOut = uint256(int256(outputDelta));
        if (actualIn > amountIn) revert SwapSettlementMismatch();

        Currency inCurrency = Currency.wrap(tokenIn);
        pm.sync(inCurrency);
        IERC20(tokenIn).safeTransfer(poolManager, actualIn);
        if (pm.settle() != actualIn) revert SwapSettlementMismatch();

        pm.take(Currency.wrap(tokenOut), address(this), actualOut);
        return abi.encode(actualIn, actualOut);
    }

    /// @inheritdoc IPourAlphaVault
    function harvestDividends(address token) external override nonReentrant {
        if (totalShares == 0) revert ZeroShares();

        ILaunchHookAlpha hook = ILaunchHookAlpha(launchHook);
        PoolId poolId = hook.tokenToPoolId(token);
        if (!hook.poolAuthorized(poolId)) revert PoolNotAuthorized();

        // Unused PoolConfig fields are intentionally ignored during dividend asset validation.
        // forge-lint: disable-start(unused-return)
        (, address quoteAsset,,,,,,,, VaultMode vaultMode, address dividendRewardAsset,) = hook.poolConfigs(poolId);
        // forge-lint: disable-end(unused-return)

        if (quoteAsset != kntq) revert UnsupportedQuoteAsset();
        bool isDividendMode = vaultMode == VaultMode.HARD_ASSET_DIVIDEND || vaultMode == VaultMode.COMBO_50_50
            || vaultMode == VaultMode.POUR_SPLIT;
        if (!isDividendMode || dividendRewardAsset != kntq) revert UnsupportedDividendAsset();

        address quote = kntq;
        uint256 kntqBefore = IERC20(quote).balanceOf(address(this));
        IHardAssetDividendVaultClaim(dividendVault).claim(token);
        uint256 delta = IERC20(quote).balanceOf(address(this)) - kntqBefore;
        if (delta > 0) {
            tradingKntq += delta;
            dayStartEquityKntq += delta;
            // Emitted under `nonReentrant` after exact claimed KNTQ balance delta is verified.
            // forge-lint: disable-next-line(reentrancy-events)
            emit DividendsHarvested(token, delta, tradingKntq);
        }
    }

    /*//////////////////////////////////////////////////////////////
                            MANAGER CONTROLS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourAlphaVault
    // `newOperator` is intentionally optional for human vaults; `[AI]` vaults enforce non-zero != manager below.
    // forge-lint: disable-next-line(missing-zero-check)
    function setOperator(address newOperator) external override onlyManager {
        if (isAiAgent && (newOperator == address(0) || newOperator == manager)) revert InvalidAiOperator();
        address oldOperator = operator;
        operator = newOperator;
        emit OperatorUpdated(oldOperator, newOperator);
    }

    /// @inheritdoc IPourAlphaVault
    function resumeOperator() external override onlyManager {
        operatorPaused = false;
        // UTC day rollover tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        lastDrawdownDay = block.timestamp / 1 days;
        uint256 resetEquity = tradingKntq + totalOpenCostBasisKntq;
        dayStartEquityKntq = resetEquity;
        emit OperatorResumed(msg.sender, resetEquity);
    }

    /*//////////////////////////////////////////////////////////////
                                VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IPourAlphaVault
    function getOpenPositions() external view override returns (address[] memory) {
        return openPositions;
    }

    /// @inheritdoc IPourAlphaVault
    function navPerShare() external view override returns (uint256) {
        return _currentNavPerShare();
    }

    /// @inheritdoc IPourAlphaVault
    function canSettleEpoch() external view override returns (bool) {
        return openPositions.length == 0;
    }

    /// @inheritdoc IPourAlphaVault
    function pendingQueueLengths() external view override returns (uint256 deposits, uint256 redeems) {
        return (_depositQueue.length - _depositHead, _redeemQueue.length - _redeemHead);
    }

    /*//////////////////////////////////////////////////////////////
                              INTERNALS
    //////////////////////////////////////////////////////////////*/

    function _currentNavPerShare() internal view returns (uint256) {
        return Math.mulDiv(tradingKntq + VIRTUAL_ASSETS, NAV_PRECISION, totalShares + VIRTUAL_SHARES);
    }

    function _validatePool(address token, bool isBuy)
        internal
        view
        returns (PoolKey memory key, bool tokenIsCurrency0)
    {
        ILaunchHookAlpha hook = ILaunchHookAlpha(launchHook);
        PoolId poolId = hook.tokenToPoolId(token);
        if (!hook.poolAuthorized(poolId)) revert PoolNotAuthorized();

        // Unused PoolConfig fields are intentionally ignored during guardrail validation.
        // forge-lint: disable-start(unused-return)
        (
            ,
            address quoteAsset,
            address creator,
            uint40 launchedAt,,,,,
            bool isTok0,
            VaultMode vaultMode,
            address dividendRewardAsset,
        ) = hook.poolConfigs(poolId);
        // forge-lint: disable-end(unused-return)

        if (quoteAsset != kntq) revert UnsupportedQuoteAsset();
        bool isDividendMode = vaultMode == VaultMode.HARD_ASSET_DIVIDEND || vaultMode == VaultMode.COMBO_50_50
            || vaultMode == VaultMode.POUR_SPLIT;
        if (isDividendMode && dividendRewardAsset != kntq) revert UnsupportedDividendAsset();
        if (creator == manager || creator == operator) revert SelfCreatedTokenForbidden();
        // Token age floor tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (isBuy && block.timestamp < uint256(launchedAt) + minTokenAgeSec) revert TokenTooYoung();

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        if (isTok0) {
            if (Currency.unwrap(c0) != token || Currency.unwrap(c1) != kntq) revert InvalidPoolKey();
        } else {
            if (Currency.unwrap(c0) != kntq || Currency.unwrap(c1) != token) revert InvalidPoolKey();
        }

        key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});
        tokenIsCurrency0 = isTok0;
    }

    function _checkTradeLimits(address token, bool isBuy, uint256 amountIn, uint256 tokenBalBefore) internal view {
        if (isBuy) {
            if (amountIn > tradingKntq) revert InsufficientTradingKntq();
            if (_openPositionIndexPlusOne[token] == 0 && openPositions.length >= MAX_OPEN_POSITIONS) {
                revert MaxOpenPositionsReached();
            }
            uint256 totalBookKntq = tradingKntq + totalOpenCostBasisKntq;
            if (positionCostBasisKntq[token] + amountIn > (totalBookKntq * maxTokenWeightBps) / BPS_DENOMINATOR) {
                revert MaxTokenWeightExceeded();
            }
        } else if (amountIn > positionTokenBalance[token] || amountIn > tokenBalBefore) {
            revert InsufficientTokenBalance();
        }
    }

    function _recordPostTradeAccounting(
        address token,
        bool isBuy,
        uint256 actualIn,
        uint256 actualOut,
        uint256 /* tokenBalBefore */
    )
        internal
    {
        if (isBuy) {
            tradingKntq -= actualIn;
            if (_openPositionIndexPlusOne[token] == 0) {
                openPositions.push(token);
                _openPositionIndexPlusOne[token] = openPositions.length;
            }
            positionTokenBalance[token] += actualOut;
            positionCostBasisKntq[token] += actualIn;
            totalOpenCostBasisKntq += actualIn;
            return;
        }

        tradingKntq += actualOut;
        uint256 prevTokBal = positionTokenBalance[token];
        uint256 newTokBal = prevTokBal - actualIn;
        positionTokenBalance[token] = newTokBal;
        uint256 prevCost = positionCostBasisKntq[token];
        uint256 costSold = newTokBal == 0 ? prevCost : Math.mulDiv(prevCost, actualIn, prevTokBal);
        positionCostBasisKntq[token] = prevCost - costSold;
        totalOpenCostBasisKntq -= costSold;
        if (newTokBal == 0) {
            _removeOpenPosition(token);
        }

        uint256 currentBookEquity = tradingKntq + totalOpenCostBasisKntq;
        uint256 dayStart = dayStartEquityKntq;
        if (
            dayStart > currentBookEquity
                && (dayStart - currentBookEquity) * BPS_DENOMINATOR >= dayStart * dailyDrawdownLimitBps
        ) {
            operatorPaused = true;
            // Emitted under `nonReentrant` after setting `operatorPaused`.
            // forge-lint: disable-next-line(reentrancy-events)
            emit OperatorPausedByDrawdown(dayStart, currentBookEquity, dailyDrawdownLimitBps);
        }
    }

    function _removeOpenPosition(address token) internal {
        uint256 idxPlusOne = _openPositionIndexPlusOne[token];
        if (idxPlusOne == 0) return;

        uint256 removeIdx = idxPlusOne - 1;
        uint256 lastIdx = openPositions.length - 1;
        if (removeIdx != lastIdx) {
            address moved = openPositions[lastIdx];
            openPositions[removeIdx] = moved;
            _openPositionIndexPlusOne[moved] = idxPlusOne;
        }
        openPositions.pop();
        delete _openPositionIndexPlusOne[token];
    }
}
