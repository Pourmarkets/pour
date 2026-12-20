// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {AssetConfig, PoolConfig, SplitRecipient, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract MockQuoteERC20 is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Pausable ERC-20 quote used to verify a broken/paused token can never head-of-line block peer pool flushes.
contract PausableQuoteERC20 is ERC20 {
    bool public paused;

    constructor() ERC20("Pausable USD", "PUSD") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setPaused(bool paused_) external {
        paused = paused_;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!paused, "TOKEN_PAUSED");
        super._update(from, to, value);
    }
}

/// @dev Router that flash-borrows PoolManager's entire native HYPE balance, executes `count` dust swaps while
///      PoolManager holds 0 HYPE (forcing ERC-6909 deferral on every swap), then returns the flash loan and settles.
contract FlashDrainDustRouter is IUnlockCallback {
    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function runDustAttack(PoolKey calldata key, uint256 swapAmount, uint256 count) external payable {
        poolManager.unlock(abi.encode(key, swapAmount, count, msg.sender, msg.value));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (PoolKey memory key, uint256 swapAmount, uint256 count, address payer, uint256 msgValue) =
            abi.decode(data, (PoolKey, uint256, uint256, address, uint256));

        uint256 drained = address(poolManager).balance;
        if (drained > 0) {
            poolManager.take(CurrencyLibrary.ADDRESS_ZERO, address(this), drained);
        }

        uint256 totalTokenOut;
        for (uint256 i; i < count; ++i) {
            BalanceDelta d = poolManager.swap(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: true,
                    amountSpecified: -int256(swapAmount),
                    sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
                }),
                ""
            );
            totalTokenOut += uint256(int256(d.amount1()));
        }

        uint256 totalNativeOwed = drained + (swapAmount * count);
        require(drained + msgValue >= totalNativeOwed, "INSUFFICIENT_ETH");
        poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
        poolManager.settle{value: totalNativeOwed}();
        poolManager.take(key.currency1, payer, totalTokenOut);

        uint256 excess = (drained + msgValue) - totalNativeOwed;
        if (excess > 0) {
            (bool ok,) = payer.call{value: excess}("");
            require(ok, "REFUND_FAIL");
        }
        return "";
    }
}

contract DummyWHYPE is ERC20 {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_SEND");
    }
}

contract DummyRouter {}

/// @dev Malicious recipient that rejects all native transfers (used to prove swaps cannot be DoS'd).
contract RevertingReceiver {
    receive() external payable {
        revert("NO_ETH");
    }
}

/// @dev Malicious recipient that attempts reentrancy during `claimTeamFees`.
contract ReentrantTeamClaimer {
    LaunchHook public immutable hook;
    bool public attempted;
    bool public blocked;

    constructor(LaunchHook hook_) {
        hook = hook_;
    }

    function claim() external {
        hook.claimTeamFees(address(0));
    }

    receive() external payable {
        if (!attempted) {
            attempted = true;
            try hook.claimTeamFees(address(0)) {}
            catch {
                blocked = true;
            }
        }
    }
}

/// @dev Minimal CREATE2 deployer used to mine valid Uniswap V4 hook flag addresses (`0x20CC`).
contract HookCreate2Deployer {
    function deploy(bytes32 salt, bytes memory creationCode) external returns (address deployed) {
        assembly ("memory-safe") {
            deployed := create2(0, add(creationCode, 0x20), mload(creationCode), salt)
        }
        require(deployed != address(0), "CREATE2_FAILED");
    }

    function predict(bytes32 salt, bytes32 initCodeHash) external view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initCodeHash)))));
    }
}

/// @dev Minimal Uniswap V4 swap router supporting exact-in and exact-out swaps across native and ERC-20 pairs.
contract TestSwapRouter is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function swap(PoolKey calldata key, IPoolManager.SwapParams calldata params, bytes calldata hookData)
        external
        payable
        returns (BalanceDelta delta)
    {
        bytes memory res = poolManager.unlock(abi.encode(key, params, hookData, msg.sender, msg.value));
        delta = abi.decode(res, (BalanceDelta));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (
            PoolKey memory key,
            IPoolManager.SwapParams memory params,
            bytes memory hookData,
            address payer,
            uint256 msgValue
        ) = abi.decode(data, (PoolKey, IPoolManager.SwapParams, bytes, address, uint256));

        BalanceDelta delta = poolManager.swap(key, params, hookData);

        uint256 nativeSpent = _settleOrTake(key.currency0, delta.amount0(), payer, msgValue);
        nativeSpent += _settleOrTake(key.currency1, delta.amount1(), payer, msgValue - nativeSpent);

        if (msgValue > nativeSpent) {
            (bool ok,) = payer.call{value: msgValue - nativeSpent}("");
            require(ok, "REFUND_FAIL");
        }

        return abi.encode(delta);
    }

    function _settleOrTake(Currency currency, int128 amount, address payer, uint256 nativeAvail)
        internal
        returns (uint256 nativeUsed)
    {
        if (amount < 0) {
            uint256 payAmt = uint256(int256(-amount));
            if (currency.isAddressZero()) {
                require(nativeAvail >= payAmt, "INSUFFICIENT_NATIVE");
                poolManager.settle{value: payAmt}();
                return payAmt;
            }
            poolManager.sync(currency);
            require(IERC20(Currency.unwrap(currency)).transferFrom(payer, address(poolManager), payAmt), "TF_FAIL");
            poolManager.settle();
        } else if (amount > 0) {
            poolManager.take(currency, payer, uint256(int256(amount)));
        }
    }
}

/// @dev Minimal mock factory contract used to test factory-gated LaunchHook registration and LP locking.
contract MockLaunchFactory {
    IPoolManager public immutable poolManager;
    LaunchHook public immutable hook;
    HardAssetDividendVault public immutable dividendVault;
    address public immutable memeImpl;

    constructor(IPoolManager poolManager_, LaunchHook hook_, HardAssetDividendVault dividendVault_, address memeImpl_) {
        poolManager = poolManager_;
        hook = hook_;
        dividendVault = dividendVault_;
        memeImpl = memeImpl_;
    }

    function deployCloneWithOrder(bytes32 baseSalt, address quoteAsset, bool wantTokenLessThanQuote)
        external
        returns (address token)
    {
        for (uint256 i; i < 4000; ++i) {
            bytes32 salt = keccak256(abi.encodePacked(baseSalt, i));
            address predicted = Clones.predictDeterministicAddress(memeImpl, salt, address(this));
            bool isLess = predicted < quoteAsset;
            if (isLess == wantTokenLessThanQuote) {
                return Clones.cloneDeterministic(memeImpl, salt);
            }
        }
        revert("ORDER_NOT_FOUND");
    }

    function launchPool(
        address token,
        PoolKey calldata key,
        PoolConfig calldata cfg,
        SplitRecipient[] calldata splits,
        uint160 sqrtPriceX96,
        int24 tickLower,
        int24 tickUpper,
        int256 liquidityDelta,
        bool registerDividend
    ) external returns (BalanceDelta delta) {
        if (registerDividend) {
            address[] memory excluded = new address[](3);
            excluded[0] = address(poolManager);
            excluded[1] = address(hook);
            excluded[2] = address(this);
            dividendVault.registerToken(token, cfg.quoteAsset, cfg.dividendRewardAsset, excluded);
            MemeToken(token).initialize("POUR Meme", "PMEME", address(this), address(dividendVault));
        } else {
            MemeToken(token).initialize("POUR Meme", "PMEME", address(this), address(0));
        }

        hook.registerPool(key, cfg, splits);
        poolManager.initialize(key, sqrtPriceX96);

        IERC20(token).approve(address(hook), type(uint256).max);
        delta = hook.addInitialLiquidity(key, tickLower, tickUpper, liquidityDelta);
    }

    function registerOnly(PoolKey calldata key, PoolConfig calldata cfg, SplitRecipient[] calldata splits) external {
        hook.registerPool(key, cfg, splits);
    }

    function initOnly(PoolKey calldata key, uint160 sqrtPriceX96) external {
        poolManager.initialize(key, sqrtPriceX96);
    }

    function addLiqOnly(PoolKey calldata key, int24 tickLower, int24 tickUpper, int256 liquidityDelta)
        external
        payable
        returns (BalanceDelta)
    {
        return hook.addInitialLiquidity{value: msg.value}(key, tickLower, tickUpper, liquidityDelta);
    }

    function setBypass(bytes32 poolId, bool active) external {
        hook.setDevBuyBypass(poolId, active);
    }
}

/// @dev Minimal harness exposing `_routeCreatorFee` so out-of-range enum fallback can be asserted directly.
contract LaunchHookRouteHarness is LaunchHook {
    constructor(
        address poolManager_,
        address registry_,
        address referralVault_,
        address socialFeeVault_,
        address dividendVault_,
        address dailyArena_,
        address pourBuybackVault_,
        address treasury_,
        address governance_,
        address keeper_,
        address deployer_
    )
        LaunchHook(
            poolManager_,
            registry_,
            referralVault_,
            socialFeeVault_,
            dividendVault_,
            dailyArena_,
            pourBuybackVault_,
            treasury_,
            governance_,
            keeper_,
            deployer_
        )
    {}

    function exposedRouteCreatorFee(PoolId poolId, uint8 rawMode, address quoteAsset, uint256 creatorFee) external {
        _routeCreatorFee(poolId, poolConfigs[poolId], rawMode, quoteAsset, creatorFee);
    }
}

contract LaunchHookTest is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    IPoolManager internal poolManager;
    AssetRegistry internal registry;
    ReferralVault internal referralVault;
    SocialFeeVault internal socialFeeVault;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal dividendVault;
    DailyArena internal dailyArena;
    PourBuybackVault internal pourBuybackVault;
    MemeToken internal memeImpl;
    LaunchHook internal hook;
    MockLaunchFactory internal factory;
    TestSwapRouter internal swapRouter;
    HookCreate2Deployer internal hookDeployer;
    DummyWHYPE internal whype;
    DummyRouter internal v3Router;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal treasury = makeAddr("treasury");
    address internal oauthAttestor = makeAddr("oauthAttestor");
    address internal creator = makeAddr("creator");
    address internal trader = makeAddr("trader");
    address internal referrer = makeAddr("referrer");

    function setUp() public {
        vm.warp(1_700_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        whype = new DummyWHYPE();
        v3Router = new DummyRouter();
        registry = new AssetRegistry(governance, address(poolManager), makeAddr("v3Factory"), address(whype));
        referralVault = new ReferralVault();
        socialFeeVault = new SocialFeeVault(governance, oauthAttestor);
        filler = new HardAssetFiller(governance, keeper, treasury);
        dividendVault = new HardAssetDividendVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            address(filler)
        );
        dailyArena = new DailyArena(governance, keeper, address(registry), address(poolManager), address(filler));
        pourBuybackVault = new PourBuybackVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            50 ether,
            300
        );
        memeImpl = new MemeToken();
        hookDeployer = new HookCreate2Deployer();
        swapRouter = new TestSwapRouter(poolManager);

        bytes memory creationCode = abi.encodePacked(
            type(LaunchHook).creationCode,
            abi.encode(
                address(poolManager),
                address(registry),
                address(referralVault),
                address(socialFeeVault),
                address(dividendVault),
                address(dailyArena),
                address(pourBuybackVault),
                treasury,
                governance,
                keeper,
                address(this)
            )
        );
        bytes32 initCodeHash = keccak256(creationCode);
        bytes32 salt;
        address predicted;
        for (uint256 i; i < 200_000; ++i) {
            salt = bytes32(i);
            predicted = hookDeployer.predict(salt, initCodeHash);
            if ((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) {
                break;
            }
        }
        require((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS, "SALT_NOT_FOUND");
        hook = LaunchHook(payable(hookDeployer.deploy(salt, creationCode)));

        factory = new MockLaunchFactory(poolManager, hook, dividendVault, address(memeImpl));

        hook.setLaunchFactoryOnce(address(factory));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));

        vm.prank(governance);
        registry.setAssetConfig(
            address(0),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );

        vm.deal(trader, 500 ether);
    }

    function _launchNativePool(
        bytes32 saltTag,
        uint16 totalFeeBps,
        bool antiSniper,
        VaultMode mode,
        bytes32 xHandleHash,
        SplitRecipient[] memory splits
    ) internal returns (address token, PoolKey memory key) {
        token = factory.deployCloneWithOrder(saltTag, address(0), false);
        key = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(token),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfg = PoolConfig({
            token: token,
            quoteAsset: address(0),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: totalFeeBps,
            feeLocked: false,
            antiSniperEnabled: antiSniper,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: mode,
            dividendRewardAsset: address(0),
            xHandleHash: xHandleHash
        });
        bool needsDiv =
            (mode == VaultMode.HARD_ASSET_DIVIDEND || mode == VaultMode.COMBO_50_50 || mode == VaultMode.POUR_SPLIT);
        // Single-sided currency1 (token) liquidity on [0, 60_000] starting at tick 60_000.
        factory.launchPool(
            token, key, cfg, splits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, needsDiv
        );
    }

    function _flushAllPending(PoolId poolId, address quoteAsset, address ref, uint256 epoch) internal {
        if (hook.pendingPoolCreatorFees(poolId) > 0) {
            hook.flushPoolCreatorFees(poolId);
        }
        if (hook.pendingPourFees(quoteAsset) > 0 || hook.pendingTreasuryFees(quoteAsset) > 0) {
            hook.flushProtocolFees(quoteAsset);
        }
        if (quoteAsset == address(0) && hook.pendingArenaPot(epoch) > 0) {
            hook.flushArenaPot(epoch);
        }
        if (quoteAsset != address(0) && hook.pendingArenaAssetPot(quoteAsset) > 0) {
            hook.flushArenaAssetPot(quoteAsset);
        }
        if (ref != address(0) && hook.pendingReferralFees(ref, quoteAsset) > 0) {
            hook.flushReferralFees(ref, quoteAsset);
        }
    }

    function _assertZeroPending(PoolId poolId, address quoteAsset, address ref, uint256 epoch) internal view {
        assertEq(hook.pendingPoolCreatorFees(poolId), 0);
        assertEq(hook.pendingPourFees(quoteAsset), 0);
        assertEq(hook.pendingTreasuryFees(quoteAsset), 0);
        if (quoteAsset == address(0)) {
            assertEq(hook.pendingArenaPot(epoch), 0);
        } else {
            assertEq(hook.pendingArenaAssetPot(quoteAsset), 0);
        }
        if (ref != address(0)) {
            assertEq(hook.pendingReferralFees(ref, quoteAsset), 0);
        }
    }

    function test_direct_pool_init_and_non_pool_manager_call_revert() public {
        address token = factory.deployCloneWithOrder(bytes32("direct-init"), address(0), false);

        PoolKey memory key = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(token),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        uint160 sqrtPrice = TickMath.getSqrtPriceAtTick(60_000);

        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(PourErrors.DirectPoolInitForbidden.selector),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        poolManager.initialize(key, sqrtPrice);

        PoolConfig memory cfg = PoolConfig({
            token: token,
            quoteAsset: address(0),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        factory.registerOnly(key, cfg, noSplits);

        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(PourErrors.DirectPoolInitForbidden.selector),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        poolManager.initialize(key, sqrtPrice);

        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.beforeInitialize(address(factory), key, sqrtPrice);

        IPoolManager.SwapParams memory sp = IPoolManager.SwapParams({
            zeroForOne: true, amountSpecified: -1 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
        });
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.beforeSwap(trader, key, sp, "");

        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.afterSwap(trader, key, sp, BalanceDelta.wrap(0), "");

        vm.expectRevert(PourErrors.ConfigLocked.selector);
        hook.setLaunchFactoryOnce(address(factory));

        MemeToken(token).initialize("POUR Meme", "PMEME", address(factory), address(0));
        factory.initOnly(key, sqrtPrice);

        vm.expectRevert(PourErrors.ZeroAmount.selector);
        factory.addLiqOnly(key, 0, 60_000, -1000);

        vm.prank(address(factory));
        IERC20(token).approve(address(hook), type(uint256).max);
        factory.addLiqOnly(key, 0, 60_000, 1_000_000e18);

        (uint128 posLiq,,) = poolManager.getPositionInfo(key.toId(), address(hook), 0, 60_000, bytes32(0));
        assertEq(posLiq, 1_000_000e18);
    }

    function test_native_hype_pool_exact_in_and_exact_out_buy_sell_quote_only_fees() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (address token, PoolKey memory key) =
            _launchNativePool(bytes32("hype-4q"), 200, false, VaultMode.HARD_ASSET_DIVIDEND, bytes32(0), noSplits);

        bytes memory refData = abi.encode(referrer);
        uint256 epoch = dailyArena.currentEpoch();

        // 1) Exact-In BUY on empty PoolManager: uses ERC-6909 flash-accounting fallback so first buy never reverts!
        vm.prank(trader, trader);
        BalanceDelta buyInDelta = swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            refData
        );

        assertEq(buyInDelta.amount0(), -10 ether);
        uint256 boughtTokens = uint256(int256(buyInDelta.amount1()));
        assertGt(boughtTokens, 0);
        assertEq(IERC20(token).balanceOf(address(hook)), 0);
        // Buyer volume & protocol fee are attributed immediately in the swap's UTC epoch even before flush.
        assertEq(dailyArena.epochTokenFees(epoch, token), 0.04 ether);
        assertEq(dailyArena.epochRefFees(epoch, referrer), 0.04 ether);
        assertEq(hook.pendingPoolCreatorFees(key.toId()), 0.16 ether);
        assertEq(hook.pendingArenaPot(epoch), 0.006 ether);
        assertEq(hook.pendingReferralFees(referrer, address(0)), 0.01 ether);
        _flushAllPending(key.toId(), address(0), referrer, epoch);
        _assertZeroPending(key.toId(), address(0), referrer, epoch);

        // Exact 200 bps = 0.20 HYPE: 0.04 protocol (0.01 treasury, 0.01 ref, 0.006 arena, 0.014 pour) + 0.16 dividend.
        assertEq(hook.teamClaimable(treasury, address(0)), 0.01 ether);
        assertEq(referralVault.claimable(referrer, address(0)), 0.01 ether);
        assertEq(dailyArena.epochPot(epoch), 0.006 ether);
        assertEq(pourBuybackVault.pendingHype(), 0.014 ether);
        (,,,, uint256 divPending,,,,,) = dividendVault.tokenStates(token);
        assertEq(divPending, 0.16 ether);

        // 2) Exact-In SELL (PoolManager now holds HYPE -> instant `take` path, 0 pending ERC-6909 claims!).
        uint256 sellInTokens = boughtTokens / 4;
        uint256 traderEthBefore = trader.balance;
        uint256 divBefore = divPending;
        uint256 refBefore = referralVault.claimable(referrer, address(0));
        uint256 treasuryBefore = hook.teamClaimable(treasury, address(0));
        uint256 arenaBefore = dailyArena.epochPot(epoch);
        uint256 pourBefore = pourBuybackVault.pendingHype();

        vm.startPrank(trader, trader);
        IERC20(token).approve(address(swapRouter), type(uint256).max);
        BalanceDelta sellInDelta = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: false,
                amountSpecified: -int256(sellInTokens),
                sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
            }),
            refData
        );
        vm.stopPrank();

        _assertZeroPending(key.toId(), address(0), referrer, epoch);
        assertEq(IERC20(token).balanceOf(address(hook)), 0);
        uint256 netHypeOut = uint256(int256(sellInDelta.amount0()));
        assertEq(trader.balance - traderEthBefore, netHypeOut);

        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        uint256 totalSellInFee = (hook.teamClaimable(treasury, address(0)) - treasuryBefore)
            + (referralVault.claimable(referrer, address(0)) - refBefore) + (dailyArena.epochPot(epoch) - arenaBefore)
            + (pourBuybackVault.pendingHype() - pourBefore) + (divPending - divBefore);
        uint256 grossSellInHype = netHypeOut + totalSellInFee;
        assertEq(totalSellInFee, FullMath.mulDivRoundingUp(grossSellInHype, 200, 10_000));
        assertEq(divPending - divBefore, totalSellInFee - ((totalSellInFee * 40) / 200));

        // 3) Exact-Out BUY: receive exact `exactMemeOut` tokens, paying gross HYPE (unspecified = quote -> afterSwap fee).
        uint256 exactMemeOut = boughtTokens / 8;
        traderEthBefore = trader.balance;
        divBefore = divPending;
        refBefore = referralVault.claimable(referrer, address(0));
        treasuryBefore = hook.teamClaimable(treasury, address(0));
        arenaBefore = dailyArena.epochPot(epoch);
        pourBefore = pourBuybackVault.pendingHype();

        vm.prank(trader, trader);
        BalanceDelta buyOutDelta = swapRouter.swap{value: 20 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: int256(exactMemeOut), sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            refData
        );

        assertEq(uint256(int256(buyOutDelta.amount1())), exactMemeOut);
        assertEq(IERC20(token).balanceOf(address(hook)), 0);
        uint256 grossBuyOutHype = traderEthBefore - trader.balance;
        assertEq(grossBuyOutHype, uint256(int256(-buyOutDelta.amount0())));

        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        uint256 totalBuyOutFee = (hook.teamClaimable(treasury, address(0)) - treasuryBefore)
            + (referralVault.claimable(referrer, address(0)) - refBefore) + (dailyArena.epochPot(epoch) - arenaBefore)
            + (pourBuybackVault.pendingHype() - pourBefore) + (divPending - divBefore);
        uint256 netPoolHype = grossBuyOutHype - totalBuyOutFee;
        assertEq(totalBuyOutFee, FullMath.mulDivRoundingUp(netPoolHype, 200, 9800));
        assertEq(divPending - divBefore, totalBuyOutFee - ((totalBuyOutFee * 40) / 200));

        // 4) Exact-Out SELL: receive exact `1 ether` HYPE net by selling meme tokens (specified = quote -> beforeSwap fee).
        uint256 exactHypeOut = 1 ether;
        traderEthBefore = trader.balance;
        divBefore = divPending;
        refBefore = referralVault.claimable(referrer, address(0));
        treasuryBefore = hook.teamClaimable(treasury, address(0));
        arenaBefore = dailyArena.epochPot(epoch);
        pourBefore = pourBuybackVault.pendingHype();

        vm.prank(trader, trader);
        BalanceDelta sellOutDelta = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: false, amountSpecified: int256(exactHypeOut), sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
            }),
            refData
        );

        assertEq(uint256(int256(sellOutDelta.amount0())), exactHypeOut);
        assertEq(trader.balance - traderEthBefore, exactHypeOut);
        assertEq(IERC20(token).balanceOf(address(hook)), 0);

        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        uint256 expectedSellOutFee = FullMath.mulDivRoundingUp(exactHypeOut, 200, 9800);
        uint256 actualSellOutFee = (hook.teamClaimable(treasury, address(0)) - treasuryBefore)
            + (referralVault.claimable(referrer, address(0)) - refBefore) + (dailyArena.epochPot(epoch) - arenaBefore)
            + (pourBuybackVault.pendingHype() - pourBefore) + (divPending - divBefore);
        assertEq(actualSellOutFee, expectedSellOutFee);
    }

    function test_erc20_quote_both_currency_orderings_capture_quote_only_fee() public {
        MockQuoteERC20 quote = new MockQuoteERC20("USD Coin", "USDC", 18);
        quote.mint(trader, 1_000_000 ether);
        vm.prank(trader);
        quote.approve(address(swapRouter), type(uint256).max);

        SplitRecipient[] memory noSplits = new SplitRecipient[](0);

        // Ordering A: token < quote (tokenIsCurrency0 == true). Single-sided currency0 (token) at tickLower = -60_000.
        address tokenA = factory.deployCloneWithOrder(bytes32("erc20-a"), address(quote), true);
        assertTrue(tokenA < address(quote));
        PoolKey memory keyA = PoolKey({
            currency0: Currency.wrap(tokenA),
            currency1: Currency.wrap(address(quote)),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfgA = PoolConfig({
            token: tokenA,
            quoteAsset: address(quote),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: true,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            tokenA, keyA, cfgA, noSplits, TickMath.getSqrtPriceAtTick(-60_000), -60_000, 0, 10_000_000e18, false
        );

        _assertAllFourQuadrantsErc20(keyA, tokenA, address(quote), true);

        // Ordering B: quote < token (tokenIsCurrency0 == false). Single-sided currency1 (token) at tickUpper = 60_000.
        address tokenB = factory.deployCloneWithOrder(bytes32("erc20-b"), address(quote), false);
        assertTrue(address(quote) < tokenB);
        PoolKey memory keyB = PoolKey({
            currency0: Currency.wrap(address(quote)),
            currency1: Currency.wrap(tokenB),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfgB = PoolConfig({
            token: tokenB,
            quoteAsset: address(quote),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            tokenB, keyB, cfgB, noSplits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, false
        );

        _assertAllFourQuadrantsErc20(keyB, tokenB, address(quote), false);

        // Non-HYPE pools accrue pendingAssetPot without touching native HYPE epochPot until converted.
        assertEq(dailyArena.epochPot(dailyArena.currentEpoch()), 0);
        assertGt(dailyArena.pendingAssetPot(address(quote)), 0);
    }

    function _assertAllFourQuadrantsErc20(PoolKey memory key, address token, address quote, bool tokenIsC0) internal {
        bytes memory refData = abi.encode(referrer);
        bool buyZeroForOne = !tokenIsC0;
        uint160 buyLimit = buyZeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        uint160 sellLimit = buyZeroForOne ? TickMath.MAX_SQRT_PRICE - 1 : TickMath.MIN_SQRT_PRICE + 1;

        uint256 treasuryBefore = hook.teamClaimable(treasury, quote);
        uint256 refBefore = referralVault.claimable(referrer, quote);
        uint256 arenaBefore = dailyArena.pendingAssetPot(quote);
        uint256 pourBefore = pourBuybackVault.pendingErc20(quote);
        uint256 buybackBefore = hook.tokenBuybackPending(token, quote);

        // 1) Exact-In Buy: 100 quote in -> meme out.
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(swapRouter), type(uint256).max);
        BalanceDelta d1 = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: buyZeroForOne, amountSpecified: -100 ether, sqrtPriceLimitX96: buyLimit
            }),
            refData
        );
        vm.stopPrank();

        uint256 bought = uint256(int256(tokenIsC0 ? d1.amount0() : d1.amount1()));
        assertGt(bought, 0);
        _flushAllPending(key.toId(), quote, referrer, dailyArena.currentEpoch());
        assertEq(IERC20(token).balanceOf(address(hook)), 0);
        // 200 bps of 100 = 2 quote: 0.1 treasury, 0.1 ref, 0.06 arena (6 bps), 0.14 pour (14 bps), 1.6 token buyback.
        assertEq(hook.teamClaimable(treasury, quote) - treasuryBefore, 0.1 ether);
        assertEq(referralVault.claimable(referrer, quote) - refBefore, 0.1 ether);
        assertEq(dailyArena.pendingAssetPot(quote) - arenaBefore, 0.06 ether);
        assertEq(pourBuybackVault.pendingErc20(quote) - pourBefore, 0.14 ether);
        assertEq(hook.tokenBuybackPending(token, quote) - buybackBefore, 1.6 ether);

        // 2) Exact-In Sell: sell 1/4 bought tokens for quote.
        buybackBefore = hook.tokenBuybackPending(token, quote);
        vm.prank(trader, trader);
        BalanceDelta d2 = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: !buyZeroForOne, amountSpecified: -int256(bought / 4), sqrtPriceLimitX96: sellLimit
            }),
            refData
        );
        assertGt(tokenIsC0 ? d2.amount1() : d2.amount0(), 0);
        assertEq(IERC20(token).balanceOf(address(hook)), 0);
        assertGt(hook.tokenBuybackPending(token, quote), buybackBefore);

        // 3) Exact-Out Buy: receive exact `bought / 8` meme tokens.
        buybackBefore = hook.tokenBuybackPending(token, quote);
        vm.prank(trader, trader);
        BalanceDelta d3 = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: buyZeroForOne, amountSpecified: int256(bought / 8), sqrtPriceLimitX96: buyLimit
            }),
            refData
        );
        assertEq(uint256(int256(tokenIsC0 ? d3.amount0() : d3.amount1())), bought / 8);
        assertEq(IERC20(token).balanceOf(address(hook)), 0);
        assertGt(hook.tokenBuybackPending(token, quote), buybackBefore);

        // 4) Exact-Out Sell: receive exact `5 ether` quote net.
        buybackBefore = hook.tokenBuybackPending(token, quote);
        uint256 traderQuoteBefore = IERC20(quote).balanceOf(trader);
        vm.prank(trader, trader);
        BalanceDelta d4 = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: !buyZeroForOne, amountSpecified: 5 ether, sqrtPriceLimitX96: sellLimit
            }),
            refData
        );
        assertEq(uint256(int256(tokenIsC0 ? d4.amount1() : d4.amount0())), 5 ether);
        assertEq(IERC20(quote).balanceOf(trader) - traderQuoteBefore, 5 ether);
        assertEq(IERC20(token).balanceOf(address(hook)), 0);
        assertGt(hook.tokenBuybackPending(token, quote), buybackBefore);
    }

    function test_external_empty_hookdata_routes_referral_share_to_arena_and_burn() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (, PoolKey memory key) =
            _launchNativePool(bytes32("empty-hookdata"), 200, false, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);

        uint256 epoch = dailyArena.currentEpoch();

        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _flushAllPending(key.toId(), address(0), address(0), epoch);

        // Protocol fee = 0.04 HYPE: treasury = 0.01 (10 bps), ref = 0 (unreferred 10 bps split 5+5),
        // arena = 0.006 + 0.005 = 0.011 (11 bps), pour = 0.014 + 0.005 = 0.019 (19 bps).
        assertEq(referralVault.totalUnclaimed(address(0)), 0);
        assertEq(hook.teamClaimable(treasury, address(0)), 0.01 ether);
        assertEq(dailyArena.epochPot(epoch), 0.011 ether);
        assertEq(pourBuybackVault.pendingHype(), 0.019 ether);

        // Second swap with arbitrary non-address 32-byte hookData succeeds instantaneously (no ERC-6909 deferral).
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            abi.encode(bytes32(type(uint256).max))
        );
        _assertZeroPending(key.toId(), address(0), address(0), epoch);
        assertEq(dailyArena.epochPot(epoch), 0.022 ether);
        assertEq(pourBuybackVault.pendingHype(), 0.038 ether);
    }

    function test_valid_referrer_hookdata_credits_instant_10bps_and_blocks_self_referral() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (address token, PoolKey memory key) =
            _launchNativePool(bytes32("ref-check"), 200, false, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);

        uint256 epoch = dailyArena.currentEpoch();

        // Direct swap from an unauthorized router: 32-byte hookData credits referrer and attributes arena payer to swap sender.
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            abi.encode(referrer)
        );
        _flushAllPending(key.toId(), address(0), referrer, epoch);
        assertEq(referralVault.claimable(referrer, address(0)), 0.01 ether);
        assertEq(dailyArena.epochRefFees(epoch, referrer), 0.04 ether);
        assertEq(dailyArena.epochBuyerVolume(epoch, token, address(swapRouter)), 10 ether);

        // Unauthorized router cannot spoof payer in 64-byte hookData; payer remains swap sender.
        address spoofedPayer = makeAddr("spoofedPayer");
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            abi.encode(referrer, spoofedPayer)
        );
        assertEq(dailyArena.epochBuyerVolume(epoch, token, spoofedPayer), 0);
        assertTrue(dailyArena.epochBuyerCounted(epoch, token, address(swapRouter)));
        assertEq(dailyArena.epochTokenUniqueBuyers(epoch, token), 1);

        // Self-referral matching swap sender (router) is blocked.
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            abi.encode(address(swapRouter))
        );
        assertEq(referralVault.claimable(address(swapRouter), address(0)), 0);

        // setZapRouterOnce is deployer-only, non-zero, and single-use.
        vm.prank(trader);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.setZapRouterOnce(address(swapRouter));

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        hook.setZapRouterOnce(address(0));

        hook.setZapRouterOnce(address(swapRouter));
        assertEq(hook.zapRouter(), address(swapRouter));

        vm.expectRevert(PourErrors.ConfigLocked.selector);
        hook.setZapRouterOnce(address(swapRouter));

        // Authorized router passing 64-byte (referrer, payer) blocks self-referral against payer and credits payer in arena.
        address smartWallet = makeAddr("smartWallet");
        uint256 arenaBefore = dailyArena.epochPot(epoch);
        uint256 pourBefore = pourBuybackVault.pendingHype();
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            abi.encode(smartWallet, smartWallet)
        );
        assertEq(referralVault.claimable(smartWallet, address(0)), 0);
        assertEq(dailyArena.epochPot(epoch) - arenaBefore, 0.011 ether);
        assertEq(pourBuybackVault.pendingHype() - pourBefore, 0.019 ether);
        assertEq(dailyArena.epochBuyerVolume(epoch, token, smartWallet), 10 ether);
        assertEq(dailyArena.epochBuyerVolume(epoch, token, trader), 0);
    }

    function test_anti_sniper_99pct_linear_decay_routes_excess_100pct_to_protocol_never_dev() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (address token, PoolKey memory key) =
            _launchNativePool(bytes32("sniper"), 200, true, VaultMode.HARD_ASSET_DIVIDEND, bytes32(0), noSplits);
        uint256 launchTs = block.timestamp;
        uint256 epoch = dailyArena.currentEpoch();

        // Atomic devBuyBypass pays base 200 bps only at t = 0.
        factory.setBypass(PoolId.unwrap(key.toId()), true);
        vm.prank(trader, trader);
        swapRouter.swap{value: 1 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -1 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        factory.setBypass(PoolId.unwrap(key.toId()), false);
        _flushAllPending(key.toId(), address(0), address(0), epoch);

        (,,,, uint256 divPending,,,,,) = dividendVault.tokenStates(token);
        assertEq(divPending, 0.016 ether);
        assertEq(dailyArena.epochPot(epoch), 0.0011 ether);
        assertEq(pourBuybackVault.pendingHype(), 0.0019 ether);

        // t = 0 without bypass: 99% fee = 9.9 HYPE on 10 HYPE buy (exceeds PoolManager 1 HYPE balance -> ERC-6909!).
        // Base = 0.2 HYPE (0.04 protocol + 0.16 creator); Sniper excess = 9.7 HYPE -> 4.85 arena + 4.85 pour, 0 to dev!
        uint256 divBefore = divPending;
        uint256 arenaBefore = dailyArena.epochPot(epoch);
        uint256 pourBefore = pourBuybackVault.pendingHype();
        uint256 treasuryBefore = hook.teamClaimable(treasury, address(0));

        vm.prank(trader, trader);
        BalanceDelta sniperBuy = swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        assertGt(hook.pendingArenaPot(epoch), 0);
        _flushAllPending(key.toId(), address(0), address(0), epoch);

        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        assertEq(divPending - divBefore, 0.16 ether);
        assertEq(hook.teamClaimable(treasury, address(0)) - treasuryBefore, 0.01 ether);
        assertEq(dailyArena.epochPot(epoch) - arenaBefore, 0.011 ether + 4.85 ether);
        assertEq(pourBuybackVault.pendingHype() - pourBefore, 0.019 ether + 4.85 ether);

        // Exact-Out Buy at t = 0 must ALSO pay 99% sniper tax (cannot bypass anti-sniper via exact-out).
        uint256 tinyOut = uint256(int256(sniperBuy.amount1())) / 2;
        uint256 ethBefore = trader.balance;
        vm.prank(trader, trader);
        BalanceDelta exactOutSniper = swapRouter.swap{value: 20 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: int256(tinyOut), sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        uint256 exactOutSpent = ethBefore - trader.balance;
        assertEq(uint256(int256(exactOutSniper.amount1())), tinyOut);
        _flushAllPending(key.toId(), address(0), address(0), epoch);
        // Net pool input ~0.05 HYPE -> 99% grossed up means total spent ~5 HYPE (> 4.5 HYPE).
        assertGt(exactOutSpent, 4.5 ether);

        // t = 450s (midpoint): effectiveFeeBps = 200 + (9700 * 450) / 900 = 5050 bps (50.5%).
        vm.warp(launchTs + 450);
        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        divBefore = divPending;
        arenaBefore = dailyArena.epochPot(epoch);
        pourBefore = pourBuybackVault.pendingHype();

        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _flushAllPending(key.toId(), address(0), address(0), epoch);
        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        // Total fee = 5.05 HYPE; base = 0.20 (creator 0.16); excess = 4.85 -> 2.425 arena + 2.425 pour.
        assertEq(divPending - divBefore, 0.16 ether);
        assertEq(dailyArena.epochPot(epoch) - arenaBefore, 0.011 ether + 2.425 ether);
        assertEq(pourBuybackVault.pendingHype() - pourBefore, 0.019 ether + 2.425 ether);

        // Sells during sniper window pay strictly base 200 bps (never sniper tax).
        uint256 sellAmt = IERC20(token).balanceOf(trader) / 4;
        divBefore = divPending;
        arenaBefore = dailyArena.epochPot(epoch);
        pourBefore = pourBuybackVault.pendingHype();
        treasuryBefore = hook.teamClaimable(treasury, address(0));
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(swapRouter), type(uint256).max);
        BalanceDelta sellDuringSniper = swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: false, amountSpecified: -int256(sellAmt), sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        vm.stopPrank();
        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        uint256 sellFee = (hook.teamClaimable(treasury, address(0)) - treasuryBefore)
            + (dailyArena.epochPot(epoch) - arenaBefore) + (pourBuybackVault.pendingHype() - pourBefore)
            + (divPending - divBefore);
        uint256 sellGross = uint256(int256(sellDuringSniper.amount0())) + sellFee;
        assertEq(sellFee, FullMath.mulDivRoundingUp(sellGross, 200, 10_000));

        // t = 900s: decay complete, buy pays strictly base 200 bps.
        vm.warp(launchTs + 900);
        divBefore = divPending;
        arenaBefore = dailyArena.epochPot(epoch);
        pourBefore = pourBuybackVault.pendingHype();
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        assertEq(divPending - divBefore, 0.16 ether);
        assertEq(dailyArena.epochPot(epoch) - arenaBefore, 0.011 ether);
        assertEq(pourBuybackVault.pendingHype() - pourBefore, 0.019 ether);
    }

    function test_creator_can_lower_and_lock_fee_never_raise() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (address token, PoolKey memory key) =
            _launchNativePool(bytes32("lower-fee"), 300, false, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);
        bytes32 rawPoolId = PoolId.unwrap(key.toId());

        // Non-creator cannot lower or lock.
        vm.prank(trader);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.lowerTotalFee(rawPoolId, 200);

        vm.prank(trader);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.lockFeePermanently(rawPoolId);

        // Creator cannot raise or set equal fee or drop below PROTOCOL_FEE_BPS (40).
        vm.startPrank(creator);
        vm.expectRevert(PourErrors.CannotRaiseFee.selector);
        hook.lowerTotalFee(rawPoolId, 500);

        vm.expectRevert(PourErrors.CannotRaiseFee.selector);
        hook.lowerTotalFee(rawPoolId, 300);

        vm.expectRevert(PourErrors.InvalidFeeTier.selector);
        hook.lowerTotalFee(rawPoolId, 39);

        // Lower 300 -> 100 bps: creator gets 60 bps, protocol keeps 40 bps.
        hook.lowerTotalFee(rawPoolId, 100);
        vm.stopPrank();

        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _flushAllPending(key.toId(), address(0), address(0), dailyArena.currentEpoch());
        assertEq(hook.tokenBuybackPending(token, address(0)), 0.06 ether);
        assertEq(hook.teamClaimable(treasury, address(0)), 0.01 ether);

        // Lower 100 -> 40 bps (floor): creator gets 0, protocol gets 40 bps cleanly without revert.
        vm.prank(creator);
        hook.lowerTotalFee(rawPoolId, 40);

        uint256 buybackBefore = hook.tokenBuybackPending(token, address(0));
        uint256 treasuryBefore = hook.teamClaimable(treasury, address(0));
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        assertEq(hook.tokenBuybackPending(token, address(0)), buybackBefore);
        assertEq(hook.teamClaimable(treasury, address(0)) - treasuryBefore, 0.01 ether);

        // Lock permanently -> neither lower nor lock can run again.
        vm.startPrank(creator);
        hook.lockFeePermanently(rawPoolId);

        vm.expectRevert(PourErrors.FeeLocked.selector);
        hook.lowerTotalFee(rawPoolId, 40);

        vm.expectRevert(PourErrors.FeeLocked.selector);
        hook.lockFeePermanently(rawPoolId);
        vm.stopPrank();
    }

    function test_all_five_vault_modes_and_clipped_token_buyback_burn_to_dead() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        bytes32 handleB = keccak256("pour_social_b");
        bytes32 handleC = keccak256("pour_social_c");

        // Mode A: HARD_ASSET_DIVIDEND
        (address tokenA, PoolKey memory keyA) =
            _launchNativePool(bytes32("mode-a"), 200, false, VaultMode.HARD_ASSET_DIVIDEND, bytes32(0), noSplits);
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            keyA,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _flushAllPending(keyA.toId(), address(0), address(0), dailyArena.currentEpoch());
        (,,,, uint256 divPendingA,,,,,) = dividendVault.tokenStates(tokenA);
        assertEq(divPendingA, 0.16 ether);

        // Mode B: X_HANDLE_SOCIAL + real 60-day expiry sweep into LaunchHook.accrueTokenBuyback
        (address tokenB, PoolKey memory keyB) =
            _launchNativePool(bytes32("mode-b"), 200, false, VaultMode.X_HANDLE_SOCIAL, handleB, noSplits);
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            keyB,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _assertZeroPending(keyB.toId(), address(0), address(0), dailyArena.currentEpoch());
        assertEq(socialFeeVault.unclaimed(tokenB, handleB, address(0)), 0.16 ether);

        uint256 warpStart = vm.getBlockTimestamp();
        vm.warp(warpStart + 60 days);
        socialFeeVault.sweepExpiredToBurn(tokenB, handleB, address(0));
        assertEq(socialFeeVault.unclaimed(tokenB, handleB, address(0)), 0);
        assertEq(hook.tokenBuybackPending(tokenB, address(0)), 0.16 ether);

        // Mode C: COMBO_50_50 -> exact 50/50 split between SocialFeeVault and HardAssetDividendVault
        (address tokenC, PoolKey memory keyC) =
            _launchNativePool(bytes32("mode-c"), 200, false, VaultMode.COMBO_50_50, handleC, noSplits);
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            keyC,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        assertEq(socialFeeVault.unclaimed(tokenC, handleC, address(0)), 0.08 ether);
        (,,,, uint256 divPendingC,,,,,) = dividendVault.tokenStates(tokenC);
        assertEq(divPendingC, 0.08 ether);

        // Mode D: BUYBACK_BURN + direct accrueTokenBuyback + keeper-clipped buyback burn directly to DEAD_ADDRESS
        (address tokenD, PoolKey memory keyD) =
            _launchNativePool(bytes32("mode-d"), 200, false, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);
        vm.prank(trader, trader);
        swapRouter.swap{value: 20 ether}(
            keyD,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -20 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        assertEq(hook.tokenBuybackPending(tokenD, address(0)), 0.32 ether);

        // Simulate DailyArena or community buyback accrual of 15 ether HYPE.
        vm.deal(address(dailyArena), 15 ether);
        vm.prank(address(dailyArena));
        hook.accrueTokenBuyback{value: 15 ether}(tokenD, address(0), 15 ether);
        assertEq(hook.tokenBuybackPending(tokenD, address(0)), 15.32 ether);

        uint256 nowTs = vm.getBlockTimestamp();

        // Non-keeper reverts Unauthorized; clip > maxClipQuote (10 ether) reverts ExceedsMaxClip; expired reverts.
        vm.prank(trader);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.executeTokenBuybackBurn(tokenD, 5 ether, 1, nowTs + 60);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsMaxClip.selector);
        hook.executeTokenBuybackBurn(tokenD, 11 ether, 1, nowTs + 60);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        hook.executeTokenBuybackBurn(tokenD, 5 ether, 1, nowTs - 1);

        // Execute valid clip (5 ether HYPE -> burns tokenD directly to DEAD_ADDRESS with ZERO self-tax!).
        uint256 treasuryBeforeBurn = hook.teamClaimable(treasury, address(0));
        uint256 pourBeforeBurn = pourBuybackVault.pendingHype();
        uint256 deadBefore = IERC20(tokenD).balanceOf(hook.DEAD_ADDRESS());

        vm.prank(keeper);
        hook.executeTokenBuybackBurn(tokenD, 5 ether, 1, nowTs + 60);

        uint256 deadAfter = IERC20(tokenD).balanceOf(hook.DEAD_ADDRESS());
        uint256 burned1 = deadAfter - deadBefore;
        assertGt(burned1, 0);
        assertEq(hook.totalTokenBurned(tokenD), burned1);
        assertEq(hook.tokenBuybackPending(tokenD, address(0)), 10.32 ether);
        // Zero fees charged on internal buyback burn!
        assertEq(hook.teamClaimable(treasury, address(0)), treasuryBeforeBurn);
        assertEq(pourBuybackVault.pendingHype(), pourBeforeBurn);

        // Immediate second clip blocked by 300s cooldown; succeeds after 300s.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        hook.executeTokenBuybackBurn(tokenD, 5 ether, 1, nowTs + 60);

        vm.warp(nowTs + 300);
        vm.prank(keeper);
        hook.executeTokenBuybackBurn(tokenD, 5 ether, 1, nowTs + 360);
        assertGt(hook.totalTokenBurned(tokenD), burned1);
        assertEq(hook.tokenBuybackPending(tokenD, address(0)), 5.32 ether);

        // Clip above pending (6 ether > 5.32 ether) but within maxClipQuote (10 ether) reverts ExceedsPending.
        vm.warp(nowTs + 600);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsPending.selector);
        hook.executeTokenBuybackBurn(tokenD, 6 ether, 1, nowTs + 660);

        // Also verify ERC-20 quoted token buyback burn directly to DEAD_ADDRESS.
        MockQuoteERC20 usdc = new MockQuoteERC20("USD Coin", "USDC", 18);
        vm.prank(governance);
        registry.setAssetConfig(
            address(usdc),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        usdc.mint(trader, 500 ether);
        address tokenErc = factory.deployCloneWithOrder(bytes32("erc-burn"), address(usdc), false);
        PoolKey memory keyErc = PoolKey({
            currency0: Currency.wrap(address(usdc)),
            currency1: Currency.wrap(tokenErc),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfgErc = PoolConfig({
            token: tokenErc,
            quoteAsset: address(usdc),
            creator: creator,
            launchedAt: uint40(vm.getBlockTimestamp()),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            tokenErc, keyErc, cfgErc, noSplits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, false
        );

        vm.startPrank(trader, trader);
        usdc.approve(address(swapRouter), type(uint256).max);
        swapRouter.swap(
            keyErc,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -100 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        vm.stopPrank();
        _flushAllPending(keyErc.toId(), address(usdc), address(0), dailyArena.currentEpoch());
        assertEq(hook.tokenBuybackPending(tokenErc, address(usdc)), 1.6 ether);

        vm.prank(keeper);
        hook.executeTokenBuybackBurn(tokenErc, 1.6 ether, 1, vm.getBlockTimestamp() + 60);
        assertEq(hook.tokenBuybackPending(tokenErc, address(usdc)), 0);
        assertGt(IERC20(tokenErc).balanceOf(hook.DEAD_ADDRESS()), 0);
        assertEq(hook.totalTokenBurned(tokenErc), IERC20(tokenErc).balanceOf(hook.DEAD_ADDRESS()));

        // Mode E: TEAM_CTO_SPLIT with pull-claim (including a RevertingReceiver proving zero swap DoS + reentrancy guard)
        RevertingReceiver badRecipient = new RevertingReceiver();
        ReentrantTeamClaimer reentrantRecipient = new ReentrantTeamClaimer(hook);
        address goodRecipient = makeAddr("teamGood");

        SplitRecipient[] memory splits = new SplitRecipient[](3);
        splits[0] = SplitRecipient({account: goodRecipient, bps: 5000});
        splits[1] = SplitRecipient({account: address(reentrantRecipient), bps: 3000});
        splits[2] = SplitRecipient({account: address(badRecipient), bps: 2000});

        (, PoolKey memory keyE) =
            _launchNativePool(bytes32("mode-e"), 200, false, VaultMode.TEAM_CTO_SPLIT, bytes32(0), splits);

        // Swap succeeds despite RevertingReceiver in splits (pull-claim architecture never pushes inside hook!).
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            keyE,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        // Creator fee = 0.16 HYPE -> 50% (0.08), 30% (0.048), 20% (0.032).
        assertEq(hook.teamClaimable(goodRecipient, address(0)), 0.08 ether);
        assertEq(hook.teamClaimable(address(reentrantRecipient), address(0)), 0.048 ether);
        assertEq(hook.teamClaimable(address(badRecipient), address(0)), 0.032 ether);

        // Good recipient & Treasury pull-claim cleanly.
        uint256 goodBefore = goodRecipient.balance;
        vm.prank(goodRecipient);
        hook.claimTeamFees(address(0));
        assertEq(goodRecipient.balance - goodBefore, 0.08 ether);
        assertEq(hook.teamClaimable(goodRecipient, address(0)), 0);

        vm.prank(goodRecipient);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        hook.claimTeamFees(address(0));

        uint256 treasuryOwed = hook.teamClaimable(treasury, address(0));
        assertGt(treasuryOwed, 0);
        uint256 treasuryEthBefore = treasury.balance;
        vm.prank(treasury);
        hook.claimTeamFees(address(0));
        assertEq(treasury.balance - treasuryEthBefore, treasuryOwed);
        assertEq(hook.teamClaimable(treasury, address(0)), 0);

        // Treasury ERC-20 pull-claim works cleanly.
        uint256 treasuryUsdcOwed = hook.teamClaimable(treasury, address(usdc));
        assertEq(treasuryUsdcOwed, 0.1 ether);
        vm.prank(treasury);
        hook.claimTeamFees(address(usdc));
        assertEq(usdc.balanceOf(treasury), 0.1 ether);

        // Reentrant recipient cannot double-claim.
        reentrantRecipient.claim();
        assertTrue(reentrantRecipient.attempted());
        assertTrue(reentrantRecipient.blocked());
        assertEq(address(reentrantRecipient).balance, 0.048 ether);

        // Reverting recipient fails only its own claim without affecting anyone else.
        vm.prank(address(badRecipient));
        vm.expectRevert(PourErrors.NativeTransferFailed.selector);
        hook.claimTeamFees(address(0));
    }

    function test_governance_two_step_keeper_rotation_and_validation_reverts() public {
        address newGov = makeAddr("newGovernance");
        address newKeeper = makeAddr("newKeeper");

        // Non-governance cannot rotate keeper or start transfer.
        vm.prank(trader);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.setKeeper(newKeeper);

        vm.prank(governance);
        hook.setKeeper(newKeeper);
        assertEq(hook.keeper(), newKeeper);

        // Two-step governance transfer.
        vm.prank(governance);
        hook.transferGovernance(newGov);
        assertEq(hook.pendingGovernance(), newGov);

        vm.prank(trader);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.acceptGovernance();

        vm.prank(newGov);
        hook.acceptGovernance();
        assertEq(hook.governance(), newGov);
        assertEq(hook.pendingGovernance(), address(0));

        // Direct ETH transfer to hook from non-PoolManager reverts Unauthorized.
        vm.prank(trader);
        (bool sent,) = address(hook).call{value: 1 ether}("");
        assertFalse(sent);

        // Invalid pool registration checks (invalid fee tier & invalid team split sum).
        address badToken = factory.deployCloneWithOrder(bytes32("bad-reg"), address(0), false);
        PoolKey memory badKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(badToken),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory badFeeCfg = PoolConfig({
            token: badToken,
            quoteAsset: address(0),
            creator: creator,
            launchedAt: uint40(vm.getBlockTimestamp()),
            totalFeeBps: 150,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        vm.expectRevert(PourErrors.InvalidFeeTier.selector);
        factory.registerOnly(badKey, badFeeCfg, noSplits);

        PoolConfig memory badSplitCfg = badFeeCfg;
        badSplitCfg.totalFeeBps = 200;
        badSplitCfg.vaultMode = VaultMode.TEAM_CTO_SPLIT;
        SplitRecipient[] memory shortSplits = new SplitRecipient[](1);
        shortSplits[0] = SplitRecipient({account: creator, bps: 9999});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.registerOnly(badKey, badSplitCfg, shortSplits);

        // Unregistered token buyback accrual and empty isolated bucket flushes revert cleanly.
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        hook.accrueTokenBuyback{value: 1 ether}(badToken, address(0), 1 ether);

        vm.expectRevert(PourErrors.NothingToClaim.selector);
        hook.flushPoolCreatorFees(badKey.toId());

        vm.expectRevert(PourErrors.NothingToClaim.selector);
        hook.flushProtocolFees(address(0));

        uint256 epoch = dailyArena.currentEpoch();
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        hook.flushArenaPot(epoch);

        vm.expectRevert(PourErrors.NothingToClaim.selector);
        hook.flushReferralFees(referrer, address(0));
    }

    function test_partial_fill_exact_in_buy_and_exact_out_sell_revert_insufficient_liquidity() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (address token, PoolKey memory key) =
            _launchNativePool(bytes32("partial-fill"), 200, false, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);

        // 1) Exact-In Buy hitting a tight sqrtPriceLimitX96 (partial fill) must revert InsufficientLiquidity.
        uint160 tightBuyLimit = TickMath.getSqrtPriceAtTick(59_999);
        vm.prank(trader, trader);
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.afterSwap.selector,
                abi.encodeWithSelector(PourErrors.InsufficientLiquidity.selector),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        swapRouter.swap{value: 100 ether}(
            key,
            IPoolManager.SwapParams({zeroForOne: true, amountSpecified: -100 ether, sqrtPriceLimitX96: tightBuyLimit}),
            ""
        );

        // 2) Exact-In Buy exhausting the entire finite single-sided LP range must also revert InsufficientLiquidity.
        vm.deal(trader, 50_000_000 ether);
        vm.prank(trader, trader);
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.afterSwap.selector,
                abi.encodeWithSelector(PourErrors.InsufficientLiquidity.selector),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        swapRouter.swap{value: 50_000_000 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -50_000_000 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        // Seed pool with 5 HYPE via a normal full-fill buy so trader holds tokens to attempt an Exact-Out Sell.
        vm.prank(trader, trader);
        swapRouter.swap{value: 5 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -5 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _flushAllPending(key.toId(), address(0), address(0), dailyArena.currentEpoch());

        // 3) Exact-Out Sell requesting more HYPE (6 ether) than exists in the pool (~4.9 ether) must revert
        //    InsufficientLiquidity instead of partially filling or inverting the swapper's quote delta.
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(swapRouter), type(uint256).max);
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.afterSwap.selector,
                abi.encodeWithSelector(PourErrors.InsufficientLiquidity.selector),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: false, amountSpecified: 6 ether, sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        vm.stopPrank();
    }

    function test_cross_epoch_deferred_arena_flush_credits_exact_swap_epoch_and_finalized_fallback() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (address token, PoolKey memory key) =
            _launchNativePool(bytes32("cross-epoch"), 200, false, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);

        // Warp to 10 seconds before UTC midnight of epochN.
        uint256 epochN = dailyArena.currentEpoch();
        uint256 epochNEnd = (epochN + 1) * 1 days;
        vm.warp(epochNEnd - 10);

        // Deferred buy on empty PoolManager mints ERC-6909 claims and credits pendingArenaPot[epochN].
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        assertEq(hook.pendingArenaPot(epochN), 0.011 ether);
        assertEq(dailyArena.epochTokenFees(epochN, token), 0.04 ether);
        assertEq(dailyArena.epochPot(epochN), 0);

        // Cross UTC midnight into epochN + 1 (inside epochN's 15-minute challenge window).
        vm.warp(epochNEnd + 60);
        assertEq(dailyArena.currentEpoch(), epochN + 1);

        // Flush pendingArenaPot[epochN] after UTC midnight -> must still credit epochPot[epochN], NOT epochN + 1!
        hook.flushArenaPot(epochN);
        assertEq(hook.pendingArenaPot(epochN), 0);
        assertEq(dailyArena.epochPot(epochN), 0.011 ether);
        assertEq(dailyArena.epochPot(epochN + 1), 0);

        // Non-hook callers cannot invoke creditEpochPot directly; hook with 0 value reverts ZeroAmount.
        vm.prank(trader);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        dailyArena.creditEpochPot{value: 1 ether}(epochN);

        vm.prank(address(hook));
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        dailyArena.creditEpochPot{value: 0}(epochN);

        // Once epochN is finalized, any late creditEpochPot(epochN) rolls into currentEpoch() instead of stranding funds.
        vm.warp(epochNEnd + 15 minutes + 1);
        dailyArena.finalizeEpoch(epochN);
        assertTrue(dailyArena.epochFinalized(epochN));
        uint256 potNextBefore = dailyArena.epochPot(epochN + 1);

        vm.deal(address(hook), 1 ether);
        vm.prank(address(hook));
        dailyArena.creditEpochPot{value: 0.5 ether}(epochN);
        assertEq(dailyArena.epochPot(epochN + 1) - potNextBefore, 0.5 ether);
    }

    function test_100_dust_swaps_flash_drain_flush_in_o1_and_paused_erc20_cannot_block_peers() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        (, PoolKey memory hypeKey) =
            _launchNativePool(bytes32("dust-hype"), 200, false, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);

        uint256 epoch = dailyArena.currentEpoch();

        // 1) Execute 100 dust buys while FlashDrainDustRouter drains PoolManager to 0 HYPE (forcing 100 ERC-6909 deferrals).
        FlashDrainDustRouter dustRouter = new FlashDrainDustRouter(poolManager);
        vm.prank(trader, trader);
        dustRouter.runDustAttack{value: 1 ether}(hypeKey, 0.01 ether, 100);

        // Every single one of the 100 dust swaps folded into O(1) isolated buckets (total 1 HYPE -> 0.02 HYPE fee).
        assertEq(hook.pendingPoolCreatorFees(hypeKey.toId()), 0.016 ether);
        assertEq(hook.pendingTreasuryFees(address(0)), 0.001 ether);
        assertEq(hook.pendingArenaPot(epoch), 0.0011 ether);
        assertEq(hook.pendingPourFees(address(0)), 0.0019 ether);

        // 2) Launch a pool with a pausable ERC-20 quote, defer its fees, then PAUSE the token!
        PausableQuoteERC20 badQuote = new PausableQuoteERC20();
        badQuote.mint(trader, 1000 ether);
        address badToken = factory.deployCloneWithOrder(bytes32("bad-erc20"), address(badQuote), false);
        PoolKey memory badKey = PoolKey({
            currency0: Currency.wrap(address(badQuote)),
            currency1: Currency.wrap(badToken),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory badCfg = PoolConfig({
            token: badToken,
            quoteAsset: address(badQuote),
            creator: creator,
            launchedAt: uint40(vm.getBlockTimestamp()),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            badToken, badKey, badCfg, noSplits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, false
        );

        vm.startPrank(trader, trader);
        badQuote.approve(address(swapRouter), type(uint256).max);
        swapRouter.swap(
            badKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -100 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        vm.stopPrank();
        assertGt(hook.pendingPoolCreatorFees(badKey.toId()), 0);

        // Pause badQuote: flushing badKey reverts, proving it is broken.
        badQuote.setPaused(true);
        vm.expectRevert();
        hook.flushPoolCreatorFees(badKey.toId());

        // 3) Flushing the 100-dust-swap native HYPE pool succeeds in O(1) (1 call per bucket), completely unblocked!
        hook.flushPoolCreatorFees(hypeKey.toId());
        hook.flushProtocolFees(address(0));
        hook.flushArenaPot(epoch);

        _assertZeroPending(hypeKey.toId(), address(0), address(0), epoch);
        assertEq(hook.teamClaimable(treasury, address(0)), 0.001 ether);
        assertEq(dailyArena.epochPot(epoch), 0.0011 ether);
        assertEq(pourBuybackVault.pendingHype(), 0.0019 ether);
    }

    function test_token0_ordering_buyback_burn_and_register_pool_hardening() public {
        MockQuoteERC20 quote = new MockQuoteERC20("USD Coin", "USDC", 18);
        vm.prank(governance);
        registry.setAssetConfig(
            address(quote),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        quote.mint(trader, 1000 ether);

        SplitRecipient[] memory noSplits = new SplitRecipient[](0);
        address token0Meme = factory.deployCloneWithOrder(bytes32("tok0-burn"), address(quote), true);
        assertTrue(token0Meme < address(quote));

        // Non-zero key.fee must be rejected by registerPool.
        PoolKey memory nonZeroFeeKey = PoolKey({
            currency0: Currency.wrap(token0Meme),
            currency1: Currency.wrap(address(quote)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfg = PoolConfig({
            token: token0Meme,
            quoteAsset: address(quote),
            creator: creator,
            launchedAt: uint40(vm.getBlockTimestamp() + 10 days),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: true,
            isCto: false,
            tokenIsCurrency0: true,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        vm.expectRevert(PourErrors.InvalidFeeTier.selector);
        factory.registerOnly(nonZeroFeeKey, cfg, noSplits);

        // Valid fee == 0 registers cleanly and overwrites future launchedAt with exact block.timestamp.
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(token0Meme),
            currency1: Currency.wrap(address(quote)),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        uint256 launchTs = vm.getBlockTimestamp();
        factory.launchPool(
            token0Meme, key, cfg, noSplits, TickMath.getSqrtPriceAtTick(-60_000), -60_000, 0, 10_000_000e18, false
        );
        (,,, uint40 storedLaunchedAt,,,,,,,,) = hook.poolConfigs(key.toId());
        assertEq(storedLaunchedAt, uint40(launchTs));

        // Advance past sniper decay, buy with quote to accrue Mode D buyback balance, flush, and execute buyback burn.
        vm.warp(launchTs + 900);
        vm.startPrank(trader, trader);
        quote.approve(address(swapRouter), type(uint256).max);
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: false, amountSpecified: -100 ether, sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        vm.stopPrank();
        _flushAllPending(key.toId(), address(quote), address(0), dailyArena.currentEpoch());
        assertEq(hook.tokenBuybackPending(token0Meme, address(quote)), 1.6 ether);

        uint256 deadBefore = IERC20(token0Meme).balanceOf(hook.DEAD_ADDRESS());
        uint256 treasuryBefore = hook.teamClaimable(treasury, address(quote));

        vm.prank(keeper);
        hook.executeTokenBuybackBurn(token0Meme, 1.6 ether, 1, vm.getBlockTimestamp() + 60);

        uint256 burned = IERC20(token0Meme).balanceOf(hook.DEAD_ADDRESS()) - deadBefore;
        assertGt(burned, 0);
        assertEq(hook.totalTokenBurned(token0Meme), burned);
        assertEq(hook.tokenBuybackPending(token0Meme, address(quote)), 0);
        // Zero fees charged on internal token0 buyback burn.
        assertEq(hook.teamClaimable(treasury, address(quote)), treasuryBefore);
    }

    function test_exact_in_dust_buys_cannot_bypass_fee_or_anti_sniper_99pct() public {
        SplitRecipient[] memory noSplits = new SplitRecipient[](0);

        // 1) Native HYPE pool with anti-sniper enabled (9900 bps at t = 0, 200 bps base).
        (address hypeToken, PoolKey memory hypeKey) =
            _launchNativePool(bytes32("dust-hype-h02"), 200, true, VaultMode.BUYBACK_BURN, bytes32(0), noSplits);
        uint256 launchTs = block.timestamp;
        uint256 epoch = dailyArena.currentEpoch();

        bytes memory wrappedInsufficientLiq = abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            address(hook),
            IHooks.beforeSwap.selector,
            abi.encodeWithSelector(PourErrors.InsufficientLiquidity.selector),
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        );

        // At t = 0 (99% anti-sniper): 1-wei and 99-wei HYPE buys have totalFee >= specifiedAbs -> MUST revert.
        vm.prank(trader, trader);
        vm.expectRevert(wrappedInsufficientLiq);
        swapRouter.swap{value: 1}(
            hypeKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -1, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        vm.prank(trader, trader);
        vm.expectRevert(wrappedInsufficientLiq);
        swapRouter.swap{value: 99}(
            hypeKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -99, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        // At t = 0 (99% anti-sniper): 100-wei buy pays exact 99 wei fee (99%) and cannot bypass.
        uint256 feesBefore100 = _totalNativeFeesRecorded(hypeKey.toId(), hypeToken, epoch);

        vm.prank(trader, trader);
        swapRouter.swap{value: 100}(
            hypeKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -100, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        assertEq(_totalNativeFeesRecorded(hypeKey.toId(), hypeToken, epoch) - feesBefore100, 99);

        // After anti-sniper decay (normal 200 bps): 1-wei HYPE buy MUST revert (totalFee = 1 >= 1).
        vm.warp(launchTs + 900);
        vm.prank(trader, trader);
        vm.expectRevert(wrappedInsufficientLiq);
        swapRouter.swap{value: 1}(
            hypeKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -1, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        // 2-wei HYPE buy at 200 bps rounds UP to 1-wei fee (strictly > 0, never 0% fee).
        uint256 feesBefore2 = _totalNativeFeesRecorded(hypeKey.toId(), hypeToken, epoch);

        vm.prank(trader, trader);
        swapRouter.swap{value: 2}(
            hypeKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -2, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        assertEq(_totalNativeFeesRecorded(hypeKey.toId(), hypeToken, epoch) - feesBefore2, 1);

        // 2) 8-decimal UBTC-quoted pool: 1-satoshi buy during anti-sniper AND normal trading MUST revert.
        MockQuoteERC20 ubtc = new MockQuoteERC20("Unit Bitcoin", "UBTC", 8);
        ubtc.mint(trader, 10e8);
        address ubtcMeme = factory.deployCloneWithOrder(bytes32("dust-ubtc-h02"), address(ubtc), false);
        PoolKey memory ubtcKey = PoolKey({
            currency0: Currency.wrap(address(ubtc)),
            currency1: Currency.wrap(ubtcMeme),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory ubtcCfg = PoolConfig({
            token: ubtcMeme,
            quoteAsset: address(ubtc),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: true,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            ubtcMeme, ubtcKey, ubtcCfg, noSplits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, false
        );

        vm.startPrank(trader, trader);
        ubtc.approve(address(swapRouter), type(uint256).max);
        // 1-satoshi during anti-sniper reverts.
        vm.expectRevert(wrappedInsufficientLiq);
        swapRouter.swap(
            ubtcKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -1, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        // Warp past anti-sniper: 1-satoshi during normal trading also reverts; 2-satoshi pays 1-satoshi fee.
        vm.warp(vm.getBlockTimestamp() + 900);
        vm.expectRevert(wrappedInsufficientLiq);
        swapRouter.swap(
            ubtcKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -1, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );

        uint256 ubtcCreatorBefore = hook.pendingPoolCreatorFees(ubtcKey.toId());
        uint256 ubtcPourBefore = hook.pendingPourFees(address(ubtc));
        uint256 ubtcTreasuryBefore = hook.pendingTreasuryFees(address(ubtc));
        swapRouter.swap(
            ubtcKey,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -2, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        vm.stopPrank();

        uint256 ubtcFeeCaptured = (hook.pendingPoolCreatorFees(ubtcKey.toId()) - ubtcCreatorBefore)
            + (hook.pendingPourFees(address(ubtc)) - ubtcPourBefore)
            + (hook.pendingTreasuryFees(address(ubtc)) - ubtcTreasuryBefore);
        assertEq(ubtcFeeCaptured, 1);
    }

    function test_pour_split_50_20_15_15_exact_and_odd_wei_conservation_and_protocol_fee_unchanged() public {
        address marketing = makeAddr("pourMarketing");
        address pourTreasury = makeAddr("pourTreasury");
        SplitRecipient[] memory splits = new SplitRecipient[](2);
        splits[0] = SplitRecipient({account: marketing, bps: hook.POUR_SPLIT_MARKETING_BPS()});
        splits[1] = SplitRecipient({account: pourTreasury, bps: hook.POUR_SPLIT_TREASURY_BPS()});

        MockQuoteERC20 kntq = new MockQuoteERC20("KNTQ", "KNTQ", 18);
        kntq.mint(trader, 1000 ether);
        vm.prank(trader);
        kntq.approve(address(swapRouter), type(uint256).max);

        address token = factory.deployCloneWithOrder(bytes32("pour-split-1"), address(kntq), false);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(address(kntq)),
            currency1: Currency.wrap(token),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfg = PoolConfig({
            token: token,
            quoteAsset: address(kntq),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(kntq),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(token, key, cfg, splits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, true);

        PoolId poolId = key.toId();
        bytes memory refData = abi.encode(referrer);
        uint256 epoch = dailyArena.currentEpoch();

        // 1) Clean divisible 10 KNTQ swap (200 bps = 0.20 KNTQ: 0.04 protocol + 0.16 creator).
        vm.prank(trader, trader);
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            refData
        );
        _flushAllPending(poolId, address(kntq), referrer, epoch);
        _assertZeroPending(poolId, address(kntq), referrer, epoch);

        // Protocol fee 40 bps (0.04 KNTQ): 25% treasury, 25% ref, 15% arena asset pot, 35% pour buyback.
        assertEq(hook.teamClaimable(treasury, address(kntq)), 0.01 ether);
        assertEq(referralVault.claimable(referrer, address(kntq)), 0.01 ether);
        assertEq(dailyArena.pendingAssetPot(address(kntq)), 0.006 ether);

        // Creator fee 160 bps (0.16 KNTQ): 50% burn (0.08) + 20% KNTQ dividend (0.032) + 15% mkt (0.024) + 15% trs (0.024).
        assertEq(pourBuybackVault.pendingErc20(address(kntq)), 0.014 ether + 0.08 ether);
        (,,,, uint256 divPending,,,,,) = dividendVault.tokenStates(token);
        assertEq(divPending, 0.032 ether);
        assertEq(hook.teamClaimable(marketing, address(kntq)), 0.024 ether);
        assertEq(hook.teamClaimable(pourTreasury, address(kntq)), 0.024 ether);

        // Claim marketing and treasury splits via claimTeamFees.
        uint256 mktBalBefore = kntq.balanceOf(marketing);
        uint256 trsBalBefore = kntq.balanceOf(pourTreasury);
        vm.prank(marketing);
        hook.claimTeamFees(address(kntq));
        vm.prank(pourTreasury);
        hook.claimTeamFees(address(kntq));
        assertEq(kntq.balanceOf(marketing) - mktBalBefore, 0.024 ether);
        assertEq(kntq.balanceOf(pourTreasury) - trsBalBefore, 0.024 ether);
        assertEq(hook.teamClaimable(marketing, address(kntq)), 0);
        assertEq(hook.teamClaimable(pourTreasury, address(kntq)), 0);

        // 2) Odd-wei non-divisible swap (1_000_101 wei at 200 bps -> totalFee = 20_003 wei, protocolFee = 4_000 wei,
        //    creatorFee = 16_003 wei) on funded PoolManager (direct take path) proving exact wei conservation and
        //    rounding remainder (+2 wei) routed to PourBuybackVault.
        uint256 treasuryBefore = hook.teamClaimable(treasury, address(kntq));
        uint256 refBefore = referralVault.claimable(referrer, address(kntq));
        uint256 arenaBefore = dailyArena.pendingAssetPot(address(kntq));
        uint256 pourBefore = pourBuybackVault.pendingErc20(address(kntq));
        uint256 divBefore = divPending;

        uint256 oddSwapIn = 1_000_101;
        vm.prank(trader, trader);
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -int256(oddSwapIn), sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            refData
        );
        _assertZeroPending(poolId, address(kntq), referrer, epoch);

        uint256 expectedTotalFee = FullMath.mulDivRoundingUp(oddSwapIn, 200, 10_000);
        assertEq(expectedTotalFee, 20_003);

        uint256 treasuryDelta = hook.teamClaimable(treasury, address(kntq)) - treasuryBefore;
        uint256 refDelta = referralVault.claimable(referrer, address(kntq)) - refBefore;
        uint256 arenaDelta = dailyArena.pendingAssetPot(address(kntq)) - arenaBefore;
        uint256 pourDelta = pourBuybackVault.pendingErc20(address(kntq)) - pourBefore;
        (,,,, divPending,,,,,) = dividendVault.tokenStates(token);
        uint256 divDelta = divPending - divBefore;
        uint256 mktDelta = hook.teamClaimable(marketing, address(kntq));
        uint256 trsDelta = hook.teamClaimable(pourTreasury, address(kntq));

        // Protocol fee 4_000 wei split 25/25/15/35 -> 1_000 / 1_000 / 600 / 1_400.
        assertEq(treasuryDelta, 1000);
        assertEq(refDelta, 1000);
        assertEq(arenaDelta, 600);

        // Creator fee 16_003 wei: dividend=3_200, marketing=2_400, treasury=2_400, burn=8_003 (floor 8_001 + 2 wei dust).
        assertEq(divDelta, 3200);
        assertEq(mktDelta, 2400);
        assertEq(trsDelta, 2400);
        assertEq(pourDelta, 1400 + 8003);
        assertEq(treasuryDelta + refDelta + arenaDelta + pourDelta + divDelta + mktDelta + trsDelta, expectedTotalFee);

        // Claim odd-wei marketing and treasury balances cleanly.
        mktBalBefore = kntq.balanceOf(marketing);
        trsBalBefore = kntq.balanceOf(pourTreasury);
        vm.prank(marketing);
        hook.claimTeamFees(address(kntq));
        vm.prank(pourTreasury);
        hook.claimTeamFees(address(kntq));
        assertEq(kntq.balanceOf(marketing) - mktBalBefore, 2400);
        assertEq(kntq.balanceOf(pourTreasury) - trsBalBefore, 2400);
    }

    function test_pour_split_register_validation_and_wallet_immutability() public {
        address marketing = makeAddr("hookMkt");
        address pourTreasury = makeAddr("hookTrs");
        MockQuoteERC20 kntq = new MockQuoteERC20("KNTQ", "KNTQ", 18);

        SplitRecipient[] memory validSplits = new SplitRecipient[](2);
        validSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        validSplits[1] = SplitRecipient({account: pourTreasury, bps: 1500});

        // Native HYPE quoteAsset reverts AssetNotRewardEnabled on POUR_SPLIT.
        address hypeToken = factory.deployCloneWithOrder(bytes32("pour-val-hype"), address(0), false);
        PoolKey memory hypeKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(hypeToken),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory hypeCfg = PoolConfig({
            token: hypeToken,
            quoteAsset: address(0),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.registerOnly(hypeKey, hypeCfg, validSplits);

        address token = factory.deployCloneWithOrder(bytes32("pour-val"), address(kntq), false);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(address(kntq)),
            currency1: Currency.wrap(token),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfg = PoolConfig({
            token: token,
            quoteAsset: address(kntq),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(kntq),
            xHandleHash: bytes32(0)
        });

        // Mismatched dividendRewardAsset reverts AssetNotRewardEnabled.
        cfg.dividendRewardAsset = address(0);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.registerOnly(key, cfg, validSplits);
        cfg.dividendRewardAsset = makeAddr("otherReward");
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.registerOnly(key, cfg, validSplits);
        cfg.dividendRewardAsset = address(kntq);

        // Wrong split counts (0, 1, 3) revert InvalidSplitBps.
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.registerOnly(key, cfg, new SplitRecipient[](0));

        SplitRecipient[] memory oneSplit = new SplitRecipient[](1);
        oneSplit[0] = SplitRecipient({account: marketing, bps: 1500});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.registerOnly(key, cfg, oneSplit);

        SplitRecipient[] memory threeSplits = new SplitRecipient[](3);
        threeSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        threeSplits[1] = SplitRecipient({account: pourTreasury, bps: 1500});
        threeSplits[2] = SplitRecipient({account: creator, bps: 1000});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.registerOnly(key, cfg, threeSplits);

        // Zero wallet address reverts ZeroAddress.
        SplitRecipient[] memory zeroMkt = new SplitRecipient[](2);
        zeroMkt[0] = SplitRecipient({account: address(0), bps: 1500});
        zeroMkt[1] = SplitRecipient({account: pourTreasury, bps: 1500});
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        factory.registerOnly(key, cfg, zeroMkt);

        SplitRecipient[] memory zeroTrs = new SplitRecipient[](2);
        zeroTrs[0] = SplitRecipient({account: marketing, bps: 1500});
        zeroTrs[1] = SplitRecipient({account: address(0), bps: 1500});
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        factory.registerOnly(key, cfg, zeroTrs);

        // Identical marketing and treasury wallets revert InvalidSplitBps.
        SplitRecipient[] memory dupWallets = new SplitRecipient[](2);
        dupWallets[0] = SplitRecipient({account: marketing, bps: 1500});
        dupWallets[1] = SplitRecipient({account: marketing, bps: 1500});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.registerOnly(key, cfg, dupWallets);

        // Wrong bps reverts InvalidSplitBps.
        SplitRecipient[] memory badBpsA = new SplitRecipient[](2);
        badBpsA[0] = SplitRecipient({account: marketing, bps: 2000});
        badBpsA[1] = SplitRecipient({account: pourTreasury, bps: 1000});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.registerOnly(key, cfg, badBpsA);

        SplitRecipient[] memory badBpsB = new SplitRecipient[](2);
        badBpsB[0] = SplitRecipient({account: marketing, bps: 1500});
        badBpsB[1] = SplitRecipient({account: pourTreasury, bps: 1501});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        factory.registerOnly(key, cfg, badBpsB);

        // Valid registration succeeds and permanently locks marketing/treasury wallets.
        factory.registerOnly(key, cfg, validSplits);
        SplitRecipient[] memory stored = hook.getTeamSplits(key.toId());
        assertEq(stored.length, 2);
        assertEq(stored[0].account, marketing);
        assertEq(stored[0].bps, 1500);
        assertEq(stored[1].account, pourTreasury);
        assertEq(stored[1].bps, 1500);

        // Re-registering with altered wallets reverts AlreadyInitialized (immutable post-launch).
        SplitRecipient[] memory attackerSplits = new SplitRecipient[](2);
        attackerSplits[0] = SplitRecipient({account: trader, bps: 1500});
        attackerSplits[1] = SplitRecipient({account: trader, bps: 1500});
        vm.expectRevert(PourErrors.AlreadyInitialized.selector);
        factory.registerOnly(key, cfg, attackerSplits);
    }

    function test_pushTeamFees_permissionless_hype_and_erc20_and_isolates_reverting_recipient() public {
        address pusher = makeAddr("permissionlessPusher");
        address goodRecipient = makeAddr("pushGood");
        RevertingReceiver badRecipient = new RevertingReceiver();
        ReentrantTeamClaimer reentrantRecipient = new ReentrantTeamClaimer(hook);

        SplitRecipient[] memory hypeSplits = new SplitRecipient[](3);
        hypeSplits[0] = SplitRecipient({account: goodRecipient, bps: 5000});
        hypeSplits[1] = SplitRecipient({account: address(reentrantRecipient), bps: 3000});
        hypeSplits[2] = SplitRecipient({account: address(badRecipient), bps: 2000});

        (, PoolKey memory keyHype) =
            _launchNativePool(bytes32("push-hype"), 200, false, VaultMode.TEAM_CTO_SPLIT, bytes32(0), hypeSplits);

        // Execute native HYPE swap and flush deferred creator fees so all three recipients accrue claimable HYPE.
        vm.prank(trader, trader);
        swapRouter.swap{value: 10 ether}(
            keyHype,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _flushAllPending(keyHype.toId(), address(0), address(0), dailyArena.currentEpoch());

        assertEq(hook.teamClaimable(goodRecipient, address(0)), 0.08 ether);
        assertEq(hook.teamClaimable(address(reentrantRecipient), address(0)), 0.048 ether);
        assertEq(hook.teamClaimable(address(badRecipient), address(0)), 0.032 ether);

        // Zero account and zero balance revert cleanly.
        vm.prank(pusher);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        hook.pushTeamFees(address(0), address(0));

        vm.prank(pusher);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        hook.pushTeamFees(makeAddr("nobody"), address(0));

        // Permissionless third party pushes HYPE strictly to `goodRecipient` (not `pusher`).
        uint256 pusherHypeBefore = pusher.balance;
        uint256 goodHypeBefore = goodRecipient.balance;
        vm.prank(pusher);
        vm.expectEmit(true, true, false, true);
        emit LaunchHook.TeamFeesClaimed(goodRecipient, address(0), 0.08 ether);
        hook.pushTeamFees(goodRecipient, address(0));

        assertEq(goodRecipient.balance - goodHypeBefore, 0.08 ether);
        assertEq(pusher.balance, pusherHypeBefore);
        assertEq(hook.teamClaimable(goodRecipient, address(0)), 0);

        // Second push after zeroing reverts NothingToClaim.
        vm.prank(pusher);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        hook.pushTeamFees(goodRecipient, address(0));

        // Pushing to a rejecting HYPE recipient reverts ONLY that call; its balance and others stay intact.
        uint256 reentrantClaimableBefore = hook.teamClaimable(address(reentrantRecipient), address(0));
        vm.prank(pusher);
        vm.expectRevert(PourErrors.NativeTransferFailed.selector);
        hook.pushTeamFees(address(badRecipient), address(0));
        assertEq(hook.teamClaimable(address(badRecipient), address(0)), 0.032 ether);
        assertEq(hook.teamClaimable(address(reentrantRecipient), address(0)), reentrantClaimableBefore);

        // Reentrant recipient pushed by third party cannot reenter and receives exact balance once.
        vm.prank(pusher);
        hook.pushTeamFees(address(reentrantRecipient), address(0));
        assertTrue(reentrantRecipient.attempted());
        assertTrue(reentrantRecipient.blocked());
        assertEq(address(reentrantRecipient).balance, 0.048 ether);
        assertEq(hook.teamClaimable(address(reentrantRecipient), address(0)), 0);
        assertEq(hook.teamClaimable(address(badRecipient), address(0)), 0.032 ether);

        // Permissionless ERC-20 (KNTQ) push strictly credits marketing & treasury wallets (never caller).
        address marketing = makeAddr("pushMarketing");
        address pourTreasury = makeAddr("pushPourTreasury");
        SplitRecipient[] memory pourSplits = new SplitRecipient[](2);
        pourSplits[0] = SplitRecipient({account: marketing, bps: hook.POUR_SPLIT_MARKETING_BPS()});
        pourSplits[1] = SplitRecipient({account: pourTreasury, bps: hook.POUR_SPLIT_TREASURY_BPS()});

        MockQuoteERC20 kntq = new MockQuoteERC20("KNTQ", "KNTQ", 18);
        kntq.mint(trader, 100 ether);
        vm.prank(trader);
        kntq.approve(address(swapRouter), type(uint256).max);

        address pourToken = factory.deployCloneWithOrder(bytes32("push-kntq"), address(kntq), false);
        PoolKey memory keyKntq = PoolKey({
            currency0: Currency.wrap(address(kntq)),
            currency1: Currency.wrap(pourToken),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfgKntq = PoolConfig({
            token: pourToken,
            quoteAsset: address(kntq),
            creator: creator,
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(kntq),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            pourToken, keyKntq, cfgKntq, pourSplits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, true
        );

        vm.prank(trader, trader);
        swapRouter.swap(
            keyKntq,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -10 ether, sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        _flushAllPending(keyKntq.toId(), address(kntq), address(0), dailyArena.currentEpoch());

        assertEq(hook.teamClaimable(marketing, address(kntq)), 0.024 ether);
        assertEq(hook.teamClaimable(pourTreasury, address(kntq)), 0.024 ether);

        vm.prank(pusher);
        vm.expectEmit(true, true, false, true);
        emit LaunchHook.TeamFeesClaimed(marketing, address(kntq), 0.024 ether);
        hook.pushTeamFees(marketing, address(kntq));

        vm.prank(pusher);
        vm.expectEmit(true, true, false, true);
        emit LaunchHook.TeamFeesClaimed(pourTreasury, address(kntq), 0.024 ether);
        hook.pushTeamFees(pourTreasury, address(kntq));

        assertEq(kntq.balanceOf(marketing), 0.024 ether);
        assertEq(kntq.balanceOf(pourTreasury), 0.024 ether);
        assertEq(kntq.balanceOf(pusher), 0);
        assertEq(hook.teamClaimable(marketing, address(kntq)), 0);
        assertEq(hook.teamClaimable(pourTreasury, address(kntq)), 0);
    }

    function test_routeCreatorFee_revertsInvalidVaultMode() public {
        bytes memory creationCode = abi.encodePacked(
            type(LaunchHookRouteHarness).creationCode,
            abi.encode(
                address(poolManager),
                address(registry),
                address(referralVault),
                address(socialFeeVault),
                address(dividendVault),
                address(dailyArena),
                address(pourBuybackVault),
                treasury,
                governance,
                keeper,
                address(this)
            )
        );
        bytes32 initCodeHash = keccak256(creationCode);
        bytes32 salt;
        address predicted;
        for (uint256 i; i < 200_000; ++i) {
            salt = bytes32(i);
            predicted = hookDeployer.predict(salt, initCodeHash);
            if ((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) {
                break;
            }
        }
        require((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS, "HARNESS_SALT_NOT_FOUND");
        LaunchHookRouteHarness harness = LaunchHookRouteHarness(payable(hookDeployer.deploy(salt, creationCode)));
        PoolId poolId = PoolId.wrap(bytes32(uint256(1)));
        vm.expectRevert(PourErrors.InvalidVaultMode.selector);
        harness.exposedRouteCreatorFee(poolId, 6, address(0), 1 ether);
    }

    function _totalNativeFeesRecorded(PoolId poolId, address token, uint256 epoch) internal view returns (uint256) {
        return hook.pendingPourFees(address(0)) + hook.pendingArenaPot(epoch) + hook.pendingPoolCreatorFees(poolId)
            + hook.pendingTreasuryFees(address(0)) + pourBuybackVault.pendingHype() + dailyArena.epochPot(epoch)
            + hook.tokenBuybackPending(token, address(0)) + hook.teamClaimable(treasury, address(0));
    }
}
