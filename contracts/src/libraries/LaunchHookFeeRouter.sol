// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {
    IDailyArena,
    IHardAssetDividendVault,
    IPourBuybackVault,
    IReferralVault,
    ISocialFeeVault,
    PendingCtoTakeover,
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
    using PoolIdLibrary for PoolKey;

    /// @dev Basis points denominator (`100%`).
    uint16 private constant BPS_DENOMINATOR = LaunchHookMath.BPS_DENOMINATOR;

    /// @dev Creator fee share routed to native `HYPE` holder dividends in `VaultMode.POUR_SPLIT` (`20%`).
    uint16 private constant POUR_SPLIT_DIVIDEND_BPS = LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS;

    /// @dev Creator fee share routed to marketing in `VaultMode.POUR_SPLIT` (`15%`).
    uint16 private constant POUR_SPLIT_MARKETING_BPS = LaunchHookMath.POUR_SPLIT_MARKETING_BPS;

    /// @dev Creator fee share routed to treasury in `VaultMode.POUR_SPLIT` (`15%`).
    uint16 private constant POUR_SPLIT_TREASURY_BPS = LaunchHookMath.POUR_SPLIT_TREASURY_BPS;

    /// @dev Creator fee share routed to `$POUR` buyback-and-burn in `VaultMode.POUR_SPLIT` (`50%`).
    uint16 private constant POUR_SPLIT_BURN_BPS = LaunchHookMath.POUR_SPLIT_BURN_BPS;

    /// @dev Duration after launch during which verified CTO pools receive the day-one arena ranking boost.
    uint256 private constant CTO_BOOST_DURATION = 1 days;

    /// @dev Minimum token age required before a native CTO takeover may be proposed.
    uint256 internal constant CTO_MIN_TOKEN_AGE = 7 days;

    /// @dev Mandatory public timelock before a proposed native CTO takeover can execute.
    uint256 internal constant CTO_TAKEOVER_TIMELOCK = 48 hours;

    /// @dev Cooldown enforced after a creator vetoes a native CTO proposal.
    uint256 internal constant CTO_VETO_COOLDOWN = 14 days;

    /// @dev Global maximum number of simultaneous active native CTO proposals across the launchpad.
    uint256 internal constant MAX_ACTIVE_CTO_PROPOSALS = 3;

    /// @dev Maximum recipient count permitted for `VaultMode.TEAM_CTO_SPLIT`.
    uint256 private constant MAX_TEAM_SPLITS = 5;

    /// @notice Immutable vault and protocol addresses forwarded from `LaunchHook` to external library calls.
    struct VaultTargets {
        IPoolManager poolManager;
        IReferralVault referralVault;
        ISocialFeeVault socialFeeVault;
        IHardAssetDividendVault dividendVault;
        IDailyArena dailyArena;
        IPourBuybackVault pourBuybackVault;
        address treasury;
        address zapRouter;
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

    /// @notice Mirror of `LaunchHook.PoolRegistered` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event PoolRegistered(
        PoolId indexed poolId,
        address indexed token,
        address indexed quoteAsset,
        address creator,
        uint16 totalFeeBps,
        VaultMode vaultMode
    );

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

    /// @notice Mirror of `LaunchHook.CtoTakeoverProposed` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event CtoTakeoverProposed(
        PoolId indexed poolId,
        address indexed token,
        address indexed previousCreator,
        address proposedLead,
        uint40 executableAt,
        SplitRecipient[] proposedSplits
    );

    /// @notice Mirror of `LaunchHook.CtoTakeoverVetoed` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event CtoTakeoverVetoed(
        PoolId indexed poolId, address indexed token, address indexed creator, uint40 cooldownUntil
    );

    /// @notice Mirror of `LaunchHook.CtoTakeoverCancelled` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event CtoTakeoverCancelled(PoolId indexed poolId, address indexed token, address indexed proposedLead);

    /// @notice Mirror of `LaunchHook.CtoTakeoverExecuted` emitted in `LaunchHook`'s log context via `DELEGATECALL`.
    event CtoTakeoverExecuted(
        PoolId indexed poolId,
        address indexed token,
        address indexed previousCreator,
        address newCreator,
        SplitRecipient[] newTeamSplits
    );

    /// @notice Validates and registers a newly launched pool configuration in `LaunchHook`'s storage context.
    function registerPool(
        PoolKey calldata key,
        PoolConfig calldata cfg,
        SplitRecipient[] calldata splits,
        mapping(PoolId => bool) storage poolAuthorized,
        mapping(PoolId => PoolConfig) storage poolConfigs,
        mapping(PoolId => PoolKey) storage poolKeys,
        mapping(address => PoolId) storage tokenToPoolId,
        mapping(PoolId => SplitRecipient[]) storage teamSplits
    ) external {
        PoolId poolId = key.toId();
        if (poolAuthorized[poolId]) revert PourErrors.AlreadyInitialized();
        if (address(key.hooks) != address(this)) revert PourErrors.PoolNotAuthorized();
        if (key.fee != 0) revert PourErrors.InvalidFeeTier();
        if (cfg.token == address(0) || cfg.creator == address(0)) revert PourErrors.ZeroAddress();
        if (PoolId.unwrap(tokenToPoolId[cfg.token]) != bytes32(0)) revert PourErrors.AlreadyInitialized();
        if (cfg.totalFeeBps != 100 && cfg.totalFeeBps != 200 && cfg.totalFeeBps != 300 && cfg.totalFeeBps != 500) {
            revert PourErrors.InvalidFeeTier();
        }

        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        if (c0 >= c1) revert PourErrors.PoolNotAuthorized();
        if (cfg.tokenIsCurrency0) {
            if (c0 != cfg.token || c1 != cfg.quoteAsset) revert PourErrors.PoolNotAuthorized();
        } else {
            if (c1 != cfg.token || c0 != cfg.quoteAsset) revert PourErrors.PoolNotAuthorized();
        }

        if (
            (cfg.vaultMode == VaultMode.X_HANDLE_SOCIAL || cfg.vaultMode == VaultMode.COMBO_50_50)
                && cfg.xHandleHash == bytes32(0)
        ) {
            revert PourErrors.ZeroAmount();
        }

        if (cfg.vaultMode == VaultMode.TEAM_CTO_SPLIT) {
            uint256 len = splits.length;
            if (len == 0 || len > MAX_TEAM_SPLITS) revert PourErrors.InvalidSplitBps();

            uint256 sumBps = 0;
            for (uint256 i; i < len; ++i) {
                // Bounded (`<= MAX_TEAM_SPLITS`) launch validation must revert atomically on bad split entries.
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (splits[i].account == address(0)) revert PourErrors.ZeroAddress();
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (splits[i].bps == 0) revert PourErrors.InvalidSplitBps();
                sumBps += splits[i].bps;
                teamSplits[poolId].push(splits[i]);
            }
            if (sumBps != BPS_DENOMINATOR) revert PourErrors.InvalidSplitBps();
        }

        if (cfg.vaultMode == VaultMode.POUR_SPLIT) {
            if (cfg.quoteAsset == address(0) || cfg.dividendRewardAsset != cfg.quoteAsset) {
                revert PourErrors.AssetNotRewardEnabled();
            }
            if (splits.length != 2) revert PourErrors.InvalidSplitBps();
            if (splits[0].account == address(0) || splits[1].account == address(0)) {
                revert PourErrors.ZeroAddress();
            }
            if (splits[0].account == splits[1].account) {
                revert PourErrors.InvalidSplitBps();
            }
            if (
                splits[0].bps != POUR_SPLIT_MARKETING_BPS || splits[1].bps != POUR_SPLIT_TREASURY_BPS
                    || uint256(POUR_SPLIT_BURN_BPS) + POUR_SPLIT_DIVIDEND_BPS + splits[0].bps + splits[1].bps
                        != BPS_DENOMINATOR
            ) {
                revert PourErrors.InvalidSplitBps();
            }
            teamSplits[poolId].push(splits[0]);
            teamSplits[poolId].push(splits[1]);
        }

        PoolConfig memory storedCfg = cfg;
        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        storedCfg.launchedAt = uint40(block.timestamp);

        poolAuthorized[poolId] = true;
        poolConfigs[poolId] = storedCfg;
        poolKeys[poolId] = key;
        tokenToPoolId[cfg.token] = poolId;

        // State is committed before emitting; no untrusted external calls occur in `registerPool`.
        // forge-lint: disable-next-line(reentrancy-events)
        emit PoolRegistered(poolId, cfg.token, cfg.quoteAsset, cfg.creator, cfg.totalFeeBps, cfg.vaultMode);
    }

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
        mapping(address => mapping(address => uint256)) storage pendingReferralFees,
        mapping(address => uint256) storage pendingArenaAssetPot
    ) external {
        address quoteAsset = cfg.quoteAsset;
        bool isNativeHype = (quoteAsset == address(0));
        (address referrer, address payer) = LaunchHookMath.decodeSwapParties(hookData, p.sender, targets.zapRouter);
        // 24-hour day-one CTO boost window tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        bool isCtoDayOne = cfg.isCto && block.timestamp < uint256(cfg.launchedAt) + CTO_BOOST_DURATION;
        uint256 buyQuoteVolume = p.isBuyingMeme ? p.grossQuoteVolume : 0;

        if (p.totalFee == 0) {
            if (isNativeHype) {
                targets.dailyArena.recordHypeSwap{value: 0}(
                    cfg.token, payer, referrer, buyQuoteVolume, 0, 0, isCtoDayOne
                );
            } else {
                targets.dailyArena
                    .recordAssetSwap(quoteAsset, cfg.token, payer, referrer, buyQuoteVolume, 0, 0, isCtoDayOne);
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
                targets.dailyArena.recordHypeSwap{value: s.arenaTotal}(
                    cfg.token, payer, referrer, buyQuoteVolume, s.protocolFee, s.arenaTotal, isCtoDayOne
                );
            } else {
                _callVault(
                    address(targets.dailyArena),
                    quoteAsset,
                    s.arenaTotal,
                    abi.encodeCall(
                        IDailyArena.recordAssetSwap,
                        (
                            quoteAsset,
                            cfg.token,
                            payer,
                            referrer,
                            buyQuoteVolume,
                            s.protocolFee,
                            s.arenaTotal,
                            isCtoDayOne
                        )
                    )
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
            targets.dailyArena.recordHypeSwap{value: 0}(
                cfg.token, payer, referrer, buyQuoteVolume, s.protocolFee, 0, isCtoDayOne
            );
            if (s.arenaTotal > 0) {
                pendingArenaPot[block.timestamp / 1 days] += s.arenaTotal;
            }
        } else {
            targets.dailyArena
                .recordAssetSwap(quoteAsset, cfg.token, payer, referrer, buyQuoteVolume, s.protocolFee, 0, isCtoDayOne);
            if (s.arenaTotal > 0) {
                pendingArenaAssetPot[quoteAsset] += s.arenaTotal;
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
            if (msg.value != amount) revert PourErrors.ValueMismatch();
            tokenBuybackPending[token][address(0)] += amount;
            credited = amount;
        } else {
            if (msg.value != 0) revert PourErrors.ValueMismatch();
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
        _disburseTeamFees(msg.sender, asset, teamClaimable);
    }

    /// @notice Permissionlessly pushes `account`'s accrued team/CTO split or protocol treasury fees in `asset`.
    function pushTeamFees(
        address account,
        address asset,
        mapping(address => mapping(address => uint256)) storage teamClaimable
    ) external {
        if (account == address(0)) revert PourErrors.ZeroAddress();
        _disburseTeamFees(account, asset, teamClaimable);
    }

    function _disburseTeamFees(
        address account,
        address asset,
        mapping(address => mapping(address => uint256)) storage teamClaimable
    ) internal {
        uint256 amount = teamClaimable[account][asset];
        if (amount == 0) revert PourErrors.NothingToClaim();

        teamClaimable[account][asset] = 0;
        // Called under `LaunchHook.claimTeamFees` / `pushTeamFees` `nonReentrant`; state zeroed before transfer (CEI).
        // forge-lint: disable-next-line(reentrancy-events)
        emit TeamFeesClaimed(account, asset, amount);

        if (asset == address(0)) {
            (bool ok,) = account.call{value: amount}("");
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            IERC20(asset).safeTransfer(account, amount);
        }
    }

    /*//////////////////////////////////////////////////////////////
                       NATIVE CTO TAKEOVER LIFECYCLE
    //////////////////////////////////////////////////////////////*/

    /// @notice Validates and records a timelocked native CTO takeover proposal in `LaunchHook`'s storage context.
    function proposeCtoTakeover(
        address token,
        address newCtoLead,
        SplitRecipient[] calldata newTeamSplits,
        uint256 activeCount,
        mapping(address => PoolId) storage tokenToPoolId,
        mapping(PoolId => bool) storage poolAuthorized,
        mapping(PoolId => PoolConfig) storage poolConfigs,
        mapping(PoolId => PendingCtoTakeover) storage pendingCtoTakeovers,
        mapping(PoolId => SplitRecipient[]) storage pendingCtoSplits,
        mapping(PoolId => uint40) storage ctoVetoCooldownUntil
    ) external {
        PoolId id = tokenToPoolId[token];
        if (!poolAuthorized[id]) revert PourErrors.PoolNotAuthorized();

        PoolConfig storage cfg = poolConfigs[id];
        if (cfg.vaultMode == VaultMode.POUR_SPLIT) revert PourErrors.InvalidVaultMode();
        if (newCtoLead == address(0)) revert PourErrors.ZeroAddress();
        if (newCtoLead == cfg.creator) revert PourErrors.InvalidTeamSplit();
        // 7-day age, 14-day cooldown, and 48-hour timelock tolerate minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < uint256(cfg.launchedAt) + CTO_MIN_TOKEN_AGE) revert PourErrors.CtoTooEarly();
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < uint256(ctoVetoCooldownUntil[id])) revert PourErrors.CtoVetoCooldownActive();
        if (pendingCtoTakeovers[id].active) revert PourErrors.CtoAlreadyPending();
        if (activeCount >= MAX_ACTIVE_CTO_PROPOSALS) revert PourErrors.CtoProposalLimitReached();

        if (cfg.vaultMode == VaultMode.TEAM_CTO_SPLIT) {
            uint256 len = newTeamSplits.length;
            if (len == 0 || len > MAX_TEAM_SPLITS) revert PourErrors.InvalidSplitBps();

            uint256 sumBps = 0;
            for (uint256 i; i < len; ++i) {
                address account = newTeamSplits[i].account;
                uint16 bps = newTeamSplits[i].bps;
                // Bounded (`<= MAX_TEAM_SPLITS`) proposal validation must revert atomically on bad split entries.
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (account == address(0)) revert PourErrors.ZeroAddress();
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (bps == 0) revert PourErrors.InvalidSplitBps();
                for (uint256 j; j < i; ++j) {
                    // forge-lint: disable-next-line(require-revert-in-loop)
                    if (newTeamSplits[j].account == account) revert PourErrors.InvalidTeamSplit();
                }
                sumBps += bps;
                pendingCtoSplits[id].push(newTeamSplits[i]);
            }
            if (sumBps != BPS_DENOMINATOR) revert PourErrors.InvalidSplitBps();
        } else if (newTeamSplits.length != 0) {
            revert PourErrors.InvalidTeamSplit();
        }

        // uint40 unix timestamps will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint40 proposedAt = uint40(block.timestamp);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint40 executableAt = uint40(block.timestamp + CTO_TAKEOVER_TIMELOCK);
        pendingCtoTakeovers[id] = PendingCtoTakeover({
            proposedLead: newCtoLead, proposedAt: proposedAt, executableAt: executableAt, active: true
        });

        // State is committed before emitting; no untrusted external calls occur in `proposeCtoTakeover`.
        // forge-lint: disable-next-line(reentrancy-events)
        emit CtoTakeoverProposed(id, token, cfg.creator, newCtoLead, executableAt, newTeamSplits);
    }

    /// @notice Lets the current pool creator veto an active CTO proposal and enforce a 14-day cooldown.
    function vetoCtoTakeover(
        address token,
        mapping(address => PoolId) storage tokenToPoolId,
        mapping(PoolId => bool) storage poolAuthorized,
        mapping(PoolId => PoolConfig) storage poolConfigs,
        mapping(PoolId => PendingCtoTakeover) storage pendingCtoTakeovers,
        mapping(PoolId => SplitRecipient[]) storage pendingCtoSplits,
        mapping(PoolId => uint40) storage ctoVetoCooldownUntil
    ) external {
        PoolId id = tokenToPoolId[token];
        if (!poolAuthorized[id]) revert PourErrors.PoolNotAuthorized();
        if (msg.sender != poolConfigs[id].creator) revert PourErrors.Unauthorized();
        if (!pendingCtoTakeovers[id].active) revert PourErrors.NoPendingCto();

        delete pendingCtoTakeovers[id];
        delete pendingCtoSplits[id];

        // uint40 unix timestamp will not overflow for >34,000 years.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint40 cooldownUntil = uint40(block.timestamp + CTO_VETO_COOLDOWN);
        ctoVetoCooldownUntil[id] = cooldownUntil;

        // State is committed before emitting; no untrusted external calls occur in `vetoCtoTakeover`.
        // forge-lint: disable-next-line(reentrancy-events)
        emit CtoTakeoverVetoed(id, token, msg.sender, cooldownUntil);
    }

    /// @notice Lets governance cancel an active CTO proposal without triggering the veto cooldown.
    function cancelCtoTakeover(
        address token,
        mapping(address => PoolId) storage tokenToPoolId,
        mapping(PoolId => bool) storage poolAuthorized,
        mapping(PoolId => PendingCtoTakeover) storage pendingCtoTakeovers,
        mapping(PoolId => SplitRecipient[]) storage pendingCtoSplits
    ) external {
        PoolId id = tokenToPoolId[token];
        if (!poolAuthorized[id]) revert PourErrors.PoolNotAuthorized();
        if (!pendingCtoTakeovers[id].active) revert PourErrors.NoPendingCto();

        address proposedLead = pendingCtoTakeovers[id].proposedLead;
        delete pendingCtoTakeovers[id];
        delete pendingCtoSplits[id];

        // State is committed before emitting; no untrusted external calls occur in `cancelCtoTakeover`.
        // forge-lint: disable-next-line(reentrancy-events)
        emit CtoTakeoverCancelled(id, token, proposedLead);
    }

    /// @notice Applies a matured CTO proposal after `LaunchHook` flushes any pre-CTO deferred Mode 4 fees.
    function executeCtoTakeover(
        PoolId id,
        address token,
        PoolConfig storage cfg,
        PendingCtoTakeover storage pending,
        mapping(PoolId => SplitRecipient[]) storage teamSplits,
        mapping(PoolId => SplitRecipient[]) storage pendingCtoSplits
    ) external {
        address previousCreator = cfg.creator;
        address newCreator = pending.proposedLead;
        cfg.creator = newCreator;
        cfg.isCto = true;

        SplitRecipient[] memory appliedSplits;
        if (cfg.vaultMode == VaultMode.TEAM_CTO_SPLIT) {
            SplitRecipient[] storage nextSplits = pendingCtoSplits[id];
            uint256 len = nextSplits.length;
            appliedSplits = new SplitRecipient[](len);
            delete teamSplits[id];
            for (uint256 i; i < len; ++i) {
                SplitRecipient memory s = nextSplits[i];
                appliedSplits[i] = s;
                teamSplits[id].push(s);
            }
        }

        delete pendingCtoSplits[id];
        pending.proposedLead = address(0);
        pending.proposedAt = 0;
        pending.executableAt = 0;
        pending.active = false;

        // Caller (`LaunchHook.executeCtoTakeover`) is guarded by `nonReentrant` and flushes deferred fees first.
        // forge-lint: disable-next-line(reentrancy-events)
        emit CtoTakeoverExecuted(id, token, previousCreator, newCreator, appliedSplits);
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
        } else if (amount == 0) {
            (ok, ret) = target.call(callData);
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
