// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {ZapRouter} from "../src/ZapRouter.sol";
import {
    AssetConfig,
    IMontraRegistry,
    ISwapRouter02,
    PairRoute,
    RouteVenue
} from "../src/interfaces/IPourInterfaces.sol";
import {PourLens} from "../src/periphery/PourLens.sol";
import {DeployPour} from "./DeployPour.s.sol";

/// @title VerifyDeployment
/// @notice Post-deploy read-only verifier that reads back every deployed POUR contract, role, wiring edge,
///         asset config, Uniswap V4 dividend route (and live pool liquidity), and HardAssetFiller bound,
///         reverting loudly on any mismatch.
contract VerifyDeployment is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    DeployPour private immutable _canonical;

    struct VerifyInput {
        DeployPour.DeployedAddresses deployed;
        address governance;
        address treasury;
        address keeper;
        address oauthAttestor;
        address saltSigner;
        address poolManager;
        address swapRouter02;
        address v3Factory;
        address whype;
        address pourQuoteAsset;
        bool checkCanonicalMainnetConfig;
    }

    constructor() {
        _canonical = new DeployPour();
    }

    /// @notice Loads deployed addresses and expected role addresses from environment variables and verifies everything on-chain.
    function run() external view {
        VerifyInput memory input = _loadInputFromEnv();
        verifyWithInput(input);
    }

    /// @notice Verifies every deployed contract, role, wiring link, asset config, V4 route, and filler bound against `input`.
    function verifyWithInput(VerifyInput memory input) public view {
        _verifyCode(input);
        _verifyRoles(input);
        _verifyWiring(input);
        _verifyDirectQuoteExitRoutes(AssetRegistry(input.deployed.assetRegistry), IPoolManager(input.poolManager));
        if (input.checkCanonicalMainnetConfig) {
            PourBuybackVault buyback = PourBuybackVault(payable(input.deployed.pourBuybackVault));
            require(
                buyback.cooldownSeconds() == _canonical.DEFAULT_POUR_BUYBACK_COOLDOWN(), "BUYBACK_COOLDOWN_MISMATCH"
            );
            require(
                buyback.maxClipHype() == _canonical.DEFAULT_POUR_BUYBACK_MAX_CLIP_HYPE(), "BUYBACK_MAX_CLIP_MISMATCH"
            );
            _verifyCanonicalAssets(AssetRegistry(input.deployed.assetRegistry));
            _verifyCanonicalV4Routes(AssetRegistry(input.deployed.assetRegistry), IPoolManager(input.poolManager));
            _verifyCanonicalFillerBounds(
                AssetRegistry(input.deployed.assetRegistry), HardAssetFiller(input.deployed.hardAssetFiller)
            );
        }

        console2.log("=== POUR Deployment Verification PASSED ===");
        console2.log("Chain ID:        ", block.chainid);
        console2.log("LaunchFactory:   ", input.deployed.launchFactory);
        console2.log("LaunchHook:      ", input.deployed.launchHook);
        console2.log("ZapRouter:       ", input.deployed.zapRouter);
        console2.log("AssetRegistry:   ", input.deployed.assetRegistry);
        console2.log("DividendVault:   ", input.deployed.hardAssetDividendVault);
        console2.log("HardAssetFiller: ", input.deployed.hardAssetFiller);
        console2.log("PourLens:        ", input.deployed.pourLens);
    }

    function _loadInputFromEnv() internal view returns (VerifyInput memory input) {
        bool isMainnet = block.chainid == _canonical.ELYSIUM_MAINNET_CHAIN_ID();
        input.deployed = DeployPour.DeployedAddresses({
            montraRegistryAdapter: vm.envAddress("POUR_MONTRA_REGISTRY"),
            assetRegistry: vm.envAddress("POUR_ASSET_REGISTRY"),
            memeTokenImpl: vm.envAddress("POUR_MEME_TOKEN_IMPL"),
            referralVault: vm.envAddress("POUR_REFERRAL_VAULT"),
            socialFeeVault: vm.envAddress("POUR_SOCIAL_FEE_VAULT"),
            hardAssetFiller: vm.envAddress("POUR_HARD_ASSET_FILLER"),
            hardAssetDividendVault: vm.envAddress("POUR_HARD_ASSET_DIVIDEND_VAULT"),
            dailyArena: vm.envAddress("POUR_DAILY_ARENA"),
            pourBuybackVault: vm.envAddress("POUR_POUR_BUYBACK_VAULT"),
            launchHook: vm.envAddress("POUR_LAUNCH_HOOK"),
            launchFactory: vm.envAddress("POUR_LAUNCH_FACTORY"),
            zapRouter: vm.envAddress("POUR_ZAP_ROUTER"),
            pourLens: vm.envAddress("POUR_LENS")
        });
        input.governance = vm.envAddress("POUR_GOVERNANCE");
        input.treasury = vm.envAddress("POUR_TREASURY");
        input.keeper = vm.envAddress("POUR_KEEPER");
        input.oauthAttestor = vm.envAddress("POUR_OAUTH_ATTESTOR");
        input.saltSigner = vm.envOr("POUR_SALT_SIGNER", address(0));
        input.poolManager = isMainnet
            ? vm.envOr("POUR_POOL_MANAGER", _canonical.ELYSIUM_POOL_MANAGER())
            : vm.envAddress("POUR_POOL_MANAGER");
        input.swapRouter02 = isMainnet
            ? vm.envOr("POUR_SWAP_ROUTER_02", _canonical.ELYSIUM_SWAP_ROUTER_02())
            : vm.envAddress("POUR_SWAP_ROUTER_02");
        address configuredV3Factory = vm.envOr("POUR_V3_FACTORY", address(0));
        input.v3Factory = configuredV3Factory != address(0)
            ? configuredV3Factory
            : (input.swapRouter02.code.length > 0 ? ISwapRouter02(input.swapRouter02).factory() : address(0));
        input.whype = isMainnet ? vm.envOr("POUR_WHYPE", _canonical.ELYSIUM_WHYPE()) : vm.envAddress("POUR_WHYPE");
        input.pourQuoteAsset = vm.envOr("POUR_KNTQ_ADDRESS", _canonical.ELYSIUM_KNTQ());
        input.checkCanonicalMainnetConfig = vm.envOr("POUR_VERIFY_CANONICAL_MAINNET", isMainnet);
    }

    function _requireCode(address target, string memory label) internal view {
        require(target != address(0) && target.code.length > 0, string.concat("MISSING_CODE:", label));
    }

    function _requireAddr(address actual, address expected, string memory label) internal pure {
        require(actual == expected, string.concat("ADDR_MISMATCH:", label));
    }

    function _verifyCode(VerifyInput memory input) internal view {
        DeployPour.DeployedAddresses memory d = input.deployed;
        _requireCode(input.poolManager, "PoolManager");
        _requireCode(input.swapRouter02, "SwapRouter02");
        _requireCode(input.v3Factory, "UniswapV3Factory");
        _requireCode(input.whype, "WHYPE");
        _requireCode(d.montraRegistryAdapter, "MontraRegistryAdapter");
        _requireCode(d.assetRegistry, "AssetRegistry");
        _requireCode(d.memeTokenImpl, "MemeTokenImpl");
        _requireCode(d.referralVault, "ReferralVault");
        _requireCode(d.socialFeeVault, "SocialFeeVault");
        _requireCode(d.hardAssetFiller, "HardAssetFiller");
        _requireCode(d.hardAssetDividendVault, "HardAssetDividendVault");
        _requireCode(d.dailyArena, "DailyArena");
        _requireCode(d.pourBuybackVault, "PourBuybackVault");
        _requireCode(d.launchHook, "LaunchHook");
        _requireCode(d.launchFactory, "LaunchFactory");
        _requireCode(d.zapRouter, "ZapRouter");
        _requireCode(d.pourLens, "PourLens");

        require(
            (uint160(d.launchHook) & Hooks.ALL_HOOK_MASK) == _canonical.HOOK_FLAGS(), "HOOK_FLAGS_MISMATCH:LaunchHook"
        );

        // Confirm Montra registry adapter answers IMontraRegistry.isRegistered(address) cleanly.
        (bool ok, bytes memory ret) =
            d.montraRegistryAdapter.staticcall(abi.encodeCall(IMontraRegistry.isRegistered, (address(1))));
        require(ok && ret.length == 32, "INVALID_MONTRA_REGISTRY_INTERFACE");
    }

    function _verifyRoles(VerifyInput memory input) internal view {
        DeployPour.DeployedAddresses memory d = input.deployed;
        require(input.governance != address(0), "ZERO_ROLE:governance");
        require(input.treasury != address(0), "ZERO_ROLE:treasury");
        require(input.keeper != address(0), "ZERO_ROLE:keeper");
        require(input.oauthAttestor != address(0), "ZERO_ROLE:oauthAttestor");

        _requireAddr(AssetRegistry(d.assetRegistry).governance(), input.governance, "AssetRegistry.governance");
        _requireAddr(SocialFeeVault(d.socialFeeVault).governance(), input.governance, "SocialFeeVault.governance");
        _requireAddr(HardAssetFiller(d.hardAssetFiller).governance(), input.governance, "HardAssetFiller.governance");
        _requireAddr(
            HardAssetDividendVault(payable(d.hardAssetDividendVault)).governance(),
            input.governance,
            "HardAssetDividendVault.governance"
        );
        _requireAddr(DailyArena(payable(d.dailyArena)).governance(), input.governance, "DailyArena.governance");
        _requireAddr(
            PourBuybackVault(payable(d.pourBuybackVault)).governance(), input.governance, "PourBuybackVault.governance"
        );
        _requireAddr(LaunchHook(payable(d.launchHook)).governance(), input.governance, "LaunchHook.governance");
        _requireAddr(LaunchFactory(payable(d.launchFactory)).governance(), input.governance, "LaunchFactory.governance");

        _requireAddr(HardAssetFiller(d.hardAssetFiller).keeper(), input.keeper, "HardAssetFiller.keeper");
        _requireAddr(
            HardAssetDividendVault(payable(d.hardAssetDividendVault)).keeper(),
            input.keeper,
            "HardAssetDividendVault.keeper"
        );
        _requireAddr(DailyArena(payable(d.dailyArena)).keeper(), input.keeper, "DailyArena.keeper");
        _requireAddr(PourBuybackVault(payable(d.pourBuybackVault)).keeper(), input.keeper, "PourBuybackVault.keeper");
        _requireAddr(LaunchHook(payable(d.launchHook)).keeper(), input.keeper, "LaunchHook.keeper");

        _requireAddr(HardAssetFiller(d.hardAssetFiller).treasury(), input.treasury, "HardAssetFiller.treasury");
        _requireAddr(LaunchHook(payable(d.launchHook)).treasury(), input.treasury, "LaunchHook.treasury");

        _requireAddr(
            SocialFeeVault(d.socialFeeVault).oauthAttestor(), input.oauthAttestor, "SocialFeeVault.oauthAttestor"
        );
        _requireAddr(LaunchFactory(payable(d.launchFactory)).saltSigner(), input.saltSigner, "LaunchFactory.saltSigner");
    }

    function _verifyWiring(VerifyInput memory input) internal view {
        DeployPour.DeployedAddresses memory d = input.deployed;

        AssetRegistry registry = AssetRegistry(d.assetRegistry);
        _requireAddr(address(registry.poolManager()), input.poolManager, "AssetRegistry.poolManager");
        _requireAddr(registry.v3Factory(), input.v3Factory, "AssetRegistry.v3Factory");
        _requireAddr(registry.whype(), input.whype, "AssetRegistry.whype");

        LaunchFactory factory = LaunchFactory(payable(d.launchFactory));
        _requireAddr(address(factory.poolManager()), input.poolManager, "LaunchFactory.poolManager");
        _requireAddr(address(factory.assetRegistry()), d.assetRegistry, "LaunchFactory.assetRegistry");
        _requireAddr(address(factory.launchHook()), d.launchHook, "LaunchFactory.launchHook");
        _requireAddr(address(factory.dividendVault()), d.hardAssetDividendVault, "LaunchFactory.dividendVault");
        _requireAddr(factory.memeTokenImpl(), d.memeTokenImpl, "LaunchFactory.memeTokenImpl");
        _requireAddr(factory.whype(), input.whype, "LaunchFactory.whype");
        _requireAddr(address(factory.montraRegistry()), d.montraRegistryAdapter, "LaunchFactory.montraRegistry");
        _requireAddr(factory.pourQuoteAsset(), input.pourQuoteAsset, "LaunchFactory.pourQuoteAsset");
        _requireAddr(factory.zapRouter(), d.zapRouter, "LaunchFactory.zapRouter");

        LaunchHook hook = LaunchHook(payable(d.launchHook));
        _requireAddr(address(hook.poolManager()), input.poolManager, "LaunchHook.poolManager");
        _requireAddr(address(hook.assetRegistry()), d.assetRegistry, "LaunchHook.assetRegistry");
        _requireAddr(hook.launchFactory(), d.launchFactory, "LaunchHook.launchFactory");
        _requireAddr(hook.zapRouter(), d.zapRouter, "LaunchHook.zapRouter");
        _requireAddr(address(hook.referralVault()), d.referralVault, "LaunchHook.referralVault");
        _requireAddr(address(hook.socialFeeVault()), d.socialFeeVault, "LaunchHook.socialFeeVault");
        _requireAddr(address(hook.dividendVault()), d.hardAssetDividendVault, "LaunchHook.dividendVault");
        _requireAddr(address(hook.dailyArena()), d.dailyArena, "LaunchHook.dailyArena");
        _requireAddr(address(hook.pourBuybackVault()), d.pourBuybackVault, "LaunchHook.pourBuybackVault");

        ZapRouter zap = ZapRouter(payable(d.zapRouter));
        _requireAddr(address(zap.poolManager()), input.poolManager, "ZapRouter.poolManager");
        _requireAddr(address(zap.launchHook()), d.launchHook, "ZapRouter.launchHook");
        _requireAddr(address(zap.swapRouter()), input.swapRouter02, "ZapRouter.swapRouter");
        _requireAddr(address(zap.whype()), input.whype, "ZapRouter.whype");

        _requireAddr(ReferralVault(d.referralVault).launchHook(), d.launchHook, "ReferralVault.launchHook");
        _requireAddr(SocialFeeVault(d.socialFeeVault).launchHook(), d.launchHook, "SocialFeeVault.launchHook");
        DailyArena arena = DailyArena(payable(d.dailyArena));
        _requireAddr(arena.launchHook(), d.launchHook, "DailyArena.launchHook");
        _requireAddr(address(arena.assetRegistry()), d.assetRegistry, "DailyArena.assetRegistry");
        _requireAddr(address(arena.poolManager()), input.poolManager, "DailyArena.poolManager");
        _requireAddr(address(arena.filler()), d.hardAssetFiller, "DailyArena.filler");

        PourBuybackVault buyback = PourBuybackVault(payable(d.pourBuybackVault));
        _requireAddr(buyback.launchHook(), d.launchHook, "PourBuybackVault.launchHook");
        _requireAddr(address(buyback.assetRegistry()), d.assetRegistry, "PourBuybackVault.assetRegistry");
        _requireAddr(address(buyback.poolManager()), input.poolManager, "PourBuybackVault.poolManager");
        _requireAddr(address(buyback.swapRouter()), input.swapRouter02, "PourBuybackVault.swapRouter");
        _requireAddr(address(buyback.whype()), input.whype, "PourBuybackVault.whype");

        HardAssetDividendVault div = HardAssetDividendVault(payable(d.hardAssetDividendVault));
        _requireAddr(address(div.assetRegistry()), d.assetRegistry, "HardAssetDividendVault.assetRegistry");
        _requireAddr(address(div.poolManager()), input.poolManager, "HardAssetDividendVault.poolManager");
        _requireAddr(address(div.swapRouter()), input.swapRouter02, "HardAssetDividendVault.swapRouter");
        _requireAddr(address(div.whype()), input.whype, "HardAssetDividendVault.whype");
        _requireAddr(address(div.filler()), d.hardAssetFiller, "HardAssetDividendVault.filler");
        _requireAddr(div.launchFactory(), d.launchFactory, "HardAssetDividendVault.launchFactory");
        _requireAddr(div.launchHook(), d.launchHook, "HardAssetDividendVault.launchHook");

        _requireAddr(
            HardAssetFiller(d.hardAssetFiller).dividendVault(),
            d.hardAssetDividendVault,
            "HardAssetFiller.dividendVault"
        );
        _requireAddr(
            address(HardAssetFiller(d.hardAssetFiller).assetRegistry()),
            d.assetRegistry,
            "HardAssetFiller.assetRegistry"
        );

        PourLens lens = PourLens(d.pourLens);
        _requireAddr(address(lens.poolManager()), input.poolManager, "PourLens.poolManager");
        _requireAddr(address(lens.assetRegistry()), d.assetRegistry, "PourLens.assetRegistry");
        _requireAddr(address(lens.launchFactory()), d.launchFactory, "PourLens.launchFactory");
        _requireAddr(address(lens.launchHook()), d.launchHook, "PourLens.launchHook");
        _requireAddr(address(lens.dividendVault()), d.hardAssetDividendVault, "PourLens.dividendVault");
        _requireAddr(address(lens.socialFeeVault()), d.socialFeeVault, "PourLens.socialFeeVault");
        _requireAddr(address(lens.referralVault()), d.referralVault, "PourLens.referralVault");
        _requireAddr(address(lens.dailyArena()), d.dailyArena, "PourLens.dailyArena");
        _requireAddr(address(lens.pourBuybackVault()), d.pourBuybackVault, "PourLens.pourBuybackVault");
    }

    function _verifyDirectQuoteExitRoutes(AssetRegistry registry, IPoolManager pm) internal view {
        address[] memory assets = registry.configuredAssets();
        for (uint256 i; i < assets.length; ++i) {
            address asset = assets[i];
            if (asset == address(0)) continue;
            if (!registry.isDirectQuoteEnabled(asset)) continue;

            PairRoute memory exitRoute = registry.getPairRoute(asset, address(0));
            require(exitRoute.venue != RouteVenue.NONE, "MISSING_QUOTE_EXIT_ROUTE");
            if (exitRoute.venue == RouteVenue.V4) {
                (uint160 sp1,,,) = pm.getSlot0(exitRoute.hop1.toId());
                uint128 liq1 = pm.getLiquidity(exitRoute.hop1.toId());
                require(sp1 > 0 && liq1 > 0, "QUOTE_EXIT_ROUTE_HOP1_NOT_LIVE");
                if (exitRoute.hasHop2) {
                    (uint160 sp2,,,) = pm.getSlot0(exitRoute.hop2.toId());
                    uint128 liq2 = pm.getLiquidity(exitRoute.hop2.toId());
                    require(sp2 > 0 && liq2 > 0, "QUOTE_EXIT_ROUTE_HOP2_NOT_LIVE");
                }
            } else {
                require(exitRoute.v3FeeTier != 0, "QUOTE_EXIT_ROUTE_V3_FEE_ZERO");
            }
        }
    }

    function _verifyCanonicalAssets(AssetRegistry registry) internal view {
        (address[] memory assets, AssetConfig[] memory expected) = _canonical.canonicalElysiumAssetConfigs();
        address[] memory configured = registry.configuredAssets();
        require(configured.length == assets.length, "ASSET_COUNT_MISMATCH");

        for (uint256 i; i < assets.length; ++i) {
            AssetConfig memory actual = registry.getAssetConfig(assets[i]);
            AssetConfig memory exp = expected[i];
            require(actual.directQuoteEnabled == exp.directQuoteEnabled, "ASSET_MISMATCH:directQuoteEnabled");
            require(actual.dividendRewardEnabled == exp.dividendRewardEnabled, "ASSET_MISMATCH:dividendRewardEnabled");
            require(actual.startTick == exp.startTick, "ASSET_MISMATCH:startTick");
            require(actual.lpRangeTicks == exp.lpRangeTicks, "ASSET_MISMATCH:lpRangeTicks");
            require(actual.maxImpactBps == exp.maxImpactBps, "ASSET_MISMATCH:maxImpactBps");
            require(actual.cooldownSeconds == exp.cooldownSeconds, "ASSET_MISMATCH:cooldownSeconds");
            require(actual.minConvertAmount == exp.minConvertAmount, "ASSET_MISMATCH:minConvertAmount");
            require(actual.maxClipQuote == exp.maxClipQuote, "ASSET_MISMATCH:maxClipQuote");
            require(actual.twapPool == exp.twapPool, "ASSET_MISMATCH:twapPool");
            require(actual.v3FeeTier == exp.v3FeeTier, "ASSET_MISMATCH:v3FeeTier");
        }
    }

    function _requirePoolKeyMatch(PoolKey memory actual, PoolKey memory exp, string memory label) internal pure {
        require(Currency.unwrap(actual.currency0) == Currency.unwrap(exp.currency0), string.concat(label, ":currency0"));
        require(Currency.unwrap(actual.currency1) == Currency.unwrap(exp.currency1), string.concat(label, ":currency1"));
        require(actual.fee == exp.fee, string.concat(label, ":fee"));
        require(actual.tickSpacing == exp.tickSpacing, string.concat(label, ":tickSpacing"));
        require(address(actual.hooks) == address(exp.hooks), string.concat(label, ":hooks"));
    }

    function _verifyCanonicalV4Routes(AssetRegistry registry, IPoolManager pm) internal view {
        DeployPour.MainnetV4RouteEntry[] memory routes = _canonical.canonicalMainnetV4Routes();
        require(routes.length == 90, "ROUTE_COUNT_MISMATCH");
        for (uint256 i; i < routes.length; ++i) {
            PairRoute memory actual = registry.getPairRoute(routes[i].quote, routes[i].reward);
            PairRoute memory exp = routes[i].route;

            require(actual.venue == RouteVenue.V4 && actual.venue == exp.venue, "ROUTE_MISMATCH:venue");
            require(actual.hasHop2 == exp.hasHop2, "ROUTE_MISMATCH:hasHop2");
            require(actual.maxClipQuote == exp.maxClipQuote, "ROUTE_MISMATCH:maxClipQuote");
            _requirePoolKeyMatch(actual.hop1, exp.hop1, "ROUTE_HOP1");

            (uint160 sp1,,,) = pm.getSlot0(actual.hop1.toId());
            uint128 liq1 = pm.getLiquidity(actual.hop1.toId());
            require(sp1 > 0 && liq1 > 0, "ROUTE_HOP1_NOT_LIVE");

            if (exp.hasHop2) {
                _requirePoolKeyMatch(actual.hop2, exp.hop2, "ROUTE_HOP2");
                (uint160 sp2,,,) = pm.getSlot0(actual.hop2.toId());
                uint128 liq2 = pm.getLiquidity(actual.hop2.toId());
                require(sp2 > 0 && liq2 > 0, "ROUTE_HOP2_NOT_LIVE");
            }
        }
    }

    function _verifyCanonicalFillerBounds(AssetRegistry registry, HardAssetFiller filler) internal view {
        DeployPour.ExtendedRateBound[12] memory coreBounds = _canonical.canonicalMainnetCoreRateBounds();
        for (uint256 i; i < coreBounds.length; ++i) {
            // Only min/max bounds are verified against canonical presets.
            // forge-lint: disable-next-line(unused-return)
            (uint256 regMin, uint256 regMax,) = registry.getCollarBounds(coreBounds[i].quote, coreBounds[i].reward);
            (uint256 effMin, uint256 effMax) = filler.effectiveRateBounds(coreBounds[i].quote, coreBounds[i].reward);
            require(
                regMin == coreBounds[i].minRateE18 && regMax == coreBounds[i].maxRateE18 && effMin == regMin
                    && effMax == regMax,
                string.concat("FILLER_BOUND_MISMATCH:", coreBounds[i].label)
            );
        }

        DeployPour.ExtendedRateBound[28] memory extBounds = _canonical.canonicalMainnetExtendedRateBounds();
        for (uint256 i; i < extBounds.length; ++i) {
            // Only min/max bounds are verified against canonical presets.
            // forge-lint: disable-next-line(unused-return)
            (uint256 regMin, uint256 regMax,) = registry.getCollarBounds(extBounds[i].quote, extBounds[i].reward);
            (uint256 effMin, uint256 effMax) = filler.effectiveRateBounds(extBounds[i].quote, extBounds[i].reward);
            require(
                regMin == extBounds[i].minRateE18 && regMax == extBounds[i].maxRateE18 && effMin == regMin
                    && effMax == regMax,
                string.concat("FILLER_BOUND_MISMATCH:", extBounds[i].label)
            );
        }
    }
}
