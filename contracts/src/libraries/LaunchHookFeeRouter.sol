// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {
    IDailyArena,
    IHardAssetDividendVault,
    IPourBuybackVault,
    IReferralVault,
    ISocialFeeVault,
    PoolConfig,
    SplitRecipient,
    VaultMode
} from "../interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "./LaunchHookMath.sol";
import {PourErrors} from "./PourErrors.sol";

/// @title LaunchHookFeeRouter
/// @notice External delegatecall library handling swap fee capture, ERC-6909 deferral, and vault dispatch for `LaunchHook`.
/// @dev Executes via `DELEGATECALL` in `LaunchHook`'s storage and `address(this)` context so all vault `msg.sender` checks
///      and storage slot layouts remain unchanged while keeping `LaunchHook` well below the EIP-170 runtime size limit.
library LaunchHookFeeRouter {
    using SafeERC20 for IERC20;
    using CurrencyLibrary for Currency;

    /// @dev Basis points denominator (`100%`).
    uint16 private constant BPS_DENOMINATOR = 10_000;

    /// @dev Creator fee share routed to native `HYPE` holder dividends in `VaultMode.POUR_SPLIT` (`20%`).
    uint16 private constant POUR_SPLIT_DIVIDEND_BPS = 2000;

    /// @dev Duration after launch during which verified CTO pools receive the day-one arena ranking boost.
    uint256 private constant CTO_BOOST_DURATION = 1 days;

    /// @notice Immutable vault and protocol addresses forwarded from `LaunchHook` to external library calls.
    struct VaultTargets {
        IPoolManager poolManager;
        IReferralVault referralVault;
        ISocialFeeVault socialFeeVault;
        IHardAssetDividendVault dividendVault;
        IDailyArena dailyArena;
        IPourBuybackVault pourBuybackVault;
        address treasury;
    }

    /// @notice Swap fee capture parameters passed from `LaunchHook.beforeSwap` / `afterSwap`.
    struct CaptureParams {
        PoolId poolId;
        Currency quoteCurrency;
        address sender;
        bool isBuyingMeme;
        uint256 grossQuoteVolume;
        uint256 totalFee;
        uint16 effectiveFeeBps;
    }

    /// @notice Mirror of `LaunchHook.SwapFeeRouted` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event SwapFeeRouted(
        PoolId indexed poolId,
        address indexed quoteAsset,
        uint256 totalFee,
        uint256 protocolFee,
        uint256 sniperExcess,
        uint256 creatorFee,
        address referrer
    );

    /// @notice Mirror of `LaunchHook.SwapFeeDeferred` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event SwapFeeDeferred(PoolId indexed poolId, address indexed quoteAsset, uint256 totalFee, address referrer);

    /// @notice Mirror of `LaunchHook.TokenBuybackAccrued` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event TokenBuybackAccrued(
        address indexed token, address indexed quoteAsset, address indexed sender, uint256 amount
    );

    /// @notice Mirror of `LaunchHook.TeamFeesClaimed` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event TeamFeesClaimed(address indexed recipient, address indexed asset, uint256 amount);

    /// @notice Captures `totalFee` physically via `take` when `PoolManager` holds sufficient balance, otherwise mints
    ///         ERC-6909 claims into `O(1)` isolated buckets.
    function captureAndRouteFee(
        VaultTargets memory targets,
        CaptureParams memory p,
        PoolConfig storage cfg,
        bytes calldata hookData,
        mapping(PoolId => SplitRecipient[]) storage teamSplits,
        mapping(address => mapping(address => uint256)) storage teamClaimable,
        mapping(address => mapping(address => uint256)) storage tokenBuybackPending,
        mapping(PoolId => uint256) storage pendingPoolCreatorFees,
        mapping(address => uint256) storage pendingPourFees,
        mapping(address => uint256) storage pendingTreasuryFees,
        mapping(uint256 => uint256) storage pendingArenaPot,
        mapping(address => mapping(address => uint256)) storage pendingReferralFees
    ) external {
        address quoteAsset = cfg.quoteAsset;
        bool isNativeHype = (quoteAsset == address(0));
        // solhint-disable-next-line avoid-tx-origin
        address referrer = LaunchHookMath.decodeReferrer(hookData, p.sender, tx.origin);
        // 24-hour day-one CTO boost window tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        bool isCtoDayOne = cfg.isCto && block.timestamp < uint256(cfg.launchedAt) + CTO_BOOST_DURATION;
        uint256 buyQuoteVolume = p.isBuyingMeme ? p.grossQuoteVolume : 0;

        if (p.totalFee == 0) {
            if (isNativeHype) {
                // solhint-disable-next-line avoid-tx-origin
                targets.dailyArena.recordHypeSwap{value: 0}(
                    cfg.token, tx.origin, referrer, buyQuoteVolume, 0, 0, isCtoDayOne
                );
            }
            return;
        }

        LaunchHookMath.FeeSplits memory s =
            LaunchHookMath.computeSplits(p.totalFee, p.effectiveFeeBps, cfg.totalFeeBps, isNativeHype, referrer);

        if (p.quoteCurrency.balanceOf(address(targets.poolManager)) >= p.totalFee) {
            targets.poolManager.take(p.quoteCurrency, address(this), p.totalFee);

            if (s.treasuryCut > 0) {
                teamClaimable[targets.treasury][quoteAsset] += s.treasuryCut;
            }
            if (s.actualRefCut > 0) {
                _creditReferral(targets.referralVault, referrer, quoteAsset, s.actualRefCut);
            }
            if (isNativeHype) {
                // solhint-disable-next-line avoid-tx-origin
                targets.dailyArena.recordHypeSwap{value: s.arenaTotal}(
                    cfg.token, tx.origin, referrer, buyQuoteVolume, s.protocolFee, s.arenaTotal, isCtoDayOne
                );
            }
            if (s.pourCut > 0) {
                _accruePourBuyback(targets.pourBuybackVault, quoteAsset, s.pourCut);
            }
            if (s.creatorFee > 0) {
                _routeCreatorFee(
                    targets,
                    p.poolId,
                    cfg,
                    uint8(cfg.vaultMode),
                    quoteAsset,
                    s.creatorFee,
                    teamSplits,
                    teamClaimable,
                    tokenBuybackPending
                );
            }

            // Invoked strictly inside `PoolManager` lock; swap fee routing event follows vault settlement.
            // forge-lint: disable-next-line(reentrancy-events)
            emit SwapFeeRouted(p.poolId, quoteAsset, p.totalFee, s.protocolFee, s.sniperExcess, s.creatorFee, referrer);
            return;
        }

        // Flash-accounting fallback: mint ERC-6909 claims into O(1) isolated buckets.
        targets.poolManager.mint(address(this), p.quoteCurrency.toId(), p.totalFee);

        if (isNativeHype) {
            // Record buyer, volume, referrer, and protocol fee synchronously in the exact swap UTC epoch.
            // solhint-disable-next-line avoid-tx-origin
            targets.dailyArena.recordHypeSwap{value: 0}(
                cfg.token, tx.origin, referrer, buyQuoteVolume, s.protocolFee, 0, isCtoDayOne
            );
            if (s.arenaTotal > 0) {
                pendingArenaPot[block.timestamp / 1 days] += s.arenaTotal;
            }
        }
        if (s.treasuryCut > 0) {
            pendingTreasuryFees[quoteAsset] += s.treasuryCut;
        }
        if (s.actualRefCut > 0) {
            pendingReferralFees[referrer][quoteAsset] += s.actualRefCut;
        }
        if (s.pourCut > 0) {
            pendingPourFees[quoteAsset] += s.pourCut;
        }
        if (s.creatorFee > 0) {
            pendingPoolCreatorFees[p.poolId] += s.creatorFee;
        }

        // Invoked strictly inside `PoolManager` lock; deferred fee accounting is committed before emitting.
        // forge-lint: disable-next-line(reentrancy-events)
        emit SwapFeeDeferred(p.poolId, quoteAsset, p.totalFee, referrer);
    }

    /// @notice Routes creator fee according to the pool's immutable `VaultMode`.
    function routeCreatorFee(
        VaultTargets memory targets,
        PoolId poolId,
        PoolConfig storage cfg,
        uint8 mode,
        address quoteAsset,
        uint256 creatorFee,
        mapping(PoolId => SplitRecipient[]) storage teamSplits,
        mapping(address => mapping(address => uint256)) storage teamClaimable,
        mapping(address => mapping(address => uint256)) storage tokenBuybackPending
    ) external {
        _routeCreatorFee(
            targets, poolId, cfg, mode, quoteAsset, creatorFee, teamSplits, teamClaimable, tokenBuybackPending
        );
    }

    /// @notice Dispatches a vault fee call with native `HYPE` or a bounded approve-call-reset cycle for ERC-20 quotes.
    function callVault(address target, address quoteAsset, uint256 amount, bytes memory callData) external {
        _callVault(target, quoteAsset, amount, callData);
    }

    /// @notice Accrues quote funds toward a launched token's keeper-clipped buyback-and-burn balance.
    function accrueTokenBuyback(
        address token,
        address quoteAsset,
        uint256 amount,
        mapping(address => PoolId) storage tokenToPoolId,
        mapping(PoolId => bool) storage poolAuthorized,
        mapping(PoolId => PoolConfig) storage poolConfigs,
        mapping(address => mapping(address => uint256)) storage tokenBuybackPending
    ) external {
        PoolId poolId = tokenToPoolId[token];
        if (PoolId.unwrap(poolId) == bytes32(0) || !poolAuthorized[poolId]) revert PourErrors.PoolNotAuthorized();

        PoolConfig storage cfg = poolConfigs[poolId];
        if (cfg.quoteAsset != quoteAsset) revert PourErrors.PoolNotAuthorized();
        if (amount == 0) revert PourErrors.ZeroAmount();

        uint256 credited;
        if (quoteAsset == address(0)) {
            if (msg.value != amount) revert PourErrors.ZeroAmount();
            tokenBuybackPending[token][address(0)] += amount;
            credited = amount;
        } else {
            if (msg.value != 0) revert PourErrors.ZeroAmount();
            uint256 balBefore = IERC20(quoteAsset).balanceOf(address(this));
            IERC20(quoteAsset).safeTransferFrom(msg.sender, address(this), amount);
            credited = IERC20(quoteAsset).balanceOf(address(this)) - balBefore;
            if (credited == 0) revert PourErrors.ZeroAmount();
            tokenBuybackPending[token][quoteAsset] += credited;
        }

        // Called under `LaunchHook.accrueTokenBuyback` `nonReentrant`; balance delta must be measured first.
        // forge-lint: disable-next-line(reentrancy-events)
        emit TokenBuybackAccrued(token, quoteAsset, msg.sender, credited);
    }

    /// @notice Pull-claims `msg.sender`'s accrued team/CTO split or protocol treasury fees in `asset`.
    function claimTeamFees(address asset, mapping(address => mapping(address => uint256)) storage teamClaimable)
        external
    {
        uint256 amount = teamClaimable[msg.sender][asset];
        if (amount == 0) revert PourErrors.NothingToClaim();

        teamClaimable[msg.sender][asset] = 0;
        // Called under `LaunchHook.claimTeamFees` `nonReentrant`; state zeroed before transfer (CEI).
        // forge-lint: disable-next-line(reentrancy-events)
        emit TeamFeesClaimed(msg.sender, asset, amount);

        if (asset == address(0)) {
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            IERC20(asset).safeTransfer(msg.sender, amount);
        }
    }

    function _routeCreatorFee(
        VaultTargets memory targets,
        PoolId poolId,
        PoolConfig storage cfg,
        uint8 mode,
        address quoteAsset,
        uint256 creatorFee,
        mapping(PoolId => SplitRecipient[]) storage teamSplits,
        mapping(address => mapping(address => uint256)) storage teamClaimable,
        mapping(address => mapping(address => uint256)) storage tokenBuybackPending
    ) internal {
        if (mode == uint8(VaultMode.HARD_ASSET_DIVIDEND)) {
            _accrueDividend(targets.dividendVault, cfg.token, quoteAsset, creatorFee);
        } else if (mode == uint8(VaultMode.X_HANDLE_SOCIAL)) {
            _creditSocial(targets.socialFeeVault, cfg.token, cfg.xHandleHash, quoteAsset, creatorFee);
        } else if (mode == uint8(VaultMode.COMBO_50_50)) {
            uint256 socialHalf = creatorFee / 2;
            uint256 dividendHalf = creatorFee - socialHalf;
            if (socialHalf > 0) {
                _creditSocial(targets.socialFeeVault, cfg.token, cfg.xHandleHash, quoteAsset, socialHalf);
            }
            if (dividendHalf > 0) {
                _accrueDividend(targets.dividendVault, cfg.token, quoteAsset, dividendHalf);
            }
        } else if (mode == uint8(VaultMode.BUYBACK_BURN)) {
            tokenBuybackPending[cfg.token][quoteAsset] += creatorFee;
        } else if (mode == uint8(VaultMode.TEAM_CTO_SPLIT)) {
            SplitRecipient[] storage splits = teamSplits[poolId];
            uint256 len = splits.length;
            uint256 distributed = 0;
            for (uint256 i; i < len; ++i) {
                uint256 share = (creatorFee * splits[i].bps) / BPS_DENOMINATOR;
                if (share > 0) {
                    teamClaimable[splits[i].account][quoteAsset] += share;
                    distributed += share;
                }
            }
            uint256 remainder = creatorFee - distributed;
            if (remainder > 0) {
                teamClaimable[splits[0].account][quoteAsset] += remainder;
            }
        } else if (mode == uint8(VaultMode.POUR_SPLIT)) {
            SplitRecipient[] storage splits = teamSplits[poolId];
            uint256 dividendCut = (creatorFee * POUR_SPLIT_DIVIDEND_BPS) / BPS_DENOMINATOR;
            uint256 marketingCut = (creatorFee * splits[0].bps) / BPS_DENOMINATOR;
            uint256 treasuryCut = (creatorFee * splits[1].bps) / BPS_DENOMINATOR;
            uint256 burnCut = creatorFee - dividendCut - marketingCut - treasuryCut;

            if (burnCut > 0) {
                _accruePourBuyback(targets.pourBuybackVault, quoteAsset, burnCut);
            }
            if (dividendCut > 0) {
                _accrueDividend(targets.dividendVault, cfg.token, quoteAsset, dividendCut);
            }
            if (marketingCut > 0) {
                teamClaimable[splits[0].account][quoteAsset] += marketingCut;
            }
            if (treasuryCut > 0) {
                teamClaimable[splits[1].account][quoteAsset] += treasuryCut;
            }
        } else {
            revert PourErrors.InvalidVaultMode();
        }
    }

    function _creditReferral(IReferralVault referralVault, address referrer, address quoteAsset, uint256 amount)
        internal
    {
        _callVault(
            address(referralVault),
            quoteAsset,
            amount,
            abi.encodeCall(IReferralVault.credit, (referrer, quoteAsset, amount))
        );
    }

    function _accruePourBuyback(IPourBuybackVault pourBuybackVault, address quoteAsset, uint256 amount) internal {
        _callVault(
            address(pourBuybackVault),
            quoteAsset,
            amount,
            abi.encodeCall(IPourBuybackVault.accrueFee, (quoteAsset, amount))
        );
    }

    function _accrueDividend(IHardAssetDividendVault dividendVault, address token, address quoteAsset, uint256 amount)
        internal
    {
        _callVault(
            address(dividendVault),
            quoteAsset,
            amount,
            abi.encodeCall(IHardAssetDividendVault.accrueQuote, (token, amount))
        );
    }

    function _creditSocial(
        ISocialFeeVault socialFeeVault,
        address token,
        bytes32 handleHash,
        address quoteAsset,
        uint256 amount
    ) internal {
        _callVault(
            address(socialFeeVault),
            quoteAsset,
            amount,
            abi.encodeCall(ISocialFeeVault.credit, (token, handleHash, quoteAsset, amount))
        );
    }

    function _callVault(address target, address quoteAsset, uint256 amount, bytes memory callData) internal {
        bool ok;
        bytes memory ret;
        if (quoteAsset == address(0)) {
            (ok, ret) = target.call{value: amount}(callData);
        } else {
            IERC20(quoteAsset).forceApprove(target, amount);
            (ok, ret) = target.call(callData);
            if (ok) {
                IERC20(quoteAsset).forceApprove(target, 0);
            }
        }
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}
