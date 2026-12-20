// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ZapRouter} from "../src/ZapRouter.sol";
import {LaunchParams, SplitRecipient, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "../src/libraries/LaunchHookMath.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";
import {DeployPour} from "../script/DeployPour.s.sol";
import {LaunchPour} from "../script/LaunchPour.s.sol";
import {SetPourPool} from "../script/SetPourPool.s.sol";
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
    address public pourQuoteAsset;
    uint256 public launchCalls;

    constructor(address governance_, address launchHook_, address memeTokenImpl_, address pourQuoteAsset_) {
        governance = governance_;
        launchHook = launchHook_;
        memeTokenImpl = memeTokenImpl_;
        pourQuoteAsset = pourQuoteAsset_;
    }

    function launch(LaunchParams calldata) external payable returns (address, bytes32) {
        ++launchCalls;
        return (address(0), bytes32(0));
    }
}

/// @notice Minimal Uniswap V4 exact-in swapper for direct ERC-20 quote -> meme token buys on the live fork.
contract DirectQuoteSwapper is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    function swapExactQuoteForToken(
        PoolKey calldata key,
        address quoteAsset,
        address token,
        bool tokenIsCurrency0,
        uint256 quoteIn,
        address recipient,
        bytes calldata hookData
    ) external returns (uint256 tokenOut) {
        require(IERC20(quoteAsset).transferFrom(msg.sender, address(this), quoteIn), "XFER_IN_FAIL");
        bytes memory res =
            poolManager.unlock(abi.encode(key, quoteAsset, token, tokenIsCurrency0, quoteIn, recipient, hookData));
        tokenOut = abi.decode(res, (uint256));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (
            PoolKey memory key,
            address quoteAsset,
            address token,
            bool tokenIsCurrency0,
            uint256 quoteIn,
            address recipient,
            bytes memory hookData
        ) = abi.decode(data, (PoolKey, address, address, bool, uint256, address, bytes));

        Currency quoteCurrency = Currency.wrap(quoteAsset);
        poolManager.sync(quoteCurrency);
        require(IERC20(quoteAsset).transfer(address(poolManager), quoteIn), "SETTLE_XFER_FAIL");
        require(poolManager.settle() == quoteIn, "SETTLE_MISMATCH");

        bool zeroForOne = !tokenIsCurrency0;
        BalanceDelta delta = poolManager.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(quoteIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            hookData
        );

        int128 outDelta = zeroForOne ? delta.amount1() : delta.amount0();
        require(outDelta > 0, "ZERO_OUT");
        // Verified `outDelta > 0` immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 tokenOut = uint256(int256(outDelta));
        poolManager.take(Currency.wrap(token), recipient, tokenOut);
        return abi.encode(tokenOut);
    }
}

/// @title LaunchPourScriptTest
/// @notice Unit guard tests and pinned Elysium mainnet fork test for `LaunchPour` and `VerifyPourLaunch`.
contract LaunchPourScriptTest is Test {
    uint256 internal constant ELYSIUM_MAINNET_CHAIN_ID = 99_901;
    uint256 internal constant PINNED_FORK_BLOCK = 28_580_439;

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
    bytes32 internal constant TOKEN_LAUNCHED_SIG =
        keccak256("TokenLaunched(address,bytes32,address,address,uint8,address,uint256)");
    bytes32 internal constant ZAP_BUY_SIG =
        keccak256("ZapBuy(bytes32,address,address,address,uint256,uint256,address)");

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
    address internal unitKntq = makeAddr("unitKntq");
    address internal unitMemeImpl = address(new MemeToken());

    function setUp() public {
        launchScript = new LaunchPour();
        verifyScript = new VerifyPourLaunch();
        mockVault = new MockDividendVaultForLaunchScript(unitKeeper);
        mockHook = new MockHookForLaunchScript(address(mockVault));
        mockFactory = new MockFactoryForLaunchScript(unitGovernance, address(mockHook), unitMemeImpl, unitKntq);
    }

    function _baseUnitInput() internal view returns (LaunchPour.LaunchPourInput memory input) {
        input.factory = address(mockFactory);
        input.launcher = unitLauncher;
        input.marketingWalletRaw = vm.toString(unitMarketing);
        input.marketingWallet = unitMarketing;
        input.treasuryWalletRaw = vm.toString(unitTreasury);
        input.treasuryWallet = unitTreasury;
        input.name = "POUR";
        input.symbol = "POUR";
        input.quoteAsset = unitKntq;
        input.totalFeeBps = 100;
        input.burnBps = LaunchHookMath.POUR_SPLIT_BURN_BPS;
        input.dividendBps = LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS;
        input.marketingBps = LaunchHookMath.POUR_SPLIT_MARKETING_BPS;
        input.treasuryBps = LaunchHookMath.POUR_SPLIT_TREASURY_BPS;
        input.devBuySlippageBps = 200;
        input.lockFee = true;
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

    function test_revertsWhenQuoteIsNativeHype() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.quoteAsset = address(0);
        vm.expectRevert(bytes("POUR_LAUNCH:QUOTE_MUST_BE_KNTQ"));
        launchScript.validateConfig(input);
    }

    function test_revertsWhenQuoteNotKntq() public {
        LaunchPour.LaunchPourInput memory input = _baseUnitInput();
        input.quoteAsset = makeAddr("usdc");
        vm.expectRevert(bytes("POUR_LAUNCH:QUOTE_MUST_BE_KNTQ"));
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
        vm.deal(trader, 100 ether);

        DeployPour deploy = new DeployPour();
        address kntq = deploy.ELYSIUM_KNTQ();
        address usdc = deploy.ELYSIUM_USDC();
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
                pourQuoteAsset: kntq,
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
        DailyArena dailyArena = DailyArena(payable(d.dailyArena));

        LaunchPour.LaunchPourInput memory dryInput;
        dryInput.factory = address(factory);
        dryInput.launcherPk = FORK_LAUNCHER_PK;
        dryInput.launcher = launcher;
        dryInput.marketingWalletRaw = vm.toString(marketing);
        dryInput.marketingWallet = marketing;
        dryInput.treasuryWalletRaw = vm.toString(pourTreasury);
        dryInput.treasuryWallet = pourTreasury;
        dryInput.name = "POUR";
        dryInput.symbol = "POUR";
        dryInput.quoteAsset = kntq;
        dryInput.totalFeeBps = 100;
        dryInput.burnBps = LaunchHookMath.POUR_SPLIT_BURN_BPS;
        dryInput.dividendBps = LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS;
        dryInput.marketingBps = LaunchHookMath.POUR_SPLIT_MARKETING_BPS;
        dryInput.treasuryBps = LaunchHookMath.POUR_SPLIT_TREASURY_BPS;
        dryInput.devBuyHype = 1 ether;
        dryInput.devBuySlippageBps = 200;
        dryInput.lockFee = true;

        // Instantiate scripts on the selected fork (state created in setUp() lives on the pre-fork EVM).
        LaunchPour forkLaunch = new LaunchPour();
        SetPourPool forkSetPool = new SetPourPool();
        VerifyPourLaunch forkVerify = new VerifyPourLaunch();

        // Verify dry-run does not deploy or mutate LaunchFactory and computes a non-zero HYPE dev buy quote.
        (address predictedToken, bytes32 dryPoolId, bool dryLaunched) = forkLaunch.executeLaunch(dryInput);
        assertFalse(dryLaunched);
        assertEq(dryPoolId, bytes32(0));
        assertEq(factory.totalLaunches(), 0);
        assertEq(
            uint256(uint160(predictedToken)) & VanityCloneLib.DEFAULT_VANITY_MASK, VanityCloneLib.DEFAULT_VANITY_SUFFIX
        );

        (LaunchPour.ValidatedConfig memory dryCfg,,,) = forkLaunch.prepareLaunch(dryInput);
        LaunchPour.DevBuyEstimate memory devEst = forkLaunch.estimateDevBuy(dryCfg, predictedToken);
        assertGt(devEst.expectedKntq, 0, "expected KNTQ dev buy quote must be > 0");
        assertGt(devEst.minKntqOut, 0, "minKntqOut for Step (a) must be > 0");
        assertGt(devEst.expectedPour, 0, "expected $POUR dev buy quote must be > 0");
        assertGt(devEst.minPourOut, 0, "minPourOut must be > 0");

        // Record logs starting before live launch so atomic dev buy + TokenLaunched events are verified.
        vm.recordLogs();

        // Execute live launch from separate non-governance launcher wallet with atomic 1 HYPE -> KNTQ -> launch() dev buy.
        LaunchPour.LaunchPourInput memory liveInput = dryInput;
        liveInput.confirmLaunch = true;
        (address token, bytes32 rawPoolId, bool launched) = forkLaunch.executeLaunch(liveInput);
        PoolId poolId = PoolId.wrap(rawPoolId);

        assertTrue(launched, "confirmed launch must execute");
        assertEq(token, predictedToken, "deployed token must match dry-run prediction");
        assertEq(factory.totalLaunches(), 1, "factory launch count must increment");

        uint256 launcherPour = IERC20(token).balanceOf(launcher);
        assertGe(launcherPour, devEst.minPourOut, "launcher dev buy must deliver real $POUR >= minPourOut");

        // M-5 proof: dev allocation landed atomically inside `LaunchFactory.launch()` (same tx/block as TokenLaunched)
        // with zero post-launch `ZapBuy` transaction.
        Vm.Log[] memory launchLogs = vm.getRecordedLogs();
        uint256 atomicDevTokensFromEvent = 0;
        bool sawTokenLaunched = false;
        for (uint256 i; i < launchLogs.length; ++i) {
            if (launchLogs[i].emitter == address(zapRouter) && launchLogs[i].topics[0] == ZAP_BUY_SIG) {
                revert("DEV_BUY_MUST_NOT_USE_POST_LAUNCH_ZAP_BUY");
            }
            if (launchLogs[i].emitter == address(factory) && launchLogs[i].topics[0] == TOKEN_LAUNCHED_SIG) {
                sawTokenLaunched = true;
                (,,, uint256 devOut) = abi.decode(launchLogs[i].data, (address, uint8, address, uint256));
                atomicDevTokensFromEvent = devOut;
            }
        }
        assertTrue(sawTokenLaunched, "TokenLaunched event must be emitted");
        assertEq(
            atomicDevTokensFromEvent, launcherPour, "atomic TokenLaunched devTokensOut must equal launcher balance"
        );

        // Re-start log recording for post-launch trades, keeping launch-tx fee totals from `launchLogs`.
        vm.recordLogs();

        // VerifyPourLaunch MUST fail before SetPourPool locks PourBuybackVault.
        VerifyPourLaunch.VerifyPourLaunchInput memory verifyInput = VerifyPourLaunch.VerifyPourLaunchInput({
            factory: address(factory),
            token: token,
            marketingWallet: marketing,
            treasuryWallet: pourTreasury,
            expectedFeeBps: 100,
            expectedFeeLocked: true,
            pourBuybackVault: address(buybackVault),
            expectedBuybackCooldown: 15
        });
        vm.expectRevert(bytes("POUR_VERIFY:FAILED"));
        forkVerify.verifyWithInput(verifyInput);

        // SetPourPool reverts for non-governance callers and does NOT lock in dry-run mode.
        SetPourPool.SetPourPoolInput memory setInput = SetPourPool.SetPourPoolInput({
            governancePk: FORK_LAUNCHER_PK,
            governanceCaller: launcher,
            pourBuybackVault: address(buybackVault),
            launchHook: address(hook),
            launchFactory: address(factory),
            assetRegistry: d.assetRegistry,
            pourToken: token,
            expectedPoolId: rawPoolId,
            confirmSet: false
        });
        vm.expectRevert(bytes("SET_POUR_POOL:CALLER_NOT_GOVERNANCE"));
        forkSetPool.validateConfig(setInput);

        setInput.governancePk = FORK_DEPLOYER_PK;
        setInput.governanceCaller = governance;
        (bytes32 drySetPoolId, bool drySetExecuted) = forkSetPool.executeSetPourPool(setInput);
        assertEq(drySetPoolId, rawPoolId, "dry-run SetPourPool must resolve exact poolId");
        assertFalse(drySetExecuted, "dry-run SetPourPool must not broadcast");
        assertFalse(buybackVault.configLocked(), "dry-run SetPourPool must leave vault unlocked");

        // Next tx from governance locks $POUR/KNTQ immediately (zero 48h timelock).
        setInput.confirmSet = true;
        (bytes32 lockedPoolId, bool setExecuted) = forkSetPool.executeSetPourPool(setInput);
        assertTrue(setExecuted, "confirmed SetPourPool must execute");
        assertEq(lockedPoolId, rawPoolId, "locked poolId mismatch");
        assertTrue(buybackVault.configLocked(), "buybackVault must be locked immediately");
        assertEq(buybackVault.pourToken(), token, "buybackVault pourToken mismatch");
        assertEq(buybackVault.pourPoolId(), rawPoolId, "buybackVault pourPoolId mismatch");
        assertEq(buybackVault.pourQuoteAsset(), kntq, "buybackVault pourQuoteAsset must lock to KNTQ");
        assertEq(buybackVault.cooldownSeconds(), 15, "default cooldownSeconds must be 15s");

        // Second SetPourPool call reverts because configLocked is already true.
        vm.expectRevert(bytes("SET_POUR_POOL:ALREADY_LOCKED"));
        forkSetPool.validateConfig(setInput);

        // Verify full on-chain post-launch invariants via VerifyPourLaunch (configLocked == true, cooldown == 15).
        forkVerify.verifyWithInput(verifyInput);

        // Confirm VerifyPourLaunch reverts loudly when expected fee lock state or cooldown mismatches.
        VerifyPourLaunch.VerifyPourLaunchInput memory badVerifyInput = verifyInput;
        badVerifyInput.expectedFeeLocked = false;
        vm.expectRevert(bytes("POUR_VERIFY:FAILED"));
        forkVerify.verifyWithInput(badVerifyInput);

        badVerifyInput = verifyInput;
        badVerifyInput.expectedBuybackCooldown = 300;
        vm.expectRevert(bytes("POUR_VERIFY:FAILED"));
        forkVerify.verifyWithInput(badVerifyInput);

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});
        (,,,,,,,, bool tokenIsCurrency0,,,) = hook.poolConfigs(poolId);

        // 1. Buy $POUR with native HYPE via ZapRouter (HYPE -> KNTQ -> $POUR) with real slippage floor.
        uint256 minHypeBuyOut = launcherPour * 5;
        vm.prank(trader, trader);
        uint256 hypeBuyPour =
            zapRouter.buyExactHype{value: 40 ether}(key, minHypeBuyOut, address(0), 3000, vm.getBlockTimestamp() + 60);
        assertGe(hypeBuyPour, minHypeBuyOut, "HYPE buyExactHype must return real $POUR");

        // 2. Buy $POUR directly with KNTQ on PoolManager (exact-in KNTQ -> $POUR).
        DirectQuoteSwapper directSwapper = new DirectQuoteSwapper(IPoolManager(POOL_MANAGER));
        uint256 directKntqIn = 15_000 ether;
        deal(kntq, trader, directKntqIn);
        vm.startPrank(trader, trader);
        IERC20(kntq).approve(address(directSwapper), directKntqIn);
        uint256 directBuyPour =
            directSwapper.swapExactQuoteForToken(key, kntq, token, tokenIsCurrency0, directKntqIn, trader, "");
        vm.stopPrank();
        assertGt(directBuyPour, 0, "direct KNTQ buy must deliver $POUR");

        // 3. Sell 50% back to native HYPE via ZapRouter ($POUR -> KNTQ -> HYPE, keepQuote = false).
        uint256 sellIn = (hypeBuyPour + directBuyPour) / 2;
        uint256 minSellHypeOut = 10 ether;
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), sellIn);
        uint256 hypeOut =
            zapRouter.sellExactMeme(key, sellIn, minSellHypeOut, address(0), false, 3000, vm.getBlockTimestamp() + 60);
        vm.stopPrank();
        assertGe(hypeOut, minSellHypeOut, "sellExactMeme must return real HYPE");

        Vm.Log[] memory tradeLogs = vm.getRecordedLogs();
        (uint256 launchPourCut, uint256 launchCreatorFee) = _sumExpectedFeeShares(launchLogs, address(hook), rawPoolId);
        (uint256 tradePourCut, uint256 tradeCreatorFee) = _sumExpectedFeeShares(tradeLogs, address(hook), rawPoolId);
        uint256 expectedProtocolPourCut = launchPourCut + tradePourCut;
        uint256 expectedTotalCreatorFee = launchCreatorFee + tradeCreatorFee;
        assertGt(expectedTotalCreatorFee, 0, "expected creator fee must be non-zero");

        if (hook.pendingPoolCreatorFees(poolId) > 0) {
            hook.flushPoolCreatorFees(poolId);
        }
        if (hook.pendingPourFees(kntq) > 0 || hook.pendingTreasuryFees(kntq) > 0) {
            hook.flushProtocolFees(kntq);
        }
        if (hook.pendingArenaAssetPot(kntq) > 0) {
            hook.flushArenaAssetPot(kntq);
        }

        (uint256 b1, uint256 d1, uint256 m1, uint256 t1) = _sumExactCreatorSplits(launchLogs, address(hook), rawPoolId);
        (uint256 b2, uint256 d2, uint256 m2, uint256 t2) = _sumExactCreatorSplits(tradeLogs, address(hook), rawPoolId);
        uint256 exactBurnCut = b1 + b2;
        uint256 exactDividendCut = d1 + d2;
        uint256 exactMarketingCut = m1 + m2;
        uint256 exactTreasuryCut = t1 + t2;
        assertEq(
            exactBurnCut + exactDividendCut + exactMarketingCut + exactTreasuryCut,
            expectedTotalCreatorFee,
            "per-swap exact split invariant"
        );

        // Verify exact KNTQ wei splits across all four destinations.
        uint256 actualBuybackKntq = buybackVault.pendingErc20(kntq);
        (address qAsset, address rAsset,,, uint256 actualDividendPending,,,,, bool registered) =
            dividendVault.tokenStates(token);
        uint256 actualMarketingClaimable = hook.teamClaimable(marketing, kntq);
        uint256 actualTreasuryClaimable = hook.teamClaimable(pourTreasury, kntq);

        assertTrue(registered, "$POUR must be registered in dividend vault");
        assertEq(qAsset, kntq, "dividend vault quoteAsset must be KNTQ");
        assertEq(rAsset, kntq, "dividend vault rewardAsset must be KNTQ");
        assertEq(actualBuybackKntq, expectedProtocolPourCut + exactBurnCut, "50% burn + protocol KNTQ wei mismatch");
        assertEq(actualDividendPending, exactDividendCut, "20% KNTQ dividend share wei mismatch");
        assertEq(actualMarketingClaimable, exactMarketingCut, "15% marketing KNTQ share wei mismatch");
        assertEq(actualTreasuryClaimable, exactTreasuryCut, "15% treasury KNTQ share wei mismatch");
        assertGt(dailyArena.pendingAssetPot(kntq), 0, "DailyArena must accrue KNTQ arena pot");

        // 20% creator KNTQ dividends: 1:1 distribute without swap, warp 6h, holders claim exact KNTQ.
        vm.prank(keeper);
        dividendVault.convertAndDistribute(
            token, actualDividendPending, actualDividendPending, vm.getBlockTimestamp() + 60
        );

        vm.warp(vm.getBlockTimestamp() + dividendVault.REWARD_STREAM_DURATION() + 1);
        uint256 traderClaimable = dividendVault.pendingReward(token, trader);
        uint256 launcherClaimable = dividendVault.pendingReward(token, launcher);
        assertGt(traderClaimable, 0, "trader must accrue KNTQ dividends");
        assertGt(launcherClaimable, 0, "launcher must accrue KNTQ dividends");
        assertApproxEqAbs(traderClaimable + launcherClaimable, actualDividendPending, 2, "dividend total mismatch");

        uint256 traderKntqBefore = IERC20(kntq).balanceOf(trader);
        vm.prank(trader);
        dividendVault.claim(token);
        assertEq(IERC20(kntq).balanceOf(trader) - traderKntqBefore, traderClaimable, "trader KNTQ claim mismatch");

        uint256 launcherKntqBefore = IERC20(kntq).balanceOf(launcher);
        vm.prank(launcher);
        dividendVault.claim(token);
        assertEq(
            IERC20(kntq).balanceOf(launcher) - launcherKntqBefore, launcherClaimable, "launcher KNTQ claim mismatch"
        );

        // 15% marketing + 15% treasury pushed as exact KNTQ by a permissionless third party via pushTeamFees.
        address teamPusher = makeAddr("forkTeamFeePusher");
        uint256 marketingKntqBefore = IERC20(kntq).balanceOf(marketing);
        uint256 treasuryKntqBefore = IERC20(kntq).balanceOf(pourTreasury);
        uint256 pusherKntqBefore = IERC20(kntq).balanceOf(teamPusher);

        vm.startPrank(teamPusher);
        hook.pushTeamFees(marketing, kntq);
        hook.pushTeamFees(pourTreasury, kntq);
        vm.stopPrank();

        assertEq(
            IERC20(kntq).balanceOf(marketing) - marketingKntqBefore, exactMarketingCut, "marketing KNTQ push mismatch"
        );
        assertEq(
            IERC20(kntq).balanceOf(pourTreasury) - treasuryKntqBefore, exactTreasuryCut, "treasury KNTQ push mismatch"
        );
        assertEq(IERC20(kntq).balanceOf(teamPusher), pusherKntqBefore, "pusher must receive zero KNTQ");
        assertEq(hook.teamClaimable(marketing, kntq), 0, "marketing claimable must be zeroed");
        assertEq(hook.teamClaimable(pourTreasury, kntq), 0, "treasury claimable must be zeroed");

        // 50% burn + protocol burn in PourBuybackVault.pendingErc20[KNTQ]: burn immediately + prove 15s cooldown.
        uint256 maxClip = AssetRegistry(d.assetRegistry).getAssetConfig(kntq).maxClipQuote;
        uint256 cappedPending = actualBuybackKntq > maxClip ? maxClip : actualBuybackKntq;
        uint256 clip1 = cappedPending / 2;
        uint256 clip2 = cappedPending - clip1;
        assertGt(clip1, 0, "clip1 must be > 0");
        assertGt(clip2, 0, "clip2 must be > 0");

        uint256 tBurn1 = vm.getBlockTimestamp();
        uint256 deadBefore = IERC20(token).balanceOf(buybackVault.DEAD_ADDRESS());
        vm.prank(keeper);
        buybackVault.executeBuybackBurn(clip1, 1, tBurn1 + 60);
        uint256 pourBurned1 = IERC20(token).balanceOf(buybackVault.DEAD_ADDRESS()) - deadBefore;
        assertGt(pourBurned1, 0, "first executeBuybackBurn must burn real $POUR to DEAD_ADDRESS");

        // Inside 15s cooldown reverts CooldownActive; at +15s second clip burns more $POUR to DEAD_ADDRESS.
        vm.warp(tBurn1 + 14);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        buybackVault.executeBuybackBurn(clip2, 1, tBurn1 + 120);

        vm.warp(tBurn1 + 15);
        vm.prank(keeper);
        buybackVault.executeBuybackBurn(clip2, 1, tBurn1 + 120);
        uint256 pourBurned = IERC20(token).balanceOf(buybackVault.DEAD_ADDRESS()) - deadBefore;
        assertGt(pourBurned, pourBurned1, "second executeBuybackBurn after 15s cooldown must burn additional $POUR");
        assertEq(buybackVault.totalPourBurned(), pourBurned, "totalPourBurned mismatch");

        // Prove Mode 5 reverts on LaunchFactory with HYPE quote and USDC quote, while Modes 0-4 stay unchanged.
        _assertFactoryMode5RejectsNonKntqAndMode0Works(
            factory, forkLaunch, launcher, marketing, pourTreasury, kntq, usdc
        );

        console2.log("=== POUR_SPLIT (KNTQ) Fork Exact Wei Breakdown ===");
        console2.log("devBuyPourReceived:   ", launcherPour);
        console2.log("creatorFeeTotalKntq:  ", expectedTotalCreatorFee);
        console2.log("burn50CreatorKntq:    ", exactBurnCut);
        console2.log("protocolPourCutKntq:  ", expectedProtocolPourCut);
        console2.log("buybackPendingKntq:   ", actualBuybackKntq);
        console2.log("dividend20Kntq:       ", actualDividendPending);
        console2.log("marketing15Kntq:      ", exactMarketingCut);
        console2.log("treasury15Kntq:       ", exactTreasuryCut);
        console2.log("arenaPotKntq:         ", dailyArena.pendingAssetPot(kntq));
        console2.log("pourBurnedToDead:     ", pourBurned);
    }

    function _assertFactoryMode5RejectsNonKntqAndMode0Works(
        LaunchFactory factory,
        LaunchPour forkLaunch,
        address launcher,
        address marketing,
        address pourTreasury,
        address kntq,
        address usdc
    ) internal {
        SplitRecipient[] memory splits = new SplitRecipient[](2);
        splits[0] = SplitRecipient({account: marketing, bps: LaunchHookMath.POUR_SPLIT_MARKETING_BPS});
        splits[1] = SplitRecipient({account: pourTreasury, bps: LaunchHookMath.POUR_SPLIT_TREASURY_BPS});

        (bytes32 salt,) = forkLaunch.mineOrVerifySalt(address(factory), launcher, bytes32(0));

        LaunchParams memory mode5Hype = LaunchParams({
            name: "Bad Hype Pour",
            symbol: "BHP",
            quoteAsset: address(0),
            totalFeeBps: 100,
            antiSniperEnabled: false,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0),
            teamSplits: splits,
            ctoOriginAddress: address(0),
            userSalt: salt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });
        vm.prank(launcher);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(mode5Hype);

        LaunchParams memory mode5Usdc = mode5Hype;
        mode5Usdc.quoteAsset = usdc;
        mode5Usdc.dividendRewardAsset = usdc;
        vm.prank(launcher);
        vm.expectRevert(PourErrors.AssetNotRewardEnabled.selector);
        factory.launch(mode5Usdc);

        // Mode 0 on HYPE quote still launches cleanly.
        address mode0Creator = makeAddr("mode0Creator");
        (bytes32 mode0Salt,) = forkLaunch.mineOrVerifySalt(address(factory), mode0Creator, bytes32(0));
        vm.prank(mode0Creator);
        (address mode0Token,) = factory.launch(
            LaunchParams({
                name: "Standard Hype Div",
                symbol: "SHD",
                quoteAsset: address(0),
                totalFeeBps: 200,
                antiSniperEnabled: false,
                vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                dividendRewardAsset: kntq,
                xHandleHash: bytes32(0),
                teamSplits: new SplitRecipient[](0),
                ctoOriginAddress: address(0),
                userSalt: mode0Salt,
                saltSig: "",
                saltDeadline: 0,
                devBuyQuote: 0,
                minDevTokensOut: 0
            })
        );
        assertGt(mode0Token.code.length, 0, "Mode 0 HYPE launch must remain unaffected");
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
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, false, referrer);
                protocolPourCut += s.pourCut;
                totalCreatorFee += s.creatorFee;
            } else if (entry.topics[0] == SWAP_FEE_DEFERRED_SIG) {
                (uint256 totalFee, address referrer) = abi.decode(entry.data, (uint256, address));
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, false, referrer);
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
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, false, referrer);
                uint256 d = (s.creatorFee * LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS) / LaunchHookMath.BPS_DENOMINATOR;
                uint256 m = (s.creatorFee * LaunchHookMath.POUR_SPLIT_MARKETING_BPS) / LaunchHookMath.BPS_DENOMINATOR;
                uint256 t = (s.creatorFee * LaunchHookMath.POUR_SPLIT_TREASURY_BPS) / LaunchHookMath.BPS_DENOMINATOR;
                burnCut += s.creatorFee - d - m - t;
                dividendCut += d;
                marketingCut += m;
                treasuryCut += t;
            } else if (entry.topics[0] == SWAP_FEE_DEFERRED_SIG) {
                (uint256 totalFee, address referrer) = abi.decode(entry.data, (uint256, address));
                LaunchHookMath.FeeSplits memory s = LaunchHookMath.computeSplits(totalFee, 100, 100, false, referrer);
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
