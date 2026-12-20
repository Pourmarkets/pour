// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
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
import {ZapRouter} from "../src/ZapRouter.sol";
import {
    ArenaAssetConfig,
    AssetConfig,
    IMontraRegistry,
    ISwapRouter02,
    IWHYPE,
    LaunchParams,
    PairRoute,
    RouteVenue,
    SplitRecipient,
    VaultMode
} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

contract MpERC20 is ERC20 {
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

contract MpDummyWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "UNWRAP_FAIL");
    }
}

contract MpDummyV3Router is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("UNUSED");
    }
}

contract MpMockV3Factory {
    mapping(bytes32 => address) public pools;

    function setPool(address a, address b, uint24 fee, address pool) external {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        pools[keccak256(abi.encode(t0, t1, fee))] = pool;
    }

    function getPool(address a, address b, uint24 fee) external view returns (address) {
        (address t0, address t1) = a < b ? (a, b) : (b, a);
        return pools[keccak256(abi.encode(t0, t1, fee))];
    }
}

contract MpMockV3TwapPool {
    address public immutable token0;
    address public immutable token1;
    uint24 public immutable fee;
    int24 public tickValue;

    constructor(address token0_, address token1_, uint24 fee_, int24 tickValue_) {
        token0 = token0_;
        token1 = token1_;
        fee = fee_;
        tickValue = tickValue_;
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (TickMath.getSqrtPriceAtTick(tickValue), tickValue, 0, 20, 20, 0, true);
    }

    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        tickCumulatives = new int56[](secondsAgos.length);
        secondsPerLiquidityCumulativeX128s = new uint160[](secondsAgos.length);
        int56 base = 1_000_000;
        for (uint256 i; i < secondsAgos.length; ++i) {
            tickCumulatives[i] = base - int56(int256(uint256(secondsAgos[i]))) * int56(tickValue);
        }
    }
}

contract MpMockMontra is IMontraRegistry {
    function isRegistered(address) external pure override returns (bool) {
        return false;
    }
}

contract MpHookDeployer {
    function deploy(bytes32 salt, bytes memory creationCode) external returns (address deployed) {
        assembly ("memory-safe") {
            deployed := create2(0, add(creationCode, 0x20), mload(creationCode), salt)
        }
        require(deployed != address(0), "CREATE2_FAIL");
    }

    function predict(bytes32 salt, bytes32 initCodeHash) external view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initCodeHash)))));
    }
}

contract MpV4LiquiditySeeder is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function seed(PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) external payable {
        poolManager.unlock(abi.encode(key, tickLower, tickUpper, liquidityDelta));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) =
            abi.decode(data, (PoolKey, int24, int24, int256));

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

contract PourKntqAndMultiPairArenaTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;
    uint160 internal constant SQRT_PRICE_1_1 = 79_228_162_514_264_337_593_543_950_336;
    address internal constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    IPoolManager internal poolManager;
    MpV4LiquiditySeeder internal seeder;
    MpDummyWHYPE internal whype;
    MpDummyV3Router internal v3Router;
    MpMockV3Factory internal v3Factory;
    MpMockMontra internal montra;
    MpERC20 internal kntq;
    MpERC20 internal altAsset;

    AssetRegistry internal registry;
    ReferralVault internal referralVault;
    SocialFeeVault internal socialFeeVault;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal dividendVault;
    DailyArena internal dailyArena;
    PourBuybackVault internal pourBuybackVault;
    MemeToken internal memeImpl;
    LaunchHook internal hook;
    ZapRouter internal zapRouter;
    LaunchFactory internal factory;

    PoolKey internal hypeKntqKey;
    PoolKey internal hypeAltKey;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal treasury = makeAddr("treasury");
    address internal oauthAttestor = makeAddr("oauthAttestor");
    address internal creator = makeAddr("creator");
    address internal marketing = makeAddr("marketing");
    address internal pourTreasury = makeAddr("pourTreasury");
    address internal trader = makeAddr("trader");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(100 days + 1 hours);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        seeder = new MpV4LiquiditySeeder(poolManager);
        whype = new MpDummyWHYPE();
        v3Router = new MpDummyV3Router();
        v3Factory = new MpMockV3Factory();
        montra = new MpMockMontra();
        kntq = new MpERC20("Kinetiq", "KNTQ", 18);
        altAsset = new MpERC20("Alt Quote", "ALT", 18);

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

        MpHookDeployer hookDeployer = new MpHookDeployer();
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
        address predicted;
        for (uint256 i; i < 200_000; ++i) {
            hookSalt = bytes32(i);
            predicted = hookDeployer.predict(hookSalt, initCodeHash);
            if ((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) break;
        }
        hook = LaunchHook(payable(hookDeployer.deploy(hookSalt, creationCode)));
        zapRouter = new ZapRouter(address(poolManager), address(hook), address(v3Router), address(whype));

        factory = new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montra),
            governance,
            address(0),
            address(kntq)
        );

        factory.setZapRouterOnce(address(zapRouter));
        hook.setLaunchFactoryOnce(address(factory));
        hook.setZapRouterOnce(address(zapRouter));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        pourBuybackVault.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));

        // Seed hookless 1:1 V4 HYPE/KNTQ and HYPE/ALT pools with deep liquidity.
        hypeKntqKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(address(kntq)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        hypeAltKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(address(altAsset)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });

        poolManager.initialize(hypeKntqKey, SQRT_PRICE_1_1);
        poolManager.initialize(hypeAltKey, SQRT_PRICE_1_1);

        vm.deal(address(seeder), 20_000 ether);
        kntq.mint(address(seeder), 10_000 ether);
        altAsset.mint(address(seeder), 10_000 ether);
        seeder.seed(hypeKntqKey, -600, 600, 100_000 ether);
        seeder.seed(hypeAltKey, -600, 600, 100_000 ether);

        AssetConfig memory baseCfg = AssetConfig({
            directQuoteEnabled: true,
            dividendRewardEnabled: true,
            startTick: 60_000,
            lpRangeTicks: 60_000,
            maxImpactBps: 300,
            cooldownSeconds: 300,
            minConvertAmount: 0.1 ether,
            maxClipQuote: 50 ether,
            twapPool: address(0),
            v3FeeTier: 0
        });

        PairRoute memory kntqRoute;
        kntqRoute.venue = RouteVenue.V4;
        kntqRoute.hop1 = hypeKntqKey;
        kntqRoute.maxClipQuote = 25 ether;

        PairRoute memory altRoute;
        altRoute.venue = RouteVenue.V4;
        altRoute.hop1 = hypeAltKey;
        altRoute.maxClipQuote = 25 ether;

        vm.startPrank(governance);
        registry.setAssetConfig(address(0), baseCfg);
        registry.setAssetConfig(address(kntq), baseCfg);
        registry.setAssetConfig(address(altAsset), baseCfg);
        registry.setPairRoute(address(kntq), address(0), kntqRoute);
        registry.setPairRoute(address(0), address(kntq), kntqRoute);
        registry.setPairRoute(address(altAsset), address(0), altRoute);
        registry.setPairRoute(address(0), address(altAsset), altRoute);
        // Set canonical governance collar in AssetRegistry for HYPE -> KNTQ around 1:1 [0.8e18, 1.2e18].
        // Intentionally leave altAsset with NO collar and NO TWAP for fail-closed tests.
        filler.setAssetRegistryOnce(address(registry));
        registry.setInitialCollarBounds(address(0), address(kntq), 0.8 ether, 1.2 ether);
        vm.stopPrank();
    }

    function _mineSalt(address who, uint256 startNonce) internal view returns (bytes32 salt) {
        for (uint256 i = startNonce; i < startNonce + 500_000; ++i) {
            salt = bytes32(i);
            bytes32 eff = keccak256(abi.encodePacked(who, salt));
            address predicted = VanityCloneLib.predictClone(address(memeImpl), eff, address(factory));
            if (VanityCloneLib.hasSuffix(predicted, factory.vanitySuffix(), factory.vanityMask())) {
                return salt;
            }
        }
        revert("SALT_NOT_FOUND");
    }

    function _launchPourKntq() internal returns (address pourToken, bytes32 poolId) {
        SplitRecipient[] memory splits = new SplitRecipient[](2);
        splits[0] = SplitRecipient({account: marketing, bps: 1500});
        splits[1] = SplitRecipient({account: pourTreasury, bps: 1500});

        LaunchParams memory p = LaunchParams({
            name: "POUR",
            symbol: "POUR",
            quoteAsset: address(kntq),
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(kntq),
            xHandleHash: bytes32(0),
            teamSplits: splits,
            ctoOriginAddress: address(0),
            userSalt: _mineSalt(creator, 1),
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });

        vm.prank(creator);
        (pourToken, poolId) = factory.launch(p);
    }

    function _launchKntqBuybackMeme(uint256 saltStart) internal returns (address token, bytes32 poolId) {
        LaunchParams memory p = LaunchParams({
            name: "KNTQ Meme",
            symbol: "KMEME",
            quoteAsset: address(kntq),
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.BUYBACK_BURN,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0),
            teamSplits: new SplitRecipient[](0),
            ctoOriginAddress: address(0),
            userSalt: _mineSalt(creator, saltStart),
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });

        vm.prank(creator);
        (token, poolId) = factory.launch(p);
    }

    function test_pourBuybackVault_locksKntqPool_convertsHypeToKntq_andBurnsDirectlyInKntq() public {
        (address pourToken, bytes32 pourPoolId) = _launchPourKntq();

        // Propose KNTQ-quoted $POUR pool and verify 48h timelock.
        vm.prank(governance);
        pourBuybackVault.proposePourPool(pourToken, pourPoolId);

        vm.prank(governance);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        pourBuybackVault.executePourPool();

        vm.warp(block.timestamp + pourBuybackVault.CONFIG_TIMELOCK());
        vm.prank(governance);
        pourBuybackVault.executePourPool();

        assertTrue(pourBuybackVault.configLocked());
        assertEq(pourBuybackVault.pourToken(), pourToken);
        assertEq(pourBuybackVault.pourPoolId(), pourPoolId);
        assertEq(pourBuybackVault.pourQuoteAsset(), address(kntq));

        // Accrue 10 HYPE and convert 5 HYPE -> KNTQ via V4.
        vm.deal(trader, 10 ether);
        vm.prank(trader);
        pourBuybackVault.accrueFee{value: 10 ether}(address(0), 10 ether);

        vm.prank(keeper);
        pourBuybackVault.convertHypeToPourQuote(5 ether, 4.9 ether, block.timestamp + 60);

        uint256 kntqPending = pourBuybackVault.pendingErc20(address(kntq));
        assertGt(kntqPending, 4.9 ether);
        assertEq(pourBuybackVault.pendingHype(), 5 ether);

        // Cooldown enforced on consecutive convertHypeToPourQuote calls.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        pourBuybackVault.convertHypeToPourQuote(1 ether, 0.9 ether, block.timestamp + 60);

        // Execute direct KNTQ -> $POUR buyback-and-burn to DEAD_ADDRESS at 0% fee.
        uint256 clipKntq = 2 ether;
        uint256 deadBefore = IERC20(pourToken).balanceOf(DEAD_ADDRESS);
        uint256 arenaPendingBefore = dailyArena.pendingAssetPot(address(kntq));

        vm.prank(keeper);
        pourBuybackVault.executeBuybackBurn(clipKntq, 1, block.timestamp + 60);

        uint256 burned = IERC20(pourToken).balanceOf(DEAD_ADDRESS) - deadBefore;
        assertGt(burned, 0);
        assertEq(pourBuybackVault.totalPourBurned(), burned);
        assertEq(pourBuybackVault.totalPourQuoteSpent(), clipKntq);
        assertEq(pourBuybackVault.totalHypeSpent(), 0);
        assertEq(pourBuybackVault.pendingErc20(address(kntq)), kntqPending - clipKntq);
        assertEq(dailyArena.pendingAssetPot(address(kntq)), arenaPendingBefore);

        // Direct unauthorized call to LaunchHook.executePourBuybackBurn with ERC-20 reverts.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.executePourBuybackBurn(pourPoolId, pourToken, 1 ether, 1);
    }

    function test_dailyArena_governanceConfigBounds_batchMin_gasCap_andFailClosedFloor() public {
        // 1) Governance config hard bounds enforced.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        dailyArena.setArenaAssetConfig(address(kntq), 0.1 ether, 500, 100);

        vm.startPrank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        dailyArena.setArenaAssetConfig(address(0), 0.1 ether, 500, 100);

        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        dailyArena.setArenaAssetConfig(address(kntq), 0.004 ether, 500, 100);

        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        dailyArena.setArenaAssetConfig(address(kntq), 10.1 ether, 500, 100);

        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        dailyArena.setArenaAssetConfig(address(kntq), 0.1 ether, 49, 100);

        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        dailyArena.setArenaAssetConfig(address(kntq), 0.1 ether, 1001, 100);

        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        dailyArena.setArenaAssetConfig(address(kntq), 0.1 ether, 500, 9);

        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        dailyArena.setArenaAssetConfig(address(kntq), 0.1 ether, 500, 301);

        dailyArena.setArenaAssetConfig(address(kntq), 0.05 ether, 500, 100);
        vm.stopPrank();

        ArenaAssetConfig memory cfg = dailyArena.getArenaAssetConfig(address(kntq));
        assertEq(cfg.minBatchHype, 0.05 ether);
        assertEq(cfg.maxGasShareBps, 500);
        assertEq(cfg.maxImpactBps, 100);

        // 2) Fail-closed EmergencyFallbackUnavailable when neither filler collar nor V3 TWAP exists (altAsset).
        vm.expectRevert(PourErrors.EmergencyFallbackUnavailable.selector);
        dailyArena.quoteSafeAssetToHypeMinOut(address(altAsset), 1 ether);

        // Configure a valid V3 TWAP pool for altAsset -> WHYPE and confirm floor succeeds without collar.
        (address t0, address t1) = address(altAsset) < address(whype)
            ? (address(altAsset), address(whype))
            : (address(whype), address(altAsset));
        MpMockV3TwapPool twapPool = new MpMockV3TwapPool(t0, t1, 3000, 0);
        v3Factory.setPool(address(altAsset), address(whype), 3000, address(twapPool));
        vm.prank(governance);
        registry.setAssetConfig(
            address(altAsset),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(twapPool),
                v3FeeTier: 3000
            })
        );
        (uint256 altSafeMin, uint256 altSpot) = dailyArena.quoteSafeAssetToHypeMinOut(address(altAsset), 1 ether);
        assertGt(altSafeMin, 0.98 ether);
        assertGt(altSpot, 0.99 ether);

        // 3) Seed pendingAssetPot[kntq] via creditAssetPot (from LaunchHook).
        kntq.mint(address(hook), 1 ether);
        vm.startPrank(address(hook));
        kntq.approve(address(dailyArena), 1 ether);
        dailyArena.creditAssetPot(address(kntq), 1 ether);
        vm.stopPrank();

        assertEq(dailyArena.pendingAssetPot(address(kntq)), 1 ether);
        assertEq(dailyArena.assetAboveMinSince(address(kntq)), uint40(block.timestamp));

        // 4) BatchBelowMinimum when clip < 0.05 HYPE spot.
        vm.txGasPrice(0);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.BatchBelowMinimum.selector);
        dailyArena.convertAssetToHype(address(kntq), 0.04 ether, 1, block.timestamp + 60);

        // 5) GasCostTooHigh when estimated gas > 5% of spot HYPE (0.05 HYPE * 5% = 0.0025 HYPE; 250k * 11 gwei = 0.00275 HYPE).
        vm.txGasPrice(11 gwei);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.GasCostTooHigh.selector);
        dailyArena.convertAssetToHype(address(kntq), 0.05 ether, 1, block.timestamp + 60);

        // At 10 gwei (250k * 10 gwei = 0.0025 HYPE == exact 5% of 0.05 HYPE, after swap fee output < 0.05 -> post-swap check catches >5%).
        // At 9 gwei (250k * 9 gwei = 0.00225 HYPE < 5% of ~0.0498 HYPE), conversion succeeds!
        vm.txGasPrice(9 gwei);
        vm.prank(keeper);
        dailyArena.convertAssetToHype(address(kntq), 0.06 ether, 0.055 ether, block.timestamp + 60);
        uint256 prevEpoch = dailyArena.currentEpoch();
        uint256 prevPot = dailyArena.epochPot(prevEpoch);
        assertGt(prevPot, 0.055 ether);

        // 6) Permissionless 24h emergency conversion liveness trigger.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        dailyArena.emergencyConvertAssetToHype(address(kntq));

        vm.warp(block.timestamp + dailyArena.EMERGENCY_CONVERT_DELAY());
        vm.txGasPrice(0);
        vm.prank(stranger);
        dailyArena.emergencyConvertAssetToHype(address(kntq));

        assertEq(dailyArena.pendingAssetPot(address(kntq)), 0);
        assertEq(dailyArena.assetAboveMinSince(address(kntq)), 0);
        assertGt(dailyArena.epochPot(dailyArena.currentEpoch()), 0.93 ether);
        assertGt(prevPot + dailyArena.epochPot(dailyArena.currentEpoch()), 0.99 ether);
    }

    function test_dailyArena_multiPairAntiWashConvertedHypeCap_andWinnerBuybackDispatch() public {
        (address kntqToken,) = _launchKntqBuybackMeme(10_000);
        uint256 epoch = dailyArena.currentEpoch();
        address ref = makeAddr("kntqReferrer");

        // Record 15 unique buyers buying 1 KNTQ (~1 HYPE >= 0.25 HYPE threshold) each, accruing 0.2 KNTQ protocol fees
        // and 0.1 KNTQ pot contribution per swap (total 3 KNTQ fees, 1.5 KNTQ pot).
        kntq.mint(address(hook), 5 ether);
        vm.startPrank(address(hook));
        kntq.approve(address(dailyArena), 5 ether);
        for (uint256 i = 1; i <= 15; ++i) {
            address buyer = address(uint160(0xBEEF0000 + i));
            dailyArena.recordAssetSwap(address(kntq), kntqToken, buyer, ref, 1 ether, 0.2 ether, 0.1 ether, false);
        }
        vm.stopPrank();

        assertEq(dailyArena.tokenQuoteAsset(kntqToken), address(kntq));
        assertEq(dailyArena.epochTokenUniqueBuyers(epoch, kntqToken), 15);
        assertEq(dailyArena.epochRefUniqueUsers(epoch, ref), 15);

        // Strictly zero effective HYPE fees & score BEFORE asset pot is converted to HYPE.
        assertEq(dailyArena.effectiveTokenFeesHype(epoch, kntqToken), 0);
        assertEq(dailyArena.effectiveRefFeesHype(epoch, ref), 0);
        assertEq(dailyArena.tokenScore(epoch, kntqToken), 0);
        assertEq(dailyArena.referrerScore(epoch, ref), 0);

        // Convert accrued 1.5 KNTQ -> HYPE inside the epoch.
        vm.txGasPrice(0);
        vm.prank(keeper);
        dailyArena.convertAssetToHype(address(kntq), 1.5 ether, 1.4 ether, block.timestamp + 60);

        uint256 convertedHype = dailyArena.epochAssetConvertedHype(epoch, address(kntq));
        assertGt(convertedHype, 1.4 ether);

        // Effective token & ref fees strictly equal pro-rata realized HYPE (3.0 / 1.5 = 2x convertedHype).
        uint256 effTokenFees = dailyArena.effectiveTokenFeesHype(epoch, kntqToken);
        uint256 effRefFees = dailyArena.effectiveRefFeesHype(epoch, ref);
        assertEq(effTokenFees, convertedHype * 2);
        assertEq(effRefFees, convertedHype * 2);
        assertGt(dailyArena.tokenScore(epoch, kntqToken), 0);
        assertGt(dailyArena.referrerScore(epoch, ref), 0);

        // Top up epoch pot heavily so both winner (50% cap) and referrer (20% cap) hit anti-wash ceilings.
        vm.deal(stranger, 100 ether);
        vm.prank(stranger);
        dailyArena.fundPot{value: 100 ether}(epoch);

        // Advance into challenge window and propose winner + top referrer.
        vm.warp((epoch + 1) * 1 days + 1 minutes);
        dailyArena.proposeTokenWinner(epoch, kntqToken);
        dailyArena.proposeTopReferrer(epoch, ref);

        // Finalize after challenge window.
        uint256 finalizeTs = (epoch + 1) * 1 days + 16 minutes;
        vm.warp(finalizeTs);
        dailyArena.finalizeEpoch(epoch);

        uint256 expectedBuybackHype = (effTokenFees * dailyArena.ANTI_WASH_CAP_BPS()) / 10_000;
        uint256 expectedRefPrize = (effRefFees * dailyArena.REF_ANTI_WASH_CAP_BPS()) / 10_000;

        // Non-HYPE winner buyback is safely queued instead of reverting LaunchHook.accrueTokenBuyback.
        assertEq(dailyArena.pendingWinnerBuybackHype(kntqToken), expectedBuybackHype);
        assertEq(dailyArena.totalPendingWinnerBuybacks(), expectedBuybackHype);
        assertEq(dailyArena.claimablePrizes(ref), expectedRefPrize);

        // Keeper dispatches queued winner HYPE -> KNTQ via V4 and credits LaunchHook.tokenBuybackPending.
        uint256 hookPendingBefore = hook.tokenBuybackPending(kntqToken, address(kntq));
        vm.prank(keeper);
        dailyArena.dispatchWinnerBuyback(
            kntqToken, expectedBuybackHype, (expectedBuybackHype * 95) / 100, finalizeTs + 60
        );

        assertEq(dailyArena.pendingWinnerBuybackHype(kntqToken), 0);
        assertEq(dailyArena.totalPendingWinnerBuybacks(), 0);
        assertEq(dailyArena.winnerBuybackPendingSince(kntqToken), 0);
        uint256 creditedKntq = hook.tokenBuybackPending(kntqToken, address(kntq)) - hookPendingBefore;
        assertGt(creditedKntq, (expectedBuybackHype * 95) / 100);
    }
}
