// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {PourLens} from "../src/periphery/PourLens.sol";
import {
    AssetConfig,
    IMontraRegistry,
    LaunchParams,
    PairRoute,
    RouteVenue,
    SplitRecipient,
    VaultMode
} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

contract LensMockERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract LensRevertingToken {
    function totalSupply() external pure returns (uint256) {
        revert("NO_SUPPLY");
    }

    function balanceOf(address) external pure returns (uint256) {
        revert("NO_BALANCE");
    }
}

contract LensEmptyFallbackToken {
    fallback() external {}
}

contract LensDummyWHYPE is ERC20 {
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

contract LensDummyRouter {}

contract LensDummyZapRouter {}

contract LensMockV3Pool {
    address public token0;
    address public token1;
    uint24 public fee;

    constructor(address token0_, address token1_, uint24 fee_) {
        token0 = token0_;
        token1 = token1_;
        fee = fee_;
    }

    function slot0() external pure returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (1 << 96, 0, 0, 64, 64, 0, true);
    }
}

contract LensMockV3Factory {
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

contract LensMockMontraRegistry is IMontraRegistry {
    mapping(address token => bool) public registered;

    function setRegistered(address token, bool status) external {
        registered[token] = status;
    }

    function isRegistered(address token) external view override returns (bool) {
        return registered[token];
    }
}

contract LensHookCreate2Deployer {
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

contract LensTestSwapRouter is IUnlockCallback {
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
                poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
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

contract PourLensTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    IPoolManager internal poolManager;
    LensMockV3Factory internal v3Factory;
    AssetRegistry internal registry;
    ReferralVault internal referralVault;
    SocialFeeVault internal socialFeeVault;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal dividendVault;
    DailyArena internal dailyArena;
    PourBuybackVault internal pourBuybackVault;
    MemeToken internal memeImpl;
    LaunchHook internal hook;
    LaunchFactory internal factory;
    PourLens internal lens;
    LensTestSwapRouter internal swapRouter;
    LensHookCreate2Deployer internal hookDeployer;
    LensDummyWHYPE internal whype;
    LensDummyRouter internal v3Router;
    LensDummyZapRouter internal zapRouter;
    LensMockMontraRegistry internal montraRegistry;
    LensMockERC20 internal rewardAsset;

    uint256 internal attestorPk = 0xA11E5702;
    address internal oauthAttestor;
    address internal governance = makeAddr("lensGovernance");
    address internal keeper = makeAddr("lensKeeper");
    address internal treasury = makeAddr("lensTreasury");
    address internal creator = makeAddr("lensCreator");
    address internal trader = makeAddr("lensTrader");
    address internal referrer = makeAddr("lensReferrer");
    address internal teamA = makeAddr("lensTeamA");
    address internal teamB = makeAddr("lensTeamB");

    function setUp() public {
        vm.warp(1_700_006_400); // Exact UTC midnight boundary (19676 * 86400)
        oauthAttestor = vm.addr(attestorPk);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        whype = new LensDummyWHYPE();
        v3Router = new LensDummyRouter();
        zapRouter = new LensDummyZapRouter();
        montraRegistry = new LensMockMontraRegistry();
        v3Factory = new LensMockV3Factory();
        registry = new AssetRegistry(governance, address(poolManager), address(v3Factory), address(whype));
        referralVault = new ReferralVault();
        socialFeeVault = new SocialFeeVault(governance, oauthAttestor);
        filler = new HardAssetFiller(governance, treasury, keeper);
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
        hookDeployer = new LensHookCreate2Deployer();
        swapRouter = new LensTestSwapRouter(poolManager);
        rewardAsset = new LensMockERC20("SpaceX Token", "EQSPCX");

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
        bytes32 hookSalt;
        address predictedHook;
        for (uint256 i; i < 200_000; ++i) {
            hookSalt = bytes32(i);
            predictedHook = hookDeployer.predict(hookSalt, initCodeHash);
            if ((uint160(predictedHook) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) {
                break;
            }
        }
        require((uint160(predictedHook) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS, "HOOK_SALT_NOT_FOUND");
        hook = LaunchHook(payable(hookDeployer.deploy(hookSalt, creationCode)));

        factory = new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            governance,
            address(0),
            address(rewardAsset)
        );

        factory.setZapRouterOnce(address(zapRouter));
        hook.setLaunchFactoryOnce(address(factory));
        hook.setZapRouterOnce(address(swapRouter));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));

        lens = new PourLens(
            address(poolManager),
            address(registry),
            address(factory),
            address(hook),
            address(dividendVault),
            address(socialFeeVault),
            address(referralVault),
            address(dailyArena),
            address(pourBuybackVault)
        );

        vm.startPrank(governance);
        registry.setAssetConfig(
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
        registry.setAssetConfig(
            address(rewardAsset),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.05 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        vm.stopPrank();

        vm.deal(creator, 1000 ether);
        vm.deal(trader, 1000 ether);
    }

    function _mineClientSalt(address who, uint256 startNonce) internal view returns (bytes32 userSalt) {
        for (uint256 i = startNonce; i < startNonce + 500_000; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt;
            assembly ("memory-safe") {
                let ptr := mload(0x40)
                mstore(ptr, shl(96, who))
                mstore(add(ptr, 20), userSalt)
                effectiveSalt := keccak256(ptr, 52)
            }
            address predicted = VanityCloneLib.predictClone(address(memeImpl), effectiveSalt, address(factory));
            if ((uint160(predicted) & VanityCloneLib.DEFAULT_VANITY_MASK) == VanityCloneLib.DEFAULT_VANITY_SUFFIX) {
                return userSalt;
            }
        }
        revert("SALT_NOT_FOUND");
    }

    function _launchHypePool(
        string memory name_,
        string memory symbol_,
        uint16 feeBps,
        bool antiSniper,
        VaultMode mode,
        address divReward,
        bytes32 handleHash,
        SplitRecipient[] memory splits,
        address ctoOrigin,
        uint256 saltHint,
        uint256 devBuyQuote
    ) internal returns (address token, bytes32 poolId) {
        bytes32 userSalt = _mineClientSalt(creator, saltHint);
        LaunchParams memory p = LaunchParams({
            name: name_,
            symbol: symbol_,
            quoteAsset: address(0),
            totalFeeBps: feeBps,
            antiSniperEnabled: antiSniper,
            vaultMode: mode,
            dividendRewardAsset: divReward,
            xHandleHash: handleHash,
            teamSplits: splits,
            ctoOriginAddress: ctoOrigin,
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: devBuyQuote,
            minDevTokensOut: devBuyQuote > 0 ? 1 : 0
        });
        vm.prank(creator);
        return factory.launch{value: devBuyQuote}(p);
    }

    function _buyHype(address token, address buyer, uint256 amountIn, address ref) internal {
        PoolId pid = hook.tokenToPoolId(token);
        PourLens.TokenOverview memory ov = lens.getTokenOverview(token);
        require(ov.exists && PoolId.unwrap(pid) == ov.poolId, "MISSING_POOL");

        bytes memory hookData = abi.encode(ref, buyer);
        vm.prank(buyer, buyer);
        swapRouter.swap{value: amountIn}(
            ov.poolKey,
            IPoolManager.SwapParams({
                zeroForOne: !ov.config.tokenIsCurrency0,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: !ov.config.tokenIsCurrency0
                    ? TickMath.MIN_SQRT_PRICE + 1
                    : TickMath.MAX_SQRT_PRICE - 1
            }),
            hookData
        );
    }

    /*//////////////////////////////////////////////////////////////
                             CONSTRUCTOR TESTS
    //////////////////////////////////////////////////////////////*/

    function test_constructor_revertsZeroOrEoaDependencies() public {
        address eoa = makeAddr("eoaDependency");
        address[9] memory valid = [
            address(poolManager),
            address(registry),
            address(factory),
            address(hook),
            address(dividendVault),
            address(socialFeeVault),
            address(referralVault),
            address(dailyArena),
            address(pourBuybackVault)
        ];

        for (uint256 i; i < 9; ++i) {
            address[9] memory argsZero = valid;
            argsZero[i] = address(0);
            vm.expectRevert(PourErrors.ZeroAddress.selector);
            new PourLens(
                argsZero[0],
                argsZero[1],
                argsZero[2],
                argsZero[3],
                argsZero[4],
                argsZero[5],
                argsZero[6],
                argsZero[7],
                argsZero[8]
            );

            address[9] memory argsEoa = valid;
            argsEoa[i] = eoa;
            vm.expectRevert(PourErrors.ZeroAddress.selector);
            new PourLens(
                argsEoa[0],
                argsEoa[1],
                argsEoa[2],
                argsEoa[3],
                argsEoa[4],
                argsEoa[5],
                argsEoa[6],
                argsEoa[7],
                argsEoa[8]
            );
        }
    }

    /*//////////////////////////////////////////////////////////////
                        EFFECTIVE BUY FEE HELPER TESTS
    //////////////////////////////////////////////////////////////*/

    function test_computeEffectiveBuyFeeBps_boundaries() public view {
        uint40 t0 = 1_700_000_000;
        // Disabled -> always base fee.
        assertEq(lens.computeEffectiveBuyFeeBps(200, t0, false, t0), 200);
        // At t <= launchedAt -> SNIPER_START_FEE_BPS (9900).
        assertEq(lens.computeEffectiveBuyFeeBps(200, t0, true, t0), 9900);
        assertEq(lens.computeEffectiveBuyFeeBps(200, t0, true, t0 - 10), 9900);
        // Halfway through 900s decay (450s remaining): 200 + (9700 * 450) / 900 = 5050.
        assertEq(lens.computeEffectiveBuyFeeBps(200, t0, true, t0 + 450), 5050);
        // At and past decay end -> base fee.
        assertEq(lens.computeEffectiveBuyFeeBps(200, t0, true, t0 + 900), 200);
        assertEq(lens.computeEffectiveBuyFeeBps(200, t0, true, t0 + 10_000), 200);
        // Base fee >= 9900 clamps cleanly.
        assertEq(lens.computeEffectiveBuyFeeBps(9900, t0, true, t0 + 100), 9900);
        assertEq(lens.computeEffectiveBuyFeeBps(10_000, t0, true, t0 + 100), 10_000);
    }

    function testFuzz_computeEffectiveBuyFeeBps_monotoneAndBounded(
        uint16 baseFeeBps,
        uint40 launchedAt,
        uint256 elapsed
    ) public view {
        baseFeeBps = uint16(bound(baseFeeBps, 40, 500));
        elapsed = bound(elapsed, 0, 10_000);
        uint256 ts = uint256(launchedAt) + elapsed;

        uint16 fee = lens.computeEffectiveBuyFeeBps(baseFeeBps, launchedAt, true, ts);
        assertGe(fee, baseFeeBps);
        assertLe(fee, 9900);

        if (elapsed > 0) {
            uint16 prevFee = lens.computeEffectiveBuyFeeBps(baseFeeBps, launchedAt, true, ts - 1);
            assertLe(fee, prevFee);
        }
    }

    /*//////////////////////////////////////////////////////////////
                      TOKEN OVERVIEW & BATCHED VIEW TESTS
    //////////////////////////////////////////////////////////////*/

    function test_getTokenOverview_unknownZeroAndEoaReturnFalseWithoutReverting() public {
        PourLens.TokenOverview memory ovZero = lens.getTokenOverview(address(0));
        assertFalse(ovZero.exists);
        assertEq(ovZero.token, address(0));
        assertEq(ovZero.poolId, bytes32(0));

        address randomEoa = makeAddr("unknownToken");
        PourLens.TokenOverview memory ovEoa = lens.getTokenOverview(randomEoa);
        assertFalse(ovEoa.exists);
        assertEq(ovEoa.token, randomEoa);
        assertEq(ovEoa.totalSupply, 0);
        assertFalse(ovEoa.dividend.registered);
    }

    function test_getTokenOverview_dividendAntiSniperCtoAndBuybackBurn() public {
        uint256 tStart = vm.getBlockTimestamp();

        // 1. Dividend pool with anti-sniper enabled + dev buy.
        (address divToken, bytes32 divPoolId) = _launchHypePool(
            "SpaceX Token",
            "SPCXG",
            200,
            true,
            VaultMode.HARD_ASSET_DIVIDEND,
            address(rewardAsset),
            bytes32(0),
            new SplitRecipient[](0),
            address(0),
            1,
            1 ether
        );

        PourLens.TokenOverview memory ov0 = lens.getTokenOverview(divToken);
        assertTrue(ov0.exists);
        assertEq(ov0.poolId, divPoolId);
        assertEq(ov0.config.creator, creator);
        assertEq(ov0.config.totalFeeBps, 200);
        assertTrue(ov0.config.antiSniperEnabled);
        assertGt(ov0.sqrtPriceX96, 0);
        assertGt(ov0.liquidity, 0);
        assertEq(ov0.effectiveBuyFeeBps, 9900);
        assertEq(ov0.totalSupply, factory.FIXED_SUPPLY());
        assertTrue(ov0.dividend.registered);
        assertEq(ov0.dividend.rewardAsset, address(rewardAsset));
        assertGt(ov0.dividend.eligibleSupply, 0);
        assertFalse(ov0.dividend.emergencyReady);

        // Warp past anti-sniper window, execute swap to accrue dividend quote, then verify emergencyReady after 24h.
        vm.warp(tStart + 901);
        _buyHype(divToken, trader, 5 ether, referrer);
        if (hook.pendingPoolCreatorFees(PoolId.wrap(divPoolId)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(divPoolId));
        }

        PourLens.TokenOverview memory ovAfterBuy = lens.getTokenOverview(divToken);
        assertEq(ovAfterBuy.effectiveBuyFeeBps, 200);
        assertGt(ovAfterBuy.dividend.pendingQuote, 0);
        assertGt(ovAfterBuy.dividend.firstPendingSince, 0);
        assertFalse(ovAfterBuy.dividend.emergencyReady);

        vm.warp(uint256(ovAfterBuy.dividend.firstPendingSince) + dividendVault.EMERGENCY_STALL_WINDOW());
        // With twapPool == address(0) on a cross-asset dividend pair, emergencyReady MUST remain false.
        PourLens.TokenOverview memory ovNoTwap = lens.getTokenOverview(divToken);
        assertFalse(ovNoTwap.dividend.emergencyReady);

        // Once governance configures a TWAP pool (with v3FeeTier == 0 falling back to rewardCfg.v3FeeTier),
        // emergencyReady flips true.
        (address t0, address t1) = address(whype) < address(rewardAsset)
            ? (address(whype), address(rewardAsset))
            : (address(rewardAsset), address(whype));
        LensMockV3Pool twapPool = new LensMockV3Pool(t0, t1, 3000);
        v3Factory.setPool(t0, t1, 3000, address(twapPool));
        PairRoute memory twapOnlyRoute;
        twapOnlyRoute.venue = RouteVenue.V3;
        twapOnlyRoute.twapPool = address(twapPool);
        vm.prank(governance);
        registry.setPairRoute(address(0), address(rewardAsset), twapOnlyRoute);
        PourLens.TokenOverview memory ovStalled = lens.getTokenOverview(divToken);
        assertTrue(ovStalled.dividend.emergencyReady);

        // 2. Verified Montra CTO pool with TEAM_CTO_SPLIT.
        address montraOrigin = address(new LensMockERC20("Old Montra", "OLDM"));
        montraRegistry.setRegistered(montraOrigin, true);
        SplitRecipient[] memory splits = new SplitRecipient[](2);
        splits[0] = SplitRecipient({account: teamA, bps: 7000});
        splits[1] = SplitRecipient({account: teamB, bps: 3000});

        (address ctoToken,) = _launchHypePool(
            "CTO Token",
            "CTOG",
            300,
            false,
            VaultMode.TEAM_CTO_SPLIT,
            address(0),
            bytes32(0),
            splits,
            montraOrigin,
            50_000,
            0
        );

        PourLens.TokenOverview memory ovCto = lens.getTokenOverview(ctoToken);
        assertTrue(ovCto.exists);
        assertTrue(ovCto.config.isCto);
        assertEq(ovCto.ctoOriginAddress, montraOrigin);
        assertEq(ovCto.teamSplits.length, 2);
        assertEq(ovCto.teamSplits[0].account, teamA);
        assertEq(ovCto.teamSplits[0].bps, 7000);
        assertEq(ovCto.teamSplits[1].account, teamB);
        assertEq(ovCto.teamSplits[1].bps, 3000);

        // 3. BUYBACK_BURN pool with keeper buyback burn.
        (address burnToken, bytes32 burnPoolId) = _launchHypePool(
            "Burn Token",
            "BURNG",
            200,
            false,
            VaultMode.BUYBACK_BURN,
            address(0),
            bytes32(0),
            new SplitRecipient[](0),
            address(0),
            100_000,
            1 ether
        );

        _buyHype(burnToken, trader, 10 ether, address(0));
        if (hook.pendingPoolCreatorFees(PoolId.wrap(burnPoolId)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(burnPoolId));
        }

        uint256 pendingBuyback = hook.tokenBuybackPending(burnToken, address(0));
        assertGt(pendingBuyback, 0);
        vm.prank(keeper);
        hook.executeTokenBuybackBurn(burnToken, pendingBuyback, 1, vm.getBlockTimestamp() + 60);

        PourLens.TokenOverview memory ovBurn = lens.getTokenOverview(burnToken);
        assertGt(ovBurn.totalTokenBurned, 0);
        assertGe(ovBurn.deadBalance, ovBurn.totalTokenBurned);
        assertEq(ovBurn.lastTokenBuybackAt, uint40(vm.getBlockTimestamp()));

        // 4. Batched getTokensOverview including an unknown token.
        address[] memory batch = new address[](4);
        batch[0] = divToken;
        batch[1] = ctoToken;
        batch[2] = burnToken;
        batch[3] = makeAddr("notAToken");

        PourLens.TokenOverview[] memory overviews = lens.getTokensOverview(batch);
        assertEq(overviews.length, 4);
        assertTrue(overviews[0].exists);
        assertTrue(overviews[1].exists);
        assertTrue(overviews[2].exists);
        assertFalse(overviews[3].exists);
    }

    /*//////////////////////////////////////////////////////////////
                        ACCOUNT PORTFOLIO TESTS
    //////////////////////////////////////////////////////////////*/

    function test_getAccountPortfolio_aggregatesBalancesDividendsReferralsAndTeamClaims() public {
        SplitRecipient[] memory splits = new SplitRecipient[](1);
        splits[0] = SplitRecipient({account: teamA, bps: 10_000});

        (address divToken, bytes32 divPoolId) = _launchHypePool(
            "Div Token",
            "DIVT",
            200,
            false,
            VaultMode.HARD_ASSET_DIVIDEND,
            address(0), // Native HYPE reward for instant 1:1 conversion
            bytes32(0),
            new SplitRecipient[](0),
            address(0),
            1,
            0
        );
        (address teamToken, bytes32 teamPoolId) = _launchHypePool(
            "Team Token",
            "TEAMT",
            200,
            false,
            VaultMode.TEAM_CTO_SPLIT,
            address(0),
            bytes32(0),
            splits,
            address(0),
            50_000,
            0
        );

        _buyHype(divToken, trader, 10 ether, referrer);
        _buyHype(teamToken, trader, 10 ether, referrer);

        if (hook.pendingPoolCreatorFees(PoolId.wrap(divPoolId)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(divPoolId));
        }
        if (hook.pendingPoolCreatorFees(PoolId.wrap(teamPoolId)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(teamPoolId));
        }
        if (hook.pendingReferralFees(referrer, address(0)) > 0) {
            hook.flushReferralFees(referrer, address(0));
        }

        // Convert native HYPE dividends 1:1 and advance across the linear stream so trader has claimable dividends.
        (,,,, uint256 pendingQuote,,,,,) = dividendVault.tokenStates(divToken);
        vm.prank(keeper);
        dividendVault.convertAndDistribute(divToken, pendingQuote, pendingQuote, vm.getBlockTimestamp() + 60);
        vm.warp(vm.getBlockTimestamp() + dividendVault.REWARD_STREAM_DURATION());

        LensRevertingToken badToken = new LensRevertingToken();
        LensEmptyFallbackToken emptyFallbackToken = new LensEmptyFallbackToken();
        address[] memory tokens = new address[](5);
        tokens[0] = divToken;
        tokens[1] = teamToken;
        tokens[2] = address(badToken);
        tokens[3] = address(emptyFallbackToken);
        tokens[4] = address(0);

        address[] memory assets = new address[](1);
        assets[0] = address(0);

        PourLens.AccountPortfolio memory traderPort = lens.getAccountPortfolio(trader, tokens, assets);
        assertEq(traderPort.account, trader);
        assertEq(traderPort.nativeBalance, trader.balance);
        assertEq(traderPort.tokenPositions.length, 5);
        assertGt(traderPort.tokenPositions[0].balance, 0);
        assertGt(traderPort.tokenPositions[0].pendingDividend, 0);
        assertEq(traderPort.tokenPositions[0].dividendRewardAsset, address(0));
        assertFalse(traderPort.tokenPositions[0].dividendExcluded);
        assertGt(traderPort.tokenPositions[1].balance, 0);
        assertEq(traderPort.tokenPositions[1].pendingDividend, 0);
        // Reverting ERC-20, empty-fallback contract, and address(0) degrade cleanly to 0 without reverting the batch.
        assertEq(traderPort.tokenPositions[2].balance, 0);
        assertEq(traderPort.tokenPositions[3].balance, 0);
        assertEq(traderPort.tokenPositions[4].balance, 0);

        PourLens.AccountPortfolio memory refPort = lens.getAccountPortfolio(referrer, tokens, assets);
        assertGt(refPort.assetClaims[0].referralClaimable, 0);

        PourLens.AccountPortfolio memory teamPort = lens.getAccountPortfolio(teamA, tokens, assets);
        assertGt(teamPort.assetClaims[0].teamClaimable, 0);
    }

    /*//////////////////////////////////////////////////////////////
                        DAILY ARENA SNAPSHOT TESTS
    //////////////////////////////////////////////////////////////*/

    function test_getArenaSnapshot_fullEpochLifecycleAndOverflowGuard() public {
        (address tokenA,) = _launchHypePool(
            "Arena Token",
            "ARNA",
            200,
            false,
            VaultMode.BUYBACK_BURN,
            address(0),
            bytes32(0),
            new SplitRecipient[](0),
            address(0),
            1,
            0
        );

        uint256 epoch = dailyArena.currentEpoch();

        // 15 unique buyers >= 0.25 HYPE each with referrer so both token and referrer qualify.
        for (uint256 i; i < 15; ++i) {
            address buyer = address(uint160(0xB000 + i));
            vm.deal(buyer, 2 ether);
            _buyHype(tokenA, buyer, 0.5 ether, referrer);
        }
        if (hook.pendingArenaPot(epoch) > 0) {
            hook.flushArenaPot(epoch);
        }

        address[] memory candTokens = new address[](1);
        candTokens[0] = tokenA;
        address[] memory candRefs = new address[](1);
        candRefs[0] = referrer;

        PourLens.ArenaSnapshot memory snapActive = lens.getArenaSnapshot(epoch, candTokens, candRefs);
        assertEq(snapActive.epoch, epoch);
        assertEq(snapActive.currentEpoch, epoch);
        assertFalse(snapActive.finalized);
        assertFalse(snapActive.challengeWindowOpen);
        assertFalse(snapActive.canFinalize);
        assertGt(snapActive.epochPot, 0);
        assertEq(snapActive.tokens[0].uniqueBuyers, 15);
        assertTrue(snapActive.tokens[0].eligible);
        assertGt(snapActive.tokens[0].score, 0);
        assertEq(snapActive.referrers[0].uniqueUsers, 15);
        assertTrue(snapActive.referrers[0].eligible);
        assertGt(snapActive.referrers[0].score, 0);

        // Advance into the 15-minute challenge window and propose token + referrer.
        vm.warp(snapActive.epochEnd + 10);
        dailyArena.proposeTokenWinner(epoch, tokenA);
        dailyArena.proposeTopReferrer(epoch, referrer);

        PourLens.ArenaSnapshot memory snapChallenge = lens.getArenaSnapshot(epoch, candTokens, candRefs);
        assertTrue(snapChallenge.challengeWindowOpen);
        assertFalse(snapChallenge.canFinalize);
        assertEq(snapChallenge.leadingToken, tokenA);
        assertEq(snapChallenge.leadingTokenScore, snapActive.tokens[0].score);
        assertEq(snapChallenge.topReferrers[0], referrer);
        assertEq(snapChallenge.topReferrerScores[0], snapActive.referrers[0].score);

        // Advance past challenge window -> canFinalize == true.
        vm.warp(snapActive.challengeWindowEnd + 1);
        PourLens.ArenaSnapshot memory snapReady = lens.getArenaSnapshot(epoch, candTokens, candRefs);
        assertFalse(snapReady.challengeWindowOpen);
        assertTrue(snapReady.canFinalize);

        dailyArena.finalizeEpoch(epoch);
        PourLens.ArenaSnapshot memory snapDone = lens.getArenaSnapshot(epoch, candTokens, candRefs);
        assertTrue(snapDone.finalized);
        assertFalse(snapDone.canFinalize);

        // Verify referrer arena claimable prize reflects in AccountPortfolio.
        PourLens.AccountPortfolio memory refPort =
            lens.getAccountPortfolio(referrer, new address[](0), new address[](0));
        assertGt(refPort.arenaClaimablePrize, 0);

        // Extreme epoch overflow guard reverts cleanly.
        uint256 overflowEpoch = type(uint256).max / dailyArena.EPOCH_DURATION();
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        lens.getArenaSnapshot(overflowEpoch, candTokens, candRefs);
    }

    /*//////////////////////////////////////////////////////////////
                        X-HANDLE SOCIAL VAULT TESTS
    //////////////////////////////////////////////////////////////*/

    function test_getXVaultOverview_accrualExpiryAndPermanentBinding() public {
        bytes32 handleA = keccak256("pourbuilder");
        bytes32 handleB = keccak256("expiredbuilder");

        (address tokenA, bytes32 poolA) = _launchHypePool(
            "Social A",
            "SOCA",
            200,
            false,
            VaultMode.X_HANDLE_SOCIAL,
            address(0),
            handleA,
            new SplitRecipient[](0),
            address(0),
            1,
            0
        );
        (address tokenB, bytes32 poolB) = _launchHypePool(
            "Social B",
            "SOCB",
            200,
            false,
            VaultMode.X_HANDLE_SOCIAL,
            address(0),
            handleB,
            new SplitRecipient[](0),
            address(0),
            50_000,
            0
        );

        // Before accrual: zeroed and not expired.
        PourLens.XVaultOverview memory preA = lens.getXVaultOverview(tokenA, handleA, address(0));
        assertEq(preA.unclaimed, 0);
        assertEq(preA.firstAccruedAt, 0);
        assertEq(preA.expiresAt, 0);
        assertFalse(preA.isExpired);

        _buyHype(tokenA, trader, 5 ether, address(0));
        _buyHype(tokenB, trader, 5 ether, address(0));
        if (hook.pendingPoolCreatorFees(PoolId.wrap(poolA)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(poolA));
        }
        if (hook.pendingPoolCreatorFees(PoolId.wrap(poolB)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(poolB));
        }

        PourLens.XVaultOverview memory accruedA = lens.getXVaultOverview(tokenA, handleA, address(0));
        assertGt(accruedA.unclaimed, 0);
        assertEq(accruedA.expiresAt, accruedA.firstAccruedAt + socialFeeVault.UNCLAIMED_EXPIRY());
        assertFalse(accruedA.isExpired);

        // Bind handleA via valid EIP-712 OAuth attestation before expiry.
        address payoutWallet = makeAddr("xCreatorWallet");
        uint256 xUserId = 123_456_789;
        uint256 deadline = vm.getBlockTimestamp() + 120;
        bytes32 structHash = keccak256(
            abi.encode(
                socialFeeVault.CLAIM_TYPEHASH(),
                tokenA,
                handleA,
                xUserId,
                address(0),
                payoutWallet,
                uint256(0),
                deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", socialFeeVault.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attestorPk, digest);

        socialFeeVault.claimWithAttestation(
            tokenA, handleA, xUserId, address(0), payoutWallet, deadline, abi.encodePacked(r, s, v)
        );

        // Advance past 60-day expiry: bound handleA stays non-expired while unbound handleB marks isExpired = true.
        vm.warp(accruedA.expiresAt + 1);

        PourLens.XVaultQuery[] memory queries = new PourLens.XVaultQuery[](2);
        queries[0] = PourLens.XVaultQuery({token: tokenA, handleHash: handleA, quoteAsset: address(0)});
        queries[1] = PourLens.XVaultQuery({token: tokenB, handleHash: handleB, quoteAsset: address(0)});

        PourLens.XVaultOverview[] memory results = lens.getXVaultsOverview(queries);
        assertEq(results[0].boundWallet, payoutWallet);
        assertEq(results[0].boundXUserId, xUserId);
        assertEq(results[0].nonce, 1);
        assertEq(results[0].unclaimed, 0);
        assertFalse(results[0].isExpired);

        assertEq(results[1].boundWallet, address(0));
        assertGt(results[1].unclaimed, 0);
        assertTrue(results[1].isExpired);
    }

    /*//////////////////////////////////////////////////////////////
                    PROTOCOL SNAPSHOT & ASSET CONFIG TESTS
    //////////////////////////////////////////////////////////////*/

    function test_getProtocolSnapshot_andAssetConfigs() public {
        (address tokenA,) = _launchHypePool(
            "Pour Snap",
            "PSNP",
            200,
            false,
            VaultMode.BUYBACK_BURN,
            address(0),
            bytes32(0),
            new SplitRecipient[](0),
            address(0),
            1,
            0
        );
        _buyHype(tokenA, trader, 5 ether, referrer);

        if (hook.pendingPourFees(address(0)) > 0 || hook.pendingTreasuryFees(address(0)) > 0) {
            hook.flushProtocolFees(address(0));
        }
        if (hook.pendingReferralFees(referrer, address(0)) > 0) {
            hook.flushReferralFees(referrer, address(0));
        }

        address[] memory quoteAssets = new address[](2);
        quoteAssets[0] = address(0);
        quoteAssets[1] = address(rewardAsset);

        PourLens.ProtocolSnapshot memory snap = lens.getProtocolSnapshot(quoteAssets);
        assertEq(snap.totalLaunches, 1);
        assertEq(snap.vanitySuffix, VanityCloneLib.DEFAULT_VANITY_SUFFIX);
        assertEq(snap.vanityMask, VanityCloneLib.DEFAULT_VANITY_MASK);
        assertEq(snap.currentEpoch, dailyArena.currentEpoch());
        assertFalse(snap.pourConfigLocked);
        assertGt(snap.pourPendingHype, 0);
        assertEq(snap.pourMaxClipHype, 50 ether);
        assertEq(snap.pourCooldownSeconds, 300);
        assertEq(snap.configuredAssets.length, 2);
        assertEq(snap.quoteBalances.length, 2);
        assertEq(snap.quoteBalances[0].pourPendingErc20, snap.pourPendingHype);
        assertGt(snap.quoteBalances[0].referralTotalUnclaimed, 0);
        assertGt(snap.quoteBalances[0].treasuryClaimable, 0);

        AssetConfig[] memory cfgs = lens.getAssetConfigs(quoteAssets);
        assertEq(cfgs.length, 2);
        assertTrue(cfgs[0].directQuoteEnabled);
        assertTrue(cfgs[0].dividendRewardEnabled);
        assertFalse(cfgs[1].directQuoteEnabled);
        assertTrue(cfgs[1].dividendRewardEnabled);
    }

    function test_emergencyReady_respects_cooldown_and_minConvertAmount() public {
        // Same-asset native HYPE dividend pool needs no TWAP pool, isolating cooldown and minConvertAmount checks.
        (address hypeDivToken, bytes32 hypeDivPoolId) = _launchHypePool(
            "Hype Div",
            "HDIV",
            200,
            false,
            VaultMode.HARD_ASSET_DIVIDEND,
            address(0),
            bytes32(0),
            new SplitRecipient[](0),
            address(0),
            200_000,
            0
        );

        // Accrue > 2x minConvertAmount (0.05 ether) so a partial clip still leaves pendingQuote >= minConvertAmount.
        _buyHype(hypeDivToken, trader, 10 ether, address(0));
        if (hook.pendingPoolCreatorFees(PoolId.wrap(hypeDivPoolId)) > 0) {
            hook.flushPoolCreatorFees(PoolId.wrap(hypeDivPoolId));
        }

        PourLens.TokenOverview memory ov = lens.getTokenOverview(hypeDivToken);
        assertFalse(ov.dividend.emergencyReady);

        // After 24h stall, same-asset pool is emergencyReady immediately.
        vm.warp(uint256(ov.dividend.firstPendingSince) + dividendVault.EMERGENCY_STALL_WINDOW());
        assertTrue(lens.getTokenOverview(hypeDivToken).dividend.emergencyReady);

        // Execute a keeper conversion of 0.05 ether (leaving 0.11 ether >= minConvertAmount, but starting 300s cooldown).
        // Even if firstPendingSince was NOT reset (e.g. emergency clip), cooldown blocks emergencyReady.
        vm.prank(keeper);
        dividendVault.convertAndDistribute(hypeDivToken, 0.05 ether, 0.05 ether, vm.getBlockTimestamp() + 60);
        assertFalse(lens.getTokenOverview(hypeDivToken).dividend.emergencyReady);

        // After 24h again, trigger permissionless emergencyConvertWithTwap on first clip by capping maxClipQuote to 0.05 ether.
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
                minConvertAmount: 0.05 ether,
                maxClipQuote: 0.05 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        vm.warp(vm.getBlockTimestamp() + dividendVault.EMERGENCY_STALL_WINDOW());
        assertTrue(lens.getTokenOverview(hypeDivToken).dividend.emergencyReady);

        // Emergency clip consumes 0.05 ether, leaving 0.06 ether (>= minConvertAmount) with firstPendingSince unchanged,
        // yet emergencyReady MUST be false while 300s cooldown is active.
        dividendVault.emergencyConvertWithTwap(hypeDivToken);
        assertFalse(lens.getTokenOverview(hypeDivToken).dividend.emergencyReady);

        // Once 300s cooldown elapses, emergencyReady flips back to true.
        vm.warp(vm.getBlockTimestamp() + 300);
        assertTrue(lens.getTokenOverview(hypeDivToken).dividend.emergencyReady);

        // Raising minConvertAmount above remaining pendingQuote makes emergencyReady false.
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
                minConvertAmount: 1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        assertFalse(lens.getTokenOverview(hypeDivToken).dividend.emergencyReady);
    }
}
