// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {PairRoute, RouteVenue} from "../src/interfaces/IPourInterfaces.sol";
import {DeployPour} from "../script/DeployPour.s.sol";

contract MockSafe2of3 {
    address[] private _owners;

    constructor(address o1, address o2, address o3) {
        _owners.push(o1);
        _owners.push(o2);
        _owners.push(o3);
    }

    function getThreshold() external pure returns (uint256) {
        return 2;
    }

    function getOwners() external view returns (address[] memory) {
        return _owners;
    }
}

contract MockMontraLens {
    function tokenView(address) external pure returns (bytes memory) {
        return "";
    }
}

contract MockMontraDirectory {
    address public immutable lensAddr;

    constructor(address lensAddr_) {
        lensAddr = lensAddr_;
    }

    function get(bytes32 key) external view returns (address) {
        if (key == bytes32("lens")) return lensAddr;
        return address(0);
    }

    function isKnownHook(address) external pure returns (bool) {
        return false;
    }
}

contract MockLiveV4PoolManager {
    function extsload(bytes32) external pure returns (bytes32) {
        return bytes32(uint256(1));
    }
}

contract MockSwapRouter02WithFactory {
    address public immutable factory;

    constructor(address factory_) {
        factory = factory_;
    }
}

contract DeployPourTest is Test {
    // Canonical Arachnid Deterministic Deployment Proxy runtime bytecode.
    bytes internal constant ARACHNID_RUNTIME =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    DeployPour private script;

    function setUp() public {
        script = new DeployPour();
    }

    function test_mainnet99901PlainEoaThreeWalletsAndRequireSafeFlag() public {
        vm.chainId(99_901);

        // Etch canonical Arachnid CREATE2 proxy and minimal external dependency stubs at Elysium 99901 addresses.
        MockLiveV4PoolManager mockPm = new MockLiveV4PoolManager();
        address stubV3Factory = makeAddr("stubV3Factory");
        vm.etch(stubV3Factory, hex"00");
        MockSwapRouter02WithFactory mockRouter = new MockSwapRouter02WithFactory(stubV3Factory);
        vm.etch(script.ARACHNID_CREATE2(), ARACHNID_RUNTIME);
        vm.etch(script.ELYSIUM_POOL_MANAGER(), address(mockPm).code);
        vm.etch(script.ELYSIUM_SWAP_ROUTER_02(), address(mockRouter).code);
        vm.etch(script.ELYSIUM_WHYPE(), hex"00");

        MockMontraLens mockLens = new MockMontraLens();
        MockMontraDirectory mockDir = new MockMontraDirectory(address(mockLens));
        vm.etch(script.ELYSIUM_MONTRA_DIRECTORY(), address(mockDir).code);

        uint256 deployerPk = 0xA11CE;
        address deployer = vm.addr(deployerPk);
        address treasury = makeAddr("plainTreasuryEoa");
        address keeper = makeAddr("plainKeeperEoa");
        vm.deal(deployer, 10 ether);

        DeployPour.DeployInput memory input = DeployPour.DeployInput({
            deployerPk: deployerPk,
            governance: deployer,
            treasury: treasury,
            keeper: keeper,
            oauthAttestor: keeper,
            saltSigner: keeper,
            poolManager: script.ELYSIUM_POOL_MANAGER(),
            swapRouter02: script.ELYSIUM_SWAP_ROUTER_02(),
            v3Factory: address(0),
            whype: script.ELYSIUM_WHYPE(),
            montraRegistry: address(0),
            montraDirectory: address(mockDir),
            pourQuoteAsset: script.ELYSIUM_KNTQ(),
            pourBuybackMaxClipHype: 0,
            pourBuybackCooldownSeconds: 0,
            requireSafe: false
        });

        // 1. With requireSafe=false (default), three plain EOAs deploy cleanly and apply full governance setup.
        DeployPour.DeployedAddresses memory d = script.runWithInput(input);

        assertEq(AssetRegistry(d.assetRegistry).governance(), deployer);
        address[] memory configured = AssetRegistry(d.assetRegistry).configuredAssets();
        assertEq(configured.length, 22);
        uint256 directQuoteEnabledCount;
        for (uint256 i; i < configured.length; ++i) {
            bool expectedDirectQuote = configured[i] == address(0) || configured[i] == script.ELYSIUM_USDC()
                || configured[i] == script.ELYSIUM_KHYPE() || configured[i] == script.ELYSIUM_KNTQ()
                || configured[i] == script.ELYSIUM_UBTC() || configured[i] == script.ELYSIUM_WNVDAX()
                || configured[i] == script.ELYSIUM_EQSPCX() || configured[i] == script.ELYSIUM_WSPYX()
                || configured[i] == script.ELYSIUM_EQTSLA() || configured[i] == script.ELYSIUM_WQQQX();
            assertEq(
                AssetRegistry(d.assetRegistry).isDirectQuoteEnabled(configured[i]),
                expectedDirectQuote,
                "directQuoteEnabled mismatch"
            );
            assertTrue(
                AssetRegistry(d.assetRegistry).isDividendRewardEnabled(configured[i]),
                "dividendRewardEnabled must remain true"
            );
            if (expectedDirectQuote) {
                ++directQuoteEnabledCount;
            }
        }
        assertEq(directQuoteEnabledCount, 10, "all 10 live V4 quote assets should be directQuoteEnabled");
        assertEq(SocialFeeVault(d.socialFeeVault).governance(), deployer);
        assertEq(SocialFeeVault(d.socialFeeVault).oauthAttestor(), keeper);
        assertEq(HardAssetFiller(d.hardAssetFiller).governance(), deployer);
        assertEq(HardAssetFiller(d.hardAssetFiller).treasury(), treasury);
        assertEq(HardAssetFiller(d.hardAssetFiller).keeper(), keeper);
        assertEq(HardAssetDividendVault(payable(d.hardAssetDividendVault)).governance(), deployer);
        assertEq(HardAssetDividendVault(payable(d.hardAssetDividendVault)).keeper(), keeper);
        assertEq(PourBuybackVault(payable(d.pourBuybackVault)).governance(), deployer);
        assertEq(PourBuybackVault(payable(d.pourBuybackVault)).cooldownSeconds(), 15);
        assertEq(PourBuybackVault(payable(d.pourBuybackVault)).maxClipHype(), 50 ether);
        assertEq(LaunchHook(payable(d.launchHook)).governance(), deployer);
        assertEq(LaunchHook(payable(d.launchHook)).treasury(), treasury);
        assertEq(LaunchHook(payable(d.launchHook)).keeper(), keeper);
        assertEq(LaunchFactory(payable(d.launchFactory)).governance(), deployer);
        assertEq(LaunchFactory(payable(d.launchFactory)).saltSigner(), keeper);

        // Verify all 90 V4 routes (1-hop HYPE <-> asset and 2-hop cross-asset) were applied directly via batch.
        AssetRegistry reg = AssetRegistry(d.assetRegistry);
        assertEq(script.canonicalMainnetV4Routes().length, 90);
        PairRoute memory hypeToUsdc = reg.getPairRoute(address(0), script.ELYSIUM_USDC());
        assertEq(uint8(hypeToUsdc.venue), uint8(RouteVenue.V4));
        assertFalse(hypeToUsdc.hasHop2);
        assertEq(hypeToUsdc.hop1.fee, script.ELYSIUM_V4_STD_FEE());
        assertEq(hypeToUsdc.maxClipQuote, script.MAX_CLIP_HYPE_USDC());

        PairRoute memory usdcToHype = reg.getPairRoute(script.ELYSIUM_USDC(), address(0));
        assertEq(uint8(usdcToHype.venue), uint8(RouteVenue.V4));
        assertFalse(usdcToHype.hasHop2);
        assertEq(usdcToHype.maxClipQuote, script.MAX_CLIP_USDC_HYPE());

        PairRoute memory khypeToHype = reg.getPairRoute(script.ELYSIUM_KHYPE(), address(0));
        assertEq(uint8(khypeToHype.venue), uint8(RouteVenue.V4));
        assertFalse(khypeToHype.hasHop2);
        assertEq(khypeToHype.hop1.fee, script.ELYSIUM_V4_KHYPE_FEE());
        assertEq(khypeToHype.hop1.tickSpacing, script.ELYSIUM_V4_KHYPE_TICK_SPACING());

        PairRoute memory khypeToUbtc = reg.getPairRoute(script.ELYSIUM_KHYPE(), script.ELYSIUM_UBTC());
        assertEq(uint8(khypeToUbtc.venue), uint8(RouteVenue.V4));
        assertTrue(khypeToUbtc.hasHop2);
        assertGt(khypeToUbtc.maxClipQuote, 0);

        PairRoute memory hypeToUbtc = reg.getPairRoute(address(0), script.ELYSIUM_UBTC());
        assertEq(uint8(hypeToUbtc.venue), uint8(RouteVenue.V4));
        assertFalse(hypeToUbtc.hasHop2);
        assertEq(hypeToUbtc.maxClipQuote, script.MAX_CLIP_HYPE_UBTC());

        PairRoute memory usdcToWSpyx = reg.getPairRoute(script.ELYSIUM_USDC(), script.ELYSIUM_WSPYX());
        assertEq(uint8(usdcToWSpyx.venue), uint8(RouteVenue.V4));
        assertTrue(usdcToWSpyx.hasHop2);
        assertEq(usdcToWSpyx.maxClipQuote, script.MAX_CLIP_USDC_WSPYX());

        PairRoute memory hypeToKhype = reg.getPairRoute(address(0), script.ELYSIUM_KHYPE());
        assertEq(uint8(hypeToKhype.venue), uint8(RouteVenue.V4));
        assertEq(hypeToKhype.hop1.fee, script.ELYSIUM_V4_KHYPE_FEE());
        assertEq(hypeToKhype.hop1.tickSpacing, script.ELYSIUM_V4_KHYPE_TICK_SPACING());

        // Filler-only assets (UETH, XAUt0, Tier-3 equities) resolve strictly to RouteVenue.NONE.
        assertEq(uint8(reg.getPairRoute(address(0), script.ELYSIUM_UETH()).venue), uint8(RouteVenue.NONE));
        assertEq(uint8(reg.getPairRoute(address(0), script.ELYSIUM_XAUT0()).venue), uint8(RouteVenue.NONE));
        assertEq(uint8(reg.getPairRoute(address(0), script.ELYSIUM_EQAAPL()).venue), uint8(RouteVenue.NONE));
        assertEq(uint8(reg.getPairRoute(script.ELYSIUM_USDC(), script.ELYSIUM_UETH()).venue), uint8(RouteVenue.NONE));

        address[6] memory firstWave = [
            script.ELYSIUM_UBTC(),
            script.ELYSIUM_EQTSLA(),
            script.ELYSIUM_EQSPCX(),
            script.ELYSIUM_WNVDAX(),
            script.ELYSIUM_WSPYX(),
            script.ELYSIUM_WQQQX()
        ];
        HardAssetFiller filler = HardAssetFiller(d.hardAssetFiller);
        for (uint256 i; i < firstWave.length; ++i) {
            (uint256 minHype, uint256 maxHype,) = reg.getCollarBounds(address(0), firstWave[i]);
            (uint256 effMinHype, uint256 effMaxHype) = filler.effectiveRateBounds(address(0), firstWave[i]);
            assertGt(minHype, 0, "HYPE min bound missing");
            assertGt(maxHype, minHype, "HYPE max bound invalid");
            assertEq(effMinHype, minHype, "filler effective HYPE min mismatch");
            assertEq(effMaxHype, maxHype, "filler effective HYPE max mismatch");

            (uint256 minUsdc, uint256 maxUsdc,) = reg.getCollarBounds(script.ELYSIUM_USDC(), firstWave[i]);
            (uint256 effMinUsdc, uint256 effMaxUsdc) = filler.effectiveRateBounds(script.ELYSIUM_USDC(), firstWave[i]);
            assertGt(minUsdc, 0, "USDC min bound missing");
            assertGt(maxUsdc, minUsdc, "USDC max bound invalid");
            assertEq(effMinUsdc, minUsdc, "filler effective USDC min mismatch");
            assertEq(effMaxUsdc, maxUsdc, "filler effective USDC max mismatch");
        }

        // 2. With requireSafe=true, plain EOA governance/treasury must revert Unauthorized.
        input.requireSafe = true;
        vm.expectRevert(PourErrors.Unauthorized.selector);
        script.runWithInput(input);
        vm.stopBroadcast();

        // 3. With requireSafe=true and 2-of-3 Safe multisigs, deploy still succeeds.
        MockSafe2of3 govSafe = new MockSafe2of3(makeAddr("g1"), makeAddr("g2"), makeAddr("g3"));
        MockSafe2of3 treasSafe = new MockSafe2of3(makeAddr("t1"), makeAddr("t2"), makeAddr("t3"));
        input.governance = address(govSafe);
        input.treasury = address(treasSafe);

        DeployPour.DeployedAddresses memory safeDeploy = script.runWithInput(input);
        assertEq(AssetRegistry(safeDeploy.assetRegistry).governance(), address(govSafe));
        assertEq(HardAssetFiller(safeDeploy.hardAssetFiller).treasury(), address(treasSafe));
    }
}
