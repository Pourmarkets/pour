// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {AssetConfig, ISwapRouter02, IWHYPE, PairRoute, RouteVenue} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract V4TestERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory symbol_, uint8 dec_) ERC20(name_, symbol_) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract V4TestDummyWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        revert("WHYPE_SHOULD_NOT_BE_USED_ON_V4");
    }

    function withdraw(uint256) external pure override {
        revert("WHYPE_SHOULD_NOT_BE_USED_ON_V4");
    }
}

contract V4TestDummySwapRouter is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("V3_ROUTER_SHOULD_NOT_BE_USED_ON_V4");
    }
}

/// @dev Minimal liquidity seeder for hookless Uniswap V4 pools used in unit tests.
contract V4HooklessLiquiditySeeder is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function seedFullRange(PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta)
        external
        payable
    {
        poolManager.unlock(abi.encode(uint8(0), key, tickLower, tickUpper, liquidityDelta, address(0), uint256(0)));
    }

    function swapExactIn(PoolKey memory key, address tokenIn, uint256 amountIn) external payable {
        poolManager.unlock(abi.encode(uint8(1), key, int24(0), int24(0), int256(0), tokenIn, amountIn));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (
            uint8 action,
            PoolKey memory key,
            int24 tickLower,
            int24 tickUpper,
            int256 liquidityDelta,
            address tokenIn,
            uint256 amountIn
        ) = abi.decode(data, (uint8, PoolKey, int24, int24, int256, address, uint256));

        if (action == 1) {
            bool zeroForOne = tokenIn == Currency.unwrap(key.currency0);
            BalanceDelta swapDelta = poolManager.swap(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: zeroForOne,
                    amountSpecified: -int256(amountIn),
                    sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
                }),
                ""
            );
            _settleOrTake(key.currency0, swapDelta.amount0());
            _settleOrTake(key.currency1, swapDelta.amount1());
            return "";
        }

        (BalanceDelta delta,) = poolManager.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(0)
            }),
            ""
        );

        _settleOrTake(key.currency0, delta.amount0());
        _settleOrTake(key.currency1, delta.amount1());
        return "";
    }

    function _settleOrTake(Currency currency, int128 amount) internal {
        if (amount < 0) {
            uint256 owed = uint256(-int256(amount));
            if (currency.isAddressZero()) {
                poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
                poolManager.settle{value: owed}();
            } else {
                poolManager.sync(currency);
                require(IERC20(Currency.unwrap(currency)).transfer(address(poolManager), owed), "XFER_FAIL");
                poolManager.settle();
            }
        } else if (amount > 0) {
            poolManager.take(currency, address(this), uint256(int256(amount)));
        }
    }
}

contract HardAssetDividendVaultV4Test is Test {
    uint160 internal constant SQRT_PRICE_1_1 = 79_228_162_514_264_337_593_543_950_336;

    IPoolManager internal poolManager;
    V4HooklessLiquiditySeeder internal seeder;
    AssetRegistry internal registry;
    MemeToken internal tokenImpl;
    V4TestDummyWHYPE internal whype;
    V4TestDummySwapRouter internal v3Router;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal vault;

    V4TestERC20 internal usdc;
    V4TestERC20 internal wSpyx;
    V4TestERC20 internal ubtc;

    PoolKey internal hypeUsdcKey;
    PoolKey internal hypeWSpyxKey;
    PoolKey internal hypeUbtcKey;

    address internal governance = makeAddr("governance");
    address internal treasury = makeAddr("treasury");
    address internal keeper = makeAddr("keeper");
    address internal launchFactory = makeAddr("launchFactory");
    address internal launchHook = makeAddr("launchHook");
    address internal creator = makeAddr("creator");
    address internal alice = makeAddr("alice");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_750_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        seeder = new V4HooklessLiquiditySeeder(poolManager);
        whype = new V4TestDummyWHYPE();
        registry = new AssetRegistry(governance, address(poolManager), makeAddr("v3Factory"), address(whype));
        tokenImpl = new MemeToken();
        v3Router = new V4TestDummySwapRouter();
        filler = new HardAssetFiller(governance, treasury, keeper);
        vault = new HardAssetDividendVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            address(filler)
        );

        filler.setDividendVaultOnce(address(vault));
        vault.setFactoryAndHookOnce(launchFactory, launchHook);

        usdc = new V4TestERC20("USD Coin", "USDC", 6);
        wSpyx = new V4TestERC20("Wrapped SPYx", "wSPYx", 18);
        ubtc = new V4TestERC20("Unit Bitcoin", "UBTC", 8);

        // Initialize and seed 3 hookless V4 pools: HYPE/USDC, HYPE/wSPYx, HYPE/UBTC.
        hypeUsdcKey = _initAndSeedPool(address(usdc), 3000, 60, 100_000 ether, 5_000_000 ether, 50_000e18);
        hypeWSpyxKey = _initAndSeedPool(address(wSpyx), 3000, 60, 100_000 ether, 5_000_000 ether, 50_000e18);
        hypeUbtcKey = _initAndSeedPool(address(ubtc), 3000, 60, 100_000 ether, 5_000_000 ether, 50_000e18);

        vm.startPrank(governance);
        registry.setAssetConfig(
            address(0),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -200_000,
                lpRangeTicks: 200_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 0
            })
        );
        registry.setAssetConfig(
            address(usdc),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -200_000,
                lpRangeTicks: 200_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 100e6,
                maxClipQuote: 2500e6,
                twapPool: address(0),
                v3FeeTier: 0
            })
        );
        registry.setAssetConfig(
            address(wSpyx),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 0
            })
        );
        registry.setAssetConfig(
            address(ubtc),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 0
            })
        );

        // Register 1-hop V4 routes: HYPE -> UBTC, USDC -> HYPE.
        PairRoute memory rHypeUbtc;
        rHypeUbtc.venue = RouteVenue.V4;
        rHypeUbtc.hop1 = hypeUbtcKey;
        rHypeUbtc.maxClipQuote = 8 ether;
        registry.setPairRoute(address(0), address(ubtc), rHypeUbtc);

        PairRoute memory rUsdcHype;
        rUsdcHype.venue = RouteVenue.V4;
        rUsdcHype.hop1 = hypeUsdcKey;
        rUsdcHype.maxClipQuote = 2500e6;
        registry.setPairRoute(address(usdc), address(0), rUsdcHype);

        // Register 2-hop V4 route: USDC -> HYPE -> wSPYx.
        PairRoute memory rUsdcWSpyx;
        rUsdcWSpyx.venue = RouteVenue.V4;
        rUsdcWSpyx.hop1 = hypeUsdcKey;
        rUsdcWSpyx.hasHop2 = true;
        rUsdcWSpyx.hop2 = hypeWSpyxKey;
        rUsdcWSpyx.maxClipQuote = 2000e6;
        registry.setPairRoute(address(usdc), address(wSpyx), rUsdcWSpyx);
        vm.stopPrank();
    }

    function _initAndSeedPool(
        address token1,
        uint24 fee,
        int24 tickSpacing,
        uint256 ethFund,
        uint256 tokenFund,
        int256 liquidityDelta
    ) internal returns (PoolKey memory key) {
        key = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(token1),
            fee: fee,
            tickSpacing: tickSpacing,
            hooks: IHooks(address(0))
        });
        poolManager.initialize(key, SQRT_PRICE_1_1);
        vm.deal(address(this), ethFund);
        V4TestERC20(token1).mint(address(seeder), tokenFund);
        seeder.seedFullRange{value: ethFund}(key, -60_000, 60_000, liquidityDelta);
    }

    function _deployToken(address quoteAsset, address rewardAsset) internal returns (MemeToken token) {
        token = MemeToken(Clones.clone(address(tokenImpl)));
        address[] memory excluded = new address[](1);
        excluded[0] = address(poolManager);

        vm.prank(launchFactory);
        vault.registerToken(address(token), quoteAsset, rewardAsset, excluded);
        token.initialize("V4 Dividend Meme", "V4DM", address(poolManager), address(vault));

        vm.prank(address(poolManager));
        token.transfer(alice, 100_000 ether);
    }

    function test_v4_one_hop_native_hype_to_erc20_without_whype_or_filler() public {
        vm.prank(governance);
        registry.setInitialCollarBounds(address(0), address(ubtc), 0.5e18, 2e18);
        MemeToken token = _deployToken(address(0), address(ubtc));

        // Accrue 5 native HYPE fees (filler holds 0 UBTC; dummy WHYPE and V3 router revert if touched).
        vm.deal(launchHook, 5 ether);
        vm.prank(launchHook);
        vault.accrueQuote{value: 5 ether}(address(token), 5 ether);
        assertEq(ubtc.balanceOf(address(filler)), 0);

        // Creator and non-keeper cannot trigger conversion; minRewardOut=0 reverts.
        vm.prank(creator);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.convertAndDistribute(address(token), 5 ether, 1, block.timestamp + 60);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.convertAndDistribute(address(token), 5 ether, 0, block.timestamp + 60);

        uint256 vaultBefore = ubtc.balanceOf(address(vault));
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 5 ether, 4 ether, block.timestamp + 60);
        uint256 received = ubtc.balanceOf(address(vault)) - vaultBefore;
        assertGt(received, 4 ether);

        // Linear 6h stream: 0 claimable immediately, full amount after 6h.
        assertEq(vault.pendingReward(address(token), alice), 0);
        skip(vault.REWARD_STREAM_DURATION());
        uint256 claimable = vault.pendingReward(address(token), alice);
        assertEq(claimable, received);

        vm.prank(alice);
        vault.claim(address(token));
        assertEq(ubtc.balanceOf(alice), received);
    }

    function test_v4_one_hop_erc20_to_native_hype_delivers_native_reward() public {
        vm.prank(governance);
        registry.setInitialCollarBounds(address(0), address(usdc), 0.5e18, 2e18);
        MemeToken token = _deployToken(address(usdc), address(0));

        uint256 quoteAmt = 500e6;
        usdc.mint(launchHook, quoteAmt);
        vm.startPrank(launchHook);
        usdc.approve(address(vault), quoteAmt);
        vault.accrueQuote(address(token), quoteAmt);
        vm.stopPrank();

        uint256 vaultEthBefore = address(vault).balance;
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), quoteAmt, 400e6, block.timestamp + 60);
        uint256 receivedEth = address(vault).balance - vaultEthBefore;
        assertGt(receivedEth, 400e6);

        skip(vault.REWARD_STREAM_DURATION());
        uint256 aliceBefore = alice.balance;
        vm.prank(alice);
        vault.claim(address(token));
        assertEq(alice.balance - aliceBefore, receivedEth);
    }

    function test_v4_two_hop_usdc_to_hype_to_wspyx_with_zero_filler_inventory() public {
        vm.startPrank(governance);
        registry.setInitialCollarBounds(address(0), address(usdc), 0.5e18, 2e18);
        registry.setInitialCollarBounds(address(0), address(wSpyx), 0.5e18, 2e18);
        vm.stopPrank();
        MemeToken token = _deployToken(address(usdc), address(wSpyx));

        uint256 quoteAmt = 1000e6;
        usdc.mint(launchHook, quoteAmt);
        vm.startPrank(launchHook);
        usdc.approve(address(vault), quoteAmt);
        vault.accrueQuote(address(token), quoteAmt);
        vm.stopPrank();
        assertEq(wSpyx.balanceOf(address(filler)), 0);

        uint256 vaultBefore = wSpyx.balanceOf(address(vault));
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), quoteAmt, 900e6, block.timestamp + 60);
        uint256 received = wSpyx.balanceOf(address(vault)) - vaultBefore;
        assertGt(received, 900e6);

        skip(vault.REWARD_STREAM_DURATION());
        vm.prank(alice);
        vault.claim(address(token));
        assertEq(wSpyx.balanceOf(alice), received);
    }

    function test_v4_missed_min_out_reverts_leaves_pending_untouched_and_never_falls_back_to_filler() public {
        MemeToken token = _deployToken(address(0), address(ubtc));

        // Even if filler is fully stocked with a fresh generous rate, V4 route must NOT fall back to filler!
        vm.prank(governance);
        filler.setRateBounds(address(0), address(ubtc), 1e18, 100e18);
        vm.prank(keeper);
        filler.setRate(address(0), address(ubtc), 10e18, 3600, 50);
        ubtc.mint(address(filler), 1000 ether);

        vm.deal(launchHook, 5 ether);
        vm.prank(launchHook);
        vault.accrueQuote{value: 5 ether}(address(token), 5 ether);

        // minRewardOut above V4 pool output (pool is ~1:1, so 6 ether > ~4.98 ether output) MUST revert.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.convertAndDistribute(address(token), 5 ether, 6 ether, block.timestamp + 60);

        (,,,, uint256 pendingQuote,,,,,) = vault.tokenStates(address(token));
        assertEq(pendingQuote, 5 ether);
        assertEq(ubtc.balanceOf(address(filler)), 1000 ether);
    }

    function test_unlock_callback_reverts_when_called_directly_or_without_inflight_unlock() public {
        bytes memory dummyPayload =
            abi.encode(address(0), address(ubtc), registry.getPairRoute(address(0), address(ubtc)), uint256(1 ether));

        // Direct call from non-PoolManager reverts Unauthorized.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.unlockCallback(dummyPayload);

        // Call from PoolManager when _unlockInFlight is false also reverts Unauthorized.
        vm.prank(address(poolManager));
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.unlockCallback(dummyPayload);
    }

    function test_v4_emergency_fallback_uses_stocked_fresh_filler_or_reverts_cleanly() public {
        MemeToken token = _deployToken(address(0), address(ubtc));
        MemeToken nativeRewardToken = _deployToken(address(usdc), address(0));

        vm.deal(launchHook, 5 ether);
        vm.prank(launchHook);
        vault.accrueQuote{value: 5 ether}(address(token), 5 ether);

        usdc.mint(launchHook, 500e6);
        vm.startPrank(launchHook);
        usdc.approve(address(vault), 500e6);
        vault.accrueQuote(address(nativeRewardToken), 500e6);
        vm.stopPrank();

        // Advance past 24h stall window.
        skip(vault.EMERGENCY_STALL_WINDOW() + 1);

        // 1. Native reward V4 route cannot use ERC-20 filler -> reverts EmergencyFallbackUnavailable.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyFallbackUnavailable.selector);
        vault.emergencyConvertWithTwap(address(nativeRewardToken));

        // 2. ERC-20 reward V4 route with no filler rate -> reverts EmergencyFallbackUnavailable.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyFallbackUnavailable.selector);
        vault.emergencyConvertWithTwap(address(token));

        // 3. Stock filler with fresh rate -> permissionless emergency conversion still uses filler path cleanly.
        vm.prank(governance);
        filler.setRateBounds(address(0), address(ubtc), 0.5e18, 2e18);
        vm.prank(keeper);
        filler.setRate(address(0), address(ubtc), 1e18, 600, 100);
        ubtc.mint(address(filler), 100 ether);

        uint256 treasuryBefore = treasury.balance;
        uint256 expectedOut = (5 ether * 1e18 * (10_000 - 100)) / (1e18 * 10_000);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(token));

        assertEq(treasury.balance - treasuryBefore, 5 ether);
        assertEq(ubtc.balanceOf(address(vault)), expectedOut);

        skip(vault.REWARD_STREAM_DURATION());
        vm.prank(alice);
        vault.claim(address(token));
        assertEq(ubtc.balanceOf(alice), expectedOut);
    }

    function test_v4_emergency_fallback_converts_via_v4_with_rate_bounds_and_zero_filler_or_stale_rate() public {
        MemeToken zeroStockToken = _deployToken(address(0), address(ubtc));
        MemeToken staleRateToken = _deployToken(address(0), address(ubtc));

        vm.deal(launchHook, 10 ether);
        vm.startPrank(launchHook);
        vault.accrueQuote{value: 5 ether}(address(zeroStockToken), 5 ether);
        vault.accrueQuote{value: 5 ether}(address(staleRateToken), 5 ether);
        vm.stopPrank();

        // Set governance collar without stocking filler or setting any rate.
        vm.prank(governance);
        filler.setRateBounds(address(0), address(ubtc), 0.5e18, 2e18);
        assertEq(ubtc.balanceOf(address(filler)), 0);

        skip(vault.EMERGENCY_STALL_WINDOW() + 1);

        // 1. Zero filler stock -> converts permissionlessly via V4 after 24h from stranger.
        uint256 treasuryBefore = treasury.balance;
        uint256 vaultBefore = ubtc.balanceOf(address(vault));
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(zeroStockToken));
        uint256 received1 = ubtc.balanceOf(address(vault)) - vaultBefore;
        assertEq(treasury.balance, treasuryBefore);
        assertGt(received1, 4 ether);

        // 2. Stock filler but let rate go stale -> falls through to V4 conversion instead of reverting.
        vm.prank(keeper);
        filler.setRate(address(0), address(ubtc), 1e18, 600, 100);
        ubtc.mint(address(filler), 100 ether);
        skip(601);

        vaultBefore = ubtc.balanceOf(address(vault));
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(staleRateToken));
        uint256 received2 = ubtc.balanceOf(address(vault)) - vaultBefore;
        assertEq(treasury.balance, treasuryBefore);
        assertGt(received2, 4 ether);

        // Holders claim exact V4 received amounts after linear 6h stream.
        skip(vault.REWARD_STREAM_DURATION());
        vm.prank(alice);
        vault.claim(address(zeroStockToken));
        assertEq(ubtc.balanceOf(alice), received1);

        vm.prank(alice);
        vault.claim(address(staleRateToken));
        assertEq(ubtc.balanceOf(alice), received1 + received2);
    }

    function test_v4_emergency_fallback_reverts_slippage_when_spot_pushed_below_collar() public {
        MemeToken token = _deployToken(address(0), address(ubtc));

        vm.deal(launchHook, 5 ether);
        vm.prank(launchHook);
        vault.accrueQuote{value: 5 ether}(address(token), 5 ether);

        // Governance collar floor at 0.9 UBTC/HYPE; zero filler inventory.
        vm.prank(governance);
        filler.setRateBounds(address(0), address(ubtc), 0.9e18, 2e18);

        skip(vault.EMERGENCY_STALL_WINDOW() + 1);

        // Attacker swaps a large HYPE clip to push V4 spot price far below 0.9 UBTC/HYPE.
        vm.deal(stranger, 20_000 ether);
        vm.prank(stranger);
        seeder.swapExactIn{value: 15_000 ether}(hypeUbtcKey, address(0), 15_000 ether);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.emergencyConvertWithTwap(address(token));
    }

    function test_effective_clip_cap_follows_thinner_route_cap_in_normal_and_emergency_conversion() public {
        // HYPE quoteCfg.maxClipQuote = 50 ether, while HYPE -> UBTC route.maxClipQuote = 8 ether.
        vm.prank(governance);
        registry.setInitialCollarBounds(address(0), address(ubtc), 0.5e18, 2e18);
        MemeToken token = _deployToken(address(0), address(ubtc));

        vm.deal(launchHook, 20 ether);
        vm.prank(launchHook);
        vault.accrueQuote{value: 20 ether}(address(token), 20 ether);

        // Clip of 9 ether (<= 50 ether quote cap, > 8 ether route cap) MUST revert ExceedsMaxClip.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsMaxClip.selector);
        vault.convertAndDistribute(address(token), 9 ether, 1, block.timestamp + 60);

        // Clip of exactly 8 ether succeeds and leaves 12 ether pending.
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 8 ether, 7 ether, block.timestamp + 60);
        (,,,, uint256 pendingAfterFirst,,,,,) = vault.tokenStates(address(token));
        assertEq(pendingAfterFirst, 12 ether);

        // Advance past 24h stall window and stock filler: emergencyConvertWithTwap MUST cap clip at 8 ether (leaving 4 ether pending).
        skip(vault.EMERGENCY_STALL_WINDOW() + 1);
        vm.prank(governance);
        filler.setRateBounds(address(0), address(ubtc), 0.5e18, 2e18);
        vm.prank(keeper);
        filler.setRate(address(0), address(ubtc), 1e18, 600, 100);
        ubtc.mint(address(filler), 100 ether);

        uint256 treasuryBefore = treasury.balance;
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(token));

        assertEq(treasury.balance - treasuryBefore, 8 ether);
        (,,,, uint256 pendingAfterEmergency,,,,,) = vault.tokenStates(address(token));
        assertEq(pendingAfterEmergency, 4 ether);

        // Route cap larger than quoteCfg.maxClipQuote (or zero) falls back to quoteCfg.maxClipQuote.
        PairRoute memory wideRoute;
        wideRoute.venue = RouteVenue.V4;
        wideRoute.hop1 = hypeUbtcKey;
        wideRoute.maxClipQuote = 100 ether;
        vm.prank(governance);
        registry.setPairRoute(address(0), address(ubtc), wideRoute);

        vm.deal(launchHook, 60 ether);
        vm.prank(launchHook);
        vault.accrueQuote{value: 60 ether}(address(token), 60 ether);
        skip(301);

        // 51 ether exceeds quoteCfg.maxClipQuote (50 ether) even though route.maxClipQuote is 100 ether.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsMaxClip.selector);
        vault.convertAndDistribute(address(token), 51 ether, 1, vm.getBlockTimestamp() + 60);
    }
}
