// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {
    BeforeSwapDelta,
    BeforeSwapDeltaLibrary,
    toBeforeSwapDelta
} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {
    AssetConfig,
    IAssetRegistry,
    IDailyArena,
    IHardAssetDividendVault,
    ILaunchHook,
    IPourBuybackVault,
    IReferralVault,
    ISocialFeeVault,
    PoolConfig,
    SplitRecipient,
    VaultMode
} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title LaunchHook
/// @notice Direct-to-pool Uniswap V4 hook enforcing launch registration, permanent LP lock, and quote-only fee routing.
/// @dev Permanently omits any liquidity removal or administrative withdrawal/sweep function.
contract LaunchHook is IHooks, ILaunchHook, IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using PoolIdLibrary for PoolKey;
    using CurrencyLibrary for Currency;

    /// @notice Flat protocol fee charged on every swap in basis points (`0.40%`).
    uint16 public constant PROTOCOL_FEE_BPS = 40;

    /// @notice Portion of `PROTOCOL_FEE_BPS` routed to instant on-chain referral kickbacks (`25%` of protocol fee).
    uint16 public constant REFERRAL_BPS = 10;

    /// @notice Portion of `PROTOCOL_FEE_BPS` routed to the daily native `HYPE` arena (`15%` of protocol fee).
    uint16 public constant ARENA_BPS = 6;

    /// @notice Portion of `PROTOCOL_FEE_BPS` routed to `$POUR` protocol buyback-and-burn (`35%` of protocol fee).
    uint16 public constant POUR_BUYBACK_BPS = 14;

    /// @notice Portion of `PROTOCOL_FEE_BPS` routed to the protocol treasury (`25%` of protocol fee).
    uint16 public constant TREASURY_BPS = 10;

    /// @notice Creator fee share routed to `$POUR` buyback-and-burn in `VaultMode.POUR_SPLIT` (`50%`).
    uint16 public constant POUR_SPLIT_BURN_BPS = 5000;

    /// @notice Creator fee share routed to native `HYPE` holder dividends in `VaultMode.POUR_SPLIT` (`20%`).
    uint16 public constant POUR_SPLIT_DIVIDEND_BPS = 2000;

    /// @notice Creator fee share routed to the marketing wallet in `VaultMode.POUR_SPLIT` (`15%`).
    uint16 public constant POUR_SPLIT_MARKETING_BPS = 1500;

    /// @notice Creator fee share routed to the treasury wallet in `VaultMode.POUR_SPLIT` (`15%`).
    uint16 public constant POUR_SPLIT_TREASURY_BPS = 1500;

    /// @notice Initial anti-sniper buy fee in basis points at `t = 0` (`99%`).
    uint16 public constant SNIPER_START_FEE_BPS = 9900;

    /// @notice Linear anti-sniper decay window in seconds (15 minutes).
    uint256 public constant SNIPER_DECAY_DURATION = 900;

    /// @notice Duration after launch during which verified CTO pools receive the day-one arena ranking boost.
    uint256 public constant CTO_BOOST_DURATION = 1 days;

    /// @notice Canonical burn address receiving all bought-back meme tokens.
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @dev Basis points denominator (`100%`).
    uint16 private constant BPS_DENOMINATOR = 10_000;

    /// @dev Maximum recipient count permitted for `VaultMode.TEAM_CTO_SPLIT`.
    uint256 private constant MAX_TEAM_SPLITS = 5;

    /// @dev Internal action discriminator for `PoolManager.unlock` callbacks.
    enum CallbackAction {
        ADD_LIQUIDITY,
        TOKEN_BUYBACK,
        REDEEM_CLAIM
    }

    /// @dev Computed exact wei split of a swap fee across every protocol, sniper, and creator destination.
    struct FeeSplits {
        uint256 protocolFee;
        uint256 sniperExcess;
        uint256 creatorFee;
        uint256 treasuryCut;
        uint256 actualRefCut;
        uint256 arenaTotal;
        uint256 pourCut;
    }

    /// @notice Canonical Uniswap V4 `PoolManager`.
    IPoolManager public immutable poolManager;

    /// @notice Canonical asset registry supplying quote clip bounds and cooldowns.
    IAssetRegistry public immutable assetRegistry;

    /// @notice Instant pull-claim referral escrow vault.
    IReferralVault public immutable referralVault;

    /// @notice X-handle creator fee escrow vault.
    ISocialFeeVault public immutable socialFeeVault;

    /// @notice Hard-asset dividend distribution vault.
    IHardAssetDividendVault public immutable dividendVault;

    /// @notice Daily 24-hour native `HYPE` buyback leaderboard arena.
    IDailyArena public immutable dailyArena;

    /// @notice Perpetual `$POUR` protocol buyback-and-burn accumulator.
    IPourBuybackVault public immutable pourBuybackVault;

    /// @notice Immutable protocol treasury wallet receiving pull-claimable treasury fees.
    address public immutable treasury;

    /// @notice Immutable deployer authorized to bind `launchFactory` strictly once.
    address public immutable deployer;

    /// @notice Active governance address authorized to rotate `keeper` and transfer governance.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Authorized keeper executing clipped token buyback-and-burns.
    address public keeper;

    /// @notice Canonical `LaunchFactory` authorized to register pools, toggle dev-buy bypass, and lock initial LP.
    address public launchFactory;

    /// @notice Pool configuration keyed by Uniswap V4 `PoolId`.
    mapping(PoolId poolId => PoolConfig) public poolConfigs;

    /// @notice Uniswap V4 `PoolKey` stored per registered `PoolId`.
    mapping(PoolId poolId => PoolKey) public poolKeys;

    /// @notice Reverse lookup from launched `MemeToken` clone address to its authorized `PoolId`.
    mapping(address token => PoolId) public tokenToPoolId;

    /// @notice True for every pool registered via `launchFactory`.
    mapping(PoolId poolId => bool) public poolAuthorized;

    /// @notice Temporary bypass toggled exclusively by `launchFactory` during atomic launch developer buys.
    mapping(PoolId poolId => bool) public devBuyBypass;

    /// @dev Fee split recipients per pool (`VaultMode.TEAM_CTO_SPLIT` and `VaultMode.POUR_SPLIT`).
    mapping(PoolId poolId => SplitRecipient[]) private _teamSplits;

    /// @notice Pull-claimable fee balances for split recipients (`TEAM_CTO_SPLIT`, `POUR_SPLIT`) and the protocol treasury.
    mapping(address recipient => mapping(address asset => uint256)) public teamClaimable;

    /// @notice Pending quote balances accrued for keeper-clipped token buyback-and-burn.
    mapping(address token => mapping(address quoteAsset => uint256)) public tokenBuybackPending;

    /// @notice Timestamp of the most recent buyback-and-burn clip per token.
    mapping(address token => uint40) public lastTokenBuybackAt;

    /// @notice Cumulative meme tokens verified delivered to `DEAD_ADDRESS` per token.
    mapping(address token => uint256) public totalTokenBurned;

    /// @notice Deferred ERC-6909 creator fee balance per pool awaiting isolated flush.
    mapping(PoolId poolId => uint256) public pendingPoolCreatorFees;

    /// @notice Deferred ERC-6909 protocol buyback fee balance per quote asset awaiting isolated flush.
    mapping(address quoteAsset => uint256) public pendingPourFees;

    /// @notice Deferred ERC-6909 treasury fee balance per quote asset awaiting isolated flush.
    mapping(address quoteAsset => uint256) public pendingTreasuryFees;

    /// @notice Deferred ERC-6909 native `HYPE` arena pot balance keyed by exact swap UTC epoch.
    mapping(uint256 epoch => uint256) public pendingArenaPot;

    /// @notice Deferred ERC-6909 referral fee balance keyed by `(referrer, quoteAsset)` awaiting isolated flush.
    mapping(address referrer => mapping(address quoteAsset => uint256)) public pendingReferralFees;

    /// @dev Transient flag indicating an in-flight zero-fee internal buyback swap.
    bool private transient _internalBuybackActive;

    /// @dev Transient flag armed in `beforeSwap` whenever quote is the specified currency to reject partial fills.
    bool private transient _checkPartialFill;

    /// @dev Expected pool quote delta (`params.amountSpecified + totalFee`) verified in `afterSwap` against partial fills.
    int256 private transient _expectedPoolQuoteDelta;

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted when governance rotates the authorized buyback keeper.
    event KeeperUpdated(address indexed previousKeeper, address indexed newKeeper);

    /// @notice Emitted once when the canonical `LaunchFactory` is permanently bound.
    event LaunchFactorySet(address indexed factory);

    /// @notice Emitted when `launchFactory` registers a newly launched pool configuration.
    event PoolRegistered(
        PoolId indexed poolId,
        address indexed token,
        address indexed quoteAsset,
        address creator,
        uint16 totalFeeBps,
        VaultMode vaultMode
    );

    /// @notice Emitted when `launchFactory` toggles the atomic dev-buy anti-sniper bypass flag.
    event DevBuyBypassUpdated(PoolId indexed poolId, bool active);

    /// @notice Emitted when `launchFactory` locks initial single-sided LP owned permanently by this hook.
    event InitialLiquidityLocked(
        PoolId indexed poolId, int24 tickLower, int24 tickUpper, int256 liquidityDelta, int128 amount0, int128 amount1
    );

    /// @notice Emitted when a pool creator permanently lowers the total swap fee tier.
    event PoolFeeLowered(PoolId indexed poolId, uint16 previousFeeBps, uint16 newFeeBps);

    /// @notice Emitted when a pool creator permanently locks the pool fee tier against further changes.
    event PoolFeeLocked(PoolId indexed poolId, uint16 lockedFeeBps);

    /// @notice Emitted whenever a swap captures and routes quote-denominated protocol, sniper, and creator fees.
    event SwapFeeRouted(
        PoolId indexed poolId,
        address indexed quoteAsset,
        uint256 totalFee,
        uint256 protocolFee,
        uint256 sniperExcess,
        uint256 creatorFee,
        address referrer
    );

    /// @notice Emitted when a swap mints ERC-6909 claims due to insufficient physical `PoolManager` quote balance.
    event SwapFeeDeferred(PoolId indexed poolId, address indexed quoteAsset, uint256 totalFee, address referrer);

    /// @notice Emitted when deferred creator fees for `poolId` are redeemed from `PoolManager` and routed.
    event PoolCreatorFeesFlushed(PoolId indexed poolId, address indexed quoteAsset, uint256 amount);

    /// @notice Emitted when deferred protocol buyback and treasury fees for `quoteAsset` are redeemed and routed.
    event ProtocolFeesFlushed(address indexed quoteAsset, uint256 pourAmount, uint256 treasuryAmount);

    /// @notice Emitted when deferred native `HYPE` arena pot funds for `epoch` are redeemed and credited.
    event ArenaPotFlushed(uint256 indexed epoch, uint256 amount);

    /// @notice Emitted when deferred referral fees for `(referrer, quoteAsset)` are redeemed and credited.
    event ReferralFeesFlushed(address indexed referrer, address indexed quoteAsset, uint256 amount);

    /// @notice Emitted whenever quote funds are accrued for a token's keeper-clipped buyback-and-burn.
    event TokenBuybackAccrued(
        address indexed token, address indexed quoteAsset, address indexed sender, uint256 amount
    );

    /// @notice Emitted whenever a clipped token buyback-and-burn verifies delivery of tokens to `DEAD_ADDRESS`.
    event TokenBuybackBurned(
        address indexed token, address indexed quoteAsset, uint256 quoteSpent, uint256 tokenBurned
    );

    /// @notice Emitted whenever a team/CTO split recipient or treasury pull-claims accrued fees.
    event TeamFeesClaimed(address indexed recipient, address indexed asset, uint256 amount);

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert PourErrors.Unauthorized();
        _;
    }

    modifier onlyLaunchFactory() {
        address factory = launchFactory;
        if (factory == address(0) || msg.sender != factory) revert PourErrors.Unauthorized();
        _;
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys the canonical POUR Uniswap V4 hook and validates its 14-bit address permission flags.
    /// @param poolManager_ Canonical Uniswap V4 `PoolManager`.
    /// @param assetRegistry_ Canonical `AssetRegistry`.
    /// @param referralVault_ Canonical `ReferralVault`.
    /// @param socialFeeVault_ Canonical `SocialFeeVault`.
    /// @param dividendVault_ Canonical `HardAssetDividendVault`.
    /// @param dailyArena_ Canonical `DailyArena`.
    /// @param pourBuybackVault_ Canonical `PourBuybackVault`.
    /// @param treasury_ Immutable protocol treasury address.
    /// @param governance_ Initial governance address.
    /// @param keeper_ Initial keeper address.
    /// @param deployer_ Deployer address authorized to call `setLaunchFactoryOnce` (explicit for CREATE2 support).
    constructor(
        address poolManager_,
        address assetRegistry_,
        address referralVault_,
        address socialFeeVault_,
        address dividendVault_,
        address dailyArena_,
        address pourBuybackVault_,
        address treasury_,
        address governance_,
        address keeper_,
        address deployer_
    ) {
        if (
            poolManager_ == address(0) || assetRegistry_ == address(0) || referralVault_ == address(0)
                || socialFeeVault_ == address(0) || dividendVault_ == address(0) || dailyArena_ == address(0)
                || pourBuybackVault_ == address(0) || treasury_ == address(0) || governance_ == address(0)
                || keeper_ == address(0) || deployer_ == address(0)
        ) {
            revert PourErrors.ZeroAddress();
        }

        Hooks.validateHookPermissions(IHooks(address(this)), getHookPermissions());

        poolManager = IPoolManager(poolManager_);
        assetRegistry = IAssetRegistry(assetRegistry_);
        referralVault = IReferralVault(referralVault_);
        socialFeeVault = ISocialFeeVault(socialFeeVault_);
        dividendVault = IHardAssetDividendVault(dividendVault_);
        dailyArena = IDailyArena(dailyArena_);
        pourBuybackVault = IPourBuybackVault(pourBuybackVault_);
        treasury = treasury_;
        deployer = deployer_;
        governance = governance_;
        keeper = keeper_;

        emit GovernanceTransferred(address(0), governance_);
        emit KeeperUpdated(address(0), keeper_);
    }

    /// @notice Accepts native `HYPE` transfers strictly from `poolManager` during quote fee `take` settlement.
    receive() external payable {
        if (msg.sender != address(poolManager)) revert PourErrors.Unauthorized();
    }

    /// @notice Returns the exact Uniswap V4 hook permissions encoded in this contract's deployed address (`0x20CC`).
    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: false,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: true,
            afterSwapReturnDelta: true,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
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

    /// @notice Rotates the keeper address authorized to invoke clipped token buyback-and-burns.
    /// @param newKeeper Non-zero replacement keeper address.
    function setKeeper(address newKeeper) external onlyGovernance {
        if (newKeeper == address(0)) revert PourErrors.ZeroAddress();
        address previousKeeper = keeper;
        keeper = newKeeper;
        emit KeeperUpdated(previousKeeper, newKeeper);
    }

    /// @inheritdoc ILaunchHook
    function setLaunchFactoryOnce(address factory) external override {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (launchFactory != address(0)) revert PourErrors.ConfigLocked();
        if (factory == address(0) || factory.code.length == 0) revert PourErrors.ZeroAddress();

        launchFactory = factory;
        emit LaunchFactorySet(factory);
    }

    /// @inheritdoc ILaunchHook
    function registerPool(PoolKey calldata key, PoolConfig calldata cfg, SplitRecipient[] calldata splits)
        external
        override
        onlyLaunchFactory
    {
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

            uint256 sumBps;
            for (uint256 i; i < len; ++i) {
                if (splits[i].account == address(0)) revert PourErrors.ZeroAddress();
                if (splits[i].bps == 0) revert PourErrors.InvalidSplitBps();
                sumBps += splits[i].bps;
                _teamSplits[poolId].push(splits[i]);
            }
            if (sumBps != BPS_DENOMINATOR) revert PourErrors.InvalidSplitBps();
        }

        if (cfg.vaultMode == VaultMode.POUR_SPLIT) {
            if (cfg.dividendRewardAsset != address(0)) revert PourErrors.AssetNotRewardEnabled();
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
            _teamSplits[poolId].push(splits[0]);
            _teamSplits[poolId].push(splits[1]);
        }

        PoolConfig memory storedCfg = cfg;
        storedCfg.launchedAt = uint40(block.timestamp);

        poolAuthorized[poolId] = true;
        poolConfigs[poolId] = storedCfg;
        poolKeys[poolId] = key;
        tokenToPoolId[cfg.token] = poolId;

        emit PoolRegistered(poolId, cfg.token, cfg.quoteAsset, cfg.creator, cfg.totalFeeBps, cfg.vaultMode);
    }

    /// @inheritdoc ILaunchHook
    function setDevBuyBypass(bytes32 poolId, bool active) external override onlyLaunchFactory {
        PoolId id = PoolId.wrap(poolId);
        if (!poolAuthorized[id]) revert PourErrors.PoolNotAuthorized();

        devBuyBypass[id] = active;
        emit DevBuyBypassUpdated(id, active);
    }

    /// @inheritdoc ILaunchHook
    function addInitialLiquidity(PoolKey calldata key, int24 tickLower, int24 tickUpper, int256 liquidityDelta)
        external
        payable
        override
        onlyLaunchFactory
        nonReentrant
        returns (BalanceDelta callerDelta)
    {
        PoolId poolId = key.toId();
        if (!poolAuthorized[poolId]) revert PourErrors.PoolNotAuthorized();
        if (liquidityDelta <= 0) revert PourErrors.ZeroAmount();

        bytes memory result = poolManager.unlock(
            abi.encode(
                CallbackAction.ADD_LIQUIDITY,
                abi.encode(key, tickLower, tickUpper, liquidityDelta, msg.sender, msg.value)
            )
        );
        callerDelta = abi.decode(result, (BalanceDelta));

        emit InitialLiquidityLocked(
            poolId, tickLower, tickUpper, liquidityDelta, callerDelta.amount0(), callerDelta.amount1()
        );
    }

    /// @notice Returns the configured team/CTO fee split recipients for `poolId`.
    /// @param poolId Uniswap V4 pool identifier.
    function getTeamSplits(PoolId poolId) external view returns (SplitRecipient[] memory) {
        return _teamSplits[poolId];
    }

    /// @notice Permissionlessly redeems and routes all deferred ERC-6909 creator fees for `poolId` in `O(1)`.
    /// @param poolId Authorized Uniswap V4 pool identifier.
    function flushPoolCreatorFees(PoolId poolId) external nonReentrant {
        uint256 amount = pendingPoolCreatorFees[poolId];
        if (amount == 0) revert PourErrors.NothingToClaim();

        pendingPoolCreatorFees[poolId] = 0;

        PoolConfig storage cfg = poolConfigs[poolId];
        address quoteAsset = cfg.quoteAsset;
        poolManager.unlock(abi.encode(CallbackAction.REDEEM_CLAIM, abi.encode(quoteAsset, amount)));
        _routeCreatorFee(poolId, cfg, uint8(cfg.vaultMode), quoteAsset, amount);

        emit PoolCreatorFeesFlushed(poolId, quoteAsset, amount);
    }

    /// @notice Permissionlessly redeems and routes all deferred ERC-6909 protocol and treasury fees for `quoteAsset`.
    /// @param quoteAsset Quote currency (`address(0)` for native `HYPE`).
    function flushProtocolFees(address quoteAsset) external nonReentrant {
        uint256 pourAmt = pendingPourFees[quoteAsset];
        uint256 treasuryAmt = pendingTreasuryFees[quoteAsset];
        uint256 total = pourAmt + treasuryAmt;
        if (total == 0) revert PourErrors.NothingToClaim();

        pendingPourFees[quoteAsset] = 0;
        pendingTreasuryFees[quoteAsset] = 0;

        poolManager.unlock(abi.encode(CallbackAction.REDEEM_CLAIM, abi.encode(quoteAsset, total)));

        if (treasuryAmt > 0) {
            teamClaimable[treasury][quoteAsset] += treasuryAmt;
        }
        if (pourAmt > 0) {
            _accruePourBuyback(quoteAsset, pourAmt);
        }

        emit ProtocolFeesFlushed(quoteAsset, pourAmt, treasuryAmt);
    }

    /// @notice Permissionlessly redeems and credits deferred native `HYPE` arena pot funds for `epoch`.
    /// @param epoch Exact UTC epoch in which the deferred native `HYPE` swaps executed.
    function flushArenaPot(uint256 epoch) external nonReentrant {
        uint256 amount = pendingArenaPot[epoch];
        if (amount == 0) revert PourErrors.NothingToClaim();

        pendingArenaPot[epoch] = 0;

        poolManager.unlock(abi.encode(CallbackAction.REDEEM_CLAIM, abi.encode(address(0), amount)));
        dailyArena.creditEpochPot{value: amount}(epoch);

        emit ArenaPotFlushed(epoch, amount);
    }

    /// @notice Permissionlessly redeems and credits deferred ERC-6909 referral fees for `(referrer, quoteAsset)`.
    /// @param referrer Referrer address owed deferred fees.
    /// @param quoteAsset Quote currency (`address(0)` for native `HYPE`).
    function flushReferralFees(address referrer, address quoteAsset) external nonReentrant {
        uint256 amount = pendingReferralFees[referrer][quoteAsset];
        if (amount == 0) revert PourErrors.NothingToClaim();

        pendingReferralFees[referrer][quoteAsset] = 0;

        poolManager.unlock(abi.encode(CallbackAction.REDEEM_CLAIM, abi.encode(quoteAsset, amount)));
        _creditReferral(referrer, quoteAsset, amount);

        emit ReferralFeesFlushed(referrer, quoteAsset, amount);
    }

    /// @notice Allows the pool creator to permanently reduce `totalFeeBps` down to `PROTOCOL_FEE_BPS` (`40 bps`).
    /// @param poolId Raw bytes32 pool identifier.
    /// @param newFeeBps Strictly lower fee tier in basis points (`>= PROTOCOL_FEE_BPS`).
    function lowerTotalFee(bytes32 poolId, uint16 newFeeBps) external {
        PoolId id = PoolId.wrap(poolId);
        if (!poolAuthorized[id]) revert PourErrors.PoolNotAuthorized();

        PoolConfig storage cfg = poolConfigs[id];
        if (msg.sender != cfg.creator) revert PourErrors.Unauthorized();
        if (cfg.feeLocked) revert PourErrors.FeeLocked();
        if (newFeeBps >= cfg.totalFeeBps) revert PourErrors.CannotRaiseFee();
        if (newFeeBps < PROTOCOL_FEE_BPS) revert PourErrors.InvalidFeeTier();

        uint16 previousFeeBps = cfg.totalFeeBps;
        cfg.totalFeeBps = newFeeBps;

        emit PoolFeeLowered(id, previousFeeBps, newFeeBps);
    }

    /// @notice Permanently locks `totalFeeBps` for `poolId` so it can never be changed again.
    /// @param poolId Raw bytes32 pool identifier.
    function lockFeePermanently(bytes32 poolId) external {
        PoolId id = PoolId.wrap(poolId);
        if (!poolAuthorized[id]) revert PourErrors.PoolNotAuthorized();

        PoolConfig storage cfg = poolConfigs[id];
        if (msg.sender != cfg.creator) revert PourErrors.Unauthorized();
        if (cfg.feeLocked) revert PourErrors.FeeLocked();

        cfg.feeLocked = true;
        emit PoolFeeLocked(id, cfg.totalFeeBps);
    }

    /// @inheritdoc ILaunchHook
    function accrueTokenBuyback(address token, address quoteAsset, uint256 amount)
        external
        payable
        override
        nonReentrant
    {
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

        emit TokenBuybackAccrued(token, quoteAsset, msg.sender, credited);
    }

    /// @notice Executes a keeper-bounded token buyback-and-burn on `token`'s own pool, burning directly to `DEAD_ADDRESS`.
    /// @dev Enforces deadline, `maxClipQuote`, `cooldownSeconds`, and exact verified `DEAD_ADDRESS` balance increase.
    /// @param token Registered launched `MemeToken` address.
    /// @param clipAmount Exact quote amount to spend in this clip (`0 < clipAmount <= min(pending, maxClipQuote)`).
    /// @param minTokenOut Non-zero minimum `token` balance delta required at `DEAD_ADDRESS`.
    /// @param deadline Unix timestamp after which execution reverts.
    function executeTokenBuybackBurn(address token, uint256 clipAmount, uint256 minTokenOut, uint256 deadline)
        external
        onlyKeeper
        nonReentrant
    {
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();

        PoolId poolId = tokenToPoolId[token];
        if (PoolId.unwrap(poolId) == bytes32(0) || !poolAuthorized[poolId]) revert PourErrors.PoolNotAuthorized();
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (minTokenOut == 0) revert PourErrors.SlippageExceeded();

        PoolConfig storage cfg = poolConfigs[poolId];
        address quoteAsset = cfg.quoteAsset;
        uint256 pending = tokenBuybackPending[token][quoteAsset];
        if (clipAmount > pending) revert PourErrors.ZeroAmount();

        AssetConfig memory quoteCfg = assetRegistry.getAssetConfig(quoteAsset);
        if (quoteCfg.maxClipQuote == 0) revert PourErrors.InvalidClipConfig();
        if (clipAmount > quoteCfg.maxClipQuote) revert PourErrors.ExceedsMaxClip();

        uint40 lastAt = lastTokenBuybackAt[token];
        if (
            lastAt != 0 && quoteCfg.cooldownSeconds != 0
                && block.timestamp < uint256(lastAt) + uint256(quoteCfg.cooldownSeconds)
        ) {
            revert PourErrors.CooldownActive();
        }

        tokenBuybackPending[token][quoteAsset] = pending - clipAmount;
        lastTokenBuybackAt[token] = uint40(block.timestamp);

        uint256 deadBefore = IERC20(token).balanceOf(DEAD_ADDRESS);
        PoolKey memory key = poolKeys[poolId];
        bool zeroForOne = !cfg.tokenIsCurrency0;

        bytes memory res = poolManager.unlock(
            abi.encode(CallbackAction.TOKEN_BUYBACK, abi.encode(key, zeroForOne, clipAmount, quoteAsset, token))
        );
        (uint256 quoteSpent,) = abi.decode(res, (uint256, uint256));

        // Return any unspent clip amount if the swap hit the pool's price boundary before consuming `clipAmount`.
        if (quoteSpent < clipAmount) {
            tokenBuybackPending[token][quoteAsset] += clipAmount - quoteSpent;
        }

        uint256 burned = IERC20(token).balanceOf(DEAD_ADDRESS) - deadBefore;
        if (burned < minTokenOut) revert PourErrors.SlippageExceeded();

        totalTokenBurned[token] += burned;
        emit TokenBuybackBurned(token, quoteAsset, quoteSpent, burned);
    }

    /// @inheritdoc ILaunchHook
    function executePourBuybackBurn(bytes32 poolId, address pourToken, uint256 minPourOut)
        external
        payable
        override
        nonReentrant
        returns (uint256 pourOut)
    {
        if (msg.sender != address(pourBuybackVault)) revert PourErrors.Unauthorized();
        if (msg.value == 0) revert PourErrors.ZeroAmount();
        if (minPourOut == 0) revert PourErrors.SlippageExceeded();

        PoolId id = PoolId.wrap(poolId);
        if (!poolAuthorized[id]) revert PourErrors.PoolNotAuthorized();

        PoolConfig storage cfg = poolConfigs[id];
        if (cfg.token != pourToken || cfg.quoteAsset != address(0)) revert PourErrors.PoolNotAuthorized();

        uint256 deadBefore = IERC20(pourToken).balanceOf(DEAD_ADDRESS);
        PoolKey memory key = poolKeys[id];

        bytes memory res = poolManager.unlock(
            abi.encode(
                CallbackAction.TOKEN_BUYBACK, abi.encode(key, !cfg.tokenIsCurrency0, msg.value, address(0), pourToken)
            )
        );
        (uint256 quoteSpent,) = abi.decode(res, (uint256, uint256));
        if (quoteSpent != msg.value) revert PourErrors.InsufficientLiquidity();

        pourOut = IERC20(pourToken).balanceOf(DEAD_ADDRESS) - deadBefore;
        if (pourOut < minPourOut) revert PourErrors.SlippageExceeded();
    }

    /// @notice Pull-claims the caller's accrued team/CTO split or protocol treasury fees in `asset`.
    /// @param asset Token address to claim, or `address(0)` for native `HYPE`.
    function claimTeamFees(address asset) external nonReentrant {
        uint256 amount = teamClaimable[msg.sender][asset];
        if (amount == 0) revert PourErrors.NothingToClaim();

        teamClaimable[msg.sender][asset] = 0;
        emit TeamFeesClaimed(msg.sender, asset, amount);

        if (asset == address(0)) {
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            IERC20(asset).safeTransfer(msg.sender, amount);
        }
    }

    /*//////////////////////////////////////////////////////////////
                       UNISWAP V4 HOOK CALLBACKS
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IHooks
    function beforeInitialize(address sender, PoolKey calldata key, uint160)
        external
        view
        override
        onlyPoolManager
        returns (bytes4)
    {
        if (sender != launchFactory || !poolAuthorized[key.toId()]) {
            revert PourErrors.DirectPoolInitForbidden();
        }
        return IHooks.beforeInitialize.selector;
    }

    /// @inheritdoc IHooks
    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure override returns (bytes4) {
        revert PourErrors.Unauthorized();
    }

    /// @inheritdoc IHooks
    function beforeAddLiquidity(address, PoolKey calldata, IPoolManager.ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert PourErrors.Unauthorized();
    }

    /// @inheritdoc IHooks
    function afterAddLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure override returns (bytes4, BalanceDelta) {
        revert PourErrors.Unauthorized();
    }

    /// @inheritdoc IHooks
    function beforeRemoveLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        bytes calldata
    ) external pure override returns (bytes4) {
        revert PourErrors.Unauthorized();
    }

    /// @inheritdoc IHooks
    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure override returns (bytes4, BalanceDelta) {
        revert PourErrors.Unauthorized();
    }

    /// @inheritdoc IHooks
    function beforeSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes calldata hookData
    ) external override onlyPoolManager returns (bytes4, BeforeSwapDelta, uint24) {
        if (_internalBuybackActive) {
            _checkPartialFill = false;
            return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        }

        PoolId poolId = key.toId();
        if (!poolAuthorized[poolId]) revert PourErrors.PoolNotAuthorized();

        PoolConfig storage cfg = poolConfigs[poolId];
        bool quoteIsCurrency0 = !cfg.tokenIsCurrency0;
        bool isBuyingMeme = (params.zeroForOne == quoteIsCurrency0);
        bool isExactIn = params.amountSpecified < 0;

        // Capture in `beforeSwap` strictly when quote is the specified currency (Exact-In Buy or Exact-Out Sell).
        if (isExactIn != isBuyingMeme) {
            _checkPartialFill = false;
            return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        }

        uint16 effectiveFeeBps = _effectiveFeeBps(poolId, cfg, isBuyingMeme);
        uint256 specifiedAbs = isExactIn ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);
        uint256 totalFee = isExactIn
            ? FullMath.mulDivRoundingUp(specifiedAbs, effectiveFeeBps, BPS_DENOMINATOR)
            : FullMath.mulDivRoundingUp(specifiedAbs, effectiveFeeBps, BPS_DENOMINATOR - effectiveFeeBps);
        if (isExactIn && totalFee >= specifiedAbs) revert PourErrors.InsufficientLiquidity();
        uint256 grossQuoteVolume = isExactIn ? specifiedAbs : specifiedAbs + totalFee;

        Currency quoteCurrency = quoteIsCurrency0 ? key.currency0 : key.currency1;
        _captureAndRouteFee(
            poolId, cfg, quoteCurrency, sender, isBuyingMeme, grossQuoteVolume, totalFee, effectiveFeeBps, hookData
        );

        _expectedPoolQuoteDelta = params.amountSpecified + int256(totalFee);
        _checkPartialFill = true;

        return (IHooks.beforeSwap.selector, toBeforeSwapDelta(SafeCast.toInt128(totalFee), 0), 0);
    }

    /// @inheritdoc IHooks
    function afterSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData
    ) external override onlyPoolManager returns (bytes4, int128) {
        if (_internalBuybackActive) {
            _checkPartialFill = false;
            return (IHooks.afterSwap.selector, 0);
        }

        PoolId poolId = key.toId();
        if (!poolAuthorized[poolId]) revert PourErrors.PoolNotAuthorized();

        PoolConfig storage cfg = poolConfigs[poolId];
        bool quoteIsCurrency0 = !cfg.tokenIsCurrency0;
        bool isBuyingMeme = (params.zeroForOne == quoteIsCurrency0);
        bool isExactIn = params.amountSpecified < 0;

        // Already captured in `beforeSwap` when quote is the specified currency; reject any partial fill.
        if (isExactIn == isBuyingMeme) {
            if (_checkPartialFill) {
                _checkPartialFill = false;
                int128 poolQuoteDelta = quoteIsCurrency0 ? delta.amount0() : delta.amount1();
                if (int256(poolQuoteDelta) != _expectedPoolQuoteDelta) {
                    revert PourErrors.InsufficientLiquidity();
                }
            }
            return (IHooks.afterSwap.selector, 0);
        }

        _checkPartialFill = false;

        int128 quoteDelta = quoteIsCurrency0 ? delta.amount0() : delta.amount1();
        uint256 absQuote = quoteDelta >= 0 ? uint256(int256(quoteDelta)) : uint256(-int256(quoteDelta));
        uint16 effectiveFeeBps = _effectiveFeeBps(poolId, cfg, isBuyingMeme);
        uint256 totalFee = isExactIn
            ? FullMath.mulDivRoundingUp(absQuote, effectiveFeeBps, BPS_DENOMINATOR)
            : FullMath.mulDivRoundingUp(absQuote, effectiveFeeBps, BPS_DENOMINATOR - effectiveFeeBps);
        uint256 grossQuoteVolume = isExactIn ? absQuote : absQuote + totalFee;

        Currency quoteCurrency = quoteIsCurrency0 ? key.currency0 : key.currency1;
        _captureAndRouteFee(
            poolId, cfg, quoteCurrency, sender, isBuyingMeme, grossQuoteVolume, totalFee, effectiveFeeBps, hookData
        );

        return (IHooks.afterSwap.selector, SafeCast.toInt128(totalFee));
    }

    /// @inheritdoc IHooks
    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert PourErrors.Unauthorized();
    }

    /// @inheritdoc IHooks
    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert PourErrors.Unauthorized();
    }

    /*//////////////////////////////////////////////////////////////
                       POOL MANAGER UNLOCK CALLBACK
    //////////////////////////////////////////////////////////////*/

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external override onlyPoolManager returns (bytes memory) {
        (CallbackAction action, bytes memory payload) = abi.decode(data, (CallbackAction, bytes));
        if (action == CallbackAction.ADD_LIQUIDITY) {
            return _handleAddLiquidity(payload);
        }
        if (action == CallbackAction.TOKEN_BUYBACK) {
            return _handleTokenBuyback(payload);
        }
        if (action == CallbackAction.REDEEM_CLAIM) {
            return _handleRedeemClaim(payload);
        }
        revert PourErrors.Unauthorized();
    }

    /// @dev Swaps `clipAmount` of `quoteAsset` into `token` fee-free and delivers output straight to `DEAD_ADDRESS`.
    function _handleTokenBuyback(bytes memory payload) internal returns (bytes memory) {
        (PoolKey memory key, bool zeroForOne, uint256 clipAmount, address quoteAsset, address token) =
            abi.decode(payload, (PoolKey, bool, uint256, address, address));

        _internalBuybackActive = true;
        BalanceDelta swapDelta = poolManager.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(clipAmount),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        _internalBuybackActive = false;

        int128 quoteDelta = zeroForOne ? swapDelta.amount0() : swapDelta.amount1();
        int128 tokenDelta = zeroForOne ? swapDelta.amount1() : swapDelta.amount0();

        uint256 quoteSpent;
        if (quoteDelta < 0) {
            quoteSpent = uint256(-int256(quoteDelta));
            Currency quoteCurrency = Currency.wrap(quoteAsset);
            if (quoteCurrency.isAddressZero()) {
                poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
                poolManager.settle{value: quoteSpent}();
            } else {
                poolManager.sync(quoteCurrency);
                IERC20(quoteAsset).safeTransfer(address(poolManager), quoteSpent);
                poolManager.settle();
            }
        }

        uint256 tokenOut;
        if (tokenDelta > 0) {
            tokenOut = uint256(int256(tokenDelta));
            poolManager.take(Currency.wrap(token), DEAD_ADDRESS, tokenOut);
        }

        return abi.encode(quoteSpent, tokenOut);
    }

    /// @dev Burns ERC-6909 claims held by this hook and withdraws the matching physical quote asset from `PoolManager`.
    function _handleRedeemClaim(bytes memory payload) internal returns (bytes memory) {
        (address quoteAsset, uint256 amount) = abi.decode(payload, (address, uint256));
        Currency quoteCurrency = Currency.wrap(quoteAsset);
        poolManager.burn(address(this), quoteCurrency.toId(), amount);
        poolManager.take(quoteCurrency, address(this), amount);
        return "";
    }

    /// @dev Executes `modifyLiquidity` owned permanently by this hook and settles currency deltas from `payer`.
    function _handleAddLiquidity(bytes memory payload) internal returns (bytes memory) {
        (
            PoolKey memory key,
            int24 tickLower,
            int24 tickUpper,
            int256 liquidityDelta,
            address payer,
            uint256 nativeSupplied
        ) = abi.decode(payload, (PoolKey, int24, int24, int256, address, uint256));

        (BalanceDelta callerDelta,) = poolManager.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(0)
            }),
            ""
        );

        uint256 nativeSpent = _settleDeltaFrom(key.currency0, callerDelta.amount0(), payer, nativeSupplied);
        nativeSpent += _settleDeltaFrom(key.currency1, callerDelta.amount1(), payer, nativeSupplied - nativeSpent);

        if (nativeSupplied > nativeSpent) {
            (bool ok,) = payer.call{value: nativeSupplied - nativeSpent}("");
            if (!ok) revert PourErrors.NativeTransferFailed();
        }

        return abi.encode(callerDelta);
    }

    /// @dev Settles a single currency delta resulting from initial liquidity addition.
    function _settleDeltaFrom(Currency currency, int128 delta, address payer, uint256 nativeAvailable)
        internal
        returns (uint256 nativeUsed)
    {
        if (delta < 0) {
            uint256 amount = uint256(int256(-delta));
            if (currency.isAddressZero()) {
                if (nativeAvailable < amount) revert PourErrors.ZeroAmount();
                poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
                poolManager.settle{value: amount}();
                return amount;
            }
            poolManager.sync(currency);
            IERC20(Currency.unwrap(currency)).safeTransferFrom(payer, address(poolManager), amount);
            poolManager.settle();
        } else if (delta > 0) {
            poolManager.take(currency, payer, uint256(int256(delta)));
        }
    }

    /*//////////////////////////////////////////////////////////////
                       FEE COMPUTATION & ROUTING
    //////////////////////////////////////////////////////////////*/

    /// @dev Computes the effective swap fee in basis points, applying linear anti-sniper decay on early buys.
    function _effectiveFeeBps(PoolId poolId, PoolConfig storage cfg, bool isBuyingMeme) internal view returns (uint16) {
        uint16 baseFee = cfg.totalFeeBps;
        if (!isBuyingMeme || !cfg.antiSniperEnabled || devBuyBypass[poolId]) {
            return baseFee;
        }

        uint256 decayEnd = uint256(cfg.launchedAt) + SNIPER_DECAY_DURATION;
        if (block.timestamp >= decayEnd) {
            return baseFee;
        }

        uint256 remaining = decayEnd - block.timestamp;
        uint256 excessBps = ((uint256(SNIPER_START_FEE_BPS - baseFee)) * remaining) / SNIPER_DECAY_DURATION;
        return baseFee + uint16(excessBps);
    }

    /// @dev Safely decodes an optional 32-byte ABI-encoded referrer from `hookData` and strips self-referrals.
    function _decodeReferrer(bytes calldata hookData, address sender) internal view returns (address referrer) {
        if (hookData.length == 32) {
            uint256 word;
            assembly ("memory-safe") {
                word := calldataload(hookData.offset)
            }
            if ((word >> 160) == 0) {
                referrer = address(uint160(word));
            }
        }
        // solhint-disable-next-line avoid-tx-origin
        if (referrer == tx.origin || referrer == sender) {
            referrer = address(0);
        }
    }

    /// @dev Captures `totalFee` physically via `take` when `PoolManager` holds sufficient balance, otherwise mints
    ///      ERC-6909 claims into `O(1)` isolated buckets so first-swap and large sniper buys never revert or block peers.
    function _captureAndRouteFee(
        PoolId poolId,
        PoolConfig storage cfg,
        Currency quoteCurrency,
        address sender,
        bool isBuyingMeme,
        uint256 grossQuoteVolume,
        uint256 totalFee,
        uint16 effectiveFeeBps,
        bytes calldata hookData
    ) internal {
        address quoteAsset = cfg.quoteAsset;
        bool isNativeHype = (quoteAsset == address(0));
        address referrer = _decodeReferrer(hookData, sender);
        bool isCtoDayOne = cfg.isCto && block.timestamp < uint256(cfg.launchedAt) + CTO_BOOST_DURATION;
        uint256 buyQuoteVolume = isBuyingMeme ? grossQuoteVolume : 0;

        if (totalFee == 0) {
            if (isNativeHype) {
                // solhint-disable-next-line avoid-tx-origin
                dailyArena.recordHypeSwap{value: 0}(cfg.token, tx.origin, referrer, buyQuoteVolume, 0, 0, isCtoDayOne);
            }
            return;
        }

        FeeSplits memory s = _computeSplits(totalFee, effectiveFeeBps, cfg.totalFeeBps, isNativeHype, referrer);

        if (quoteCurrency.balanceOf(address(poolManager)) >= totalFee) {
            poolManager.take(quoteCurrency, address(this), totalFee);

            if (s.treasuryCut > 0) {
                teamClaimable[treasury][quoteAsset] += s.treasuryCut;
            }
            if (s.actualRefCut > 0) {
                _creditReferral(referrer, quoteAsset, s.actualRefCut);
            }
            if (isNativeHype) {
                // solhint-disable-next-line avoid-tx-origin
                dailyArena.recordHypeSwap{value: s.arenaTotal}(
                    cfg.token, tx.origin, referrer, buyQuoteVolume, s.protocolFee, s.arenaTotal, isCtoDayOne
                );
            }
            if (s.pourCut > 0) {
                _accruePourBuyback(quoteAsset, s.pourCut);
            }
            if (s.creatorFee > 0) {
                _routeCreatorFee(poolId, cfg, uint8(cfg.vaultMode), quoteAsset, s.creatorFee);
            }

            emit SwapFeeRouted(poolId, quoteAsset, totalFee, s.protocolFee, s.sniperExcess, s.creatorFee, referrer);
            return;
        }

        // Flash-accounting fallback: mint ERC-6909 claims into O(1) isolated buckets.
        poolManager.mint(address(this), quoteCurrency.toId(), totalFee);

        if (isNativeHype) {
            // Record buyer, volume, referrer, and protocol fee synchronously in the exact swap UTC epoch.
            // solhint-disable-next-line avoid-tx-origin
            dailyArena.recordHypeSwap{value: 0}(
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
            pendingPoolCreatorFees[poolId] += s.creatorFee;
        }

        emit SwapFeeDeferred(poolId, quoteAsset, totalFee, referrer);
    }

    /// @dev Computes exact wei-conserving fee splits across protocol, sniper excess, and creator destinations.
    function _computeSplits(
        uint256 totalFee,
        uint16 effectiveFeeBps,
        uint16 baseFeeBps,
        bool isNativeHype,
        address referrer
    ) internal pure returns (FeeSplits memory s) {
        uint256 baseFee = effectiveFeeBps > baseFeeBps
            ? FullMath.mulDiv(totalFee, baseFeeBps, effectiveFeeBps)
            : totalFee;
        s.sniperExcess = totalFee - baseFee;
        s.protocolFee = FullMath.mulDiv(baseFee, PROTOCOL_FEE_BPS, baseFeeBps);
        s.creatorFee = baseFee - s.protocolFee;

        s.treasuryCut = (s.protocolFee * TREASURY_BPS) / PROTOCOL_FEE_BPS;
        uint256 refShare = (s.protocolFee * REFERRAL_BPS) / PROTOCOL_FEE_BPS;
        uint256 arenaShare = (s.protocolFee * ARENA_BPS) / PROTOCOL_FEE_BPS;
        s.pourCut = s.protocolFee - s.treasuryCut - refShare - arenaShare;

        if (referrer != address(0)) {
            s.actualRefCut = refShare;
        } else if (isNativeHype) {
            uint256 unrefArena = refShare / 2;
            s.arenaTotal += unrefArena;
            s.pourCut += refShare - unrefArena;
        } else {
            s.pourCut += refShare;
        }

        if (isNativeHype) {
            s.arenaTotal += arenaShare;
        } else {
            s.pourCut += arenaShare;
        }

        if (s.sniperExcess > 0) {
            if (isNativeHype) {
                uint256 sniperArena = s.sniperExcess / 2;
                s.arenaTotal += sniperArena;
                s.pourCut += s.sniperExcess - sniperArena;
            } else {
                s.pourCut += s.sniperExcess;
            }
        }
    }

    /// @dev Routes creator fee according to the pool's immutable `VaultMode`.
    function _routeCreatorFee(
        PoolId poolId,
        PoolConfig storage cfg,
        uint8 mode,
        address quoteAsset,
        uint256 creatorFee
    ) internal {
        if (mode == uint8(VaultMode.HARD_ASSET_DIVIDEND)) {
            _accrueDividend(cfg.token, quoteAsset, creatorFee);
        } else if (mode == uint8(VaultMode.X_HANDLE_SOCIAL)) {
            _creditSocial(cfg.token, cfg.xHandleHash, quoteAsset, creatorFee);
        } else if (mode == uint8(VaultMode.COMBO_50_50)) {
            uint256 socialHalf = creatorFee / 2;
            uint256 dividendHalf = creatorFee - socialHalf;
            if (socialHalf > 0) {
                _creditSocial(cfg.token, cfg.xHandleHash, quoteAsset, socialHalf);
            }
            if (dividendHalf > 0) {
                _accrueDividend(cfg.token, quoteAsset, dividendHalf);
            }
        } else if (mode == uint8(VaultMode.BUYBACK_BURN)) {
            tokenBuybackPending[cfg.token][quoteAsset] += creatorFee;
        } else if (mode == uint8(VaultMode.TEAM_CTO_SPLIT)) {
            SplitRecipient[] storage splits = _teamSplits[poolId];
            uint256 len = splits.length;
            uint256 distributed;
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
            SplitRecipient[] storage splits = _teamSplits[poolId];
            uint256 dividendCut = (creatorFee * POUR_SPLIT_DIVIDEND_BPS) / BPS_DENOMINATOR;
            uint256 marketingCut = (creatorFee * splits[0].bps) / BPS_DENOMINATOR;
            uint256 treasuryCut = (creatorFee * splits[1].bps) / BPS_DENOMINATOR;
            uint256 burnCut = creatorFee - dividendCut - marketingCut - treasuryCut;

            if (burnCut > 0) {
                _accruePourBuyback(quoteAsset, burnCut);
            }
            if (dividendCut > 0) {
                _accrueDividend(cfg.token, quoteAsset, dividendCut);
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

    /// @dev Credits instant referral rewards in native `HYPE` or an ERC-20 quote asset.
    function _creditReferral(address referrer, address quoteAsset, uint256 amount) internal {
        if (quoteAsset == address(0)) {
            referralVault.credit{value: amount}(referrer, address(0), amount);
        } else {
            IERC20(quoteAsset).forceApprove(address(referralVault), amount);
            referralVault.credit(referrer, quoteAsset, amount);
            IERC20(quoteAsset).forceApprove(address(referralVault), 0);
        }
    }

    /// @dev Accrues protocol buyback revenue into `PourBuybackVault`.
    function _accruePourBuyback(address quoteAsset, uint256 amount) internal {
        if (quoteAsset == address(0)) {
            pourBuybackVault.accrueFee{value: amount}(address(0), amount);
        } else {
            IERC20(quoteAsset).forceApprove(address(pourBuybackVault), amount);
            pourBuybackVault.accrueFee(quoteAsset, amount);
            IERC20(quoteAsset).forceApprove(address(pourBuybackVault), 0);
        }
    }

    /// @dev Accrues quote fees into `HardAssetDividendVault`.
    function _accrueDividend(address token, address quoteAsset, uint256 amount) internal {
        if (quoteAsset == address(0)) {
            dividendVault.accrueQuote{value: amount}(token, amount);
        } else {
            IERC20(quoteAsset).forceApprove(address(dividendVault), amount);
            dividendVault.accrueQuote(token, amount);
            IERC20(quoteAsset).forceApprove(address(dividendVault), 0);
        }
    }

    /// @dev Credits social creator fees into `SocialFeeVault`.
    function _creditSocial(address token, bytes32 handleHash, address quoteAsset, uint256 amount) internal {
        if (quoteAsset == address(0)) {
            socialFeeVault.credit{value: amount}(token, handleHash, address(0), amount);
        } else {
            IERC20(quoteAsset).forceApprove(address(socialFeeVault), amount);
            socialFeeVault.credit(token, handleHash, quoteAsset, amount);
            IERC20(quoteAsset).forceApprove(address(socialFeeVault), 0);
        }
    }
}
