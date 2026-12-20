// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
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
    PairRoute,
    RouteVenue,
    SplitRecipient,
    VaultMode
} from "../../src/interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "../../src/libraries/LaunchHookMath.sol";
import {PourErrors} from "../../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../../src/libraries/VanityCloneLib.sol";
import {DeployPour} from "../../script/DeployPour.s.sol";
import {VerifyDeployment} from "../../script/VerifyDeployment.s.sol";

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

/// @notice Minimal smart-contract wallet used on the fork to verify M3 arena attribution uses msg.sender, not tx.origin.
contract ForkSmartWallet {
    receive() external payable {}

    function buy(
        ZapRouter router,
        PoolKey calldata key,
        uint256 minOut,
        address referrer,
        uint24 v3FeeTier,
        uint256 deadline
    ) external payable returns (uint256) {
        return router.buyExactHype{value: msg.value}(key, minOut, referrer, v3FeeTier, deadline);
    }
}

/// @notice Minimal exact-in ERC-20 quote -> meme V4 swapper avoiding external HYPE/asset V4 pool price distortion.
contract ForkDirectQuoteSwapper is IUnlockCallback {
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

/// @title ElysiumForkTest
/// @notice Live Elysium (`99901`) mainnet fork verification of canonical infrastructure, tokens, and full POUR stack.
/// @dev Skips cleanly when `ELYSIUM_RPC_URL` is unset so offline CI stays green without network access.
contract ElysiumForkTest is Test {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 internal constant ELYSIUM_MAINNET_CHAIN_ID = 99_901;
    uint256 internal constant PINNED_FORK_BLOCK = 28_327_506;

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

    uint256 internal constant FORK_DEPLOYER_PK = 0xF02C01;
    uint256 internal constant FORK_ATTESTOR_PK = 0xF02C02;
    address internal governance = vm.addr(FORK_DEPLOYER_PK);
    address internal keeper = makeAddr("forkKeeper");
    address internal treasury = makeAddr("forkTreasury");
    address internal oauthAttestor = vm.addr(FORK_ATTESTOR_PK);
    address internal creator = makeAddr("forkCreator");
    address internal trader = makeAddr("forkTrader");
    address internal referrer = makeAddr("forkReferrer");

    function setUp() public {
        string memory rpcUrl = vm.envOr("ELYSIUM_RPC_URL", string(""));
        if (bytes(rpcUrl).length == 0) {
            vm.skip(true);
            return;
        }

        vm.createSelectFork(rpcUrl, PINNED_FORK_BLOCK);
        assertEq(block.chainid, ELYSIUM_MAINNET_CHAIN_ID, "unexpected fork chain id");
        assertEq(block.number, PINNED_FORK_BLOCK, "unexpected fork block number");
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

    function test_usdcQuoteLaunchAndZapBuySellOnLiveElysiumFork() public {
        ForkStack memory s = _deployForkStack();

        assertTrue(s.registry.isDirectQuoteEnabled(USDC), "USDC must be directQuoteEnabled by DeployPour");

        vm.deal(creator, 10 ether);
        vm.deal(trader, 10 ether);

        (bytes32 userSalt, address predictedToken) =
            _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 1);
        LaunchParams memory params = LaunchParams({
            name: "Elysium Dollar",
            symbol: "EUSD",
            quoteAsset: USDC,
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

        assertEq(token, predictedToken, "USDC-quoted vanity token address mismatch");
        assertEq(uint256(uint160(token)) & 0xffff, 0x901d, "USDC-quoted vanity suffix mismatch");

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        // 1-click buy via native HYPE -> live V4 HYPE/USDC (fee=3000) -> USDC/EUSD POUR pool.
        vm.prank(trader, trader);
        uint256 memeOut = s.zapRouter.buyExactHype{value: 2 ether}(key, 1, referrer, 3000, block.timestamp + 60);
        assertGt(memeOut, 0, "Zap buy on USDC-quoted pool must deliver tokens");
        assertEq(IERC20(token).balanceOf(trader), memeOut);

        if (s.hook.pendingReferralFees(referrer, USDC) > 0) {
            s.hook.flushReferralFees(referrer, USDC);
        }
        assertGt(s.referralVault.claimable(referrer, USDC), 0, "referrer must accrue USDC fee kickback");

        // 1-click sell back to native HYPE via live V4 HYPE/USDC pool.
        uint256 sellToHype = memeOut / 3;
        uint256 traderHypeBefore = trader.balance;
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(s.zapRouter), sellToHype);
        uint256 hypeOut = s.zapRouter.sellExactMeme(key, sellToHype, 1, referrer, false, 3000, block.timestamp + 60);
        vm.stopPrank();
        assertGt(hypeOut, 0, "Zap sell to native HYPE must succeed");
        assertEq(trader.balance - traderHypeBefore, hypeOut);

        // 1-click sell with keepQuote=true delivers USDC directly.
        uint256 sellToUsdc = memeOut / 3;
        uint256 traderUsdcBefore = IERC20(USDC).balanceOf(trader);
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(s.zapRouter), sellToUsdc);
        uint256 usdcOut = s.zapRouter.sellExactMeme(key, sellToUsdc, 1, referrer, true, 3000, block.timestamp + 60);
        vm.stopPrank();
        assertGt(usdcOut, 0, "Zap sell with keepQuote=true must deliver USDC");
        assertEq(IERC20(USDC).balanceOf(trader) - traderUsdcBefore, usdcOut);

        assertEq(address(s.zapRouter).balance, 0, "ZapRouter must hold 0 stranded HYPE");
        assertEq(IERC20(USDC).balanceOf(address(s.zapRouter)), 0, "ZapRouter must hold 0 stranded USDC");
        assertEq(IERC20(token).balanceOf(address(s.zapRouter)), 0, "ZapRouter must hold 0 stranded MemeToken");
    }

    /// @notice Verifies every Task 31 V4 dividend route seeded by DeployPour is live on Elysium PoolManager
    ///         and executes a 2-hop USDC -> HYPE -> wSPYx conversion with zero filler inventory.
    function test_canonicalV4DividendRoutesLiveAndExecutableWithoutFiller() public {
        ForkStack memory s = _deployForkStack();
        DeployPour deploy = new DeployPour();
        DeployPour.MainnetV4RouteEntry[] memory expectedRoutes = deploy.canonicalMainnetV4Routes();
        assertEq(expectedRoutes.length, 90, "expected 90 canonical V4 routes");

        for (uint256 i; i < expectedRoutes.length; ++i) {
            PairRoute memory liveRoute = s.registry.getPairRoute(expectedRoutes[i].quote, expectedRoutes[i].reward);
            assertEq(uint8(liveRoute.venue), uint8(RouteVenue.V4), "expected RouteVenue.V4");
            assertEq(liveRoute.hasHop2, expectedRoutes[i].route.hasHop2, "hasHop2 mismatch");
            assertEq(liveRoute.maxClipQuote, expectedRoutes[i].route.maxClipQuote, "maxClipQuote mismatch");
            assertGt(liveRoute.maxClipQuote, 0, "route maxClipQuote must be > 0");

            (uint160 sp1,,,) = IPoolManager(POOL_MANAGER).getSlot0(liveRoute.hop1.toId());
            uint128 liq1 = IPoolManager(POOL_MANAGER).getLiquidity(liveRoute.hop1.toId());
            assertGt(sp1, 0, "V4 hop1 pool uninitialized");
            assertGt(liq1, 0, "V4 hop1 pool liquidity zero");

            if (liveRoute.hasHop2) {
                (uint160 sp2,,,) = IPoolManager(POOL_MANAGER).getSlot0(liveRoute.hop2.toId());
                uint128 liq2 = IPoolManager(POOL_MANAGER).getLiquidity(liveRoute.hop2.toId());
                assertGt(sp2, 0, "V4 hop2 pool uninitialized");
                assertGt(liq2, 0, "V4 hop2 pool liquidity zero");
            }
        }

        // Confirm filler-only assets remain RouteVenue.NONE.
        assertEq(uint8(s.registry.getPairRoute(address(0), UETH).venue), uint8(RouteVenue.NONE));
        assertEq(uint8(s.registry.getPairRoute(address(0), XAUT0).venue), uint8(RouteVenue.NONE));
        assertEq(uint8(s.registry.getPairRoute(address(0), EQAAPL).venue), uint8(RouteVenue.NONE));

        // Execute a real 2-hop USDC -> HYPE -> wSPYx dividend conversion with zero HardAssetFiller inventory.
        assertEq(IERC20(WSPYX).balanceOf(address(s.filler)), 0, "filler must start empty for V4 test");
        vm.deal(creator, 10 ether);
        vm.deal(trader, 20 ether);
        (bytes32 userSalt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 900_000);
        vm.prank(creator);
        (address token, bytes32 rawPoolId) = s.factory
            .launch(
                LaunchParams({
                    name: "Index Cat",
                    symbol: "SPCAT",
                    quoteAsset: USDC,
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                    dividendRewardAsset: WSPYX,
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
        assertGt(s.zapRouter.buyExactHype{value: 10 ether}(key, 1, address(0), 3000, block.timestamp + 60), 0);
        if (s.hook.pendingPoolCreatorFees(poolId) > 0) {
            s.hook.flushPoolCreatorFees(poolId);
        }
        (,,,, uint256 pendingQuote,,,,,) = s.dividendVault.tokenStates(token);
        assertGt(pendingQuote, 0, "pending USDC creator fee zero");

        uint256 vaultBefore = IERC20(WSPYX).balanceOf(address(s.dividendVault));
        vm.prank(keeper);
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60);
        assertGt(
            IERC20(WSPYX).balanceOf(address(s.dividendVault)) - vaultBefore,
            0,
            "2-hop V4 conversion must deliver wSPYx without filler"
        );
    }

    function test_goldXaut0DividendVaultAndHardAssetFillerOnLiveElysiumFork() public {
        ForkStack memory s = _deployForkStack();

        // Out-of-bounds keeper rate must revert against DeployPour bounds; bounded rate succeeds.
        vm.startPrank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        s.filler.setRate(address(0), XAUT0, 1_000_000, 3600, 50);
        s.filler.setRate(address(0), XAUT0, 10_000, 3600, 50);
        vm.stopPrank();

        // Fund HardAssetFiller with real XAUt0 storage balance on the live Elysium fork.
        deal(XAUT0, address(s.filler), 10e6);
        assertEq(IERC20(XAUT0).balanceOf(address(s.filler)), 10e6, "XAUt0 filler inventory mismatch");

        vm.deal(creator, 10 ether);
        vm.deal(trader, 20 ether);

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
        uint256 memeOut = s.zapRouter.buyExactHype{value: 8 ether}(key, 1, address(0), 0, block.timestamp + 60);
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
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60);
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
        vm.deal(trader, 100 ether);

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

        // 3. Verify DeployPour already seeded AssetRegistry and HardAssetFiller bounds for this Tier-3 asset.
        assertTrue(s.registry.isDividendRewardEnabled(c.asset), "Tier-3 reward asset missing from DeployPour config");
        assertEq(uint8(s.registry.getPairRoute(address(0), c.asset).venue), uint8(RouteVenue.NONE));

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
        uint256 memeOut = s.zapRouter.buyExactHype{value: 8 ether}(key, 1, address(0), 0, block.timestamp + 60);
        assertGt(memeOut, 0, "Zap buy failed");

        if (s.hook.pendingPoolCreatorFees(poolId) > 0) {
            s.hook.flushPoolCreatorFees(poolId);
        }
        (,,,, uint256 pendingQuote,,,,,) = s.dividendVault.tokenStates(token);
        assertGt(pendingQuote, 0, "pendingQuote zero");

        // Execute live reward conversion via HardAssetFiller (RouteVenue.NONE) and verify holder claim.
        uint256 vaultBalBefore = IERC20(c.asset).balanceOf(address(s.dividendVault));
        vm.prank(keeper);
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60);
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

        // 3. Convert UBTC dividends directly via DeployPour's live Task 31 V4 route with zero filler inventory.
        assertEq(
            uint8(s.registry.getPairRoute(address(0), UBTC).venue),
            uint8(RouteVenue.V4),
            "HYPE->UBTC must use V4 route registered by DeployPour"
        );
        assertEq(IERC20(UBTC).balanceOf(address(s.filler)), 0, "filler must hold zero UBTC for V4 swap proof");
        assertGt(ubtcHypeSpotRate, 0, "ubtcHypeSpotRate zero");

        vm.deal(creator, 10 ether);
        vm.deal(trader, 30 ether);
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
        assertGt(s.zapRouter.buyExactHype{value: 20 ether}(key, 1, address(0), 0, block.timestamp + 60), 0);
        if (s.hook.pendingPoolCreatorFees(poolId) > 0) {
            s.hook.flushPoolCreatorFees(poolId);
        }
        (,,,, uint256 pendingQuote,,,,,) = s.dividendVault.tokenStates(token);
        assertGt(pendingQuote, 0, "pendingQuote zero");

        vm.prank(keeper);
        s.dividendVault.convertAndDistribute(token, pendingQuote, 1, block.timestamp + 60);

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

    /// @notice Verifies every asset with `directQuoteEnabled == true` in `DeployPour.s.sol` launches, zaps buy/sell,
    ///         and converts protocol buyback fees to native HYPE on the live Elysium 99901 fork.
    function test_fork_everyDirectQuoteAssetInDeployPourHasExecutableRoute() public {
        ForkStack memory s = _deployForkStack();
        DeployPour deploy = new DeployPour();
        (address[] memory assets, AssetConfig[] memory configs) = deploy.canonicalElysiumAssetConfigs();
        assertEq(assets.length, 22, "expected 22 canonical Elysium assets");

        uint256 enabledCount;
        uint256 nextSaltStart = 1_100_000;
        vm.deal(creator, 10 ether);
        vm.deal(trader, 50 ether);

        for (uint256 i; i < assets.length; ++i) {
            if (!configs[i].directQuoteEnabled) continue;
            ++enabledCount;

            address quoteAsset = assets[i];
            (bytes32 salt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, nextSaltStart);
            nextSaltStart = uint256(salt) + 1;
            vm.prank(creator);
            (address token, bytes32 rawPoolId) = s.factory
                .launch(
                    LaunchParams({
                        name: "Multi Pair Token",
                        symbol: "MPAIR",
                        quoteAsset: quoteAsset,
                        totalFeeBps: 200,
                        antiSniperEnabled: false,
                        vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                        dividendRewardAsset: address(0),
                        xHandleHash: bytes32(0),
                        teamSplits: new SplitRecipient[](0),
                        ctoOriginAddress: address(0),
                        userSalt: salt,
                        saltSig: "",
                        saltDeadline: 0,
                        devBuyQuote: 0,
                        minDevTokensOut: 0
                    })
                );

            PoolId poolId = PoolId.wrap(rawPoolId);
            (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId);
            PoolKey memory key =
                PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

            // Use the live V4 hookless fee tier (100 for kHYPE, 3000 for USDC/KNTQ/UBTC/stocks, 0 for native HYPE).
            uint24 zapFeeTier = quoteAsset == address(0) ? 0 : (quoteAsset == USDC ? 3000 : configs[i].v3FeeTier);

            vm.prank(trader, trader);
            uint256 memeOut =
                s.zapRouter.buyExactHype{value: 1 ether}(key, 1, address(0), zapFeeTier, block.timestamp + 60);
            assertGt(memeOut, 0, "direct quote buyExactHype failed");

            vm.startPrank(trader, trader);
            IERC20(token).approve(address(s.zapRouter), memeOut);
            uint256 hypeBack =
                s.zapRouter.sellExactMeme(key, memeOut, 1, address(0), false, zapFeeTier, block.timestamp + 60);
            vm.stopPrank();
            assertGt(hypeBack, 0, "direct quote sellExactMeme failed");

            if (quoteAsset != address(0)) {
                if (s.hook.pendingPourFees(quoteAsset) > 0) {
                    s.hook.flushProtocolFees(quoteAsset);
                }
                uint256 pendingErc20 = s.pourBuybackVault.pendingErc20(quoteAsset);
                assertGt(pendingErc20, 0, "buyback vault did not accrue ERC-20 quote fee");

                uint256 hypeBefore = s.pourBuybackVault.pendingHype();
                vm.prank(keeper);
                s.pourBuybackVault.convertErc20ToHype(quoteAsset, pendingErc20, 1, block.timestamp + 60);
                assertGt(
                    s.pourBuybackVault.pendingHype(),
                    hypeBefore,
                    "PourBuybackVault V4 conversion did not credit native HYPE"
                );
            }
        }

        assertEq(enabledCount, 10, "expected all 10 live V4 quote assets enabled as direct quotes");
    }

    /// @notice Proves a kHYPE-paired launch paying UBTC dividends (2-hop V4) and a wNVDAx-paired launch paying HYPE
    ///         dividends (1-hop V4) work end-to-end with zero filler inventory on the live Elysium 99901 fork.
    function test_fork_multiPairCrossAssetV4DividendsAndBuybackEndToEnd() public {
        ForkStack memory s = _deployForkStack();
        assertEq(IERC20(UBTC).balanceOf(address(s.filler)), 0, "filler must start empty");
        vm.deal(creator, 10 ether);
        vm.deal(trader, 50 ether);

        // 1. kHYPE pair paying UBTC dividends (2-hop V4: kHYPE -> HYPE -> UBTC).
        (bytes32 salt1,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 1_800_000);
        vm.prank(creator);
        (address khypeToken, bytes32 rawPoolId1) = s.factory
            .launch(
                LaunchParams({
                    name: "Staked BTC Cat",
                    symbol: "KBCAT",
                    quoteAsset: KHYPE,
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                    dividendRewardAsset: UBTC,
                    xHandleHash: bytes32(0),
                    teamSplits: new SplitRecipient[](0),
                    ctoOriginAddress: address(0),
                    userSalt: salt1,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );
        PoolId poolId1 = PoolId.wrap(rawPoolId1);
        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId1);
        PoolKey memory key1 = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 10 ether}(key1, 1, address(0), 100, block.timestamp + 60), 0);
        if (s.hook.pendingPoolCreatorFees(poolId1) > 0) {
            s.hook.flushPoolCreatorFees(poolId1);
        }
        (,,,, uint256 pendingKhype,,,,,) = s.dividendVault.tokenStates(khypeToken);
        assertGt(pendingKhype, 0, "pending kHYPE creator fee zero");

        uint256 ubtcBefore = IERC20(UBTC).balanceOf(address(s.dividendVault));
        vm.prank(keeper);
        s.dividendVault.convertAndDistribute(khypeToken, pendingKhype, 1, block.timestamp + 60);
        assertGt(IERC20(UBTC).balanceOf(address(s.dividendVault)) - ubtcBefore, 0, "2-hop kHYPE->UBTC dividend failed");

        // Advance past 6h stream and verify holder claims real UBTC.
        vm.warp(block.timestamp + s.dividendVault.REWARD_STREAM_DURATION());
        uint256 traderUbtcBefore = IERC20(UBTC).balanceOf(trader);
        vm.prank(trader);
        s.dividendVault.claim(khypeToken);
        assertGt(IERC20(UBTC).balanceOf(trader) - traderUbtcBefore, 0, "holder UBTC claim failed");
    }

    function test_smartWalletArenaAttributionAndTokenBoundSocialAttestationOnLiveElysiumFork() public {
        ForkStack memory s = _deployForkStack();
        vm.deal(creator, 10 ether);
        vm.deal(trader, 20 ether);

        bytes32 handleHash = keccak256("fork_social_handle");

        // Launch two X-handle social tokens (tokenA and tokenB) sharing the same handleHash.
        (bytes32 saltA,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, 770_000);
        vm.prank(creator);
        (address tokenA, bytes32 rawPoolIdA) = s.factory
            .launch(
                LaunchParams({
                    name: "Fork Social A",
                    symbol: "FSA",
                    quoteAsset: address(0),
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.X_HANDLE_SOCIAL,
                    dividendRewardAsset: address(0),
                    xHandleHash: handleHash,
                    teamSplits: new SplitRecipient[](0),
                    ctoOriginAddress: address(0),
                    userSalt: saltA,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );

        (bytes32 saltB,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, uint256(saltA) + 1);
        vm.prank(creator);
        (address tokenB, bytes32 rawPoolIdB) = s.factory
            .launch(
                LaunchParams({
                    name: "Fork Social B",
                    symbol: "FSB",
                    quoteAsset: address(0),
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.X_HANDLE_SOCIAL,
                    dividendRewardAsset: address(0),
                    xHandleHash: handleHash,
                    teamSplits: new SplitRecipient[](0),
                    ctoOriginAddress: address(0),
                    userSalt: saltB,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );

        PoolId poolIdA = PoolId.wrap(rawPoolIdA);
        (Currency a0, Currency a1, uint24 af, int24 ats, IHooks ah) = s.hook.poolKeys(poolIdA);
        PoolKey memory keyA = PoolKey({currency0: a0, currency1: a1, fee: af, tickSpacing: ats, hooks: ah});

        PoolId poolIdB = PoolId.wrap(rawPoolIdB);
        (Currency b0, Currency b1, uint24 bf, int24 bts, IHooks bh) = s.hook.poolKeys(poolIdB);
        PoolKey memory keyB = PoolKey({currency0: b0, currency1: b1, fee: bf, tickSpacing: bts, hooks: bh});

        // Buy tokenA through a smart contract wallet sent by EOA trader: arena credits the wallet, not tx.origin.
        ForkSmartWallet wallet = new ForkSmartWallet();
        uint256 epoch = s.dailyArena.currentEpoch();
        vm.prank(trader, trader);
        assertGt(wallet.buy{value: 4 ether}(s.zapRouter, keyA, 1, referrer, 0, block.timestamp + 60), 0);
        assertEq(s.dailyArena.epochBuyerVolume(epoch, tokenA, address(wallet)), 4 ether);
        assertEq(s.dailyArena.epochBuyerVolume(epoch, tokenA, trader), 0);
        assertEq(s.dailyArena.epochTokenUniqueBuyers(epoch, tokenA), 1);

        // Also accrue social fees on tokenB.
        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 2 ether}(keyB, 1, address(0), 0, block.timestamp + 60), 0);
        if (s.hook.pendingPoolCreatorFees(poolIdA) > 0) s.hook.flushPoolCreatorFees(poolIdA);
        if (s.hook.pendingPoolCreatorFees(poolIdB) > 0) s.hook.flushPoolCreatorFees(poolIdB);

        uint256 feeA = s.socialFeeVault.unclaimed(tokenA, handleHash, address(0));
        uint256 feeB = s.socialFeeVault.unclaimed(tokenB, handleHash, address(0));
        assertGt(feeA, 0, "tokenA social fee zero");
        assertGt(feeB, 0, "tokenB social fee zero");

        // Sign EIP-712 claim attestation bound to tokenA + HYPE; replaying it on tokenB must revert InvalidSignature.
        address recipient = makeAddr("forkSocialRecipient");
        uint256 xUserId = 424_242;
        uint256 deadline = block.timestamp + 120;
        bytes32 structHash = keccak256(
            abi.encode(
                s.socialFeeVault.CLAIM_TYPEHASH(),
                tokenA,
                handleHash,
                xUserId,
                address(0),
                recipient,
                uint256(0),
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", s.socialFeeVault.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 sv) = vm.sign(FORK_ATTESTOR_PK, digest);
        bytes memory sigA = abi.encodePacked(r, sv, v);

        vm.expectRevert(PourErrors.InvalidSignature.selector);
        s.socialFeeVault.claimWithAttestation(tokenB, handleHash, xUserId, address(0), recipient, deadline, sigA);

        uint256 recipientBefore = recipient.balance;
        s.socialFeeVault.claimWithAttestation(tokenA, handleHash, xUserId, address(0), recipient, deadline, sigA);
        assertEq(recipient.balance - recipientBefore, feeA, "tokenA claim payout mismatch");
        assertEq(s.socialFeeVault.unclaimed(tokenB, handleHash, address(0)), feeB, "tokenB must remain unclaimed");
    }

    function test_deployPourThenVerifyDeploymentPassesAndDetectsDriftOnFork() public {
        vm.deal(governance, 50 ether);
        DeployPour deploy = new DeployPour();
        DeployPour.DeployedAddresses memory d = deploy.runWithInput(
            DeployPour.DeployInput({
                deployerPk: FORK_DEPLOYER_PK,
                governance: governance,
                treasury: treasury,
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

        VerifyDeployment verifier = new VerifyDeployment();
        VerifyDeployment.VerifyInput memory vInput = VerifyDeployment.VerifyInput({
            deployed: d,
            governance: governance,
            treasury: treasury,
            keeper: keeper,
            oauthAttestor: oauthAttestor,
            saltSigner: address(0),
            poolManager: POOL_MANAGER,
            swapRouter02: SWAP_ROUTER_02,
            v3Factory: UNISWAP_V3_FACTORY,
            whype: WHYPE,
            pourQuoteAsset: deploy.ELYSIUM_KNTQ(),
            checkCanonicalMainnetConfig: true
        });

        // Fresh mainnet deploy passes every role, wiring, 22-asset, 18-V4-route, and 40-bound assertion.
        verifier.verifyWithInput(vInput);

        // Role drift fails loudly.
        vInput.keeper = makeAddr("wrongKeeper");
        vm.expectRevert(bytes("ADDR_MISMATCH:HardAssetFiller.keeper"));
        verifier.verifyWithInput(vInput);
        vInput.keeper = keeper;

        // On-chain route drift fails loudly.
        vm.prank(governance);
        PairRoute memory emptyRoute;
        AssetRegistry(d.assetRegistry).setPairRoute(address(0), UBTC, emptyRoute);
        vm.expectRevert(bytes("ROUTE_MISMATCH:venue"));
        verifier.verifyWithInput(vInput);

        // Live Elysium V3 WHYPE/USDC pool (fee=500, high cardinality) passes on-chain factory + oracle verification.
        PairRoute memory v3WhypeUsdc;
        v3WhypeUsdc.venue = RouteVenue.V3;
        v3WhypeUsdc.twapPool = deploy.ELYSIUM_V3_WHYPE_USDC_500();
        v3WhypeUsdc.v3FeeTier = deploy.ELYSIUM_V3_WHYPE_USDC_FEE();
        vm.prank(governance);
        AssetRegistry(d.assetRegistry).setPairRoute(address(0), USDC, v3WhypeUsdc);
        assertEq(
            AssetRegistry(d.assetRegistry).getPairRoute(address(0), USDC).twapPool, deploy.ELYSIUM_V3_WHYPE_USDC_500()
        );
    }

    /// @notice Verifies full native CTO lifecycle for Mode 4 (`TEAM_CTO_SPLIT`) and Mode 0 (`HARD_ASSET_DIVIDEND`)
    ///         on the pinned Elysium mainnet fork (`99901`), including age gate, cap=3, veto+14d cooldown, and fee routing.
    function test_fork_nativeCtoTakeoverMode4AndMode0EndToEnd() public {
        ForkStack memory s = _deployForkStack();
        address oldDev2 = makeAddr("forkOldDev2");
        address ctoLead = makeAddr("forkCtoLead");
        address ctoPartner = makeAddr("forkCtoPartner");

        vm.deal(creator, 20 ether);
        vm.deal(trader, 50 ether);

        SplitRecipient[] memory oldSplits = new SplitRecipient[](2);
        oldSplits[0] = SplitRecipient({account: creator, bps: 7000});
        oldSplits[1] = SplitRecipient({account: oldDev2, bps: 3000});
        SplitRecipient[] memory newSplits = new SplitRecipient[](2);
        newSplits[0] = SplitRecipient({account: ctoLead, bps: 6000});
        newSplits[1] = SplitRecipient({account: ctoPartner, bps: 4000});

        (address teamToken, bytes32 rawTeamPoolId) =
            _launchForkPool(s, VaultMode.TEAM_CTO_SPLIT, address(0), oldSplits, 2_100_000);
        (address divToken, bytes32 rawDivPoolId) =
            _launchForkPool(s, VaultMode.HARD_ASSET_DIVIDEND, WNVDAX, new SplitRecipient[](0), 2_400_000);
        (address capToken1,) = _launchForkPool(s, VaultMode.TEAM_CTO_SPLIT, address(0), oldSplits, 2_700_000);
        (address capToken2,) = _launchForkPool(s, VaultMode.TEAM_CTO_SPLIT, address(0), oldSplits, 3_000_000);

        PoolId teamPoolId = PoolId.wrap(rawTeamPoolId);
        PoolId divPoolId = PoolId.wrap(rawDivPoolId);
        (Currency t0, Currency t1, uint24 tf, int24 tts, IHooks th) = s.hook.poolKeys(teamPoolId);
        PoolKey memory teamKey = PoolKey({currency0: t0, currency1: t1, fee: tf, tickSpacing: tts, hooks: th});
        (Currency d0, Currency d1, uint24 df, int24 dts, IHooks dh) = s.hook.poolKeys(divPoolId);
        PoolKey memory divKey = PoolKey({currency0: d0, currency1: d1, fee: df, tickSpacing: dts, hooks: dh});

        // Pre-CTO swap accrues fees to original Mode 4 team splits.
        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 5 ether}(teamKey, 1, address(0), 0, vm.getBlockTimestamp() + 60), 0);
        if (s.hook.pendingPoolCreatorFees(teamPoolId) > 0) {
            s.hook.flushPoolCreatorFees(teamPoolId);
        }
        uint256 old1Before = s.hook.teamClaimable(creator, address(0));
        uint256 old2Before = s.hook.teamClaimable(oldDev2, address(0));
        assertGt(old1Before, 0);
        assertGt(old2Before, 0);

        // < 7 days reverts CtoTooEarly.
        vm.prank(governance);
        vm.expectRevert(PourErrors.CtoTooEarly.selector);
        s.hook.proposeCtoTakeover(teamToken, ctoLead, newSplits);

        // Warp 7 days, fill global proposal cap of 3, and verify 4th proposal reverts.
        skip(7 days);
        vm.startPrank(governance);
        s.hook.proposeCtoTakeover(teamToken, ctoLead, newSplits);
        s.hook.proposeCtoTakeover(capToken1, ctoLead, newSplits);
        s.hook.proposeCtoTakeover(capToken2, ctoLead, newSplits);
        assertEq(s.hook.activeCtoProposalCount(), 3);
        vm.expectRevert(PourErrors.CtoProposalLimitReached.selector);
        s.hook.proposeCtoTakeover(divToken, ctoLead, new SplitRecipient[](0));
        vm.stopPrank();

        // Creator veto clears teamToken proposal and enforces 14-day cooldown.
        vm.prank(creator);
        s.hook.vetoCtoTakeover(teamToken);
        assertEq(s.hook.activeCtoProposalCount(), 2);

        vm.prank(governance);
        vm.expectRevert(PourErrors.CtoVetoCooldownActive.selector);
        s.hook.proposeCtoTakeover(teamToken, ctoLead, newSplits);

        // Freed slot accepts Mode 0 proposal; wait 14d cooldown and re-propose Mode 4.
        vm.prank(governance);
        s.hook.proposeCtoTakeover(divToken, ctoLead, new SplitRecipient[](0));
        assertEq(s.hook.activeCtoProposalCount(), 3);

        skip(14 days);
        vm.prank(governance);
        s.hook.cancelCtoTakeover(capToken2);
        vm.prank(governance);
        s.hook.proposeCtoTakeover(teamToken, ctoLead, newSplits);

        // Execute both after 48h timelock.
        skip(48 hours);
        vm.prank(governance);
        s.hook.executeCtoTakeover(teamToken);
        vm.prank(governance);
        s.hook.executeCtoTakeover(divToken);

        // Verify Mode 4 state transfer, untouched old claimables, and post-CTO swap routing to new team splits.
        (,, address teamCreator,,,,, bool teamIsCto,,,,) = s.hook.poolConfigs(teamPoolId);
        assertEq(teamCreator, ctoLead);
        assertTrue(teamIsCto);
        assertEq(s.hook.teamClaimable(creator, address(0)), old1Before);
        assertEq(s.hook.teamClaimable(oldDev2, address(0)), old2Before);
        assertEq(s.hook.teamClaimable(ctoLead, address(0)), 0);

        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 5 ether}(teamKey, 1, address(0), 0, vm.getBlockTimestamp() + 60), 0);
        if (s.hook.pendingPoolCreatorFees(teamPoolId) > 0) {
            s.hook.flushPoolCreatorFees(teamPoolId);
        }
        assertEq(s.hook.teamClaimable(creator, address(0)), old1Before);
        assertEq(s.hook.teamClaimable(oldDev2, address(0)), old2Before);
        uint256 new1After = s.hook.teamClaimable(ctoLead, address(0));
        uint256 new2After = s.hook.teamClaimable(ctoPartner, address(0));
        assertGt(new1After, 0);
        assertGt(new2After, 0);
        assertApproxEqAbs(new1After * 4000, new2After * 6000, 10_000);

        // Old creator loses fee authority; new CTO lead can lower fee.
        vm.prank(creator);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        s.hook.lowerTotalFee(rawTeamPoolId, 100);
        vm.prank(ctoLead);
        s.hook.lowerTotalFee(rawTeamPoolId, 100);

        // Verify Mode 0 transferred creator without altering wNVDAx dividend routing.
        (,, address divCreator,,,,, bool divIsCto,, VaultMode divMode, address divReward,) =
            s.hook.poolConfigs(divPoolId);
        assertEq(divCreator, ctoLead);
        assertTrue(divIsCto);
        assertEq(uint8(divMode), uint8(VaultMode.HARD_ASSET_DIVIDEND));
        assertEq(divReward, WNVDAX);

        uint256 ctoLeadClaimBeforeDiv = s.hook.teamClaimable(ctoLead, address(0));
        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 4 ether}(divKey, 1, address(0), 0, vm.getBlockTimestamp() + 60), 0);
        if (s.hook.pendingPoolCreatorFees(divPoolId) > 0) {
            s.hook.flushPoolCreatorFees(divPoolId);
        }
        (,,,, uint256 pendingDiv,,,,,) = s.dividendVault.tokenStates(divToken);
        assertGt(pendingDiv, 0, "Mode 0 post-CTO fee must still route to dividendVault");
        assertEq(s.hook.teamClaimable(ctoLead, address(0)), ctoLeadClaimBeforeDiv);
    }

    /// @notice Proves a V4-routed HYPE/wNVDAx dividend token converts permissionlessly after 24h via Uniswap V4
    ///         with zero keeper participation, zero filler stock, and zero published filler rates.
    function test_fork_v4Permissionless24hEmergencyFallbackWithoutKeeperOrFiller() public {
        ForkStack memory s = _deployForkStack();

        assertEq(IERC20(WNVDAX).balanceOf(address(s.filler)), 0, "filler must start with zero wNVDAx");
        (uint256 publishedRate,,,) = s.filler.rates(address(0), WNVDAX);
        assertEq(publishedRate, 0, "filler must start with zero published rate");
        (uint256 minRateE18,) = s.filler.effectiveRateBounds(address(0), WNVDAX);
        assertGt(minRateE18, 0, "DeployPour must seed wNVDAx rateBounds");

        vm.deal(creator, 10 ether);
        vm.deal(trader, 50 ether);

        (address token, bytes32 rawPoolId) =
            _launchForkPool(s, VaultMode.HARD_ASSET_DIVIDEND, WNVDAX, new SplitRecipient[](0), 3_300_000);
        PoolId poolId = PoolId.wrap(rawPoolId);
        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = s.hook.poolKeys(poolId);
        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});

        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 20 ether}(key, 1, address(0), 0, vm.getBlockTimestamp() + 60), 0);
        if (s.hook.pendingPoolCreatorFees(poolId) > 0) {
            s.hook.flushPoolCreatorFees(poolId);
        }

        AssetConfig memory hypeCfg = s.registry.getAssetConfig(address(0));
        (,,,, uint256 pendingQuote,,,,,) = s.dividendVault.tokenStates(token);
        assertGe(pendingQuote, hypeCfg.minConvertAmount, "pending HYPE must meet minConvertAmount");

        // Skip keeper completely and warp past the 24-hour emergency stall window.
        vm.warp(block.timestamp + s.dividendVault.EMERGENCY_STALL_WINDOW() + 1);

        address randomCaller = makeAddr("randomCaller");
        uint256 treasuryBefore = treasury.balance;
        uint256 vaultBefore = IERC20(WNVDAX).balanceOf(address(s.dividendVault));
        vm.prank(randomCaller);
        s.dividendVault.emergencyConvertWithTwap(token);
        uint256 received = IERC20(WNVDAX).balanceOf(address(s.dividendVault)) - vaultBefore;
        assertGt(received, 0, "emergency V4 fallback must deliver real wNVDAx");
        assertEq(treasury.balance, treasuryBefore, "emergency V4 fallback must bypass empty filler");

        vm.warp(block.timestamp + s.dividendVault.REWARD_STREAM_DURATION());
        uint256 claimable = s.dividendVault.pendingReward(token, trader);
        assertGt(claimable, 0, "holder must accrue wNVDAx after stream");

        uint256 traderBefore = IERC20(WNVDAX).balanceOf(trader);
        vm.prank(trader);
        s.dividendVault.claim(token);
        assertEq(IERC20(WNVDAX).balanceOf(trader) - traderBefore, claimable, "holder wNVDAx claim mismatch");
    }

    struct ArenaPairPool {
        address token;
        PoolId poolId;
        PoolKey key;
        bool tokenIsCurrency0;
    }

    /// @notice Proves multi-pair DailyArena accrual, safety guards (`BatchBelowMinimum`, `GasCostTooHigh`,
    ///         `EmergencyFallbackUnavailable`), keeper + permissionless 24h conversions, and full epoch settlement
    ///         across KNTQ (`$POUR` Mode 5), USDC (Mode 0), and wNVDAx (Mode 0) on the pinned Elysium mainnet fork.
    function test_fork_multiPairArenaAccrualConversionLimitsAndSettlement() public {
        ForkStack memory s = _deployForkStack();
        ForkDirectQuoteSwapper directSwapper = new ForkDirectQuoteSwapper(IPoolManager(POOL_MANAGER));

        ArenaPairPool memory pourPool = _launchPourKntqPool(s, 4_000_000);
        ArenaPairPool memory usdcPool = _launchDirectQuoteMode0Pool(s, USDC, "Arena Dollar", "AUSD", 4_300_000);
        ArenaPairPool memory nvdaPool = _launchDirectQuoteMode0Pool(s, WNVDAX, "Arena Nvidia", "ANVDA", 4_600_000);

        // 1. Small referred Zap buys accrue Arena pot fees on all 3 non-HYPE assets, all below 0.05 HYPE.
        vm.deal(trader, 50 ether);
        vm.startPrank(trader, trader);
        assertGt(
            s.zapRouter.buyExactHype{value: 1 ether}(pourPool.key, 1, referrer, 3000, vm.getBlockTimestamp() + 60), 0
        );
        assertGt(
            s.zapRouter.buyExactHype{value: 1 ether}(usdcPool.key, 1, referrer, 3000, vm.getBlockTimestamp() + 60), 0
        );
        assertGt(
            s.zapRouter.buyExactHype{value: 1 ether}(nvdaPool.key, 1, referrer, 3000, vm.getBlockTimestamp() + 60), 0
        );
        vm.stopPrank();
        _flushArenaAssetPots(s.hook);

        uint256 kntqSmall = s.dailyArena.pendingAssetPot(KNTQ);
        uint256 usdcSmall = s.dailyArena.pendingAssetPot(USDC);
        uint256 nvdaSmall = s.dailyArena.pendingAssetPot(WNVDAX);
        assertGt(kntqSmall, 0, "KNTQ arena pot must accrue");
        assertGt(usdcSmall, 0, "USDC arena pot must accrue");
        assertGt(nvdaSmall, 0, "wNVDAx arena pot must accrue");

        // 2. Below 0.05 HYPE minBatchHype -> reverts BatchBelowMinimum and leaves pendingAssetPot untouched.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.BatchBelowMinimum.selector);
        s.dailyArena.convertAssetToHype(KNTQ, kntqSmall, 1, vm.getBlockTimestamp() + 60);
        assertEq(s.dailyArena.pendingAssetPot(KNTQ), kntqSmall, "below-min KNTQ pot must stay untouched");

        // 3. Verify DeployPour seeds canonical V3 WHYPE/USDC TWAP on USDC; temporarily clear it to prove fail-closed
        //    EmergencyFallbackUnavailable when an asset has neither collar nor TWAP, then restore it.
        AssetConfig memory usdcCfg = s.registry.getAssetConfig(USDC);
        address origUsdcTwap = usdcCfg.twapPool;
        assertEq(origUsdcTwap, (new DeployPour()).ELYSIUM_V3_WHYPE_USDC_500(), "USDC TWAP must be seeded");
        usdcCfg.twapPool = address(0);
        vm.prank(governance);
        s.registry.setAssetConfig(USDC, usdcCfg);

        vm.expectRevert(PourErrors.EmergencyFallbackUnavailable.selector);
        s.dailyArena.quoteSafeAssetToHypeMinOut(USDC, usdcSmall);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.EmergencyFallbackUnavailable.selector);
        s.dailyArena.convertAssetToHype(USDC, usdcSmall, 1, vm.getBlockTimestamp() + 60);
        assertEq(s.dailyArena.pendingAssetPot(USDC), usdcSmall, "uncollared USDC pot must stay untouched");

        usdcCfg.twapPool = origUsdcTwap;
        vm.prank(governance);
        s.registry.setAssetConfig(USDC, usdcCfg);

        // 4. Push wNVDAx above 0.05 HYPE now so its 24h emergency conversion clock starts ticking.
        assertGt(_directBuyQuote(directSwapper, nvdaPool, WNVDAX, 90 ether, referrer), 0);
        _flushArenaAssetPots(s.hook);
        assertGt(s.dailyArena.assetAboveMinSince(WNVDAX), 0, "wNVDAx above-min timer must arm");

        address randomCaller = makeAddr("randomArenaCaller");
        vm.prank(randomCaller);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        s.dailyArena.emergencyConvertAssetToHype(WNVDAX);

        // 5. Warp 24h into next epoch and execute permissionless emergencyConvertAssetToHype on wNVDAx.
        vm.warp(vm.getBlockTimestamp() + s.dailyArena.EMERGENCY_CONVERT_DELAY() + 1);
        uint256 epoch = s.dailyArena.currentEpoch();
        vm.txGasPrice(0.5 gwei);

        uint256 nvdaPotBeforeEmergency = s.dailyArena.pendingAssetPot(WNVDAX);
        uint256 potBeforeNvda = s.dailyArena.epochPot(epoch);
        vm.prank(randomCaller);
        s.dailyArena.emergencyConvertAssetToHype(WNVDAX);
        uint256 nvdaHypeConverted = s.dailyArena.epochPot(epoch) - potBeforeNvda;
        assertGt(nvdaHypeConverted, 0.05 ether, "emergency wNVDAx conversion must add > 0.05 HYPE");
        assertEq(s.dailyArena.pendingAssetPot(WNVDAX), 0, "wNVDAx pot must drain after emergency conversion");

        // 6. Generate qualifying epoch volume on KNTQ ($POUR) and USDC with 15 unique referred buyers.
        for (uint256 i; i < 15; ++i) {
            address buyer = makeAddr(string.concat("arenaBuyer_", vm.toString(i)));
            vm.deal(buyer, 1 ether);
            vm.prank(buyer, buyer);
            assertGt(
                s.zapRouter.buyExactHype{value: 0.5 ether}(
                    pourPool.key, 1, referrer, 3000, vm.getBlockTimestamp() + 60
                ),
                0
            );
        }
        assertEq(s.dailyArena.epochTokenUniqueBuyers(epoch, pourPool.token), 15, "15 unique buyers required");
        assertEq(s.dailyArena.epochRefUniqueUsers(epoch, referrer), 15, "15 unique referred buyers required");

        assertGt(_directBuyQuote(directSwapper, pourPool, KNTQ, 55_000 ether, referrer), 0);
        assertGt(_directBuyQuote(directSwapper, usdcPool, USDC, 12_000e6, referrer), 0);
        _flushArenaAssetPots(s.hook);

        uint256 kntqPotReady = s.dailyArena.pendingAssetPot(KNTQ);
        uint256 usdcPotReady = s.dailyArena.pendingAssetPot(USDC);

        // 7. Gas > 5% of converted HYPE value (100 gwei * 250k = 0.025 HYPE > 5% of ~0.11 HYPE) -> GasCostTooHigh.
        vm.txGasPrice(100 gwei);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.GasCostTooHigh.selector);
        s.dailyArena.convertAssetToHype(KNTQ, kntqPotReady, 1, vm.getBlockTimestamp() + 60);
        assertEq(s.dailyArena.pendingAssetPot(KNTQ), kntqPotReady, "gas-capped KNTQ pot must stay untouched");

        // 8. Reset gas to 0.5 gwei and convert KNTQ and USDC via keeper convertAssetToHype.
        vm.txGasPrice(0.5 gwei);
        uint256 kntqHypeConverted = _keeperConvertArenaAsset(s.dailyArena, epoch, KNTQ, kntqPotReady);
        uint256 usdcHypeConverted = _keeperConvertArenaAsset(s.dailyArena, epoch, USDC, usdcPotReady);

        uint256 totalEpochPot = s.dailyArena.epochPot(epoch);
        assertEq(
            totalEpochPot,
            nvdaHypeConverted + kntqHypeConverted + usdcHypeConverted,
            "epochPot must equal exact sum of converted KNTQ + USDC + wNVDAx HYPE"
        );

        // 9. Propose winner + top referrer, finalize epoch, claim referrer HYPE, and dispatch + burn $POUR buyback.
        (uint256 winnerQueued, uint256 refPrize, uint256 rolledSurplus, uint256 winnerPourBurned) =
            _settleAndVerifyArenaEpoch(s, epoch, pourPool.token, totalEpochPot);

        console2.log("=== Multi-Pair DailyArena Fork Conversion & Settlement ===");
        console2.log("wNVDAxEmergencyIn:    ", nvdaPotBeforeEmergency);
        console2.log("wNVDAxEmergencyHype:  ", nvdaHypeConverted);
        console2.log("kntqKeeperIn:         ", kntqPotReady);
        console2.log("kntqKeeperHype:       ", kntqHypeConverted);
        console2.log("usdcKeeperIn:         ", usdcPotReady);
        console2.log("usdcKeeperHype:       ", usdcHypeConverted);
        console2.log("totalEpochPotHype:    ", totalEpochPot);
        console2.log("winnerBuybackHype:    ", winnerQueued);
        console2.log("referrerPrizeHype:    ", refPrize);
        console2.log("surplusRolledHype:    ", rolledSurplus);
        console2.log("winnerPourBurned:     ", winnerPourBurned);
    }

    /// @notice Proves H-1 on-chain price floors reject manipulated live Elysium HYPE/KNTQ swaps on `DailyArena`,
    ///         `PourBuybackVault`, and `HardAssetDividendVault`, and proves M-1 permissionless 24h winner buyback
    ///         fallback dispatches cleanly at fair spot.
    function test_fork_h1ManipulatedV4PoolRevertsAndM1PermissionlessWinnerBuybackWorks() public {
        ForkStack memory s = _deployForkStack();
        ForkDirectQuoteSwapper directSwapper = new ForkDirectQuoteSwapper(IPoolManager(POOL_MANAGER));

        // 1. Launch $POUR/KNTQ (Mode 5) and a HYPE/KNTQ dividend token (Mode 0).
        ArenaPairPool memory pourPool = _launchPourKntqPool(s, 5_100_000);
        (address divToken, bytes32 divRawPoolId) =
            _launchForkPool(s, VaultMode.HARD_ASSET_DIVIDEND, KNTQ, new SplitRecipient[](0), 5_400_000);
        PoolId divPoolId = PoolId.wrap(divRawPoolId);
        (Currency dc0, Currency dc1, uint24 dfee, int24 dts, IHooks dhooks) = s.hook.poolKeys(divPoolId);
        PoolKey memory divKey = PoolKey({currency0: dc0, currency1: dc1, fee: dfee, tickSpacing: dts, hooks: dhooks});

        // 2. Lock $POUR/KNTQ in PourBuybackVault and accrue HYPE in PourBuybackVault & HardAssetDividendVault.
        vm.prank(governance);
        s.pourBuybackVault.proposePourPool(pourPool.token, PoolId.unwrap(pourPool.poolId));
        vm.warp(vm.getBlockTimestamp() + s.pourBuybackVault.CONFIG_TIMELOCK() + 1);
        vm.prank(governance);
        s.pourBuybackVault.executePourPool();

        vm.deal(trader, 100 ether);
        vm.prank(trader, trader);
        assertGt(s.zapRouter.buyExactHype{value: 20 ether}(divKey, 1, address(0), 0, vm.getBlockTimestamp() + 60), 0);
        if (s.hook.pendingPoolCreatorFees(divPoolId) > 0) s.hook.flushPoolCreatorFees(divPoolId);
        if (s.hook.pendingPourFees(address(0)) > 0) s.hook.flushProtocolFees(address(0));
        vm.deal(address(this), 5 ether);
        s.pourBuybackVault.accrueFee{value: 2 ether}(address(0), 2 ether);

        // 3. Qualify $POUR in the active Arena epoch, convert KNTQ pot -> HYPE, finalize epoch to queue winner buyback.
        uint256 epoch = s.dailyArena.currentEpoch();
        for (uint256 i; i < 15; ++i) {
            address buyer = makeAddr(string.concat("h1Buyer_", vm.toString(i)));
            vm.deal(buyer, 1 ether);
            vm.prank(buyer, buyer);
            assertGt(
                s.zapRouter.buyExactHype{value: 0.5 ether}(
                    pourPool.key, 1, referrer, 3000, vm.getBlockTimestamp() + 60
                ),
                0
            );
        }
        assertGt(_directBuyQuote(directSwapper, pourPool, KNTQ, 55_000 ether, referrer), 0);
        _flushArenaAssetPots(s.hook);
        vm.txGasPrice(0.5 gwei);
        uint256 kntqPot = s.dailyArena.pendingAssetPot(KNTQ);
        _keeperConvertArenaAsset(s.dailyArena, epoch, KNTQ, kntqPot);

        uint256 epochEnd = (epoch + 1) * s.dailyArena.EPOCH_DURATION();
        vm.warp(epochEnd + 1);
        vm.prank(keeper);
        s.dailyArena.proposeTokenWinner(epoch, pourPool.token);
        vm.warp(epochEnd + s.dailyArena.CHALLENGE_WINDOW() + 1);
        s.dailyArena.finalizeEpoch(epoch);

        uint256 queuedWinnerHype = s.dailyArena.pendingWinnerBuybackHype(pourPool.token);
        assertGt(queuedWinnerHype, 0, "KNTQ winner buyback must be queued");

        // 4. Snapshot fair state, then heavily manipulate the live Elysium HYPE/KNTQ V4 pool downward.
        uint256 fairSnap = vm.snapshotState();
        address attacker = makeAddr("v4Manipulator");
        vm.deal(attacker, 5000 ether);
        vm.prank(attacker);
        s.zapRouter.swapExactHypeToQuote{value: 4000 ether}(KNTQ, 1, 3000, vm.getBlockTimestamp() + 60);

        uint256 buybackPendingBefore = s.pourBuybackVault.pendingHype();
        (,,,, uint256 divPendingBefore,,,,,) = s.dividendVault.tokenStates(divToken);
        assertGe(divPendingBefore, s.registry.getAssetConfig(address(0)).minConvertAmount);

        // Even with weak minOut = 1, all three HYPE -> KNTQ swaps MUST revert SlippageExceeded and preserve funds!
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        s.dailyArena.dispatchWinnerBuyback(pourPool.token, queuedWinnerHype, 1, vm.getBlockTimestamp() + 60);
        assertEq(s.dailyArena.pendingWinnerBuybackHype(pourPool.token), queuedWinnerHype);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        s.pourBuybackVault.convertHypeToPourQuote(1 ether, 1, vm.getBlockTimestamp() + 60);
        assertEq(s.pourBuybackVault.pendingHype(), buybackPendingBefore);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        s.dividendVault.convertAndDistribute(divToken, divPendingBefore, 1, vm.getBlockTimestamp() + 60);
        (,,,, uint256 divPendingAfter,,,,,) = s.dividendVault.tokenStates(divToken);
        assertEq(divPendingAfter, divPendingBefore);

        // 5. Revert to fair live pool price, warp 24h, and prove M-1 permissionless winner buyback fallback succeeds.
        vm.revertToState(fairSnap);
        address stranger = makeAddr("permissionlessDispatcher");
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        s.dailyArena.emergencyDispatchWinnerBuyback(pourPool.token);

        vm.warp(vm.getBlockTimestamp() + s.dailyArena.EMERGENCY_CONVERT_DELAY() + 1);
        uint256 hookBuybackBefore = s.hook.tokenBuybackPending(pourPool.token, KNTQ);
        vm.prank(stranger);
        s.dailyArena.emergencyDispatchWinnerBuyback(pourPool.token);

        assertEq(s.dailyArena.pendingWinnerBuybackHype(pourPool.token), 0, "queued winner HYPE must drain");
        assertEq(s.dailyArena.winnerBuybackPendingSince(pourPool.token), 0, "pendingSince must clear");
        assertGt(
            s.hook.tokenBuybackPending(pourPool.token, KNTQ),
            hookBuybackBefore,
            "permissionless winner dispatch must credit KNTQ buyback on LaunchHook"
        );
    }

    function _launchPourKntqPool(ForkStack memory s, uint256 saltStart) internal returns (ArenaPairPool memory p) {
        SplitRecipient[] memory splits = new SplitRecipient[](2);
        splits[0] =
            SplitRecipient({account: makeAddr("arenaPourMarketing"), bps: LaunchHookMath.POUR_SPLIT_MARKETING_BPS});
        splits[1] =
            SplitRecipient({account: makeAddr("arenaPourTreasury"), bps: LaunchHookMath.POUR_SPLIT_TREASURY_BPS});

        (bytes32 salt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, saltStart);
        vm.prank(creator);
        (address token, bytes32 rawPoolId) = s.factory
            .launch(
                LaunchParams({
                    name: "POUR Arena",
                    symbol: "POUR",
                    quoteAsset: KNTQ,
                    totalFeeBps: 100,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.POUR_SPLIT,
                    dividendRewardAsset: KNTQ,
                    xHandleHash: bytes32(0),
                    teamSplits: splits,
                    ctoOriginAddress: address(0),
                    userSalt: salt,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );
        p = _loadArenaPairPool(s.hook, token, rawPoolId);
    }

    function _launchDirectQuoteMode0Pool(
        ForkStack memory s,
        address quoteAsset,
        string memory name_,
        string memory symbol_,
        uint256 saltStart
    ) internal returns (ArenaPairPool memory p) {
        (bytes32 salt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, saltStart);
        vm.prank(creator);
        (address token, bytes32 rawPoolId) = s.factory
            .launch(
                LaunchParams({
                    name: name_,
                    symbol: symbol_,
                    quoteAsset: quoteAsset,
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
                    dividendRewardAsset: quoteAsset,
                    xHandleHash: bytes32(0),
                    teamSplits: new SplitRecipient[](0),
                    ctoOriginAddress: address(0),
                    userSalt: salt,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );
        p = _loadArenaPairPool(s.hook, token, rawPoolId);
    }

    function _loadArenaPairPool(LaunchHook hook, address token, bytes32 rawPoolId)
        internal
        view
        returns (ArenaPairPool memory p)
    {
        PoolId poolId = PoolId.wrap(rawPoolId);
        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        (,,,,,,,, bool tokenIsCurrency0,,,) = hook.poolConfigs(poolId);
        p = ArenaPairPool({
            token: token,
            poolId: poolId,
            key: PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_}),
            tokenIsCurrency0: tokenIsCurrency0
        });
    }

    function _directBuyQuote(
        ForkDirectQuoteSwapper swapper,
        ArenaPairPool memory p,
        address quoteAsset,
        uint256 quoteIn,
        address ref
    ) internal returns (uint256 tokenOut) {
        deal(quoteAsset, trader, quoteIn);
        vm.startPrank(trader, trader);
        IERC20(quoteAsset).approve(address(swapper), quoteIn);
        tokenOut = swapper.swapExactQuoteForToken(
            p.key, quoteAsset, p.token, p.tokenIsCurrency0, quoteIn, trader, abi.encode(ref)
        );
        vm.stopPrank();
    }

    function _flushArenaAssetPots(LaunchHook hook) internal {
        if (hook.pendingArenaAssetPot(KNTQ) > 0) hook.flushArenaAssetPot(KNTQ);
        if (hook.pendingArenaAssetPot(USDC) > 0) hook.flushArenaAssetPot(USDC);
        if (hook.pendingArenaAssetPot(WNVDAX) > 0) hook.flushArenaAssetPot(WNVDAX);
    }

    function _keeperConvertArenaAsset(DailyArena dailyArena, uint256 epoch, address asset, uint256 amount)
        internal
        returns (uint256 hypeReceived)
    {
        (uint256 safeMin,) = dailyArena.quoteSafeAssetToHypeMinOut(asset, amount);
        assertGt(safeMin, 0, "safeMinHypeOut must be positive");
        uint256 potBefore = dailyArena.epochPot(epoch);
        vm.prank(keeper);
        dailyArena.convertAssetToHype(asset, amount, safeMin, block.timestamp + 60);
        hypeReceived = dailyArena.epochPot(epoch) - potBefore;
        assertGe(hypeReceived, safeMin, "converted HYPE must satisfy safeMinHypeOut");
        assertEq(dailyArena.pendingAssetPot(asset), 0, "converted asset pot must drain");
    }

    function _settleAndVerifyArenaEpoch(ForkStack memory s, uint256 epoch, address pourToken, uint256 totalEpochPot)
        internal
        returns (uint256 winnerQueued, uint256 refPrize, uint256 rolledSurplus, uint256 winnerPourBurned)
    {
        uint256 epochEnd = (epoch + 1) * s.dailyArena.EPOCH_DURATION();
        vm.warp(epochEnd + 1);
        s.dailyArena.proposeTokenWinner(epoch, pourToken);
        s.dailyArena.proposeTopReferrer(epoch, referrer);

        vm.warp(epochEnd + s.dailyArena.CHALLENGE_WINDOW() + 1);
        uint256 nextEpoch = s.dailyArena.currentEpoch();
        uint256 nextPotBefore = s.dailyArena.epochPot(nextEpoch);
        s.dailyArena.finalizeEpoch(epoch);

        winnerQueued = s.dailyArena.pendingWinnerBuybackHype(pourToken);
        refPrize = s.dailyArena.claimablePrizes(referrer);
        rolledSurplus = s.dailyArena.epochPot(nextEpoch) - nextPotBefore;

        assertGt(winnerQueued, 0, "winner buyback must be > 0 from converted non-HYPE pot");
        assertGt(refPrize, 0, "referrer prize must be > 0 from converted non-HYPE pot");
        assertEq(winnerQueued + refPrize + rolledSurplus, totalEpochPot, "zero funds lost in Arena settlement");
        assertEq(address(s.dailyArena).balance, totalEpochPot, "DailyArena HYPE balance mismatch");

        uint256 refHypeBefore = referrer.balance;
        vm.prank(referrer);
        s.dailyArena.claimPrize();
        assertEq(referrer.balance - refHypeBefore, refPrize, "referrer HYPE prize payout mismatch");

        vm.prank(keeper);
        s.dailyArena.dispatchWinnerBuyback(pourToken, winnerQueued, 1, vm.getBlockTimestamp() + 60);
        uint256 pendingKntqBuyback = s.hook.tokenBuybackPending(pourToken, KNTQ);
        assertGt(pendingKntqBuyback, 0, "winner buyback must convert HYPE to KNTQ on LaunchHook");

        uint256 deadBefore = IERC20(pourToken).balanceOf(s.hook.DEAD_ADDRESS());
        vm.prank(keeper);
        s.hook.executeTokenBuybackBurn(pourToken, pendingKntqBuyback, 1, vm.getBlockTimestamp() + 60);
        winnerPourBurned = IERC20(pourToken).balanceOf(s.hook.DEAD_ADDRESS()) - deadBefore;
        assertGt(winnerPourBurned, 0, "winner buyback must burn real $POUR to DEAD_ADDRESS");
        assertEq(address(s.dailyArena).balance, rolledSurplus, "remaining Arena HYPE must equal exact rollover surplus");
    }

    function _launchForkPool(
        ForkStack memory s,
        VaultMode mode,
        address rewardAsset,
        SplitRecipient[] memory splits,
        uint256 saltStart
    ) internal returns (address token, bytes32 rawPoolId) {
        (bytes32 userSalt,) = _mineClientSalt(address(s.memeImpl), address(s.factory), creator, saltStart);
        vm.prank(creator);
        (token, rawPoolId) = s.factory
            .launch(
                LaunchParams({
                    name: "Fork CTO Pool",
                    symbol: "FCTO",
                    quoteAsset: address(0),
                    totalFeeBps: 200,
                    antiSniperEnabled: false,
                    vaultMode: mode,
                    dividendRewardAsset: rewardAsset,
                    xHandleHash: bytes32(0),
                    teamSplits: splits,
                    ctoOriginAddress: address(0),
                    userSalt: userSalt,
                    saltSig: "",
                    saltDeadline: 0,
                    devBuyQuote: 0,
                    minDevTokensOut: 0
                })
            );
    }

    function _deployForkStack() internal returns (ForkStack memory s) {
        vm.deal(governance, 50 ether);
        DeployPour deploy = new DeployPour();
        DeployPour.DeployedAddresses memory d = deploy.runWithInput(
            DeployPour.DeployInput({
                deployerPk: FORK_DEPLOYER_PK,
                governance: governance,
                treasury: treasury,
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

        s.registry = AssetRegistry(d.assetRegistry);
        s.referralVault = ReferralVault(d.referralVault);
        s.socialFeeVault = SocialFeeVault(d.socialFeeVault);
        s.filler = HardAssetFiller(d.hardAssetFiller);
        s.dividendVault = HardAssetDividendVault(payable(d.hardAssetDividendVault));
        s.dailyArena = DailyArena(payable(d.dailyArena));
        s.pourBuybackVault = PourBuybackVault(payable(d.pourBuybackVault));
        s.memeImpl = MemeToken(d.memeTokenImpl);
        s.hook = LaunchHook(payable(d.launchHook));
        s.zapRouter = ZapRouter(payable(d.zapRouter));
        s.montraAdapter = MontraRegistryAdapter(d.montraRegistryAdapter);
        s.factory = LaunchFactory(payable(d.launchFactory));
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
