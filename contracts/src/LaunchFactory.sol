// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {FixedPoint96} from "@uniswap/v4-core/src/libraries/FixedPoint96.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Pool} from "@uniswap/v4-core/src/libraries/Pool.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {
    AssetConfig,
    IAssetRegistry,
    IHardAssetDividendVault,
    ILaunchHook,
    IMemeToken,
    IMontraRegistry,
    LaunchParams,
    PoolConfig,
    VaultMode
} from "./interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "./libraries/LaunchHookMath.sol";
import {PourErrors} from "./libraries/PourErrors.sol";
import {VanityCloneLib} from "./libraries/VanityCloneLib.sol";

/// @title LaunchFactory
/// @notice Permissionless single-transaction launchpad deploying vanity `MemeToken` clones directly into locked V4 pools.
contract LaunchFactory is IUnlockCallback, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using PoolIdLibrary for PoolKey;

    /// @notice Canonical Uniswap V4 tick spacing enforced on every launched pool.
    int24 public constant POOL_TICK_SPACING = 200;

    /// @notice Immutable fixed supply minted per `MemeToken` clone (`1,000,000,000` tokens).
    uint256 public constant FIXED_SUPPLY = 1_000_000_000 ether;

    /// @notice Hard ceiling on atomic developer buy token output (`10%` of fixed supply).
    uint256 public constant MAX_DEV_BUY_TOKENS = 100_000_000 ether;

    /// @notice Maximum allowed byte length for launched token names.
    uint256 public constant MAX_NAME_LENGTH = 64;

    /// @notice Maximum allowed byte length for launched token symbols.
    uint256 public constant MAX_SYMBOL_LENGTH = 16;

    /// @notice Canonical burn address receiving negligible single-sided LP rounding dust.
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @notice Creator fee share routed to `$POUR` buyback-and-burn in `VaultMode.POUR_SPLIT` (`50%`).
    uint16 public constant POUR_SPLIT_BURN_BPS = LaunchHookMath.POUR_SPLIT_BURN_BPS;

    /// @notice Creator fee share routed to `pourQuoteAsset` holder dividends in `VaultMode.POUR_SPLIT` (`20%`).
    uint16 public constant POUR_SPLIT_DIVIDEND_BPS = LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS;

    /// @notice Creator fee share routed to the marketing wallet in `VaultMode.POUR_SPLIT` (`15%`).
    uint16 public constant POUR_SPLIT_MARKETING_BPS = LaunchHookMath.POUR_SPLIT_MARKETING_BPS;

    /// @notice Creator fee share routed to the treasury wallet in `VaultMode.POUR_SPLIT` (`15%`).
    uint16 public constant POUR_SPLIT_TREASURY_BPS = LaunchHookMath.POUR_SPLIT_TREASURY_BPS;

    /// @notice EIP-712 typehash authorizing a pre-mined vanity salt reservation for a specific creator.
    bytes32 public constant SALT_RESERVATION_TYPEHASH =
        keccak256("SaltReservation(bytes32 userSalt,address creator,uint256 deadline)");

    /// @dev Basis points denominator (`100%`).
    uint256 private constant BPS_DENOMINATOR = 10_000;

    /// @dev Maximum recipient count permitted for `VaultMode.TEAM_CTO_SPLIT`.
    uint256 private constant MAX_TEAM_SPLITS = 5;

    /// @notice Canonical Uniswap V4 `PoolManager`.
    IPoolManager public immutable poolManager;

    /// @notice Canonical `AssetRegistry` defining quote eligibility, reward eligibility, and tick ranges.
    IAssetRegistry public immutable assetRegistry;

    /// @notice Canonical POUR Uniswap V4 hook owning all permanent initial LP positions.
    ILaunchHook public immutable launchHook;

    /// @notice Canonical `HardAssetDividendVault` tracking holder dividends for dividend-enabled launches.
    IHardAssetDividendVault public immutable dividendVault;

    /// @notice Canonical `MemeToken` EIP-1167 implementation contract.
    address public immutable memeTokenImpl;

    /// @notice Canonical wrapped native `HYPE` (`WHYPE`) token contract.
    address public immutable whype;

    /// @notice External Montra token registry verifying eligible CTO origin addresses.
    address public immutable montraRegistry;

    /// @notice Canonical quote asset required for `VaultMode.POUR_SPLIT` launches (e.g., `KNTQ`).
    address public immutable pourQuoteAsset;

    /// @notice Immutable deployer authorized to bind `zapRouter` strictly once.
    address public immutable deployer;

    /// @notice Canonical `ZapRouter` permanently excluded from dividend accrual on every launched token.
    address public zapRouter;

    /// @notice Active governance address authorized to rotate `saltSigner`, update vanity pattern, and transfer control.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Optional EIP-712 signer authorizing pre-mined vanity salt reservations.
    address public saltSigner;

    /// @notice Required trailing bit pattern enforced on every launched `MemeToken` clone address.
    uint256 public vanitySuffix;

    /// @notice Bitmask isolating the vanity suffix bits verified prior to `CREATE2` clone deployment.
    uint256 public vanityMask;

    /// @notice Tracks consumed effective `CREATE2` salts to prevent replay across launches.
    mapping(bytes32 effectiveSalt => bool) public usedSalts;

    /// @notice Tracks Montra origin token addresses that have already been claimed for a CTO launch.
    mapping(address origin => bool) public ctoUsed;

    /// @notice Maps a launched CTO `MemeToken` address back to its verified Montra origin token address.
    mapping(address token => address) public tokenCtoOrigin;

    /// @notice Cumulative count of successful launches executed through this factory.
    uint256 public totalLaunches;

    /// @dev Transient guard authenticating `PoolManager.unlockCallback` strictly during an in-flight atomic dev buy.
    bool private transient _devBuyInFlight;

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted once when the canonical `ZapRouter` is permanently bound.
    event ZapRouterSet(address indexed zapRouter);

    /// @notice Emitted when governance rotates the EIP-712 vanity salt reservation signer.
    event SaltSignerUpdated(address indexed previousSigner, address indexed newSigner);

    /// @notice Emitted when governance updates the required vanity clone suffix and bitmask.
    event VanityPatternUpdated(uint256 suffix, uint256 mask);

    /// @notice Emitted on every successful token and Uniswap V4 pool launch.
    event TokenLaunched(
        address indexed token,
        bytes32 indexed poolId,
        address indexed creator,
        address quoteAsset,
        VaultMode vaultMode,
        address ctoOriginAddress,
        uint256 devTokensOut
    );

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys `LaunchFactory` with verified immutable protocol contracts and initial governance configuration.
    /// @param poolManager_ Deployed Uniswap V4 `PoolManager` contract.
    /// @param assetRegistry_ Deployed `AssetRegistry` contract.
    /// @param launchHook_ Deployed `LaunchHook` contract.
    /// @param dividendVault_ Deployed `HardAssetDividendVault` contract.
    /// @param memeTokenImpl_ Deployed `MemeToken` implementation contract.
    /// @param whype_ Deployed `WHYPE` token contract.
    /// @param montraRegistry_ Deployed `IMontraRegistry` contract.
    /// @param governance_ Non-zero initial governance address.
    /// @param saltSigner_ Optional initial EIP-712 signer for pre-mined vanity salt reservations.
    /// @param pourQuoteAsset_ Non-zero canonical ERC-20 quote asset required for `VaultMode.POUR_SPLIT` launches.
    constructor(
        address poolManager_,
        address assetRegistry_,
        address launchHook_,
        address dividendVault_,
        // Verified non-zero contract via `_requireContract` below (`saltSigner_` is intentionally optional).
        // forge-lint: disable-next-line(missing-zero-check)
        address memeTokenImpl_,
        // forge-lint: disable-next-line(missing-zero-check)
        address whype_,
        // forge-lint: disable-next-line(missing-zero-check)
        address montraRegistry_,
        address governance_,
        // forge-lint: disable-next-line(missing-zero-check)
        address saltSigner_,
        address pourQuoteAsset_
    ) EIP712("POUR LaunchFactory", "1") {
        _requireContract(poolManager_);
        _requireContract(assetRegistry_);
        _requireContract(launchHook_);
        _requireContract(dividendVault_);
        _requireContract(memeTokenImpl_);
        _requireContract(whype_);
        _requireContract(montraRegistry_);
        if (governance_ == address(0) || pourQuoteAsset_ == address(0)) revert PourErrors.ZeroAddress();

        poolManager = IPoolManager(poolManager_);
        assetRegistry = IAssetRegistry(assetRegistry_);
        launchHook = ILaunchHook(launchHook_);
        dividendVault = IHardAssetDividendVault(dividendVault_);
        memeTokenImpl = memeTokenImpl_;
        whype = whype_;
        montraRegistry = montraRegistry_;
        pourQuoteAsset = pourQuoteAsset_;
        deployer = msg.sender;
        governance = governance_;
        saltSigner = saltSigner_;
        vanitySuffix = VanityCloneLib.DEFAULT_VANITY_SUFFIX;
        vanityMask = VanityCloneLib.DEFAULT_VANITY_MASK;

        emit GovernanceTransferred(address(0), governance_);
        if (saltSigner_ != address(0)) {
            emit SaltSignerUpdated(address(0), saltSigner_);
        }
    }

    /// @notice Returns the EIP-712 domain separator for off-chain salt reservation signing.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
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

    /// @notice Rotates the EIP-712 signer authorized to issue pre-mined vanity salt reservations.
    /// @param newSaltSigner Replacement signer address (`address(0)` disables pre-mined reservations).
    // `address(0)` is intentionally permitted to disable pre-mined vanity salt reservations.
    // forge-lint: disable-next-line(missing-zero-check)
    function setSaltSigner(address newSaltSigner) external onlyGovernance {
        address previousSigner = saltSigner;
        saltSigner = newSaltSigner;
        emit SaltSignerUpdated(previousSigner, newSaltSigner);
    }

    /// @notice Updates the required vanity clone address suffix and bitmask.
    /// @param newSuffix Trailing bit pattern required on deployed clones.
    /// @param newMask Non-zero bitmask (`<= type(uint160).max`) isolating the suffix bits.
    function setVanityPattern(uint256 newSuffix, uint256 newMask) external onlyGovernance {
        if (newMask == 0 || newMask > type(uint160).max) revert PourErrors.InvalidVanitySuffix();
        vanitySuffix = newSuffix & newMask;
        vanityMask = newMask;
        emit VanityPatternUpdated(vanitySuffix, newMask);
    }

    /// @notice One-time wiring setter binding the canonical `ZapRouter` for mandatory dividend exclusions.
    /// @param router Deployed `ZapRouter` contract address.
    // Verified non-zero contract via `_requireContract(router)` below.
    // forge-lint: disable-next-line(missing-zero-check)
    function setZapRouterOnce(address router) external {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (zapRouter != address(0)) revert PourErrors.ConfigLocked();
        _requireContract(router);

        zapRouter = router;
        emit ZapRouterSet(router);
    }

    /// @notice Deploys a vanity `MemeToken` clone, initializes its locked V4 pool, and runs an optional atomic dev buy.
    /// @param p Validated launch parameters, vanity salt proof, and optional atomic developer buy bounds.
    /// @return token Deployed vanity `MemeToken` clone address.
    /// @return poolId Canonical Uniswap V4 `PoolId` encoded as `bytes32`.
    function launch(LaunchParams calldata p) external payable nonReentrant returns (address token, bytes32 poolId) {
        address router = zapRouter;
        if (router == address(0)) revert PourErrors.ZeroAddress();

        _validateLaunchParams(p);

        bool isCto = p.ctoOriginAddress != address(0);
        if (isCto) {
            if (!IMontraRegistry(montraRegistry).isRegistered(p.ctoOriginAddress)) {
                revert PourErrors.InvalidMontraOrigin();
            }
            if (ctoUsed[p.ctoOriginAddress]) revert PourErrors.CtoAlreadyClaimed();
            ctoUsed[p.ctoOriginAddress] = true;
        }

        bytes32 effectiveSalt = _resolveEffectiveSalt(p);
        if (usedSalts[effectiveSalt]) revert PourErrors.SaltAlreadyUsed();
        usedSalts[effectiveSalt] = true;

        token = VanityCloneLib.deployVanityClone(memeTokenImpl, effectiveSalt, vanitySuffix, vanityMask);
        if (isCto) {
            tokenCtoOrigin[token] = p.ctoOriginAddress;
        }

        address activeDivVault = (p.vaultMode == VaultMode.HARD_ASSET_DIVIDEND || p.vaultMode == VaultMode.COMBO_50_50
                || p.vaultMode == VaultMode.POUR_SPLIT)
            ? address(dividendVault)
            : address(0);
        if (activeDivVault != address(0)) {
            address[] memory excluded = new address[](4);
            excluded[0] = address(poolManager);
            excluded[1] = address(launchHook);
            excluded[2] = address(this);
            excluded[3] = router;
            dividendVault.registerToken(token, p.quoteAsset, p.dividendRewardAsset, excluded);
        }

        IMemeToken(token).initialize(p.name, p.symbol, address(this), activeDivVault);

        bool tokenIsCurrency0 = token < p.quoteAsset;
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(tokenIsCurrency0 ? token : p.quoteAsset),
            currency1: Currency.wrap(tokenIsCurrency0 ? p.quoteAsset : token),
            fee: 0,
            tickSpacing: POOL_TICK_SPACING,
            hooks: IHooks(address(launchHook))
        });
        poolId = PoolId.unwrap(key.toId());

        (int24 tickLower, int24 tickUpper, uint160 sqrtPriceX96, uint128 liquidity) =
            _computeSingleSidedPoolParams(p.quoteAsset, tokenIsCurrency0);

        PoolConfig memory cfg = PoolConfig({
            token: token,
            quoteAsset: p.quoteAsset,
            creator: msg.sender,
            // uint40 unix timestamp will not overflow for >34,000 years.
            // forge-lint: disable-next-line(unsafe-typecast)
            launchedAt: uint40(block.timestamp),
            totalFeeBps: p.totalFeeBps,
            feeLocked: false,
            antiSniperEnabled: p.antiSniperEnabled,
            isCto: isCto,
            tokenIsCurrency0: tokenIsCurrency0,
            vaultMode: p.vaultMode,
            dividendRewardAsset: activeDivVault != address(0) ? p.dividendRewardAsset : address(0),
            xHandleHash: (p.vaultMode == VaultMode.X_HANDLE_SOCIAL || p.vaultMode == VaultMode.COMBO_50_50)
                ? p.xHandleHash
                : bytes32(0)
        });

        launchHook.registerPool(key, cfg, p.teamSplits);
        // Initialized tick return value is unused; pool pricing is verified via `sqrtPriceX96`.
        // forge-lint: disable-next-line(unused-return)
        poolManager.initialize(key, sqrtPriceX96);

        IERC20(token).forceApprove(address(launchHook), FIXED_SUPPLY);
        // Caller delta return value is unused; any token dust is burned to `DEAD_ADDRESS` below.
        // forge-lint: disable-next-line(unused-return)
        launchHook.addInitialLiquidity(key, tickLower, tickUpper, int256(uint256(liquidity)));
        IERC20(token).forceApprove(address(launchHook), 0);

        uint256 dust = IERC20(token).balanceOf(address(this));
        if (dust > 0) {
            IERC20(token).safeTransfer(DEAD_ADDRESS, dust);
        }

        uint256 devTokensOut = 0;
        if (p.devBuyQuote > 0) {
            devTokensOut =
                _executeDevBuy(key, poolId, p.quoteAsset, token, tokenIsCurrency0, p.devBuyQuote, p.minDevTokensOut);
        }

        unchecked {
            ++totalLaunches;
        }

        // Emitted under `nonReentrant` once deployment, LP lock, and optional dev buy complete.
        // forge-lint: disable-next-line(reentrancy-events)
        emit TokenLaunched(token, poolId, msg.sender, p.quoteAsset, p.vaultMode, p.ctoOriginAddress, devTokensOut);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_devBuyInFlight) revert PourErrors.Unauthorized();
        // Transient single-transaction callback flag; emitting an event per swap would waste gas.
        // forge-lint: disable-next-line(missing-events-access-control)
        _devBuyInFlight = false;

        (PoolKey memory key, bool zeroForOne, uint256 quoteIn, address quoteAsset, address token, address recipient) =
            abi.decode(data, (PoolKey, bool, uint256, address, address, address));

        // Pre-settle exact input so `PoolManager` holds physical balance for immediate `LaunchHook` fee routing.
        if (quoteAsset == address(0)) {
            poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
            if (poolManager.settle{value: quoteIn}() != quoteIn) revert PourErrors.InsufficientLiquidity();
        } else {
            Currency quoteCurrency = Currency.wrap(quoteAsset);
            poolManager.sync(quoteCurrency);
            IERC20(quoteAsset).safeTransfer(address(poolManager), quoteIn);
            if (poolManager.settle() != quoteIn) revert PourErrors.InsufficientLiquidity();
        }

        BalanceDelta swapDelta = poolManager.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(quoteIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );

        int128 quoteDelta = zeroForOne ? swapDelta.amount0() : swapDelta.amount1();
        int128 tokenDelta = zeroForOne ? swapDelta.amount1() : swapDelta.amount0();
        if (quoteDelta >= 0 || tokenDelta <= 0) revert PourErrors.InsufficientLiquidity();

        // Sign checks above guarantee `-int256(quoteDelta) > 0` and `int256(tokenDelta) > 0`.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 quoteSpent = uint256(-int256(quoteDelta));
        if (quoteSpent != quoteIn) revert PourErrors.InsufficientLiquidity();

        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 tokensOut = uint256(int256(tokenDelta));
        poolManager.take(Currency.wrap(token), recipient, tokensOut);

        return abi.encode(tokensOut);
    }

    /// @dev Validates static launch arguments, quote/reward eligibility, vault-mode fields, and native `msg.value`.
    function _validateLaunchParams(LaunchParams calldata p) internal view {
        uint256 nameLen = bytes(p.name).length;
        uint256 symbolLen = bytes(p.symbol).length;
        if (nameLen == 0 || symbolLen == 0 || nameLen > MAX_NAME_LENGTH || symbolLen > MAX_SYMBOL_LENGTH) {
            revert PourErrors.ZeroAmount();
        }
        if (p.totalFeeBps != 100 && p.totalFeeBps != 200 && p.totalFeeBps != 300 && p.totalFeeBps != 500) {
            revert PourErrors.InvalidFeeTier();
        }
        if (!assetRegistry.isDirectQuoteEnabled(p.quoteAsset)) revert PourErrors.AssetNotQuoteEnabled();

        if (p.vaultMode == VaultMode.HARD_ASSET_DIVIDEND || p.vaultMode == VaultMode.COMBO_50_50) {
            if (!assetRegistry.isDividendRewardEnabled(p.dividendRewardAsset)) {
                revert PourErrors.AssetNotRewardEnabled();
            }
            if (
                (p.quoteAsset == address(0) && p.dividendRewardAsset == whype)
                    || (p.quoteAsset == whype && p.dividendRewardAsset == address(0))
            ) {
                revert PourErrors.AssetNotRewardEnabled();
            }
        }

        if (p.vaultMode == VaultMode.X_HANDLE_SOCIAL || p.vaultMode == VaultMode.COMBO_50_50) {
            if (p.xHandleHash == bytes32(0)) revert PourErrors.ZeroAmount();
        }

        if (p.vaultMode == VaultMode.TEAM_CTO_SPLIT) {
            uint256 len = p.teamSplits.length;
            if (len == 0 || len > MAX_TEAM_SPLITS) revert PourErrors.InvalidSplitBps();

            uint256 sumBps = 0;
            for (uint256 i; i < len; ++i) {
                // Bounded (`<= MAX_TEAM_SPLITS`) launch validation must revert atomically on bad split entries.
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (p.teamSplits[i].account == address(0)) revert PourErrors.ZeroAddress();
                // forge-lint: disable-next-line(require-revert-in-loop)
                if (p.teamSplits[i].bps == 0) revert PourErrors.InvalidSplitBps();
                sumBps += p.teamSplits[i].bps;
            }
            if (sumBps != BPS_DENOMINATOR) revert PourErrors.InvalidSplitBps();
        }

        if (p.vaultMode == VaultMode.POUR_SPLIT) {
            address pourQuote = pourQuoteAsset;
            if (
                p.quoteAsset != pourQuote || p.dividendRewardAsset != pourQuote
                    || !assetRegistry.isDividendRewardEnabled(pourQuote)
            ) {
                revert PourErrors.AssetNotRewardEnabled();
            }
            if (p.teamSplits.length != 2) revert PourErrors.InvalidSplitBps();
            if (p.teamSplits[0].account == address(0) || p.teamSplits[1].account == address(0)) {
                revert PourErrors.ZeroAddress();
            }
            if (p.teamSplits[0].account == p.teamSplits[1].account) {
                revert PourErrors.InvalidSplitBps();
            }
            if (
                p.teamSplits[0].bps != POUR_SPLIT_MARKETING_BPS || p.teamSplits[1].bps != POUR_SPLIT_TREASURY_BPS
                    || uint256(POUR_SPLIT_BURN_BPS) + POUR_SPLIT_DIVIDEND_BPS + p.teamSplits[0].bps
                            + p.teamSplits[1].bps != BPS_DENOMINATOR
            ) {
                revert PourErrors.InvalidSplitBps();
            }
        }

        if (p.quoteAsset == address(0)) {
            if (msg.value != p.devBuyQuote) revert PourErrors.ValueMismatch();
        } else {
            if (msg.value != 0) revert PourErrors.ValueMismatch();
        }

        if (p.devBuyQuote == 0 && p.minDevTokensOut > 0) revert PourErrors.SlippageExceeded();
    }

    /// @dev Resolves the creator-bound or EIP-712 signed pre-mined `CREATE2` salt.
    function _resolveEffectiveSalt(LaunchParams calldata p) internal view returns (bytes32) {
        if (p.saltSig.length > 0) {
            address signer = saltSigner;
            if (signer == address(0)) revert PourErrors.ZeroAddress();
            // EIP-712 salt reservation deadline is minutes long and safe against minor clock drift.
            // forge-lint: disable-next-line(block-timestamp)
            if (block.timestamp > p.saltDeadline) revert PourErrors.SignatureExpired();

            bytes32 structHash =
                keccak256(abi.encode(SALT_RESERVATION_TYPEHASH, p.userSalt, msg.sender, p.saltDeadline));
            (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(_hashTypedDataV4(structHash), p.saltSig);
            if (err != ECDSA.RecoverError.NoError || recovered != signer) revert PourErrors.InvalidSignature();

            return p.userSalt;
        }
        return keccak256(abi.encodePacked(msg.sender, p.userSalt));
    }

    /// @dev Computes validated tick bounds, initial sqrt price, and single-sided liquidity for `FIXED_SUPPLY`.
    function _computeSingleSidedPoolParams(address quoteAsset, bool tokenIsCurrency0)
        internal
        view
        returns (int24 tickLower, int24 tickUpper, uint160 sqrtPriceX96, uint128 liquidity)
    {
        AssetConfig memory qCfg = assetRegistry.getAssetConfig(quoteAsset);
        int256 start = int256(qCfg.startTick);
        int256 range = int256(qCfg.lpRangeTicks);
        if (range <= 0 || start % POOL_TICK_SPACING != 0 || range % POOL_TICK_SPACING != 0) {
            revert PourErrors.InvalidClipConfig();
        }

        int256 lower256;
        int256 upper256;
        if (!tokenIsCurrency0) {
            upper256 = start;
            lower256 = start - range;
        } else {
            lower256 = -start;
            upper256 = lower256 + range;
        }

        if (lower256 < TickMath.MIN_TICK || upper256 > TickMath.MAX_TICK || lower256 >= upper256) {
            revert PourErrors.InvalidClipConfig();
        }

        // Explicitly bounded by `[TickMath.MIN_TICK, TickMath.MAX_TICK]` immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        tickLower = int24(lower256);
        // forge-lint: disable-next-line(unsafe-typecast)
        tickUpper = int24(upper256);

        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(tickUpper);
        uint256 liquidity256;
        if (!tokenIsCurrency0) {
            sqrtPriceX96 = sqrtUpper;
            liquidity256 = FullMath.mulDiv(FIXED_SUPPLY, FixedPoint96.Q96, uint256(sqrtUpper) - uint256(sqrtLower));
        } else {
            sqrtPriceX96 = sqrtLower;
            uint256 intermediate = FullMath.mulDiv(sqrtLower, sqrtUpper, FixedPoint96.Q96);
            liquidity256 = FullMath.mulDiv(FIXED_SUPPLY, intermediate, uint256(sqrtUpper) - uint256(sqrtLower));
        }

        uint128 maxLiquidity = Pool.tickSpacingToMaxLiquidityPerTick(POOL_TICK_SPACING);
        if (liquidity256 == 0 || liquidity256 > maxLiquidity) revert PourErrors.InvalidClipConfig();
        // `liquidity256 <= maxLiquidity <= type(uint128).max` verified on the line above.
        // forge-lint: disable-next-line(unsafe-typecast)
        liquidity = uint128(liquidity256);
    }

    /// @dev Executes the optional atomic developer buy with anti-sniper bypass and strict 10% supply cap enforcement.
    function _executeDevBuy(
        PoolKey memory key,
        bytes32 poolId,
        address quoteAsset,
        address token,
        bool tokenIsCurrency0,
        uint256 devBuyQuote,
        uint256 minDevTokensOut
    ) internal returns (uint256 devTokensOut) {
        if (quoteAsset != address(0)) {
            uint256 balBefore = IERC20(quoteAsset).balanceOf(address(this));
            IERC20(quoteAsset).safeTransferFrom(msg.sender, address(this), devBuyQuote);
            // Exact delta check intentionally rejects fee-on-transfer quote tokens.
            // forge-lint: disable-next-line(incorrect-strict-equality)
            if (IERC20(quoteAsset).balanceOf(address(this)) - balBefore != devBuyQuote) {
                revert PourErrors.ZeroAmount();
            }
        }

        launchHook.setDevBuyBypass(poolId, true);
        _devBuyInFlight = true;
        bytes memory res =
            poolManager.unlock(abi.encode(key, !tokenIsCurrency0, devBuyQuote, quoteAsset, token, msg.sender));
        _devBuyInFlight = false;
        launchHook.setDevBuyBypass(poolId, false);

        devTokensOut = abi.decode(res, (uint256));
        if (devTokensOut > MAX_DEV_BUY_TOKENS) revert PourErrors.DevBuyExceedsCap();
        if (devTokensOut < minDevTokensOut) revert PourErrors.SlippageExceeded();
    }

    /// @dev Ensures a required protocol dependency address is non-zero and holds deployed bytecode.
    function _requireContract(address target) internal view {
        if (target == address(0) || target.code.length == 0) revert PourErrors.ZeroAddress();
    }
}
