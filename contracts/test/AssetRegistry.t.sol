// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {AssetConfig} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract AssetRegistryTest is Test {
    address internal constant GOVERNANCE = address(0xA11CE);
    address internal constant NEW_GOVERNANCE = address(0xB0B);
    address internal constant STRANGER = address(0xBAD);

    address internal constant NATIVE_HYPE = address(0);
    address internal constant W_NVDAX = address(0x1001);
    address internal constant EQ_SPCX = address(0x1002);
    address internal constant GOLD_TOKEN = address(0x2001);
    address internal constant SILVER_TOKEN = address(0x2002);

    AssetRegistry internal registry;

    function setUp() public {
        registry = new AssetRegistry(GOVERNANCE);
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
            twapPool: address(0x3001),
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
            twapPool: address(0x3002),
            v3FeeTier: 10_000
        });
    }

    function test_constructor_rejects_zero_governance() public {
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new AssetRegistry(address(0));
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
        AssetConfig memory rewardCfg = _validRewardOnlyConfig();
        vm.prank(GOVERNANCE);
        registry.setAssetConfig(GOLD_TOKEN, rewardCfg);

        // Native HYPE (`address(0)`) falls back to rewardAsset's default route when no explicit pair route exists.
        (address twapPool, uint24 feeTier) = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(twapPool, rewardCfg.twapPool);
        assertEq(feeTier, rewardCfg.v3FeeTier);

        // Non-HYPE quote asset MUST NOT fall back to the HYPE default route.
        (twapPool, feeTier) = registry.getPairRoute(W_NVDAX, GOLD_TOKEN);
        assertEq(twapPool, address(0));
        assertEq(feeTier, 0);

        // Non-governance cannot configure pair routes.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, address(0x4001), 500);

        // Governance explicit pair route overrides fallback cleanly.
        vm.prank(GOVERNANCE);
        vm.expectEmit(true, true, false, true);
        emit AssetRegistry.PairRouteConfigured(W_NVDAX, GOLD_TOKEN, address(0x4001), 500);
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, address(0x4001), 500);

        (twapPool, feeTier) = registry.getPairRoute(W_NVDAX, GOLD_TOKEN);
        assertEq(twapPool, address(0x4001));
        assertEq(feeTier, 500);

        vm.prank(GOVERNANCE);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, address(0x4002), 3000);
        (twapPool, feeTier) = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(twapPool, address(0x4002));
        assertEq(feeTier, 3000);
    }

    function test_native_hype_pair_route_merges_twap_pool_and_fee_tier_independently() public {
        AssetConfig memory rewardCfg = _validRewardOnlyConfig();
        vm.prank(GOVERNANCE);
        registry.setAssetConfig(GOLD_TOKEN, rewardCfg);

        // Custom twapPool with v3FeeTier == 0 must fall back to rewardCfg.v3FeeTier.
        vm.prank(GOVERNANCE);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, address(0x5001), 0);
        (address twapPool, uint24 feeTier) = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(twapPool, address(0x5001));
        assertEq(feeTier, rewardCfg.v3FeeTier);

        // Custom v3FeeTier with twapPool == address(0) must fall back to rewardCfg.twapPool.
        vm.prank(GOVERNANCE);
        registry.setPairRoute(NATIVE_HYPE, GOLD_TOKEN, address(0), 500);
        (twapPool, feeTier) = registry.getPairRoute(NATIVE_HYPE, GOLD_TOKEN);
        assertEq(twapPool, rewardCfg.twapPool);
        assertEq(feeTier, 500);

        // Non-HYPE quote asset with partial route must NOT fall back to rewardCfg defaults.
        vm.prank(GOVERNANCE);
        registry.setPairRoute(W_NVDAX, GOLD_TOKEN, address(0x5002), 0);
        (twapPool, feeTier) = registry.getPairRoute(W_NVDAX, GOLD_TOKEN);
        assertEq(twapPool, address(0x5002));
        assertEq(feeTier, 0);
    }
}
