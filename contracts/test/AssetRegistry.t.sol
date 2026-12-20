// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {AssetConfig, PairRoute, RouteVenue} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract MockExtsloadPoolManager {
    using PoolIdLibrary for PoolKey;

    mapping(bytes32 slot => bytes32 word) private _slots;

    function setPoolState(PoolKey memory key, uint160 sqrtPriceX96, uint128 liquidity) external {
        bytes32 stateSlot = keccak256(abi.encode(PoolId.unwrap(key.toId()), uint256(6)));
        _slots[stateSlot] = bytes32(uint256(sqrtPriceX96));
        _slots[bytes32(uint256(stateSlot) + 3)] = bytes32(uint256(liquidity));
    }

    function extsload(bytes32 slot) external view returns (bytes32) {
        return _slots[slot];
    }
}

contract MockRegistryV3Pool {
    address public token0;
    address public token1;
    uint24 public fee;
    uint160 public sqrtPriceX96;
    uint16 public observationCardinality;

    constructor(address token0_, address token1_, uint24 fee_, uint160 sqrtPriceX96_, uint16 observationCardinality_) {
        token0 = token0_;
        token1 = token1_;
        fee = fee_;
        sqrtPriceX96 = sqrtPriceX96_;
        observationCardinality = observationCardinality_;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (sqrtPriceX96, 0, 0, observationCardinality, observationCardinality, 0, true);
    }
}

contract MockRegistryV3Factory {
    mapping(address token0 => mapping(address token1 => mapping(uint24 fee => address pool))) private _pools;

    function setPool(address tokenA, address tokenB, uint24 fee, address pool) external {
        (address t0, address t1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        _pools[t0][t1][fee] = pool;
    }

    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address) {
        (address t0, address t1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        return _pools[t0][t1][fee];
    }
}

contract AssetRegistryTest is Test {
    using PoolIdLibrary for PoolKey;

    address internal constant GOVERNANCE = address(0xA11CE);
    address internal constant NEW_GOVERNANCE = address(0xB0B);
    address internal constant STRANGER = address(0xBAD);

    address internal constant NATIVE_HYPE = address(0);
    address internal constant USDC_TOKEN = address(0x0500);
    address internal constant W_NVDAX = address(0x1001);
    address internal constant EQ_SPCX = address(0x1002);
    address internal constant GOLD_TOKEN = address(0x2001);
    address internal constant SILVER_TOKEN = address(0x2002);
    address internal constant WHYPE = address(0x0900);

    MockExtsloadPoolManager internal mockPoolManager;
    MockRegistryV3Factory internal mockV3Factory;
    AssetRegistry internal registry;

    function setUp() public {
        mockPoolManager = new MockExtsloadPoolManager();
        mockV3Factory = new MockRegistryV3Factory();
        registry = new AssetRegistry(GOVERNANCE, address(mockPoolManager), address(mockV3Factory), WHYPE);
    }

    function _deployPool(address tokenA, address tokenB, uint24 fee, uint160 sqrtPriceX96, uint16 cardinality)
        internal
        returns (MockRegistryV3Pool pool)
    {
        (address t0, address t1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
        pool = new MockRegistryV3Pool(t0, t1, fee, sqrtPriceX96, cardinality);
        mockV3Factory.setPool(t0, t1, fee, address(pool));
    }

    function _v3Route(address twapPool, uint24 v3FeeTier, uint128 maxClipQuote)
        internal
        pure
        returns (PairRoute memory r)
    {
        r.venue = RouteVenue.V3;
        r.twapPool = twapPool;
        r.v3FeeTier = v3FeeTier;
        r.maxClipQuote = maxClipQuote;
    }

    function _v4Key(address c0, address c1, uint24 fee, int24 tickSpacing, address hooks)
        internal
        pure
        returns (PoolKey memory)
    {
        return PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: fee,
            tickSpacing: tickSpacing,
            hooks: IHooks(hooks)
        });
    }

    function _validQuoteAndRewardConfig() internal pure returns (AssetConfig memory) {
        return AssetConfig({
            directQuoteEnabled: true,
            dividendRewardEnabled: true,
            startTick: -230_400,
            lpRangeTicks: 460_800,
            maxImpactBps: 250,
            cooldownSeconds: 300,
            minConvertAmount: 1e16,
            maxClipQuote: 5e18,
            twapPool: address(0),
            v3FeeTier: 3000
        });
    }

    function _validRewardOnlyConfig() internal pure returns (AssetConfig memory) {
        return AssetConfig({
            directQuoteEnabled: false,
            dividendRewardEnabled: true,
            startTick: 0,
            lpRangeTicks: 0,
            maxImpactBps: 300,
            cooldownSeconds: 600,
            minConvertAmount: 5e16,
            maxClipQuote: 2e18,
            twapPool: address(0),
            v3FeeTier: 10_000
        });
    }

    function test_constructor_rejects_zero_governance() public {
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new AssetRegistry(address(0), address(mockPoolManager), address(mockV3Factory), WHYPE);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new AssetRegistry(GOVERNANCE, address(0), address(mockV3Factory), WHYPE);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new AssetRegistry(GOVERNANCE, address(mockPoolManager), address(0), WHYPE);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new AssetRegistry(GOVERNANCE, address(mockPoolManager), address(mockV3Factory), address(0));
    }

    function test_only_governance_can_configure_asset() public {
        AssetConfig memory cfg = _validQuoteAndRewardConfig();

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);

        address[] memory assets = new address[](1);
        assets[0] = NATIVE_HYPE;
        AssetConfig[] memory cfgs = new AssetConfig[](1);
        cfgs[0] = cfg;

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.setAssetConfigsBatch(assets, cfgs);

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.transferGovernance(NEW_GOVERNANCE);
    }

    function test_rejects_impact_above_300_bps_or_zero_and_invalid_clip() public {
        AssetConfig memory cfg = _validQuoteAndRewardConfig();

        cfg.maxImpactBps = 301;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);

        cfg.maxImpactBps = 0;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);

        cfg = _validQuoteAndRewardConfig();
        cfg.minConvertAmount = 0;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);

        cfg = _validQuoteAndRewardConfig();
        cfg.minConvertAmount = 2e18;
        cfg.maxClipQuote = 1e18;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);

        cfg = _validQuoteAndRewardConfig();
        cfg.directQuoteEnabled = true;
        cfg.lpRangeTicks = 0;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);

        cfg = _validQuoteAndRewardConfig();
        cfg.directQuoteEnabled = true;
        cfg.lpRangeTicks = -100;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);

        // Exact boundary values (`maxImpactBps == 300`, `maxClipQuote == minConvertAmount`) succeed.
        cfg = _validQuoteAndRewardConfig();
        cfg.maxImpactBps = registry.MAX_IMPACT_BPS();
        cfg.maxClipQuote = cfg.minConvertAmount;
        vm.prank(GOVERNANCE);
        registry.setAssetConfig(NATIVE_HYPE, cfg);
        assertEq(registry.getAssetConfig(NATIVE_HYPE).maxImpactBps, 300);
    }

    function test_tier_flags_separate_direct_quote_and_dividend_reward() public {
        AssetConfig memory tier1Cfg = _validQuoteAndRewardConfig();
        AssetConfig memory tier2Cfg = _validQuoteAndRewardConfig();
        tier2Cfg.maxImpactBps = 200;
        AssetConfig memory tier3Cfg = _validRewardOnlyConfig();

        vm.startPrank(GOVERNANCE);

        vm.expectEmit(true, false, false, true);
        emit AssetRegistry.AssetConfigured(NATIVE_HYPE, true, true, tier1Cfg.maxImpactBps);
        registry.setAssetConfig(NATIVE_HYPE, tier1Cfg);

        registry.setAssetConfig(W_NVDAX, tier2Cfg);
        registry.setAssetConfig(EQ_SPCX, tier2Cfg);
        registry.setAssetConfig(GOLD_TOKEN, tier3Cfg);
        registry.setAssetConfig(SILVER_TOKEN, tier3Cfg);

        vm.stopPrank();

        // Tier 1: native HYPE (address(0))
        assertTrue(registry.isDirectQuoteEnabled(NATIVE_HYPE));
        assertTrue(registry.isDividendRewardEnabled(NATIVE_HYPE));
        AssetConfig memory storedHype = registry.getAssetConfig(NATIVE_HYPE);
        assertEq(storedHype.startTick, tier1Cfg.startTick);
        assertEq(storedHype.lpRangeTicks, tier1Cfg.lpRangeTicks);
        assertEq(storedHype.maxImpactBps, tier1Cfg.maxImpactBps);
        assertEq(storedHype.cooldownSeconds, tier1Cfg.cooldownSeconds);
        assertEq(storedHype.minConvertAmount, tier1Cfg.minConvertAmount);
        assertEq(storedHype.maxClipQuote, tier1Cfg.maxClipQuote);
        assertEq(storedHype.twapPool, tier1Cfg.twapPool);
        assertEq(storedHype.v3FeeTier, tier1Cfg.v3FeeTier);

        // Tier 2: tokenized equities
        assertTrue(registry.isDirectQuoteEnabled(W_NVDAX));
        assertTrue(registry.isDividendRewardEnabled(W_NVDAX));
        assertTrue(registry.isDirectQuoteEnabled(EQ_SPCX));
        assertTrue(registry.isDividendRewardEnabled(EQ_SPCX));

        // Tier 3: hard-asset metals (dividend reward only)
        assertFalse(registry.isDirectQuoteEnabled(GOLD_TOKEN));
        assertTrue(registry.isDividendRewardEnabled(GOLD_TOKEN));
        assertFalse(registry.isDirectQuoteEnabled(SILVER_TOKEN));
        assertTrue(registry.isDividendRewardEnabled(SILVER_TOKEN));

        // Unconfigured asset defaults to false
        assertFalse(registry.isDirectQuoteEnabled(address(0x9999)));
        assertFalse(registry.isDividendRewardEnabled(address(0x9999)));

        // Re-configuring an existing asset updates fields without duplicating enumeration
        AssetConfig memory updatedTier2 = tier2Cfg;
        updatedTier2.maxImpactBps = 150;
        updatedTier2.directQuoteEnabled = false;

        vm.prank(GOVERNANCE);
        registry.setAssetConfig(W_NVDAX, updatedTier2);

        assertFalse(registry.isDirectQuoteEnabled(W_NVDAX));
        assertEq(registry.getAssetConfig(W_NVDAX).maxImpactBps, 150);

        address[] memory list = registry.configuredAssets();
        assertEq(list.length, 5);
        assertEq(list[0], NATIVE_HYPE);
        assertEq(list[1], W_NVDAX);
        assertEq(list[2], EQ_SPCX);
        assertEq(list[3], GOLD_TOKEN);
        assertEq(list[4], SILVER_TOKEN);
    }

    function test_batch_configure_and_two_step_governance_transfer() public {
        address[] memory badAssets = new address[](2);
        badAssets[0] = NATIVE_HYPE;
        badAssets[1] = W_NVDAX;
        AssetConfig[] memory badCfgs = new AssetConfig[](1);
        badCfgs[0] = _validQuoteAndRewardConfig();

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        registry.setAssetConfigsBatch(badAssets, badCfgs);

        address[] memory assets = new address[](3);
        assets[0] = NATIVE_HYPE;
        assets[1] = W_NVDAX;
        assets[2] = GOLD_TOKEN;

        AssetConfig[] memory cfgs = new AssetConfig[](3);
        cfgs[0] = _validQuoteAndRewardConfig();
        cfgs[1] = _validQuoteAndRewardConfig();
        cfgs[2] = _validRewardOnlyConfig();

        vm.prank(GOVERNANCE);
        registry.setAssetConfigsBatch(assets, cfgs);

        address[] memory listed = registry.configuredAssets();
        assertEq(listed.length, 3);
        assertTrue(registry.isDirectQuoteEnabled(NATIVE_HYPE));
        assertTrue(registry.isDirectQuoteEnabled(W_NVDAX));
        assertFalse(registry.isDirectQuoteEnabled(GOLD_TOKEN));
        assertTrue(registry.isDividendRewardEnabled(GOLD_TOKEN));

        // Two-step governance transfer validation
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        registry.transferGovernance(address(0));

        vm.prank(GOVERNANCE);
        vm.expectEmit(true, true, false, false);
        emit AssetRegistry.GovernanceTransferStarted(GOVERNANCE, NEW_GOVERNANCE);
        registry.transferGovernance(NEW_GOVERNANCE);

        assertEq(registry.governance(), GOVERNANCE);
        assertEq(registry.pendingGovernance(), NEW_GOVERNANCE);

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.acceptGovernance();

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.acceptGovernance();

        vm.prank(NEW_GOVERNANCE);
        vm.expectEmit(true, true, false, false);
        emit AssetRegistry.GovernanceTransferred(GOVERNANCE, NEW_GOVERNANCE);
        registry.acceptGovernance();

        assertEq(registry.governance(), NEW_GOVERNANCE);
        assertEq(registry.pendingGovernance(), address(0));

        // Previous governance loses authority
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.setAssetConfig(SILVER_TOKEN, _validRewardOnlyConfig());

        // New governance has full authority
        vm.prank(NEW_GOVERNANCE);
        registry.setAssetConfig(SILVER_TOKEN, _validRewardOnlyConfig());
        assertTrue(registry.isDividendRewardEnabled(SILVER_TOKEN));
    }

    function testFuzz_rejects_any_impact_above_300(uint16 impactBps) public {
        vm.assume(impactBps > 300);

        AssetConfig memory cfg = _validQuoteAndRewardConfig();
        cfg.maxImpactBps = impactBps;

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        registry.setAssetConfig(NATIVE_HYPE, cfg);
    }

    function test_pair_route_configuration_and_native_hype_fallback() public {
        MockRegistryV3Pool goldHype10k = _deployPool(WHYPE, GOLD_TOKEN, 10_000, 1 << 96, 64);
        MockRegistryV3Pool nvdaGold500 = _deployPool(W_NVDAX, GOLD_TOKEN, 500, 1 << 96, 64);
        MockRegistryV3Pool hypeGold3k = _deployPool(WHYPE, GOLD_TOKEN, 3000, 1 << 96, 64);

        AssetConfig memory rewardCfg = _validRewardOnlyConfig();
        rewardCfg.twapPool = address(goldHype10k);
        vm.prank(GOVERNANCE);
        registry.setAssetConfig(GOLD_TOKEN, rewardCfg);

        // Native HYPE (`address(0)`) falls back to rewardAsset's default route when no explicit pair route exists.
        PairRoute memory route = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(uint8(route.venue), uint8(RouteVenue.V3));
        assertEq(route.twapPool, rewardCfg.twapPool);
        assertEq(route.v3FeeTier, rewardCfg.v3FeeTier);

        // Non-HYPE quote asset MUST NOT fall back to the HYPE default route.
        route = registry.getPairRoute(W_NVDAX, GOLD_TOKEN);
        assertEq(uint8(route.venue), uint8(RouteVenue.NONE));
        assertEq(route.twapPool, address(0));
        assertEq(route.v3FeeTier, 0);

        // Non-governance cannot configure pair routes.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, _v3Route(address(nvdaGold500), 500, 0));

        // Invalid V3 fee tier (on route or config) or EOA twapPool MUST revert InvalidRoute.
        AssetConfig memory badFeeCfg = rewardCfg;
        badFeeCfg.twapPool = address(0);
        badFeeCfg.v3FeeTier = 1234;
        vm.startPrank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setAssetConfig(GOLD_TOKEN, badFeeCfg);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, _v3Route(address(nvdaGold500), 1234, 0));
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, _v3Route(address(0x4009), 500, 0));
        vm.stopPrank();

        // Governance explicit pair route overrides fallback cleanly.
        vm.prank(GOVERNANCE);
        vm.expectEmit(true, true, false, true);
        emit AssetRegistry.PairRouteConfigured(
            W_NVDAX, GOLD_TOKEN, RouteVenue.V3, bytes32(0), bytes32(0), address(nvdaGold500), 500, 10 ether
        );
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, _v3Route(address(nvdaGold500), 500, 10 ether));

        route = registry.getPairRoute(W_NVDAX, GOLD_TOKEN);
        assertEq(uint8(route.venue), uint8(RouteVenue.V3));
        assertEq(route.twapPool, address(nvdaGold500));
        assertEq(route.v3FeeTier, 500);
        assertEq(route.maxClipQuote, 10 ether);

        vm.prank(GOVERNANCE);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, _v3Route(address(hypeGold3k), 3000, 0));
        route = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(uint8(route.venue), uint8(RouteVenue.V3));
        assertEq(route.twapPool, address(hypeGold3k));
        assertEq(route.v3FeeTier, 3000);
    }

    function test_native_hype_pair_route_merges_twap_pool_and_fee_tier_independently() public {
        MockRegistryV3Pool goldHype10k = _deployPool(WHYPE, GOLD_TOKEN, 10_000, 1 << 96, 64);
        MockRegistryV3Pool nvdaGold500 = _deployPool(W_NVDAX, GOLD_TOKEN, 500, 1 << 96, 64);

        AssetConfig memory rewardCfg = _validRewardOnlyConfig();
        rewardCfg.twapPool = address(goldHype10k);
        vm.prank(GOVERNANCE);
        registry.setAssetConfig(GOLD_TOKEN, rewardCfg);

        // Explicit twapPool with v3FeeTier == 0 resolves effective fee tier from rewardCfg.v3FeeTier on native HYPE.
        vm.prank(GOVERNANCE);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, _v3Route(address(goldHype10k), 0, 0));
        PairRoute memory route = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(uint8(route.venue), uint8(RouteVenue.V3));
        assertEq(route.twapPool, address(goldHype10k));
        assertEq(route.v3FeeTier, rewardCfg.v3FeeTier);

        // Custom v3FeeTier with twapPool == address(0) must fall back to rewardCfg.twapPool.
        vm.prank(GOVERNANCE);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, _v3Route(address(0), 500, 0));
        route = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(route.twapPool, rewardCfg.twapPool);
        assertEq(route.v3FeeTier, 500);

        // Non-HYPE quote asset with twapPool != 0 and v3FeeTier == 0 cannot resolve a fallback fee tier and reverts.
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, _v3Route(address(nvdaGold500), 0, 0));
    }

    function test_v4_pair_route_validates_initialization_liquidity_hookless_and_hop_connectivity() public {
        PoolKey memory hypeUsdc = _v4Key(NATIVE_HYPE, USDC_TOKEN, 3000, 60, address(0));
        PoolKey memory hypeNvda = _v4Key(NATIVE_HYPE, W_NVDAX, 3000, 60, address(0));
        PoolKey memory hypeSpcx = _v4Key(NATIVE_HYPE, EQ_SPCX, 3000, 60, address(0));

        // Uninitialized V4 pool reverts InvalidRoute.
        PairRoute memory badUninit;
        badUninit.venue = RouteVenue.V4;
        badUninit.hop1 = hypeNvda;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(NATIVE_HYPE, W_NVDAX, badUninit);

        // Initialized but zero liquidity reverts InvalidRoute.
        mockPoolManager.setPoolState(hypeNvda, 1 << 96, 0);
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(NATIVE_HYPE, W_NVDAX, badUninit);

        // Hooked V4 pool reverts InvalidRoute even with price + liquidity.
        PoolKey memory hookedKey = _v4Key(NATIVE_HYPE, W_NVDAX, 3000, 60, address(0x901d));
        mockPoolManager.setPoolState(hookedKey, 1 << 96, 1e18);
        PairRoute memory badHooked;
        badHooked.venue = RouteVenue.V4;
        badHooked.hop1 = hookedKey;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(NATIVE_HYPE, W_NVDAX, badHooked);

        // Populate live state for hypeUsdc, hypeNvda, and hypeSpcx.
        mockPoolManager.setPoolState(hypeUsdc, 1 << 96, 1e18);
        mockPoolManager.setPoolState(hypeNvda, 1 << 96, 2e18);
        mockPoolManager.setPoolState(hypeSpcx, 1 << 96, 3e18);

        // Disconnected 1-hop route (hypeSpcx registered for HYPE -> W_NVDAX) reverts InvalidRoute.
        PairRoute memory badMismatch;
        badMismatch.venue = RouteVenue.V4;
        badMismatch.hop1 = hypeSpcx;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(NATIVE_HYPE, W_NVDAX, badMismatch);

        // Valid 1-hop V4 route (HYPE -> wNVDAx) with per-route maxClipQuote succeeds and emits PoolId.
        PairRoute memory oneHop;
        oneHop.venue = RouteVenue.V4;
        oneHop.hop1 = hypeNvda;
        oneHop.maxClipQuote = 35 ether;
        vm.prank(GOVERNANCE);
        vm.expectEmit(true, true, false, true);
        emit AssetRegistry.PairRouteConfigured(
            NATIVE_HYPE, W_NVDAX, RouteVenue.V4, PoolId.unwrap(hypeNvda.toId()), bytes32(0), address(0), 0, 35 ether
        );
        registry.setPairRoute(NATIVE_HYPE, W_NVDAX, oneHop);

        PairRoute memory stored1 = registry.getPairRoute(NATIVE_HYPE, W_NVDAX);
        assertEq(uint8(stored1.venue), uint8(RouteVenue.V4));
        assertFalse(stored1.hasHop2);
        assertEq(PoolId.unwrap(stored1.hop1.toId()), PoolId.unwrap(hypeNvda.toId()));
        assertEq(stored1.maxClipQuote, 35 ether);

        // Valid 2-hop V4 route (USDC -> HYPE -> wNVDAx) succeeds.
        PairRoute memory twoHop;
        twoHop.venue = RouteVenue.V4;
        twoHop.hop1 = hypeUsdc;
        twoHop.hasHop2 = true;
        twoHop.hop2 = hypeNvda;
        twoHop.maxClipQuote = 2000e6;
        vm.prank(GOVERNANCE);
        vm.expectEmit(true, true, false, true);
        emit AssetRegistry.PairRouteConfigured(
            USDC_TOKEN,
            W_NVDAX,
            RouteVenue.V4,
            PoolId.unwrap(hypeUsdc.toId()),
            PoolId.unwrap(hypeNvda.toId()),
            address(0),
            0,
            2000e6
        );
        registry.setPairRoute(USDC_TOKEN, W_NVDAX, twoHop);

        PairRoute memory stored2 = registry.getPairRoute(USDC_TOKEN, W_NVDAX);
        assertEq(uint8(stored2.venue), uint8(RouteVenue.V4));
        assertTrue(stored2.hasHop2);
        assertEq(PoolId.unwrap(stored2.hop1.toId()), PoolId.unwrap(hypeUsdc.toId()));
        assertEq(PoolId.unwrap(stored2.hop2.toId()), PoolId.unwrap(hypeNvda.toId()));
        assertEq(stored2.maxClipQuote, 2000e6);

        // Disconnected 2-hop route (USDC -> HYPE -> EQ_SPCX registered for USDC -> W_NVDAX) reverts.
        PairRoute memory badTwoHop = twoHop;
        badTwoHop.hop2 = hypeSpcx;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(USDC_TOKEN, W_NVDAX, badTwoHop);

        // Clearing route to RouteVenue.NONE resets all stored route fields.
        PairRoute memory clearRoute;
        vm.prank(GOVERNANCE);
        registry.setPairRoute(USDC_TOKEN, W_NVDAX, clearRoute);
        PairRoute memory cleared = registry.getPairRoute(USDC_TOKEN, W_NVDAX);
        assertEq(uint8(cleared.venue), uint8(RouteVenue.NONE));
        assertFalse(cleared.hasHop2);
        assertEq(cleared.maxClipQuote, 0);
    }

    function test_acceptGovernance_revertsUnauthorizedWhenNoPendingGovernance() public {
        assertEq(registry.pendingGovernance(), address(0));

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.acceptGovernance();

        vm.prank(address(0));
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.acceptGovernance();
    }

    function test_setPairRoutesBatch_configures_multiple_routes_atomically() public {
        PoolKey memory hypeUsdc = _v4Key(NATIVE_HYPE, USDC_TOKEN, 3000, 60, address(0));
        PoolKey memory hypeNvda = _v4Key(NATIVE_HYPE, W_NVDAX, 3000, 60, address(0));
        mockPoolManager.setPoolState(hypeUsdc, 79_228_162_514_264_337_593_543_950_336, 1_000_000);
        mockPoolManager.setPoolState(hypeNvda, 79_228_162_514_264_337_593_543_950_336, 1_000_000);

        address[] memory quotes = new address[](2);
        address[] memory rewards = new address[](2);
        PairRoute[] memory routes = new PairRoute[](2);

        quotes[0] = NATIVE_HYPE;
        rewards[0] = W_NVDAX;
        routes[0].venue = RouteVenue.V4;
        routes[0].hop1 = hypeNvda;
        routes[0].maxClipQuote = 35 ether;

        quotes[1] = USDC_TOKEN;
        rewards[1] = W_NVDAX;
        routes[1].venue = RouteVenue.V4;
        routes[1].hop1 = hypeUsdc;
        routes[1].hasHop2 = true;
        routes[1].hop2 = hypeNvda;
        routes[1].maxClipQuote = 2000e6;

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.setPairRoutesBatch(quotes, rewards, routes);

        vm.prank(GOVERNANCE);
        registry.setPairRoutesBatch(quotes, rewards, routes);

        PairRoute memory r0 = registry.getPairRoute(NATIVE_HYPE, W_NVDAX);
        assertEq(uint8(r0.venue), uint8(RouteVenue.V4));
        assertEq(r0.maxClipQuote, 35 ether);

        PairRoute memory r1 = registry.getPairRoute(USDC_TOKEN, W_NVDAX);
        assertEq(uint8(r1.venue), uint8(RouteVenue.V4));
        assertTrue(r1.hasHop2);
        assertEq(r1.maxClipQuote, 2000e6);

        // Mismatched lengths revert cleanly.
        address[] memory badRewards = new address[](1);
        badRewards[0] = W_NVDAX;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoutesBatch(quotes, badRewards, routes);
    }

    function test_v3TwapPool_revertsWhenFakeContractNotFromFactory() public {
        // Fake contract with matching token0/token1/fee/slot0/cardinality NOT registered in factory.
        MockRegistryV3Pool fakePool = new MockRegistryV3Pool(WHYPE, GOLD_TOKEN, 3000, 1 << 96, 64);

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, _v3Route(address(fakePool), 3000, 0));

        AssetConfig memory cfg = _validRewardOnlyConfig();
        cfg.twapPool = address(fakePool);
        cfg.v3FeeTier = 3000;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setAssetConfig(GOLD_TOKEN, cfg);
    }

    function test_v3TwapPool_revertsWhenRealFactoryPoolHasWrongTokens() public {
        // Real factory pool for (WHYPE, SILVER_TOKEN), not (WHYPE, GOLD_TOKEN).
        MockRegistryV3Pool wrongPairPool = _deployPool(WHYPE, SILVER_TOKEN, 3000, 1 << 96, 64);

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, _v3Route(address(wrongPairPool), 3000, 0));

        AssetConfig memory cfg = _validRewardOnlyConfig();
        cfg.twapPool = address(wrongPairPool);
        cfg.v3FeeTier = 3000;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InvalidRoute.selector);
        registry.setAssetConfig(GOLD_TOKEN, cfg);
    }

    function test_v3TwapPool_revertsWhenRealPoolHasLowObservationCardinality() public {
        MockRegistryV3Pool lowCardPool = _deployPool(WHYPE, GOLD_TOKEN, 3000, 1 << 96, 9);

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InsufficientTwapCardinality.selector);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, _v3Route(address(lowCardPool), 3000, 0));

        AssetConfig memory cfg = _validRewardOnlyConfig();
        cfg.twapPool = address(lowCardPool);
        cfg.v3FeeTier = 3000;
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.InsufficientTwapCardinality.selector);
        registry.setAssetConfig(GOLD_TOKEN, cfg);
    }

    function test_v3TwapPool_acceptsValidFactoryPoolWithMatchingTokensAndCardinality() public {
        MockRegistryV3Pool nativeGoldPool = _deployPool(WHYPE, GOLD_TOKEN, 3000, 1 << 96, 10);
        MockRegistryV3Pool usdcGoldPool = _deployPool(USDC_TOKEN, GOLD_TOKEN, 500, 1 << 96, 3600);

        AssetConfig memory cfg = _validRewardOnlyConfig();
        cfg.twapPool = address(nativeGoldPool);
        cfg.v3FeeTier = 3000;

        vm.startPrank(GOVERNANCE);
        registry.setAssetConfig(GOLD_TOKEN, cfg);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, _v3Route(address(nativeGoldPool), 3000, 0));
        registry.setPairRoute(USDC_TOKEN, GOLD_TOKEN, _v3Route(address(usdcGoldPool), 500, 0));
        vm.stopPrank();

        assertEq(registry.getAssetConfig(GOLD_TOKEN).twapPool, address(nativeGoldPool));
        assertEq(registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN).twapPool, address(nativeGoldPool));
        assertEq(registry.getPairRoute(USDC_TOKEN, GOLD_TOKEN).twapPool, address(usdcGoldPool));
    }
}
