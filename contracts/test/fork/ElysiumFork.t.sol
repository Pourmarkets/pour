// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../../src/AssetRegistry.sol";
import {DailyArena} from "../../src/DailyArena.sol";
import {HardAssetDividendVault} from "../../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../../src/HardAssetFiller.sol";
import {LaunchFactory} from "../../src/LaunchFactory.sol";
import {LaunchHook} from "../../src/LaunchHook.sol";
import {MemeToken} from "../../src/MemeToken.sol";
import {PourBuybackVault} from "../../src/PourBuybackVault.sol";
import {ReferralVault} from "../../src/ReferralVault.sol";
import {SocialFeeVault} from "../../src/SocialFeeVault.sol";
import {ZapRouter} from "../../src/ZapRouter.sol";
import {MontraRegistryAdapter} from "../../src/adapters/MontraRegistryAdapter.sol";
import {PourLens} from "../../src/periphery/PourLens.sol";
import {
    AssetConfig,
    IMontraRegistry,
    ISwapRouter02,
    IWHYPE,
    LaunchParams,
    SplitRecipient,
    VaultMode
} from "../../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../../src/libraries/VanityCloneLib.sol";
import {DeployPour} from "../../script/DeployPour.s.sol";

/// @notice Minimal interface observed on Elysium's deployed Montra Protocol Registry (`0xF1E2...2aa7`).
interface IMontraProtocolDirectory {
    function FACTORY() external view returns (bytes32);
    function POOL_MANAGER() external view returns (bytes32);
    function LENS() external view returns (bytes32);
    function QUOTE_REGISTRY() external view returns (bytes32);
    function get(bytes32 key) external view returns (address);
    function hooks() external view returns (address[] memory);
    function isKnownHook(address hook) external view returns (bool);
}

/// @title ElysiumForkTest
/// @notice Live Elysium (`99901`) mainnet fork verification of canonical infrastructure, tokens, and full POUR stack.
/// @dev Skips cleanly when `ELYSIUM_RPC_URL` is unset so offline CI stays green without network access.
contract ElysiumForkTest is Test {
    using PoolIdLibrary for PoolKey;

    uint256 internal constant ELYSIUM_MAINNET_CHAIN_ID = 99_901;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    // Canonical Elysium (99901) protocol infrastructure.
    address internal constant POOL_MANAGER = 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1;
    address internal constant UNISWAP_V3_FACTORY = 0x1707327F626496A7b5b3872e7E4d2879Df7d7a9f;
    address internal constant SWAP_ROUTER_02 = 0x2d01411773c8C24805306E89A41F7855C3c4Fe65;
    address internal constant MULTICALL3 = 0xcA11bde05977b3631167028862bE2a173976CA11;
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address internal constant SAFE_L2 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address internal constant ARACHNID_CREATE2 = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address internal constant MONTRA_PROTOCOL_REGISTRY = 0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7;
    address internal constant MONTRA_FACTORY_V2 = 0x38D3ef3A06D18fA3286Fb5dEAfe611be725fcD15;
    address internal constant MONTRA_METAKID = 0xC172756E82cDA7d36dFb48EF1702D22f40B3cD31;
    address internal constant MONTRA_LIQUITITTY = 0xFdEb23F6F3D9bce2775A7325192d12CefD481ff0;
    // Pre-12-Dec launch(params) token (block 22,021,365) and post-12-Dec launchWith(params, choice) token (block 25,692,933).
    address internal constant MONTRA_PRE_DEC12_CALLOUT = 0x3054f71a4c6556Eb8cF407A0d057C4A940eFe619;
    address internal constant MONTRA_POST_DEC12_ACHI = 0x9cBe9A8E3d0e4F1437672607511F7f18B6e20904;

    // Canonical Elysium (99901) bridged quotes and hard assets.
    address internal constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
    address internal constant KNTQ = 0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0;
    address internal constant USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address internal constant KHYPE = 0x248888D396A546A69A188f3Deb476964e581E9d0;
    address internal constant WNVDAX = 0x11265018bF2d5a99fb71EFaE73aD670203C1dF44;
    address internal constant EQSPCX = 0x8264c91CedFE6CC078116083d5a3e198c16B1898;
    address internal constant EQTSLA = 0x7559191F12413d122493Fe43dE6d0B4544C6579F;
    address internal constant WSPYX = 0x437c847644ff22Cbcf0eA56896aA25504Aad93b4;
    address internal constant WQQQX = 0x9039Ebd84eE2a0e198EB265E692390762995872C;
    address internal constant UBTC = 0xE9C29585EAe4B9a55b02a9605AEa892B40d972E8;

    // Extended Tier-3 tokenized equities on Elysium (99901).
    address internal constant EQAAPL = 0x60F8bf68d4B85CB9079FE68742edAd328d35f004;
    address internal constant EQAMZN = 0xA98485140Bc6d87C74B5fd59D11F086221Cef0bC;
    address internal constant EQGOOG = 0x3ADb8e7a4EDa0A1581b59AA168Aa5dbCB2880f51;
    address internal constant EQMETA = 0x6a62E27ea23a933990e3B444cC23809314E9991B;
    address internal constant EQMSFT = 0x05a297057bC92CeA0259D87901a65284E2E32026;
    address internal constant EQMU = 0x85854E22a602FFF395240d0739D42E51f542018a;
    address internal constant XAUT0 = 0x0e1DD4b12DA3372D89fC69131c45916249bd17aa;
    address internal constant UETH = 0x7A66A75fe41Bc26867C17fe1bc7D1C076EBd4eCd;
    address internal constant EQNVDA = 0x5CeFf5C7316067b81B537a9aE011d6882f0A558A;
    address internal constant EQANT = 0x529F5B123D6782f0A09f59587Bc87D86aDC65652;
    address internal constant EQSPY = 0xacC8303c19a7D686339304405E0519fC14f90b87;
    address internal constant EQQQQ = 0x6c4a8a4712c8dEB7d14b97A35c6e96d2e83aE1b7;

    address internal governance = makeAddr("forkGovernance");
    address internal keeper = makeAddr("forkKeeper");
    address internal treasury = makeAddr("forkTreasury");
    address internal oauthAttestor = makeAddr("forkOauthAttestor");
    address internal creator = makeAddr("forkCreator");
    address internal trader = makeAddr("forkTrader");
    address internal referrer = makeAddr("forkReferrer");

    function setUp() public {
        string memory rpcUrl = vm.envOr("ELYSIUM_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) {
            vm.skip(true);
            return;
        }

        vm.createSelectFork(rpcUrl);
        assertEq(block.chainid, ELYSIUM_MAINNET_CHAIN_ID, "unexpected fork chain id");
    }

    function test_canonicalElysiumInfrastructureAndHardAssetsHaveDeployedCode() public view {
        assertGt(POOL_MANAGER.code.length, 0, "PoolManager missing bytecode");
        assertGt(UNISWAP_V3_FACTORY.code.length, 0, "UniswapV3Factory missing bytecode");
        assertGt(SWAP_ROUTER_02.code.length, 0, "SwapRouter02 missing bytecode");
        assertGt(MULTICALL3.code.length, 0, "Multicall3 missing bytecode");
        assertGt(PERMIT2.code.length, 0, "Permit2 missing bytecode");
        assertGt(SAFE_L2.code.length, 0, "SafeL2 missing bytecode");
        assertGt(ARACHNID_CREATE2.code.length, 0, "Arachnid CREATE2 deployer missing bytecode");
        assertGt(MONTRA_PROTOCOL_REGISTRY.code.length, 0, "Montra registry missing bytecode");

        assertGt(WHYPE.code.length, 0, "WHYPE missing bytecode");
        assertGt(KNTQ.code.length, 0, "KNTQ missing bytecode");
        assertGt(USDC.code.length, 0, "USDC missing bytecode");
        assertGt(KHYPE.code.length, 0, "kHYPE missing bytecode");
        assertGt(WNVDAX.code.length, 0, "wNVDAx missing bytecode");
        assertGt(EQSPCX.code.length, 0, "EQSPCX missing bytecode");
        assertGt(EQTSLA.code.length, 0, "EQTSLA missing bytecode");
        assertGt(WSPYX.code.length, 0, "wSPYx missing bytecode");
        assertGt(WQQQX.code.length, 0, "wQQQx missing bytecode");
        assertGt(UBTC.code.length, 0, "UBTC missing bytecode");
        assertGt(EQAAPL.code.length, 0, "EQAAPL missing bytecode");
        assertGt(EQAMZN.code.length, 0, "EQAMZN missing bytecode");
        assertGt(EQGOOG.code.length, 0, "EQGOOG missing bytecode");
        assertGt(EQMETA.code.length, 0, "EQMETA missing bytecode");
        assertGt(EQMSFT.code.length, 0, "EQMSFT missing bytecode");
        assertGt(EQMU.code.length, 0, "EQMU missing bytecode");
        assertGt(XAUT0.code.length, 0, "XAUt0 missing bytecode");
        assertGt(UETH.code.length, 0, "UETH missing bytecode");
        assertGt(EQNVDA.code.length, 0, "EQNVDA missing bytecode");
        assertGt(EQANT.code.length, 0, "EQANT missing bytecode");
        assertGt(EQSPY.code.length, 0, "EQSPY missing bytecode");
        assertGt(EQQQQ.code.length, 0, "EQQQQ missing bytecode");

        assertEq(IERC20Metadata(WHYPE).decimals(), 18);
        assertEq(IERC20Metadata(KNTQ).decimals(), 18);
        assertEq(IERC20Metadata(USDC).decimals(), 6);
        assertEq(IERC20Metadata(KHYPE).decimals(), 18);
        assertEq(IERC20Metadata(WNVDAX).decimals(), 18);
        assertEq(IERC20Metadata(EQSPCX).decimals(), 8);
        assertEq(IERC20Metadata(EQTSLA).decimals(), 8);
        assertEq(IERC20Metadata(WSPYX).decimals(), 18);
        assertEq(IERC20Metadata(WQQQX).decimals(), 18);
        assertEq(IERC20Metadata(UBTC).decimals(), 8);
        assertEq(IERC20Metadata(EQAAPL).decimals(), 8);
        assertEq(IERC20Metadata(EQAMZN).decimals(), 8);
        assertEq(IERC20Metadata(EQGOOG).decimals(), 8);
        assertEq(IERC20Metadata(EQMETA).decimals(), 8);
        assertEq(IERC20Metadata(EQMSFT).decimals(), 8);
        assertEq(IERC20Metadata(EQMU).decimals(), 8);
        assertEq(IERC20Metadata(XAUT0).decimals(), 6);
        assertEq(IERC20Metadata(UETH).decimals(), 18);
        assertEq(IERC20Metadata(EQNVDA).decimals(), 8);
        assertEq(IERC20Metadata(EQANT).decimals(), 8);
        assertEq(IERC20Metadata(EQSPY).decimals(), 8);
        assertEq(IERC20Metadata(EQQQQ).decimals(), 8);
    }

    function test_montraProtocolRegistryLiveSelectorsAndAdapterRequirement() public view {
        IMontraProtocolDirectory dir = IMontraProtocolDirectory(MONTRA_PROTOCOL_REGISTRY);

        // Live 0xF1E2...2aa7 is Montra's Protocol Directory (key-value contract registry, not a token registry).
        assertEq(dir.get(dir.POOL_MANAGER()), POOL_MANAGER, "Montra POOL_MANAGER mismatch");
        address montraFactory = dir.get(dir.FACTORY());
        address montraLens = dir.get(dir.LENS());
        address montraQuoteRegistry = dir.get(dir.QUOTE_REGISTRY());
        assertGt(montraFactory.code.length, 0, "Montra factory missing bytecode");
        assertGt(montraLens.code.length, 0, "Montra lens missing bytecode");
        assertGt(montraQuoteRegistry.code.length, 0, "Montra quote registry missing bytecode");

        address[] memory montraHooks = dir.hooks();
        assertGt(montraHooks.length, 0, "Montra hooks list empty");
        assertTrue(dir.isKnownHook(montraHooks[0]), "Montra primary hook not marked known");

        // Confirm raw 0xF1E2...2aa7 does NOT expose IMontraRegistry.isRegistered(address) (selector 0xc3c5a547).
        // Mainnet CTO launches therefore require an IMontraRegistry adapter contract at deployment time.
        (bool ok,) = MONTRA_PROTOCOL_REGISTRY.staticcall(abi.encodeCall(IMontraRegistry.isRegistered, (USDC)));
        assertFalse(ok, "expected raw Montra Protocol Directory to revert on isRegistered(address)");
    }

    struct ForkStack {
        AssetRegistry registry;
        ReferralVault referralVault;
        SocialFeeVault socialFeeVault;
        HardAssetFiller filler;
        HardAssetDividendVault dividendVault;
        DailyArena dailyArena;
        PourBuybackVault pourBuybackVault;
        MemeToken memeImpl;
        LaunchHook hook;
        ZapRouter zapRouter;
        MontraRegistryAdapter montraAdapter;
        LaunchFactory factory;
    }

    function test_montraRegistryAdapterLiveElysiumVerification() public {
        ForkStack memory s = _deployForkStack();
        IMontraProtocolDirectory dir = IMontraProtocolDirectory(MONTRA_PROTOCOL_REGISTRY);

        // 1. Live lens resolution against canonical Montra Protocol Directory.
        address resolvedLens = s.montraAdapter.resolveLens();
        assertEq(resolvedLens, dir.get(dir.LENS()), "resolved lens mismatch");
        assertGt(resolvedLens.code.length, 0, "resolved lens missing bytecode");

        // 2. Real live Montra tokens verify true with valid sorted PoolKeys and known Montra hooks.
        address[2] memory montraTokens = [MONTRA_METAKID, MONTRA_LIQUITITTY];
        for (uint256 i; i < montraTokens.length; ++i) {
            address origin = montraTokens[i];
            assertTrue(s.montraAdapter.isRegistered(origin), "expected live Montra token registered");
            (bool registered, PoolKey memory key) = s.montraAdapter.getMontraPoolKey(origin);
            assertTrue(registered, "getMontraPoolKey must return true");
            address c0 = Currency.unwrap(key.currency0);
            address c1 = Currency.unwrap(key.currency1);
            assertTrue(c0 == origin || c1 == origin, "PoolKey must reference Montra token");
            assertTrue(c0 < c1, "PoolKey currencies must be strictly sorted");
            assertTrue(dir.isKnownHook(address(key.hooks)), "PoolKey hook must be known Montra hook");
        }

        // 3. Non-Montra tokens, precompiles, and address(0) return false without reverting.
        address[5] memory nonMontra = [USDC, WHYPE, WNVDAX, address(1), address(0)];
        for (uint256 i; i < nonMontra.length; ++i) {
            assertFalse(s.montraAdapter.isRegistered(nonMontra[i]), "expected non-Montra address unregistered");
        }

        address[] memory batch = new address[](7);
        batch[0] = MONTRA_METAKID;
        batch[1] = USDC;
        batch[2] = MONTRA_LIQUITITTY;
        batch[3] = WHYPE;
        batch[4] = WNVDAX;
        batch[5] = address(1);
        batch[6] = address(0);
        bool[] memory batchResults = s.montraAdapter.isRegisteredBatch(batch);
        assertTrue(batchResults[0] && !batchResults[1] && batchResults[2] && !batchResults[3]);
        assertTrue(!batchResults[4] && !batchResults[5] && !batchResults[6]);

        // 4. Live CTO LaunchFactory.launch verification using MontraRegistryAdapter.
        vm.deal(creator, 10 ether);
        SplitRecipient[] memory splits = new SplitRecipient[](1);
        splits[0] = SplitRecipient({account: creator, bps: 10_000});

        (bytes32 salt1,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 1);
        LaunchParams memory spoofParams = LaunchParams({
            name: "Spoof CTO",
            symbol: "SCTO",
            quoteAsset: address(0),
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.TEAM_CTO_SPLIT,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0),
            teamSplits: splits,
            ctoOriginAddress: USDC,
            userSalt: salt1,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });

        vm.prank(creator);
        vm.expectRevert(PourErrors.InvalidMontraOrigin.selector);
        s.factory.launch(spoofParams);

        LaunchParams memory ctoParams = spoofParams;
        ctoParams.name = "Metakid CTO";
        ctoParams.symbol = "MKCTO";
        ctoParams.ctoOriginAddress = MONTRA_METAKID;

        vm.prank(creator);
        (address ctoToken, bytes32 rawPoolId) = s.factory.launch(ctoParams);

        (,,,,,,, bool isCto,,,,) = s.hook.poolConfigs(PoolId.wrap(rawPoolId));
        assertTrue(isCto, "LaunchHook poolConfig must mark isCto true");
        assertEq(s.factory.tokenCtoOrigin(ctoToken), MONTRA_METAKID, "tokenCtoOrigin mismatch");
        assertTrue(s.factory.ctoUsed(MONTRA_METAKID), "ctoUsed must mark origin claimed");

        (bytes32 salt2,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 500_000);
        LaunchParams memory duplicateParams = ctoParams;
        duplicateParams.userSalt = salt2;

        vm.prank(creator);
        vm.expectRevert(PourErrors.CtoAlreadyClaimed.selector);
        s.factory.launch(duplicateParams);
    }

    function test_montraRegistryAdapterPreAndPostDec12LaunchWith() public {
        ForkStack memory s = _deployForkStack();
        IMontraProtocolDirectory dir = IMontraProtocolDirectory(MONTRA_PROTOCOL_REGISTRY);

        assertEq(dir.get(dir.FACTORY()), MONTRA_FACTORY_V2, "Montra factory mismatch");
        address resolvedLens = s.montraAdapter.resolveLens();
        assertEq(resolvedLens, dir.get(dir.LENS()), "resolved lens mismatch");
        assertGt(resolvedLens.code.length, 0, "resolved lens missing bytecode");

        address[2] memory origins = [MONTRA_PRE_DEC12_CALLOUT, MONTRA_POST_DEC12_ACHI];
        for (uint256 i; i < origins.length; ++i) {
            address origin = origins[i];
            assertTrue(s.montraAdapter.isRegistered(origin), "expected Montra origin registered");
            (bool registered, PoolKey memory key) = s.montraAdapter.getMontraPoolKey(origin);
            assertTrue(registered, "getMontraPoolKey must return true");
            address c0 = Currency.unwrap(key.currency0);
            address c1 = Currency.unwrap(key.currency1);
            assertTrue(c0 == origin || c1 == origin, "PoolKey must contain origin token");
            assertTrue(c0 < c1, "PoolKey currencies must be sorted");
            assertTrue(dir.isKnownHook(address(key.hooks)), "PoolKey hook must be known Montra hook");
        }

        assertFalse(s.montraAdapter.isRegistered(USDC), "non-Montra token must return false");
        (bool usdcReg,) = s.montraAdapter.getMontraPoolKey(USDC);
        assertFalse(usdcReg, "non-Montra getMontraPoolKey must return false");

        // Verify CTO relaunch works on-chain for the post-12-Dec launchWith token.
        vm.deal(creator, 10 ether);
        SplitRecipient[] memory splits = new SplitRecipient[](1);
        splits[0] = SplitRecipient({account: creator, bps: 10_000});
        (bytes32 salt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 1);

        vm.prank(creator);
        (address ctoToken, bytes32 rawPoolId) = s.factory
            .launch(
                LaunchParams({
                    name: "Achi CTO",
                    symbol: "ACTO",
                    quoteAsset: address(0),
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.TEAM_CTO_SPLIT,
                    dividendRewardAsset: address(0),
                    xHandleHash: bytes32(0),
                    teamSplits: splits,
                    ctoOriginAddress: MONTRA_POST_DEC12_ACHI,
                    userSalt: salt,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );

        (,,,,,,, bool isCto,,,,) = s.hook.poolConfigs(PoolId.wrap(rawPoolId));
        assertTrue(isCto, "post-Dec-12 CTO launch must set isCto");
        assertEq(s.factory.tokenCtoOrigin(ctoToken), MONTRA_POST_DEC12_ACHI, "tokenCtoOrigin mismatch");
        assertTrue(s.factory.ctoUsed(MONTRA_POST_DEC12_ACHI), "ctoUsed must be marked");
    }

    function test_fullPourStackEndToEndOnLiveElysiumPoolManager() public {
        ForkStack memory s = _deployForkStack();
        LaunchHook hook = s.hook;
        LaunchFactory factory = s.factory;
        ZapRouter zapRouter = s.zapRouter;
        ReferralVault referralVault = s.referralVault;
        DailyArena dailyArena = s.dailyArena;
        HardAssetDividendVault dividendVault = s.dividendVault;

        vm.deal(creator, 100 ether);
        vm.deal(trader, 100 ether);

        // Launch a real 0x...901d vanity token paying wNVDAx Hard-Asset Dividends with atomic devBuy.
        (bytes32 userSalt, address predictedToken) = _mineClientSalt(address(s.memeImpl), address(factory), creator, 1);
        LaunchParams memory params = LaunchParams({
            name: "Elysium Nvidia",
            symbol: "ENVDA",
            quoteAsset: address(0),
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
            dividendRewardAsset: WNVDAX,
            xHandleHash: bytes32(0),
            teamSplits: new SplitRecipient[](0),
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 2 ether,
            minDevTokensOut: 1
        });

        vm.prank(creator);
        (address token, bytes32 rawPoolId) = factory.launch{value: 2 ether}(params);
        PoolId poolId = PoolId.wrap(rawPoolId);

        assertEq(token, predictedToken, "vanity token address mismatch");
        assertEq(uint256(uint160(token)) & 0xffff, 0x901d, "vanity suffix 0x901d mismatch");
        assertGt(IERC20(token).balanceOf(creator), 0, "devBuy must deliver tokens");
        assertEq(address(factory).balance, 0, "factory must hold 0 HYPE");
        assertEq(IERC20(token).balanceOf(address(factory)), 0, "factory must hold 0 tokens");

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        uint256 epoch = dailyArena.currentEpoch();
        uint256 buyIn = 5 ether;

        // Real ZapRouter.buyExactHype on live Elysium PoolManager with referrer.
        vm.prank(trader, trader);
        uint256 memeOut = zapRouter.buyExactHype{value: buyIn}(key, 1, referrer, 0, block.timestamp + 60);
        assertGt(memeOut, 0, "buyExactHype must deliver meme tokens");
        assertEq(IERC20(token).balanceOf(trader), memeOut);

        if (hook.pendingReferralFees(referrer, address(0)) > 0) {
            hook.flushReferralFees(referrer, address(0));
        }
        uint256 expectedBuyRef = (buyIn * 10) / 10_000;
        assertEq(referralVault.claimable(referrer, address(0)), expectedBuyRef, "referrer must receive exact 10 bps");

        if (hook.pendingArenaPot(epoch) > 0) {
            hook.flushArenaPot(epoch);
        }
        uint256 arenaFeesAfterBuy = dailyArena.epochTokenFees(epoch, token);
        assertGt(arenaFeesAfterBuy, 0, "DailyArena must record protocol fees");
        assertGe(dailyArena.epochTokenUniqueBuyers(epoch, token), 1, "DailyArena must count unique buyer");
        assertEq(dailyArena.epochRefUniqueUsers(epoch, referrer), 1, "DailyArena must count unique referred buyer");
        assertGt(dailyArena.epochPot(epoch), 0, "DailyArena must accrue HYPE pot");

        // Real ZapRouter.sellExactMeme on live Elysium PoolManager with referrer.
        uint256 sellIn = memeOut / 2;
        uint256 traderHypeBefore = trader.balance;
        uint256 refBeforeSell = referralVault.claimable(referrer, address(0));

        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), sellIn);
        uint256 hypeOut = zapRouter.sellExactMeme(key, sellIn, 1, referrer, false, 0, block.timestamp + 60);
        vm.stopPrank();

        assertGt(hypeOut, 0, "sellExactMeme must return native HYPE");
        assertEq(trader.balance - traderHypeBefore, hypeOut);

        if (hook.pendingReferralFees(referrer, address(0)) > 0) {
            hook.flushReferralFees(referrer, address(0));
        }
        assertGt(referralVault.claimable(referrer, address(0)), refBeforeSell, "sell must credit 10 bps referral");
        assertGt(dailyArena.epochTokenFees(epoch, token), arenaFeesAfterBuy, "sell must record arena fees");

        if (hook.pendingPoolCreatorFees(poolId) > 0) {
            hook.flushPoolCreatorFees(poolId);
        }
        (address quoteAsset, address rewardAsset,,, uint256 pendingQuote,,,,, bool registered) =
            dividendVault.tokenStates(token);
        assertTrue(registered, "token must be registered in dividendVault");
        assertEq(quoteAsset, address(0), "quoteAsset must be native HYPE");
        assertEq(rewardAsset, WNVDAX, "rewardAsset must be wNVDAx");
        assertGt(pendingQuote, 0, "dividendVault must hold accrued HYPE ready for conversion");
        assertGe(address(dividendVault).balance, pendingQuote, "dividendVault HYPE balance must cover pendingQuote");

        assertEq(address(zapRouter).balance, 0, "ZapRouter must hold 0 stranded HYPE");
        assertEq(IERC20(token).balanceOf(address(zapRouter)), 0, "ZapRouter must hold 0 stranded MemeToken");

        // Verify PourLens reads live Elysium PoolManager.extsload state, dividends, and protocol telemetry.
        PourLens lens = new PourLens(
            POOL_MANAGER,
            address(s.registry),
            address(factory),
            address(hook),
            address(dividendVault),
            address(s.socialFeeVault),
            address(referralVault),
            address(dailyArena),
            address(s.pourBuybackVault)
        );

        PourLens.TokenOverview memory ov = lens.getTokenOverview(token);
        assertTrue(ov.exists, "PourLens must see launched pool");
        assertEq(ov.poolId, rawPoolId, "PourLens poolId mismatch");
        assertGt(ov.sqrtPriceX96, 0, "PourLens live sqrtPriceX96 must be positive");
        assertGt(ov.liquidity, 0, "PourLens live liquidity must be positive");
        assertEq(ov.effectiveBuyFeeBps, 200, "PourLens effective fee mismatch");
        assertTrue(ov.dividend.registered, "PourLens dividend registered mismatch");
        assertEq(ov.dividend.pendingQuote, pendingQuote, "PourLens pendingQuote mismatch");

        address[] memory quoteAssets = new address[](1);
        quoteAssets[0] = address(0);
        PourLens.ProtocolSnapshot memory protocolSnap = lens.getProtocolSnapshot(quoteAssets);
        assertEq(protocolSnap.totalLaunches, 1, "PourLens totalLaunches mismatch");
        assertGt(protocolSnap.currentEpochPot, 0, "PourLens currentEpochPot must be positive");
        assertGt(protocolSnap.quoteBalances[0].referralTotalUnclaimed, 0, "PourLens referralTotalUnclaimed mismatch");
    }

    function test_kntqQuoteLaunchAndZapBuySellOnLiveElysiumFork() public {
        ForkStack memory s = _deployForkStack();

        vm.prank(governance);
        s.registry
            .setAssetConfig(
                KNTQ,
                AssetConfig({
                    directQuoteEnabled: true,
                    dividendRewardEnabled: true,
                    startTick: 111_200,
                    lpRangeTicks: 49_600,
                    maxImpactBps: 300,
                    cooldownSeconds: 300,
                    minConvertAmount: 30 ether,
                    maxClipQuote: 3500 ether,
                    twapPool: address(0),
                    v3FeeTier: 3000
                })
            );

        vm.deal(creator, 10 ether);
        vm.deal(trader, 10 ether);

        (bytes32 userSalt, address predictedToken) =
            _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 1);
        LaunchParams memory params = LaunchParams({
            name: "Kinetiq Gold",
            symbol: "KGOLD",
            quoteAsset: KNTQ,
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0),
            teamSplits: new SplitRecipient[](0),
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });

        vm.prank(creator);
        (address token, bytes32 rawPoolId) = s.factory.launch(params);
        PoolId poolId = PoolId.wrap(rawPoolId);

        assertEq(token, predictedToken, "KNTQ-quoted vanity token address mismatch");
        assertEq(uint256(uint160(token)) & 0xffff, 0x901d, "KNTQ-quoted vanity suffix mismatch");

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        // 1-click buy via native HYPE -> live V4 HYPE/KNTQ (fee=3000) -> KNTQ/KGOLD POUR pool.
        vm.prank(trader, trader);
        uint256 memeOut = s.zapRouter.buyExactHype{value: 2 ether}(key, 1, referrer, 3000, block.timestamp + 60);
        assertGt(memeOut, 0, "Zap buy on KNTQ-quoted pool must deliver tokens");
        assertEq(IERC20(token).balanceOf(trader), memeOut);

        if (s.hook.pendingReferralFees(referrer, KNTQ) > 0) {
            s.hook.flushReferralFees(referrer, KNTQ);
        }
        assertGt(s.referralVault.claimable(referrer, KNTQ), 0, "referrer must accrue KNTQ fee kickback");

        // 1-click sell half back to native HYPE via live V4 HYPE/KNTQ pool.
        uint256 sellToHype = memeOut / 3;
        uint256 traderHypeBefore = trader.balance;
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(s.zapRouter), sellToHype);
        uint256 hypeOut = s.zapRouter.sellExactMeme(key, sellToHype, 1, referrer, false, 3000, block.timestamp + 60);
        vm.stopPrank();
        assertGt(hypeOut, 0, "Zap sell to native HYPE must succeed");
        assertEq(trader.balance - traderHypeBefore, hypeOut);

        // 1-click sell with keepQuote=true delivers KNTQ directly.
        uint256 sellToKntq = memeOut / 3;
        uint256 traderKntqBefore = IERC20(KNTQ).balanceOf(trader);
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(s.zapRouter), sellToKntq);
        uint256 kntqOut = s.zapRouter.sellExactMeme(key, sellToKntq, 1, referrer, true, 3000, block.timestamp + 60);
        vm.stopPrank();
        assertGt(kntqOut, 0, "Zap sell with keepQuote=true must deliver KNTQ");
        assertEq(IERC20(KNTQ).balanceOf(trader) - traderKntqBefore, kntqOut);

        assertEq(address(s.zapRouter).balance, 0, "ZapRouter must hold 0 stranded HYPE");
        assertEq(IERC20(KNTQ).balanceOf(address(s.zapRouter)), 0, "ZapRouter must hold 0 stranded KNTQ");
        assertEq(IERC20(token).balanceOf(address(s.zapRouter)), 0, "ZapRouter must hold 0 stranded MemeToken");
    }

    function test_goldXaut0DividendVaultAndHardAssetFillerOnLiveElysiumFork() public {
        ForkStack memory s = _deployForkStack();

        vm.startPrank(governance);
        s.registry
            .setAssetConfig(
                XAUT0,
                AssetConfig({
                    directQuoteEnabled: false,
                    dividendRewardEnabled: true,
                    startTick: 0,
                    lpRangeTicks: 0,
                    maxImpactBps: 300,
                    cooldownSeconds: 300,
                    minConvertAmount: 1e3,
                    maxClipQuote: 2e6,
                    twapPool: address(0),
                    v3FeeTier: 0
                })
            );
        s.filler.setRateBounds(address(0), XAUT0, 500, 500_000);
        vm.stopPrank();

        // Out-of-bounds keeper rate must revert; bounded rate succeeds.
        vm.startPrank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        s.filler.setRate(address(0), XAUT0, 1_000_000, 3600, 50);
        s.filler.setRate(address(0), XAUT0, 10_000, 3600, 50);
        vm.stopPrank();

        // Fund HardAssetFiller with real XAUt0 storage balance on the live Elysium fork.
        deal(XAUT0, address(s.filler), 10e6);
        assertEq(IERC20(XAUT0).balanceOf(address(s.filler)), 10e6, "XAUt0 filler inventory mismatch");

        vm.deal(creator, 10 ether);
        vm.deal(trader, 10 ether);

        (bytes32 userSalt, address predictedToken) =
            _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 1);
        LaunchParams memory params = LaunchParams({
            name: "Aurelia Gold",
            symbol: "AGOLD",
            quoteAsset: address(0),
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
            dividendRewardAsset: XAUT0,
            xHandleHash: bytes32(0),
            teamSplits: new SplitRecipient[](0),
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });

        vm.prank(creator);
        (address token, bytes32 rawPoolId) = s.factory.launch(params);
        PoolId poolId = PoolId.wrap(rawPoolId);
        assertEq(token, predictedToken, "XAUt0 dividend vanity token mismatch");

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        vm.prank(trader, trader);
        uint256 memeOut = s.zapRouter.buyExactHype{value: 5 ether}(key, 1, address(0), 0, block.timestamp + 60);
        assertGt(memeOut, 0, "Zap buy on XAUt0 dividend token must succeed");

        if (s.hook.pendingPoolCreatorFees(poolId) > 0) {
            s.hook.flushPoolCreatorFees(poolId);
        }
        (address quoteAsset, address rewardAsset,,, uint256 pendingQuote,,,,, bool registered) =
            s.dividendVault.tokenStates(token);
        assertTrue(registered, "token must be registered in dividendVault");
        assertEq(quoteAsset, address(0), "quoteAsset must be HYPE");
        assertEq(rewardAsset, XAUT0, "rewardAsset must be XAUt0");
        assertGt(pendingQuote, 0, "dividendVault must hold pending HYPE fees");

        uint256 treasuryHypeBefore = treasury.balance;
        uint256 vaultGoldBefore = IERC20(XAUT0).balanceOf(address(s.dividendVault));
        vm.prank(keeper);
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60, true);
        uint256 xautReceived = IERC20(XAUT0).balanceOf(address(s.dividendVault)) - vaultGoldBefore;
        assertGt(xautReceived, 0, "HardAssetFiller must deliver XAUt0");
        assertEq(treasury.balance - treasuryHypeBefore, pendingQuote, "Treasury must receive HYPE quote proceeds");

        // Warp past the 6h dividend linear stream so the holder claims full XAUt0 payout.
        vm.warp(block.timestamp + 6 hours + 1);
        uint256 claimableGold = s.dividendVault.pendingReward(token, trader);
        assertGt(claimableGold, 0, "trader must have claimable XAUt0 dividends");

        uint256 traderGoldBefore = IERC20(XAUT0).balanceOf(trader);
        vm.prank(trader);
        s.dividendVault.claim(token);
        assertEq(IERC20(XAUT0).balanceOf(trader) - traderGoldBefore, claimableGold, "trader must receive real XAUt0");
    }

    bytes32 internal constant V4_HYPE_USDC_POOL_ID = 0xb3032695ffb0a66e6342876dd2386835471466cb2bb70f341947d98a69e265cc;

    struct RewardAssetCheck {
        address asset;
        uint8 expectedDecimals;
        int24 v4TickSpacing;
        address v4Hook;
        bytes32 expectedV4PoolId;
        uint256 fillerInventory;
        uint256 minRateE18;
        uint256 maxRateE18;
        uint256 usdcMinRateE18;
        uint256 usdcMaxRateE18;
    }

    function test_fiveNewTier3HardAssetsDecimalsV4PoolStateAndRewardConversionOnLiveElysiumFork() public {
        ForkStack memory s = _deployForkStack();
        DeployPour deploy = new DeployPour();
        bytes32 hypeSlot = keccak256(abi.encode(V4_HYPE_USDC_POOL_ID, uint256(6)));
        uint160 sqrtPriceHypeX96 = uint160(uint256(IPoolManager(POOL_MANAGER).extsload(hypeSlot)));
        assertGt(sqrtPriceHypeX96, 0, "V4 HYPE/USDC pool uninitialized");

        RewardAssetCheck[5] memory checks = [
            RewardAssetCheck({
                asset: UETH,
                expectedDecimals: 18,
                v4TickSpacing: 10,
                v4Hook: 0x92D6C4edA4cf5aA1e1D41A997b45D853F26CFDE3,
                expectedV4PoolId: 0xb265a59bfb53b9e6813bff1264eb6c1d98b57ed8e48b10b3458bdf4511f3e576,
                fillerInventory: 2 ether,
                minRateE18: deploy.UETH_HYPE_MIN_RATE_E18(),
                maxRateE18: deploy.UETH_HYPE_MAX_RATE_E18(),
                usdcMinRateE18: deploy.UETH_USDC_MIN_RATE_E18(),
                usdcMaxRateE18: deploy.UETH_USDC_MAX_RATE_E18()
            }),
            RewardAssetCheck({
                asset: EQNVDA,
                expectedDecimals: 8,
                v4TickSpacing: 50,
                v4Hook: 0x005a4e0Cbf74C3f02f112143B3d04f175833bDe3,
                expectedV4PoolId: 0xf07e9062c064d8631f8e2eb89a5070b0775e13a4ad859f6692c77ccecc1fb082,
                fillerInventory: 100e8,
                minRateE18: deploy.EQNVDA_HYPE_MIN_RATE_E18(),
                maxRateE18: deploy.EQNVDA_HYPE_MAX_RATE_E18(),
                usdcMinRateE18: deploy.EQNVDA_USDC_MIN_RATE_E18(),
                usdcMaxRateE18: deploy.EQNVDA_USDC_MAX_RATE_E18()
            }),
            RewardAssetCheck({
                asset: EQANT,
                expectedDecimals: 8,
                v4TickSpacing: 50,
                v4Hook: 0x2Ee5c05815C88f837864E7831B3AdF9680fD3dE3,
                expectedV4PoolId: 0xca649062a508eee68b5ddd7719ddbcb331cf74013c29e4ada5b0dcef43dc0228,
                fillerInventory: 100e8,
                minRateE18: deploy.EQANT_HYPE_MIN_RATE_E18(),
                maxRateE18: deploy.EQANT_HYPE_MAX_RATE_E18(),
                usdcMinRateE18: deploy.EQANT_USDC_MIN_RATE_E18(),
                usdcMaxRateE18: deploy.EQANT_USDC_MAX_RATE_E18()
            }),
            RewardAssetCheck({
                asset: EQSPY,
                expectedDecimals: 8,
                v4TickSpacing: 50,
                v4Hook: 0xE02b5cB1176030D9b1d449276d78a88A34957dE3,
                expectedV4PoolId: 0x27576f28e206d5d4df94ad64acf57fdaeea5e4353b35766f0b73bc54c7220517,
                fillerInventory: 50e8,
                minRateE18: deploy.EQSPY_HYPE_MIN_RATE_E18(),
                maxRateE18: deploy.EQSPY_HYPE_MAX_RATE_E18(),
                usdcMinRateE18: deploy.EQSPY_USDC_MIN_RATE_E18(),
                usdcMaxRateE18: deploy.EQSPY_USDC_MAX_RATE_E18()
            }),
            RewardAssetCheck({
                asset: EQQQQ,
                expectedDecimals: 8,
                v4TickSpacing: 50,
                v4Hook: 0xa8ADD739ae797D29f9D099638C899D1Ea4E93DE3,
                expectedV4PoolId: 0x4231a7abbd74ac27469c60e639b3e3487bf735c2f25af51ca5f0ca7d55a0c150,
                fillerInventory: 50e8,
                minRateE18: deploy.EQQQQ_HYPE_MIN_RATE_E18(),
                maxRateE18: deploy.EQQQQ_HYPE_MAX_RATE_E18(),
                usdcMinRateE18: deploy.EQQQQ_USDC_MIN_RATE_E18(),
                usdcMaxRateE18: deploy.EQQQQ_USDC_MAX_RATE_E18()
            })
        ];

        vm.deal(creator, 50 ether);
        vm.deal(trader, 50 ether);

        for (uint256 i; i < checks.length; ++i) {
            _verifyTier3RewardAsset(s, checks[i], sqrtPriceHypeX96, i);
        }
    }

    function _verifyTier3RewardAsset(ForkStack memory s, RewardAssetCheck memory c, uint160 sqrtPriceHypeX96, uint256 i)
        internal
    {
        uint24 dynamicFeeFlag = 0x800000;

        // 1. Verify live ERC-20 bytecode and exact on-chain decimals.
        assertGt(c.asset.code.length, 0, "reward asset missing bytecode");
        uint8 dec = IERC20Metadata(c.asset).decimals();
        assertEq(dec, c.expectedDecimals, "reward asset decimals mismatch");

        // 2. Verify live Uniswap V4 PoolKey (dynamic fee 0x800000 + hook) matches PoolId and holds active liquidity.
        PoolKey memory v4Key = PoolKey({
            currency0: Currency.wrap(c.asset < USDC ? c.asset : USDC),
            currency1: Currency.wrap(c.asset < USDC ? USDC : c.asset),
            fee: dynamicFeeFlag,
            tickSpacing: c.v4TickSpacing,
            hooks: IHooks(c.v4Hook)
        });
        assertEq(PoolId.unwrap(v4Key.toId()), c.expectedV4PoolId, "V4 PoolKey hash mismatch");
        bytes32 stateSlot = keccak256(abi.encode(c.expectedV4PoolId, uint256(6)));
        uint160 sqrtPriceX96 = uint160(uint256(IPoolManager(POOL_MANAGER).extsload(stateSlot)));
        uint128 v4Liq = uint128(uint256(IPoolManager(POOL_MANAGER).extsload(bytes32(uint256(stateSlot) + 3))));
        assertGt(sqrtPriceX96, 0, "V4 pool uninitialized");
        assertGt(v4Liq, 0, "V4 pool liquidity zero");

        // Derive live spot HYPE -> asset and USDC -> asset rates from live V4 sqrtPriceX96 values.
        uint256 assetPriceSq = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
        uint256 spotRateE18 = FullMath.mulDiv(1e18, uint256(sqrtPriceHypeX96) * uint256(sqrtPriceHypeX96), assetPriceSq);
        assertGe(spotRateE18, c.minRateE18, "live spot HYPE rate below DeployPour min bound");
        assertLe(spotRateE18, c.maxRateE18, "live spot HYPE rate above DeployPour max bound");

        uint256 spotUsdcRateE18 = FullMath.mulDiv(1e18, uint256(1) << 192, assetPriceSq);
        assertGe(spotUsdcRateE18, c.usdcMinRateE18, "live spot USDC rate below DeployPour min bound");
        assertLe(spotUsdcRateE18, c.usdcMaxRateE18, "live spot USDC rate above DeployPour max bound");

        // 3. Seed AssetRegistry and HardAssetFiller using DeployPour canonical HYPE and USDC rate bounds.
        vm.startPrank(governance);
        s.registry
            .setAssetConfig(
                c.asset,
                AssetConfig({
                    directQuoteEnabled: false,
                    dividendRewardEnabled: true,
                    startTick: 0,
                    lpRangeTicks: 0,
                    maxImpactBps: 300,
                    cooldownSeconds: 300,
                    minConvertAmount: c.expectedDecimals == 18 ? 0.01 ether : 1e6,
                    maxClipQuote: c.expectedDecimals == 18 ? 10 ether : 100e8,
                    twapPool: address(0),
                    v3FeeTier: 0
                })
            );
        s.filler.setRateBounds(address(0), c.asset, c.minRateE18, c.maxRateE18);
        s.filler.setRateBounds(USDC, c.asset, c.usdcMinRateE18, c.usdcMaxRateE18);
        vm.stopPrank();

        vm.startPrank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        s.filler.setRate(address(0), c.asset, c.maxRateE18 + 1, 3600, 50);
        s.filler.setRate(address(0), c.asset, spotRateE18, 3600, 50);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        s.filler.setRate(USDC, c.asset, c.usdcMaxRateE18 + 1, 3600, 50);
        s.filler.setRate(USDC, c.asset, spotUsdcRateE18, 3600, 50);
        vm.stopPrank();
        deal(c.asset, address(s.filler), c.fillerInventory);

        // 4. Launch a 0x...901d token paying this reward asset and run 1 real buy + conversion + claim.
        (bytes32 userSalt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, (i + 1) * 500_000);
        string memory sym = IERC20Metadata(c.asset).symbol();
        string memory tokenName = string.concat("HardAsset ", sym);
        string memory tokenSymbol = string.concat("HA", vm.toString(i));
        vm.prank(creator);
        (address token, bytes32 rawPoolId) = s.factory
            .launch(
                LaunchParams({
                    name: tokenName,
                    symbol: tokenSymbol,
                    quoteAsset: address(0),
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                    dividendRewardAsset: c.asset,
                    xHandleHash: bytes32(0),
                    teamSplits: new SplitRecipient[](0),
                    ctoOriginAddress: address(0),
                    userSalt: userSalt,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );
        PoolId poolId = PoolId.wrap(rawPoolId);
        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        vm.prank(trader, trader);
        uint256 memeOut = s.zapRouter.buyExactHype{value: 4 ether}(key, 1, address(0), 0, block.timestamp + 60);
        assertGt(memeOut, 0, "Zap buy failed");

        if (s.hook.pendingPoolCreatorFees(poolId) > 0) {
            s.hook.flushPoolCreatorFees(poolId);
        }
        (,,,, uint256 pendingQuote,,,,,) = s.dividendVault.tokenStates(token);
        assertGt(pendingQuote, 0, "pendingQuote zero");

        // Confirm SwapRouter02 (V3) path reverts because no active V3 route exists (live pools are V4 dynamic-fee).
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60, false);

        // Execute live reward conversion via HardAssetFiller and verify holder claim.
        uint256 vaultBalBefore = IERC20(c.asset).balanceOf(address(s.dividendVault));
        vm.prank(keeper);
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60, true);
        uint256 vaultBalAfter = IERC20(c.asset).balanceOf(address(s.dividendVault));
        uint256 received = vaultBalAfter - vaultBalBefore;
        assertGt(received, 0, "filler conversion delivered zero reward");

        skip(6 hours + 1);
        uint256 claimable = s.dividendVault.pendingReward(token, trader);
        assertGt(claimable, 0, "holder pendingReward zero");

        uint256 traderBefore = IERC20(c.asset).balanceOf(trader);
        vm.prank(trader);
        s.dividendVault.claim(token);
        uint256 traderAfter = IERC20(c.asset).balanceOf(trader);
        assertEq(traderAfter - traderBefore, claimable, "claimed reward mismatch");
        console2.log(sym, dec, received, claimable);
    }

    struct ExtendedRouteSpotCheck {
        address asset;
        address v4Quote;
        bytes32 v4PoolId;
        uint256 hypeMinRateE18;
        uint256 hypeMaxRateE18;
        uint256 usdcMinRateE18;
        uint256 usdcMaxRateE18;
    }

    function test_ubtcAndExtendedDividendAssetsLiveSpotBoundsAndBitcoinClaimOnFork() public {
        ForkStack memory s = _deployForkStack();
        DeployPour deploy = new DeployPour();

        // 1. Verify canonical live V3 WHYPE/USDC (500) pool has code and active liquidity.
        address v3WhypeUsdc = deploy.ELYSIUM_V3_WHYPE_USDC_500();
        assertGt(v3WhypeUsdc.code.length, 0, "V3 WHYPE/USDC pool missing bytecode");
        (bool liqOk, bytes memory liqData) = v3WhypeUsdc.staticcall(abi.encodeWithSignature("liquidity()"));
        assertTrue(liqOk && liqData.length == 32, "V3 liquidity call failed");
        assertGt(abi.decode(liqData, (uint128)), 0, "V3 WHYPE/USDC pool liquidity zero");

        // 2. Read live V4 HYPE/USDC spot price and verify all 14 extended filler assets' live V4 spot rates lie inside DeployPour bounds.
        bytes32 hypeSlot = keccak256(abi.encode(V4_HYPE_USDC_POOL_ID, uint256(6)));
        uint160 sqrtPriceHypeX96 = uint160(uint256(IPoolManager(POOL_MANAGER).extsload(hypeSlot)));
        assertGt(sqrtPriceHypeX96, 0, "V4 HYPE/USDC pool uninitialized");

        ExtendedRouteSpotCheck[14] memory checks = [
            ExtendedRouteSpotCheck(
                UBTC,
                USDC,
                0xbad870841fd23f46b4bf4dd61104de6421a3361eb917a944b46799814c6eaf6c,
                deploy.UBTC_HYPE_MIN_RATE_E18(),
                deploy.UBTC_HYPE_MAX_RATE_E18(),
                deploy.UBTC_USDC_MIN_RATE_E18(),
                deploy.UBTC_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                KNTQ,
                USDC,
                0xc22f862224bc03d2f8c98ab0521571526b9ea5fc2203641faf2301ba9fadfd59,
                deploy.KNTQ_HYPE_MIN_RATE_E18(),
                deploy.KNTQ_HYPE_MAX_RATE_E18(),
                deploy.KNTQ_USDC_MIN_RATE_E18(),
                deploy.KNTQ_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                KHYPE,
                WHYPE,
                0x890fc38d3b7ce4482eaab02250be48f596aec0b60c10f29fa2d1ccf356c3740c,
                deploy.KHYPE_HYPE_MIN_RATE_E18(),
                deploy.KHYPE_HYPE_MAX_RATE_E18(),
                deploy.KHYPE_USDC_MIN_RATE_E18(),
                deploy.KHYPE_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                WNVDAX,
                USDC,
                0x6547eea17cc285cac8310de7e87f41e0b172b8609c17e38fbfd81cd30c81f7bc,
                deploy.WNVDAX_HYPE_MIN_RATE_E18(),
                deploy.WNVDAX_HYPE_MAX_RATE_E18(),
                deploy.WNVDAX_USDC_MIN_RATE_E18(),
                deploy.WNVDAX_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQSPCX,
                USDC,
                0x8933f608cfc472951e481dd4011e00e65506e51c627bfd119de0ac147b795eea,
                deploy.EQSPCX_HYPE_MIN_RATE_E18(),
                deploy.EQSPCX_HYPE_MAX_RATE_E18(),
                deploy.EQSPCX_USDC_MIN_RATE_E18(),
                deploy.EQSPCX_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                WSPYX,
                USDC,
                0x2bd3c32637912a6fa1186cf3e15b205da139dbe3dda0f260a4fc0bfa50cb7d43,
                deploy.WSPYX_HYPE_MIN_RATE_E18(),
                deploy.WSPYX_HYPE_MAX_RATE_E18(),
                deploy.WSPYX_USDC_MIN_RATE_E18(),
                deploy.WSPYX_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQTSLA,
                USDC,
                0xef31eb055aa2690e926370e4c924fca526bc6659883f8758fa0a84057d3485cb,
                deploy.EQTSLA_HYPE_MIN_RATE_E18(),
                deploy.EQTSLA_HYPE_MAX_RATE_E18(),
                deploy.EQTSLA_USDC_MIN_RATE_E18(),
                deploy.EQTSLA_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                WQQQX,
                USDC,
                0xa5b516e939c386139a3abca4ad8abf18b063d20d4339062825f0a4ec7fe0880b,
                deploy.WQQQX_HYPE_MIN_RATE_E18(),
                deploy.WQQQX_HYPE_MAX_RATE_E18(),
                deploy.WQQQX_USDC_MIN_RATE_E18(),
                deploy.WQQQX_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQAAPL,
                USDC,
                0x4fbad8735628d7cc0017f1bc0c7ab465af51499722bcfa7adddc653f7a088a99,
                deploy.EQAAPL_HYPE_MIN_RATE_E18(),
                deploy.EQAAPL_HYPE_MAX_RATE_E18(),
                deploy.EQAAPL_USDC_MIN_RATE_E18(),
                deploy.EQAAPL_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQAMZN,
                USDC,
                0x14b3a25db305ec7ee98f6c490fbd8dd29eedc6b409a9876b18cd583ce3be2b5d,
                deploy.EQAMZN_HYPE_MIN_RATE_E18(),
                deploy.EQAMZN_HYPE_MAX_RATE_E18(),
                deploy.EQAMZN_USDC_MIN_RATE_E18(),
                deploy.EQAMZN_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQGOOG,
                USDC,
                0xc006097cf1406da793492ef72792bef23ae9dca18ba780025856d288c4db7d49,
                deploy.EQGOOG_HYPE_MIN_RATE_E18(),
                deploy.EQGOOG_HYPE_MAX_RATE_E18(),
                deploy.EQGOOG_USDC_MIN_RATE_E18(),
                deploy.EQGOOG_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQMETA,
                USDC,
                0x2b9e6ba3ea34d047e4ea82c864270b652f81c2ce34d57e11788a3da6d8333f0d,
                deploy.EQMETA_HYPE_MIN_RATE_E18(),
                deploy.EQMETA_HYPE_MAX_RATE_E18(),
                deploy.EQMETA_USDC_MIN_RATE_E18(),
                deploy.EQMETA_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQMSFT,
                USDC,
                0x6c518f264432a41de9280b5d6efb4185d1fc00df302f07b8ff5e0def5d3d9938,
                deploy.EQMSFT_HYPE_MIN_RATE_E18(),
                deploy.EQMSFT_HYPE_MAX_RATE_E18(),
                deploy.EQMSFT_USDC_MIN_RATE_E18(),
                deploy.EQMSFT_USDC_MAX_RATE_E18()
            ),
            ExtendedRouteSpotCheck(
                EQMU,
                USDC,
                0xf695bb4c78e9b6bff477e9cb8330abb9de8b82c10fff479c4e80de4c8ad2e9e5,
                deploy.EQMU_HYPE_MIN_RATE_E18(),
                deploy.EQMU_HYPE_MAX_RATE_E18(),
                deploy.EQMU_USDC_MIN_RATE_E18(),
                deploy.EQMU_USDC_MAX_RATE_E18()
            )
        ];

        uint256 ubtcHypeSpotRate;
        for (uint256 i; i < checks.length; ++i) {
            (uint256 spotHype, uint256 spotUsdc) = _assertLiveV4SpotInsideBounds(checks[i], sqrtPriceHypeX96);
            if (checks[i].asset == UBTC) {
                ubtcHypeSpotRate = spotHype;
            }
            assertGt(spotUsdc, 0, "spotUsdc zero");
        }

        // 3. Configure UBTC via HardAssetFiller using DeployPour bounds, launch HYPE/UBTC token, buy, convert, warp 6h, and claim UBTC.
        vm.startPrank(governance);
        s.registry
            .setAssetConfig(
                UBTC,
                AssetConfig({
                    directQuoteEnabled: true,
                    dividendRewardEnabled: true,
                    startTick: 460_000,
                    lpRangeTicks: 49_600,
                    maxImpactBps: 300,
                    cooldownSeconds: 300,
                    minConvertAmount: 1e4,
                    maxClipQuote: 0.05e8,
                    twapPool: address(0),
                    v3FeeTier: 3000
                })
            );
        s.filler.setRateBounds(address(0), UBTC, deploy.UBTC_HYPE_MIN_RATE_E18(), deploy.UBTC_HYPE_MAX_RATE_E18());
        s.filler.setRateBounds(USDC, UBTC, deploy.UBTC_USDC_MIN_RATE_E18(), deploy.UBTC_USDC_MAX_RATE_E18());
        vm.stopPrank();

        vm.prank(keeper);
        s.filler.setRate(address(0), UBTC, ubtcHypeSpotRate, 3600, 50);
        deal(UBTC, address(s.filler), 1e8);

        vm.deal(creator, 10 ether);
        vm.deal(trader, 20 ether);
        (bytes32 userSalt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 777_000);
        vm.prank(creator);
        (address token, bytes32 rawPoolId) = s.factory
            .launch(
                LaunchParams({
                    name: "Bit Cat",
                    symbol: "BTCAT",
                    quoteAsset: address(0),
                    totalFeeBps: 100,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                    dividendRewardAsset: UBTC,
                    xHandleHash: bytes32(0),
                    teamSplits: new SplitRecipient[](0),
                    ctoOriginAddress: address(0),
                    userSalt: userSalt,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );

        PoolId poolId = PoolId.wrap(rawPoolId);
        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 10 ether}(key, 1, address(0), 0, block.timestamp + 60), 0);
        if (s.hook.pendingPoolCreatorFees(poolId) > 0) {
            s.hook.flushPoolCreatorFees(poolId);
        }
        (,,,, uint256 pendingQuote,,,,,) = s.dividendVault.tokenStates(token);
        assertGt(pendingQuote, 0, "pendingQuote zero");

        vm.prank(keeper);
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60, true);

        skip(6 hours + 1);
        uint256 claimableBtc = s.dividendVault.pendingReward(token, trader);
        assertGt(claimableBtc, 0, "claimable UBTC zero");

        uint256 beforeBtc = IERC20(UBTC).balanceOf(trader);
        vm.prank(trader);
        s.dividendVault.claim(token);
        assertEq(IERC20(UBTC).balanceOf(trader) - beforeBtc, claimableBtc, "UBTC claim mismatch");
    }

    function _assertLiveV4SpotInsideBounds(ExtendedRouteSpotCheck memory c, uint160 sqrtPriceHypeX96)
        internal
        view
        returns (uint256 spotHypeRateE18, uint256 spotUsdcRateE18)
    {
        bytes32 stateSlot = keccak256(abi.encode(c.v4PoolId, uint256(6)));
        uint160 sp = uint160(uint256(IPoolManager(POOL_MANAGER).extsload(stateSlot)));
        uint128 liq = uint128(uint256(IPoolManager(POOL_MANAGER).extsload(bytes32(uint256(stateSlot) + 3))));
        assertGt(sp, 0, "V4 pool uninitialized");
        assertGt(liq, 0, "V4 pool liquidity zero");

        uint256 spSq = uint256(sp) * uint256(sp);
        uint256 hypeSpSq = uint256(sqrtPriceHypeX96) * uint256(sqrtPriceHypeX96);
        if (c.v4Quote == WHYPE) {
            // currency0 = asset < WHYPE -> raw_whype / raw_asset = spSq / 2^192 -> raw_asset / raw_whype * 1e18 = 1e18 * 2^192 / spSq
            spotHypeRateE18 = FullMath.mulDiv(1e18, uint256(1) << 192, spSq);
            spotUsdcRateE18 = FullMath.mulDiv(spotHypeRateE18, uint256(1) << 192, hypeSpSq);
        } else if (c.asset < USDC) {
            spotUsdcRateE18 = FullMath.mulDiv(1e18, uint256(1) << 192, spSq);
            spotHypeRateE18 = FullMath.mulDiv(spotUsdcRateE18, hypeSpSq, uint256(1) << 192);
        } else {
            spotUsdcRateE18 = FullMath.mulDiv(1e18, spSq, uint256(1) << 192);
            spotHypeRateE18 = FullMath.mulDiv(spotUsdcRateE18, hypeSpSq, uint256(1) << 192);
        }

        assertGe(spotHypeRateE18, c.hypeMinRateE18, "live HYPE spot below DeployPour min bound");
        assertLe(spotHypeRateE18, c.hypeMaxRateE18, "live HYPE spot above DeployPour max bound");
        assertGe(spotUsdcRateE18, c.usdcMinRateE18, "live USDC spot below DeployPour min bound");
        assertLe(spotUsdcRateE18, c.usdcMaxRateE18, "live USDC spot above DeployPour max bound");
    }

    /// @notice Verifies every asset with `directQuoteEnabled == true` in `DeployPour.s.sol` has a live executable route on Elysium 99901.
    function test_fork_everyDirectQuoteAssetInDeployPourHasExecutableRoute() public {
        DeployPour deploy = new DeployPour();
        (address[] memory assets, AssetConfig[] memory configs) = deploy.canonicalElysiumAssetConfigs();
        assertEq(assets.length, 22, "expected 22 canonical Elysium assets");

        uint256 enabledCount;
        address routeTrader = makeAddr("directQuoteRouteTrader");
        vm.deal(routeTrader, 5 ether);

        for (uint256 i; i < assets.length; ++i) {
            if (!configs[i].directQuoteEnabled) continue;
            ++enabledCount;

            address quoteAsset = assets[i];
            if (quoteAsset == address(0)) {
                continue;
            }

            // Execute a real HYPE -> quoteAsset -> HYPE round trip via WHYPE + SwapRouter02 at the configured V3 fee tier.
            uint24 feeTier = configs[i].v3FeeTier;
            assertGt(feeTier, 0, "direct quote asset missing V3 fee tier");

            vm.startPrank(routeTrader);
            IWHYPE(WHYPE).deposit{value: 0.1 ether}();
            IERC20(WHYPE).approve(SWAP_ROUTER_02, 0.1 ether);
            uint256 quoteOut = ISwapRouter02(SWAP_ROUTER_02)
                .exactInputSingle(
                    ISwapRouter02.ExactInputSingleParams({
                        tokenIn: WHYPE,
                        tokenOut: quoteAsset,
                        fee: feeTier,
                        recipient: routeTrader,
                        amountIn: 0.1 ether,
                        amountOutMinimum: 1,
                        sqrtPriceLimitX96: 0
                    })
                );
            assertGt(quoteOut, 0, "direct quote asset failed HYPE -> asset swap");

            IERC20(quoteAsset).approve(SWAP_ROUTER_02, quoteOut);
            uint256 whypeBack = ISwapRouter02(SWAP_ROUTER_02)
                .exactInputSingle(
                    ISwapRouter02.ExactInputSingleParams({
                        tokenIn: quoteAsset,
                        tokenOut: WHYPE,
                        fee: feeTier,
                        recipient: routeTrader,
                        amountIn: quoteOut,
                        amountOutMinimum: 1,
                        sqrtPriceLimitX96: 0
                    })
                );
            assertGt(whypeBack, 0, "direct quote asset failed asset -> HYPE swap");
            vm.stopPrank();
        }

        assertEq(enabledCount, 2, "expected only HYPE and USDC enabled as direct quotes");
    }

    function _deployForkStack() internal returns (ForkStack memory s) {
        s.registry = new AssetRegistry(governance, POOL_MANAGER);
        s.referralVault = new ReferralVault();
        s.socialFeeVault = new SocialFeeVault(governance, oauthAttestor);
        s.filler = new HardAssetFiller(governance, treasury, keeper);
        s.dividendVault = new HardAssetDividendVault(
            governance, keeper, address(s.registry), SWAP_ROUTER_02, WHYPE, address(s.filler)
        );
        s.dailyArena = new DailyArena();
        s.pourBuybackVault =
            new PourBuybackVault(governance, keeper, address(s.registry), SWAP_ROUTER_02, WHYPE, 50 ether, 300);
        s.memeImpl = new MemeToken();

        // Deploy LaunchHook through Elysium's live Arachnid Deterministic Deployer with exact 0x20CC flag bits.
        bytes memory hookCreationCode = abi.encodePacked(
            type(LaunchHook).creationCode,
            abi.encode(
                POOL_MANAGER,
                address(s.registry),
                address(s.referralVault),
                address(s.socialFeeVault),
                address(s.dividendVault),
                address(s.dailyArena),
                address(s.pourBuybackVault),
                treasury,
                governance,
                keeper,
                address(this)
            )
        );
        (bytes32 hookSalt, address predictedHook) = _mineHookSalt(ARACHNID_CREATE2, keccak256(hookCreationCode));
        (bool deployedOk, bytes memory deployRet) = ARACHNID_CREATE2.call(abi.encodePacked(hookSalt, hookCreationCode));
        require(deployedOk && deployRet.length == 20, "ARACHNID_HOOK_DEPLOY_FAILED");
        address deployedHook = address(bytes20(deployRet));
        assertEq(deployedHook, predictedHook, "CREATE2 predicted hook mismatch");
        assertEq(uint160(deployedHook) & Hooks.ALL_HOOK_MASK, HOOK_FLAGS, "hook flag mask mismatch");
        s.hook = LaunchHook(payable(deployedHook));

        s.zapRouter = new ZapRouter(POOL_MANAGER, address(s.hook), SWAP_ROUTER_02, WHYPE);
        s.montraAdapter = new MontraRegistryAdapter(MONTRA_PROTOCOL_REGISTRY);
        s.factory = new LaunchFactory(
            POOL_MANAGER,
            address(s.registry),
            address(s.hook),
            address(s.dividendVault),
            address(s.memeImpl),
            WHYPE,
            address(s.montraAdapter),
            governance,
            address(0)
        );

        s.factory.setZapRouterOnce(address(s.zapRouter));
        s.hook.setLaunchFactoryOnce(address(s.factory));
        s.referralVault.setHookOnce(address(s.hook));
        s.socialFeeVault.setHookOnce(address(s.hook));
        s.dividendVault.setFactoryAndHookOnce(address(s.factory), address(s.hook));
        s.dailyArena.setHookOnce(address(s.hook));
        s.pourBuybackVault.setHookOnce(address(s.hook));
        s.filler.setDividendVaultOnce(address(s.dividendVault));

        vm.startPrank(governance);
        s.registry
            .setAssetConfig(
                address(0),
                AssetConfig({
                    directQuoteEnabled: true,
                    dividendRewardEnabled: true,
                    startTick: 60_000,
                    lpRangeTicks: 60_000,
                    maxImpactBps: 300,
                    cooldownSeconds: 300,
                    minConvertAmount: 0.05 ether,
                    maxClipQuote: 10 ether,
                    twapPool: address(0),
                    v3FeeTier: 3000
                })
            );
        s.registry
            .setAssetConfig(
                WNVDAX,
                AssetConfig({
                    directQuoteEnabled: true,
                    dividendRewardEnabled: true,
                    startTick: 60_000,
                    lpRangeTicks: 60_000,
                    maxImpactBps: 300,
                    cooldownSeconds: 300,
                    minConvertAmount: 0.05 ether,
                    maxClipQuote: 10 ether,
                    twapPool: address(0),
                    v3FeeTier: 3000
                })
            );
        vm.stopPrank();
    }

    function _mineHookSalt(address create2Deployer, bytes32 initCodeHash)
        internal
        pure
        returns (bytes32 salt, address predicted)
    {
        for (uint256 i; i < 200_000; ++i) {
            salt = bytes32(i);
            predicted = address(
                uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), create2Deployer, salt, initCodeHash))))
            );
            if ((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) {
                return (salt, predicted);
            }
        }
        revert("HOOK_SALT_NOT_FOUND");
    }

    function _mineClientSalt(address impl, address factoryAddr, address who, uint256 startNonce)
        internal
        pure
        returns (bytes32 userSalt, address predicted)
    {
        for (uint256 i = startNonce; i < startNonce + 500_000; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt;
            assembly ("memory-safe") {
                let ptr := mload(0x40)
                mstore(ptr, shl(96, who))
                mstore(add(ptr, 20), userSalt)
                effectiveSalt := keccak256(ptr, 52)
            }
            predicted = VanityCloneLib.predictClone(impl, effectiveSalt, factoryAddr);
            if ((uint160(predicted) & VanityCloneLib.DEFAULT_VANITY_MASK) == VanityCloneLib.DEFAULT_VANITY_SUFFIX) {
                return (userSalt, predicted);
            }
        }
        revert("VANITY_SALT_NOT_FOUND");
    }
}
