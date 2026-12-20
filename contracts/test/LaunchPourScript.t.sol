// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {ZapRouter} from "../src/ZapRouter.sol";
import {LaunchParams, SplitRecipient, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "../src/libraries/LaunchHookMath.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";
import {DeployPour} from "../script/DeployPour.s.sol";
import {LaunchPour} from "../script/LaunchPour.s.sol";
import {VerifyPourLaunch} from "../script/VerifyPourLaunch.s.sol";

/// @notice Minimal stand-in exposing only the getters read by `LaunchPour.validateConfig` for offline unit tests.
contract MockDividendVaultForLaunchScript {
    address public keeper;

    constructor(address keeper_) {
        keeper = keeper_;
    }
}

contract MockHookForLaunchScript {
    address public dividendVault;

    constructor(address dividendVault_) {
        dividendVault = dividendVault_;
    }
}

contract MockFactoryForLaunchScript {
    address public governance;
    address public launchHook;
    address public memeTokenImpl;
    uint256 public launchCalls;

    constructor(address governance_, address launchHook_, address memeTokenImpl_) {
        governance = governance_;
        launchHook = launchHook_;
        memeTokenImpl = memeTokenImpl_;
    }

    function launch(LaunchParams calldata) external payable returns (address, bytes32) {
        ++launchCalls;
        return (address(0), bytes32(0));
    }
}

/// @title LaunchPourScriptTest
/// @notice Unit guard tests and pinned Elysium mainnet fork test for `LaunchPour` and `VerifyPourLaunch`.
contract LaunchPourScriptTest is Test {
    uint256 internal constant ELYSIUM_MAINNET_CHAIN_ID = 99_901;
    uint256 internal constant PINNED_FORK_BLOCK = 28_086_546;

    address internal constant POOL_MANAGER = 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1;
    address internal constant SWAP_ROUTER_02 = 0x2d01411773c8C24805306E89A41F7855C3c4Fe65;
    address internal constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
    address internal constant MONTRA_PROTOCOL_REGISTRY = 0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7;

    uint256 internal constant FORK_DEPLOYER_PK = 0xF02C01;
    uint256 internal constant FORK_ATTESTOR_PK = 0xF02C02;
    uint256 internal constant FORK_LAUNCHER_PK = 0xF02C03;

    bytes32 internal constant SWAP_FEE_ROUTED_SIG =
        keccak256("SwapFeeRouted(bytes32,address,uint256,uint256,uint256,uint256,address)");
    bytes32 internal constant SWAP_FEE_DEFERRED_SIG = keccak256("SwapFeeDeferred(bytes32,address,uint256,address)");

    LaunchPour internal launchScript;
    VerifyPourLaunch internal verifyScript;

    MockDividendVaultForLaunchScript internal mockVault;
    MockHookForLaunchScript internal mockHook;
    MockFactoryForLaunchScript internal mockFactory;

    address internal unitGovernance = makeAddr("unitGovernance");
    address internal unitKeeper = makeAddr("unitKeeper");
    address internal unitLauncher = makeAddr("unitLauncher");
    address internal unitMarketing = makeAddr("unitMarketing");
    address internal unitTreasury = makeAddr("unitTreasury");
    address internal unitMemeImpl = address(new MemeToken());

    function setUp() public {
        launchScript = new LaunchPour();
        verifyScript = new VerifyPourLaunch();
        mockVault = new MockDividendVaultForLaunchScript(unitKeeper);
        mockHook = new MockHookForLaunchScript(address(mockVault));
        mockFactory = new MockFactoryForLaunchScript(unitGovernance, address(mockHook), unitMemeImpl);
    }

    function _baseUnitInput() internal view returns (LaunchPour.LaunchPourInput memory input) {
        input = LaunchPour.LaunchPourInput({
            factory: address(mockFactory),
            launcherPk: 0,
            launcher: unitLauncher,
            marketingWalletRaw: vm.toString(unitMarketing),
            marketingWallet: unitMarketing,
            treasuryWalletRaw: vm.toString(unitTreasury),
            treasuryWallet: unitTreasury,
            name: "POUR",
            symbol: "POUR",
            quoteAsset: address(0),
            totalFeeBps: 100,
            burnBps: LaunchHookMath.POUR_SPLIT_BURN_BPS,
            dividendBps: LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS,
            marketingBps: LaunchHookMath.POUR_SPLIT_MARKETING_BPS,
            treasuryBps: LaunchHookMath.POUR_SPLIT_TREASURY_BPS,
            antiSniperEnabled: false,
            devBuyQuote: 0,
            minDevTokensOut: 0,
            userSalt: bytes32(0),
            lockFee: true,
            confirmLaunch: false
        });
    }

    function _toLower(string memory str) internal pure returns (string memory) {
        bytes memory b = bytes(str);
        bytes memory out = new bytes(b.length);
        for (uint256 i; i < b.length; ++i) {
            bytes1 c = b[i];
            if (c >= 0x41 && c <= 0x5A) {
                out[i] = bytes1(uint8(c) + 32);
            } else {
                out[i] = c;
            }
        }
        return string(out);
    }

    function _flipFirstLetterCase(string memory str) internal pure returns (string memory) {
        bytes memory b = bytes(str);
        for (uint256 i = 2; i < b.length; ++i) {
            bytes1 c = b[i];
            if (c >= 0x41 && c <= 0x46) {
                b[i] = bytes1(uint8(c) + 32);
                return string(b);
            }
            if (c >= 0x61 && c <= 0x66) {
                b[i] = bytes1(uint8(c) - 32);
                return string(b);
            }
        }
        revert("NO_HEX_ALPHA");
    }

    function test_revertsWhenFactoryZero() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.factory = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:ZERO_FACTORY"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenFactoryHasNoCode() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.factory = makeAddr("eoaFactory");
        vm.expectRevert(bytes("POUR_LAUNCH:ZERO_FACTORY"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenLauncherZero() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.launcher = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:ZERO_LAUNCHER"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenLauncherIsGovernance() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.launcher = unitGovernance;
        vm.expectRevert(bytes("POUR_LAUNCH:LAUNCHER_IS_GOVERNANCE"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenMarketingZero() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.marketingWalletRaw = "";
        input.marketingWallet = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:ZERO_MARKETING_WALLET"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenTreasuryZero() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.treasuryWalletRaw = "";
        input.treasuryWallet = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:ZERO_TREASURY_WALLET"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenMarketingNotChecksummedLowercase() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.marketingWalletRaw = _toLower(vm.toString(unitMarketing));
        input.marketingWallet = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:MARKETING_NOT_CHECKSUMMED"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenMarketingNotChecksummedWrongCase() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.marketingWalletRaw = _flipFirstLetterCase(vm.toString(unitMarketing));
        input.marketingWallet = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:MARKETING_NOT_CHECKSUMMED"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenTreasuryNotChecksummedLowercase() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.treasuryWalletRaw = _toLower(vm.toString(unitTreasury));
        input.treasuryWallet = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:TREASURY_NOT_CHECKSUMMED"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenTreasuryNotChecksummedWrongCase() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.treasuryWalletRaw = _flipFirstLetterCase(vm.toString(unitTreasury));
        input.treasuryWallet = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:TREASURY_NOT_CHECKSUMMED"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenSplitWalletsIdentical() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.treasuryWalletRaw = vm.toString(unitMarketing);
        input.treasuryWallet = unitMarketing;
        vm.expectRevert(bytes("POUR_LAUNCH:IDENTICAL_SPLIT_WALLETS"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenMarketingIsGovernance() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.marketingWalletRaw = vm.toString(unitGovernance);
        input.marketingWallet = unitGovernance;
        vm.expectRevert(bytes("POUR_LAUNCH:MARKETING_IS_GOVERNANCE"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenTreasuryIsGovernance() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.treasuryWalletRaw = vm.toString(unitGovernance);
        input.treasuryWallet = unitGovernance;
        vm.expectRevert(bytes("POUR_LAUNCH:TREASURY_IS_GOVERNANCE"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenMarketingIsKeeper() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.marketingWalletRaw = vm.toString(unitKeeper);
        input.marketingWallet = unitKeeper;
        vm.expectRevert(bytes("POUR_LAUNCH:MARKETING_IS_KEEPER"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenTreasuryIsKeeper() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.treasuryWalletRaw = vm.toString(unitKeeper);
        input.treasuryWallet = unitKeeper;
        vm.expectRevert(bytes("POUR_LAUNCH:TREASURY_IS_KEEPER"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenQuoteNotHype() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.quoteAsset = makeAddr("usdc");
        vm.expectRevert(bytes("POUR_LAUNCH:QUOTE_MUST_BE_HYPE"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenInvalidFeeTier() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.totalFeeBps = 250;
        vm.expectRevert(bytes("POUR_LAUNCH:INVALID_FEE_TIER"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenInvalidPourSplitBps() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.marketingBps = 1600;
        input.treasuryBps = 1400;
        vm.expectRevert(bytes("POUR_LAUNCH:INVALID_POUR_SPLIT_BPS"));
        launchScript.validateConfig(input);
    }

    function test_dryRunPrintsSummaryAndDoesNotLaunch() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        (address predictedToken, bytes32 poolId, bool launched) = launchScript.executeLaunch(input);

        assertFalse(launched, "dry run must not launch");
        assertEq(poolId, bytes32(0), "dry run must return zero poolId");
        assertEq(mockFactory.launchCalls(), 0, "dry run must execute zero launch calls");
        assertEq(
            uint256(uint160(predictedToken)) & VanityCloneLib.DEFAULT_VANITY_MASK,
            VanityCloneLib.DEFAULT_VANITY_SUFFIX,
            "predicted token must end in 0x901d"
        );
    }

    function test_fork_launchPourScriptExecutesSplitsAndVerifies() public {
        string memory rpcUrl = vm.envOr("ELYSIUM_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) {
            vm.skip(true);
            return;
        }

        vm.createSelectFork(rpcUrl, PINNED_FORK_BLOCK);
        assertEq(block.chainid, ELYSIUM_MAINNET_CHAIN_ID, "unexpected fork chain id");

        address governance = vm.addr(FORK_DEPLOYER_PK);
        address oauthAttestor = vm.addr(FORK_ATTESTOR_PK);
        address launcher = vm.addr(FORK_LAUNCHER_PK);
        address protocolTreasury = makeAddr("forkProtocolTreasury");
        address keeper = makeAddr("forkKeeper");
        address marketing = makeAddr("pourMarketing");
        address pourTreasury = makeAddr("pourTreasury");
        address trader = makeAddr("pourTrader");

        vm.deal(governance, 50 ether);
        vm.deal(launcher, 20 ether);
        vm.deal(trader, 50 ether);

        DeployPour deploy = new DeployPour();
        DeployPour.DeployedAddresses memory d = deploy.runWithInput(
            DeployPour.DeployInput({
                deployerPk: FORK_DEPLOYER_PK,
                governance: governance,
                treasury: protocolTreasury,
                keeper: keeper,
                oauthAttestor: oauthAttestor,
                saltSigner: address(0),
                poolManager: POOL_MANAGER,
                swapRouter02: SWAP_ROUTER_02,
                v3Factory: address(0),
                whype: WHYPE,
                montraRegistry: address(0),
                montraDirectory: MONTRA_PROTOCOL_REGISTRY,
                pourQuoteAsset: deploy.ELYSIUM_KNTQ(),
                pourBuybackMaxClipHype: 0,
                pourBuybackCooldownSeconds: 0,
                requireSafe: false
            })
        );

        LaunchFactory factory = LaunchFactory(payable(d.launchFactory));
        LaunchHook hook = LaunchHook(payable(d.launchHook));
        ZapRouter zapRouter = ZapRouter(payable(d.zapRouter));
        HardAssetDividendVault dividendVault = HardAssetDividendVault(payable(d.hardAssetDividendVault));
        PourBuybackVault buybackVault = PourBuybackVault(payable(d.pourBuybackVault));

        LaunchPour.LaunchPourInput memory dryInput = LaunchPour.LaunchPourInput({
            factory: address(factory),
            launcherPk: FORK_LAUNCHER_PK,
            launcher: launcher,
            marketingWalletRaw: vm.toString(marketing),
            marketingWallet: marketing,
            treasuryWalletRaw: vm.toString(pourTreasury),
            treasuryWallet: pourTreasury,
            name: "POUR",
            symbol: "POUR",
            quoteAsset: address(0),
            totalFeeBps: 100,
            burnBps: LaunchHookMath.POUR_SPLIT_BURN_BPS,
            dividendBps: LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS,
            marketingBps: LaunchHookMath.POUR_SPLIT_MARKETING_BPS,
            treasuryBps: LaunchHookMath.POUR_SPLIT_TREASURY_BPS,
            antiSniperEnabled: false,
            devBuyQuote: 0,
            minDevTokensOut: 0,
            userSalt: bytes32(0),
            lockFee: true,
            confirmLaunch: false
        });

        // Instantiate scripts on the selected fork (state created in setUp() lives on the pre-fork EVM).
        LaunchPour forkLaunch = new LaunchPour();
        VerifyPourLaunch forkVerify = new VerifyPourLaunch();

        // Verify dry-run does not deploy or mutate LaunchFactory.
        (address predictedToken, bytes32 dryPoolId, bool dryLaunched) = forkLaunch.executeLaunch(dryInput);
        assertFalse(dryLaunched);
        assertEq(dryPoolId, bytes32(0));
        assertEq(factory.totalLaunches(), 0);
        assertEq(
            uint256(uint160(predictedToken)) & VanityCloneLib.DEFAULT_VANITY_MASK, VanityCloneLib.DEFAULT_VANITY_SUFFIX
        );

        // Execute live launch from separate non-governance launcher wallet with fee lock enabled.
        LaunchPour.LaunchPourInput memory liveInput = dryInput;
        liveInput.confirmLaunch = true;
        (address token, bytes32 rawPoolId, bool launched) = forkLaunch.executeLaunch(liveInput);
        PoolId poolId = PoolId.wrap(rawPoolId);

        assertTrue(launched, "confirmed launch must execute");
        assertEq(token, predictedToken, "deployed token must match dry-run prediction");
        assertEq(factory.totalLaunches(), 1, "factory launch count must increment");

        // Verify full on-chain post-launch invariants via VerifyPourLaunch.
        VerifyPourLaunch.VerifyPourLaunchInput memory verifyInput = VerifyPourLaunch.VerifyPourLaunchInput({
            factory: address(factory),
            token: token,
            marketingWallet: marketing,
            treasuryWallet: pourTreasury,
            expectedFeeBps: 100,
            expectedFeeLocked: true
        });
        forkVerify.verifyWithInput(verifyInput);

        // Confirm VerifyPourLaunch reverts loudly when expected fee lock state mismatches.
        VerifyPourLaunch.VerifyPourLaunchInput memory badVerifyInput = verifyInput;
        badVerifyInput.expectedFeeLocked = false;
        vm.expectRevert(bytes("POUR_VERIFY:FAILED"));
        forkVerify.verifyWithInput(badVerifyInput);

        // Execute buy and sell trades through ZapRouter while recording fee events for exact wei accounting.
        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        vm.recordLogs();
        vm.prank(trader, trader);
        uint256 memeOut = zapRouter.buyExactHype{value: 10 ether}(key, 1, address(0), 0, block.timestamp + 60);
        assertGt(memeOut, 0, "buyExactHype must return tokens");

        uint256 sellIn = memeOut / 2;
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), sellIn);
        uint256 hypeOut = zapRouter.sellExactMeme(key, sellIn, 1, address(0), false, 0, block.timestamp + 60);
        vm.stopPrank();
        assertGt(hypeOut, 0, "sellExactMeme must return HYPE");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        (uint256 expectedProtocolPourCut, uint256 expectedTotalCreatorFee) =
            _sumExpectedFeeShares(logs, address(hook), rawPoolId);
        assertGt(expectedTotalCreatorFee, 0, "expected creator fee must be non-zero");

        if (hook.pendingPoolCreatorFees(poolId) > 0) {
            hook.flushPoolCreatorFees(poolId);
        }
        if (hook.pendingPourFees(address(0)) > 0 || hook.pendingTreasuryFees(address(0)) > 0) {
            hook.flushProtocolFees(address(0));
        }

        uint256 expectedDividendCut =
            (expectedTotalCreatorFee * LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS) / LaunchHookMath.BPS_DENOMINATOR;
        uint256 expectedMarketingCut =
            (expectedTotalCreatorFee * LaunchHookMath.POUR_SPLIT_MARKETING_BPS) / LaunchHookMath.BPS_DENOMINATOR;
        uint256 expectedTreasuryCut =
            (expectedTotalCreatorFee * LaunchHookMath.POUR_SPLIT_TREASURY_BPS) / LaunchHookMath.BPS_DENOMINATOR;
        uint256 expectedBurnCut =
            expectedTotalCreatorFee - expectedDividendCut - expectedMarketingCut - expectedTreasuryCut;

        // If any trade took the direct route, per-swap rounding could differ from aggregate only by <= 1 wei per swap;
        // compute exact per-swap expectations inside `_sumExpectedPourSplits` below and compare to 0 wei.
        (uint256 exactBurnCut, uint256 exactDividendCut, uint256 exactMarketingCut, uint256 exactTreasuryCut) =
            _sumExactCreatorSplits(logs, address(hook), rawPoolId);

        assertEq(
            expectedDividendCut + expectedMarketingCut + expectedTreasuryCut + expectedBurnCut,
            expectedTotalCreatorFee,
            "aggregate split invariant"
        );
        assertEq(
            exactBurnCut + exactDividendCut + exactMarketingCut + exactTreasuryCut,
            expectedTotalCreatorFee,
            "per-swap exact split invariant"
        );

        uint256 actualBuybackTotal = buybackVault.pendingHype();
        (,,,, uint256 actualDividendPending,,,,, bool registered) = dividendVault.tokenStates(token);
        uint256 actualMarketingClaimable = hook.teamClaimable(marketing, address(0));
        uint256 actualTreasuryClaimable = hook.teamClaimable(pourTreasury, address(0));

        assertTrue(registered, "$POUR must be registered in dividend vault");
        assertEq(actualBuybackTotal, expectedProtocolPourCut + exactBurnCut, "50% burn share wei mismatch");
        assertEq(actualDividendPending, exactDividendCut, "20% HYPE dividend share wei mismatch");
        assertEq(actualMarketingClaimable, exactMarketingCut, "15% marketing share wei mismatch");
        assertEq(actualTreasuryClaimable, exactTreasuryCut, "15% treasury share wei mismatch");

        console2.log("=== POUR_SPLIT Fork Exact Wei Breakdown ===");
        console2.log("creatorFeeTotalWei:   ", expectedTotalCreatorFee);
        console2.log("burn50CreatorWei:     ", exactBurnCut);
        console2.log("protocolPourCutWei:   ", expectedProtocolPourCut);
        console2.log("buybackPendingTotal:  ", actualBuybackTotal);
        console2.log("dividend20Wei:        ", actualDividendPending);
        console2.log("marketing15Wei:       ", actualMarketingClaimable);
        console2.log("treasury15Wei:        ", actualTreasuryClaimable);
    }

    function _sumExpectedFeeShares(Vm.Log[] memory logs, address hookAddr, bytes32 poolId)
        internal
        pure
        returns (uint256 protocolPourCut, uint256 totalCreatorFee)
    {
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory entry = logs[i];
            if (entry.emitter != hookAddr || entry.topics.length < 2 || entry.topics[1] != poolId) continue;

            if (entry.topics[0] == SWAP_FEE_ROUTED_SIG) {
                (uint256 totalFee,,,, address referrer) =
                    abi.decode(entry.data, (uint256, uint256, uint256, uint256, address));
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, true, referrer);
                protocolPourCut += s.pourCut;
                totalCreatorFee += s.creatorFee;
            } else if (entry.topics[0] == SWAP_FEE_DEFERRED_SIG) {
                (uint256 totalFee, address referrer) = abi.decode(entry.data, (uint256, address));
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, true, referrer);
                protocolPourCut += s.pourCut;
                totalCreatorFee += s.creatorFee;
            }
        }
    }

    function _sumExactCreatorSplits(Vm.Log[] memory logs, address hookAddr, bytes32 poolId)
        internal
        pure
        returns (uint256 burnCut, uint256 dividendCut, uint256 marketingCut, uint256 treasuryCut)
    {
        uint256 deferredCreatorTotal;
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory entry = logs[i];
            if (entry.emitter != hookAddr || entry.topics.length < 2 || entry.topics[1] != poolId) continue;

            if (entry.topics[0] == SWAP_FEE_ROUTED_SIG) {
                (uint256 totalFee,,,, address referrer) =
                    abi.decode(entry.data, (uint256, uint256, uint256, uint256, address));
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, true, referrer);
                uint256 d = (s.creatorFee * LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS) / LaunchHookMath.BPS_DENOMINATOR;
                uint256 m = (s.creatorFee * LaunchHookMath.POUR_SPLIT_MARKETING_BPS) / LaunchHookMath.BPS_DENOMINATOR;
                uint256 t = (s.creatorFee * LaunchHookMath.POUR_SPLIT_TREASURY_BPS) / LaunchHookMath.BPS_DENOMINATOR;
                burnCut += s.creatorFee - d - m - t;
                dividendCut += d;
                marketingCut += m;
                treasuryCut += t;
            } else if (entry.topics[0] == SWAP_FEE_DEFERRED_SIG) {
                (uint256 totalFee, address referrer) = abi.decode(entry.data, (uint256, address));
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, true, referrer);
                deferredCreatorTotal += s.creatorFee;
            }
        }

        if (deferredCreatorTotal > 0) {
            uint256 d = (deferredCreatorTotal * LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS) / LaunchHookMath.BPS_DENOMINATOR;
            uint256 m =
                (deferredCreatorTotal * LaunchHookMath.POUR_SPLIT_MARKETING_BPS) / LaunchHookMath.BPS_DENOMINATOR;
            uint256 t = (deferredCreatorTotal * LaunchHookMath.POUR_SPLIT_TREASURY_BPS) / LaunchHookMath.BPS_DENOMINATOR;
            burnCut += deferredCreatorTotal - d - m - t;
            dividendCut += d;
            marketingCut += m;
            treasuryCut += t;
        }
    }
}
