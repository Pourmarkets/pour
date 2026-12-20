// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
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

contract T39cERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract T39cDummyWHYPE is ERC20, IWHYPE {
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

contract T39cDummyRouter is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("V3_UNUSED");
    }
}

contract T39cDummyMontra is IMontraRegistry {
    function isRegistered(address) external pure override returns (bool) {
        return false;
    }
}

contract T39cPoolHelper is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    receive() external payable {}

    function seed(PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liq) external payable {
        pm.unlock(abi.encode(uint8(0), key, tickLower, tickUpper, liq, address(0), uint256(0)));
    }

    function swapExactIn(PoolKey memory key, address tokenIn, uint256 amountIn) external payable returns (uint256 out) {
        bytes memory res = pm.unlock(abi.encode(uint8(1), key, int24(0), int24(0), int256(0), tokenIn, amountIn));
        out = abi.decode(res, (uint256));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(pm), "ONLY_PM");
        (uint8 mode, PoolKey memory key, int24 tl, int24 tu, int256 liq, address tokenIn, uint256 amountIn) =
            abi.decode(data, (uint8, PoolKey, int24, int24, int256, address, uint256));
        if (mode == 0) {
            (BalanceDelta liqDelta,) = pm.modifyLiquidity(
                key,
                IPoolManager.ModifyLiquidityParams({
                    tickLower: tl, tickUpper: tu, liquidityDelta: liq, salt: bytes32(0)
                }),
                ""
            );
            _settleOrTake(key.currency0, liqDelta.amount0());
            _settleOrTake(key.currency1, liqDelta.amount1());
            return "";
        }

        bool zeroForOne = Currency.unwrap(key.currency0) == tokenIn;
        BalanceDelta delta = pm.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        _settleOrTake(key.currency0, delta.amount0());
        _settleOrTake(key.currency1, delta.amount1());
        int128 outDelta = zeroForOne ? delta.amount1() : delta.amount0();
        return abi.encode(uint256(int256(outDelta)));
    }

    function _settleOrTake(Currency c, int128 amount) internal {
        if (amount < 0) {
            uint256 owed = uint256(-int256(amount));
            if (c.isAddressZero()) {
                pm.sync(CurrencyLibrary.ADDRESS_ZERO);
                pm.settle{value: owed}();
            } else {
                pm.sync(c);
                require(IERC20(Currency.unwrap(c)).transfer(address(pm), owed), "XFER_FAIL");
                pm.settle();
            }
        } else if (amount > 0) {
            pm.take(c, address(this), uint256(int256(amount)));
        }
    }
}

contract Task39cAuditFixesTest is Test {
    uint160 internal constant SQRT_PRICE_1_1 = 79_228_162_514_264_337_593_543_950_336;
    uint160 internal constant EXPECTED_HOOK_FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
            | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG
    );

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal treasury = makeAddr("treasury");
    address internal marketing = makeAddr("marketing");
    address internal pourTreasury = makeAddr("pourTreasury");
    address internal creator = makeAddr("creator");
    address internal stranger = makeAddr("stranger");
    address internal alice = makeAddr("alice");

    IPoolManager internal pm;
    T39cPoolHelper internal helper;
    T39cDummyWHYPE internal whype;
    T39cDummyRouter internal v3Router;
    T39cDummyMontra internal montra;
    T39cERC20 internal kntq;
    T39cERC20 internal uncollared;

    AssetRegistry internal registry;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal divVault;
    DailyArena internal arena;
    PourBuybackVault internal buybackVault;
    ReferralVault internal refVault;
    SocialFeeVault internal socialVault;
    LaunchHook internal hook;
    LaunchFactory internal factory;
    ZapRouter internal zapRouter;
    MemeToken internal memeImpl;

    PoolKey internal hypeKntqKey;
    PoolKey internal hypeUncollaredKey;

    function setUp() public {
        vm.warp(1_760_000_000);
        vm.txGasPrice(1 gwei);

        pm = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        helper = new T39cPoolHelper(pm);
        whype = new T39cDummyWHYPE();
        v3Router = new T39cDummyRouter();
        montra = new T39cDummyMontra();
        kntq = new T39cERC20("Kinetiq", "KNTQ");
        uncollared = new T39cERC20("Uncollared", "UNCL");

        registry = new AssetRegistry(governance, address(pm), makeAddr("v3Factory"), address(whype));
        memeImpl = new MemeToken();
        refVault = new ReferralVault();
        socialVault = new SocialFeeVault(governance, keeper);
        filler = new HardAssetFiller(governance, treasury, keeper);
        divVault = new HardAssetDividendVault(
            governance, keeper, address(registry), address(pm), address(v3Router), address(whype), address(filler)
        );
        arena = new DailyArena(governance, keeper, address(registry), address(pm), address(filler));
        buybackVault = new PourBuybackVault(
            governance, keeper, address(registry), address(pm), address(v3Router), address(whype), 25 ether, 10 minutes
        );

        bytes memory hookArgs = abi.encode(
            address(pm),
            address(registry),
            address(refVault),
            address(socialVault),
            address(divVault),
            address(arena),
            address(buybackVault),
            treasury,
            governance,
            keeper,
            address(this)
        );
        bytes32 initHash = keccak256(abi.encodePacked(type(LaunchHook).creationCode, hookArgs));
        bytes32 hookSalt;
        for (uint256 i; i < 200_000; ++i) {
            bytes32 candidate = bytes32(i);
            address predicted = address(
                uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), candidate, initHash))))
            );
            if ((uint160(predicted) & Hooks.ALL_HOOK_MASK) == EXPECTED_HOOK_FLAGS) {
                hookSalt = candidate;
                break;
            }
        }
        hook = new LaunchHook{salt: hookSalt}(
            address(pm),
            address(registry),
            address(refVault),
            address(socialVault),
            address(divVault),
            address(arena),
            address(buybackVault),
            treasury,
            governance,
            keeper,
            address(this)
        );
        zapRouter = new ZapRouter(address(pm), address(hook), address(v3Router), address(whype));
        factory = new LaunchFactory(
            address(pm),
            address(registry),
            address(hook),
            address(divVault),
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
        refVault.setHookOnce(address(hook));
        socialVault.setHookOnce(address(hook));
        divVault.setFactoryAndHookOnce(address(factory), address(hook));
        arena.setHookOnce(address(hook));
        buybackVault.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(divVault));
        filler.setAssetRegistryOnce(address(registry));

        hypeKntqKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(address(kntq)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        hypeUncollaredKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(address(uncollared)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        pm.initialize(hypeKntqKey, SQRT_PRICE_1_1);
        pm.initialize(hypeUncollaredKey, SQRT_PRICE_1_1);

        vm.deal(address(helper), 20_000 ether);
        kntq.mint(address(helper), 20_000 ether);
        uncollared.mint(address(helper), 20_000 ether);
        helper.seed(hypeKntqKey, -12_000, 12_000, 2000 ether);
        helper.seed(hypeUncollaredKey, -12_000, 12_000, 2000 ether);

        AssetConfig memory cfg = AssetConfig({
            directQuoteEnabled: true,
            dividendRewardEnabled: true,
            startTick: 169_800,
            lpRangeTicks: 49_600,
            maxImpactBps: 300,
            cooldownSeconds: 300,
            minConvertAmount: 0.1 ether,
            maxClipQuote: 25 ether,
            twapPool: address(0),
            v3FeeTier: 0
        });
        PairRoute memory kntqRoute;
        kntqRoute.venue = RouteVenue.V4;
        kntqRoute.hop1 = hypeKntqKey;
        kntqRoute.maxClipQuote = 25 ether;

        PairRoute memory uncollaredRoute;
        uncollaredRoute.venue = RouteVenue.V4;
        uncollaredRoute.hop1 = hypeUncollaredKey;
        uncollaredRoute.maxClipQuote = 25 ether;

        vm.startPrank(governance);
        registry.setAssetConfig(address(0), cfg);
        registry.setAssetConfig(address(kntq), cfg);
        registry.setAssetConfig(address(uncollared), cfg);
        registry.setPairRoute(address(kntq), address(0), kntqRoute);
        registry.setPairRoute(address(0), address(kntq), kntqRoute);
        registry.setPairRoute(address(uncollared), address(0), uncollaredRoute);
        registry.setPairRoute(address(0), address(uncollared), uncollaredRoute);
        registry.setInitialCollarBounds(address(0), address(kntq), 0.72 ether, 1.28 ether);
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

    function _launchPourKntq() internal returns (address token, bytes32 poolId) {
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
        (token, poolId) = factory.launch(p);
    }

    function test_M4_collarBoundsInitRecenter20Pct24hNoWidenAndFillerLock() public {
        // Re-initializing an existing pair reverts AlreadyInitialized.
        vm.prank(governance);
        vm.expectRevert(PourErrors.AlreadyInitialized.selector);
        registry.setInitialCollarBounds(address(0), address(kntq), 0.5 ether, 1.5 ether);

        // HardAssetFiller.setRateBounds is locked once AssetRegistry owns the collar.
        vm.prank(governance);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        filler.setRateBounds(address(0), address(kntq), 0.5 ether, 1.5 ether);

        // Non-governance cannot re-center.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        registry.recenterCollarBounds(address(0), address(kntq), 0.8 ether, 1.4 ether);

        // Re-centering before 24h cooldown elapses reverts CooldownActive.
        vm.prank(governance);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        registry.recenterCollarBounds(address(0), address(kntq), 0.864 ether, 1.536 ether);

        // Warp 24 hours past initialization.
        skip(registry.COLLAR_RECENTER_COOLDOWN());

        // Center move >20% (+25%: center 1.00 -> 1.25) reverts InvalidImpactCap.
        vm.prank(governance);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        registry.recenterCollarBounds(address(0), address(kntq), 0.9 ether, 1.6 ether);

        // Widening the band (0.70..1.30 ratio 1.857 > 1.28/0.72 = 1.778) reverts even with 0% center move.
        vm.prank(governance);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        registry.recenterCollarBounds(address(0), address(kntq), 0.7 ether, 1.3 ether);

        // Valid +20% re-center keeping exact band width succeeds and emits CollarBoundsRecentered.
        vm.expectEmit(true, true, false, true, address(registry));
        emit AssetRegistry.CollarBoundsRecentered(
            address(0), address(kntq), 0.72 ether, 1.28 ether, 0.864 ether, 1.536 ether
        );
        vm.prank(governance);
        registry.recenterCollarBounds(address(0), address(kntq), 0.864 ether, 1.536 ether);

        (uint256 effMin, uint256 effMax) = filler.effectiveRateBounds(address(0), address(kntq));
        assertEq(effMin, 0.864 ether);
        assertEq(effMax, 1.536 ether);

        // Filler setRate immediately enforces the re-centered AssetRegistry collar (0.80 < 0.864 reverts).
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), address(kntq), 0.8 ether, 600, 100);

        vm.prank(keeper);
        filler.setRate(address(0), address(kntq), 1.4 ether, 600, 100);

        // Tightening the band after another 24h succeeds.
        skip(registry.COLLAR_RECENTER_COOLDOWN());
        vm.prank(governance);
        registry.recenterCollarBounds(address(0), address(kntq), 1.0 ether, 1.4 ether);
        (effMin, effMax) = filler.effectiveRateBounds(address(0), address(kntq));
        assertEq(effMin, 1.0 ether);
        assertEq(effMax, 1.4 ether);
    }

    function test_H1_manipulatedV4SpotRevertsOnWinnerBuybackPourBuybackAndDividendSwaps() public {
        (address pourToken, bytes32 pourPoolId) = _launchPourKntq();

        // Lock $POUR/KNTQ in PourBuybackVault.
        vm.prank(governance);
        buybackVault.proposePourPool(pourToken, pourPoolId);
        skip(buybackVault.CONFIG_TIMELOCK() + 1);
        vm.prank(governance);
        buybackVault.executePourPool();

        // Accrue 2 HYPE in PourBuybackVault.
        vm.deal(address(this), 10 ether);
        buybackVault.accrueFee{value: 2 ether}(address(0), 2 ether);

        // Launch a HYPE-quoted token paying KNTQ dividends and accrue 2 HYPE.
        MemeToken divToken = MemeToken(Clones.clone(address(memeImpl)));
        address[] memory excluded = new address[](1);
        excluded[0] = address(pm);
        vm.prank(address(factory));
        divVault.registerToken(address(divToken), address(0), address(kntq), excluded);
        divToken.initialize("DivTest", "DIVT", address(pm), address(divVault));
        vm.prank(address(pm));
        divToken.transfer(alice, 100_000 ether);
        vm.deal(address(hook), 2 ether);
        vm.prank(address(hook));
        divVault.accrueQuote{value: 2 ether}(address(divToken), 2 ether);

        // Queue a non-HYPE (KNTQ) Arena winner buyback for `pourToken`.
        uint256 epoch = arena.currentEpoch();
        kntq.mint(address(hook), 5 ether);
        vm.startPrank(address(hook));
        kntq.approve(address(arena), 5 ether);
        for (uint256 i; i < 15; ++i) {
            address buyer = address(uint160(0xA100 + i));
            arena.recordAssetSwap(
                address(kntq), pourToken, buyer, address(0), 1 ether, 0.3 ether, i == 0 ? 5 ether : 0, false
            );
        }
        vm.stopPrank();
        vm.prank(keeper);
        arena.convertAssetToHype(address(kntq), 5 ether, 1, vm.getBlockTimestamp() + 60);

        uint256 epochEnd = (epoch + 1) * arena.EPOCH_DURATION();
        vm.warp(epochEnd + 1);
        vm.prank(keeper);
        arena.proposeTokenWinner(epoch, pourToken);
        vm.warp(epochEnd + arena.CHALLENGE_WINDOW() + 1);
        arena.finalizeEpoch(epoch);
        uint256 queuedWinnerHype = arena.pendingWinnerBuybackHype(pourToken);
        assertGt(queuedWinnerHype, 0, "winner buyback should be queued");

        // Attacker manipulates V4 HYPE/KNTQ pool price downward by >40% via large HYPE->KNTQ swap.
        helper.swapExactIn(hypeKntqKey, address(0), 700 ether);

        // Even with a weak keeper minOut = 1, ALL THREE HYPE->KNTQ swaps MUST revert SlippageExceeded!
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        arena.dispatchWinnerBuyback(pourToken, queuedWinnerHype, 1, vm.getBlockTimestamp() + 60);
        assertEq(arena.pendingWinnerBuybackHype(pourToken), queuedWinnerHype, "arena winner HYPE must stay untouched");

        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        buybackVault.convertHypeToPourQuote(1 ether, 1, vm.getBlockTimestamp() + 60);
        assertEq(buybackVault.pendingHype(), 2 ether, "buyback vault HYPE must stay untouched");

        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        divVault.convertAndDistribute(address(divToken), 1 ether, 1, vm.getBlockTimestamp() + 60);
        (,,,, uint256 pendingDiv,,,,,) = divVault.tokenStates(address(divToken));
        assertEq(pendingDiv, 2 ether, "dividend vault HYPE must stay untouched");

        // Uncollared asset with no TWAP pool fails closed with EmergencyFallbackUnavailable.
        MemeToken uncollaredDiv = MemeToken(Clones.clone(address(memeImpl)));
        vm.prank(address(factory));
        divVault.registerToken(address(uncollaredDiv), address(0), address(uncollared), excluded);
        uncollaredDiv.initialize("UnclDiv", "UDIV", address(pm), address(divVault));
        vm.prank(address(pm));
        uncollaredDiv.transfer(alice, 100_000 ether);
        vm.deal(address(hook), 1 ether);
        vm.prank(address(hook));
        divVault.accrueQuote{value: 1 ether}(address(uncollaredDiv), 1 ether);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.EmergencyFallbackUnavailable.selector);
        divVault.convertAndDistribute(address(uncollaredDiv), 1 ether, 1, vm.getBlockTimestamp() + 60);
    }

    function test_M1_permissionlessEmergencyDispatchWinnerBuybackAfter24h() public {
        (address pourToken,) = _launchPourKntq();
        uint256 epoch = arena.currentEpoch();

        kntq.mint(address(hook), 5 ether);
        vm.startPrank(address(hook));
        kntq.approve(address(arena), 5 ether);
        for (uint256 i; i < 15; ++i) {
            address buyer = address(uint160(0xB100 + i));
            arena.recordAssetSwap(
                address(kntq), pourToken, buyer, address(0), 1 ether, 0.3 ether, i == 0 ? 5 ether : 0, false
            );
        }
        vm.stopPrank();
        vm.prank(keeper);
        arena.convertAssetToHype(address(kntq), 5 ether, 1, vm.getBlockTimestamp() + 60);

        uint256 epochEnd = (epoch + 1) * arena.EPOCH_DURATION();
        vm.warp(epochEnd + 1);
        vm.prank(keeper);
        arena.proposeTokenWinner(epoch, pourToken);
        vm.warp(epochEnd + arena.CHALLENGE_WINDOW() + 1);
        arena.finalizeEpoch(epoch);

        uint256 queued = arena.pendingWinnerBuybackHype(pourToken);
        assertGt(queued, 0);
        assertEq(arena.winnerBuybackPendingSince(pourToken), uint40(block.timestamp));

        // Before 24h delay, permissionless fallback reverts EmergencyNotReady.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        arena.emergencyDispatchWinnerBuyback(pourToken);

        // Advance 24 hours.
        skip(arena.EMERGENCY_CONVERT_DELAY());

        // Under pool manipulation, permissionless fallback still enforces the H-1 safe floor and reverts.
        uint256 snap = vm.snapshotState();
        helper.swapExactIn(hypeKntqKey, address(0), 700 ether);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        arena.emergencyDispatchWinnerBuyback(pourToken);
        vm.revertToState(snap);

        // At fair price, random stranger dispatches the winner buyback permissionlessly.
        uint256 hookBuybackBefore = hook.tokenBuybackPending(pourToken, address(kntq));
        vm.prank(stranger);
        arena.emergencyDispatchWinnerBuyback(pourToken);

        assertEq(arena.pendingWinnerBuybackHype(pourToken), 0);
        assertEq(arena.winnerBuybackPendingSince(pourToken), 0);
        assertEq(arena.totalPendingWinnerBuybacks(), 0);
        assertGt(hook.tokenBuybackPending(pourToken, address(kntq)), hookBuybackBefore);
    }

    function test_M2_emergencyAssetPotClockCannotBeResetByFlashLoanOrLaterSwaps() public {
        (address pourToken,) = _launchPourKntq();

        // Accrue 1 KNTQ (~1 HYPE >> 0.05 HYPE minBatchHype) to start the 24h emergency clock.
        kntq.mint(address(hook), 2 ether);
        vm.startPrank(address(hook));
        kntq.approve(address(arena), 2 ether);
        arena.recordAssetSwap(address(kntq), pourToken, alice, address(0), 1 ether, 0.1 ether, 1 ether, false);
        vm.stopPrank();

        uint40 startedAt = arena.assetAboveMinSince(address(kntq));
        assertEq(startedAt, uint40(block.timestamp));

        // Advance 12 hours, then crash KNTQ->HYPE spot by dumping KNTQ into the V4 pool so spot value drops < minBatchHype.
        skip(12 hours);
        uint256 hypePulled = helper.swapExactIn(hypeKntqKey, address(kntq), 2500 ether);
        assertGt(hypePulled, 0);

        // Trigger both recordAssetSwap and creditAssetPot while spot is depressed.
        vm.startPrank(address(hook));
        arena.recordAssetSwap(address(kntq), pourToken, alice, address(0), 0.1 ether, 0.01 ether, 0.01 ether, false);
        arena.creditAssetPot(address(kntq), 0.01 ether);
        vm.stopPrank();

        // Clock MUST remain pinned to `startedAt` (never cleared to 0, never pushed forward).
        assertEq(arena.assetAboveMinSince(address(kntq)), startedAt, "clock must not be reset by swaps");

        // Restore pool price and advance the remaining 12 hours (exact 24h from original crossing).
        helper.swapExactIn(hypeKntqKey, address(0), hypePulled);
        skip(12 hours);

        // Permissionless emergency conversion opens right on time.
        vm.prank(stranger);
        arena.emergencyConvertAssetToHype(address(kntq));
        assertEq(arena.pendingAssetPot(address(kntq)), 0);
        assertEq(arena.assetAboveMinSince(address(kntq)), 0);
    }

    function test_M5_zapRouterSwapExactHypeToQuoteEnforcesMinOutAndDeliversQuote() public {
        vm.deal(creator, 5 ether);

        vm.prank(creator);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        zapRouter.swapExactHypeToQuote{value: 1 ether}(address(kntq), 0, 3000, vm.getBlockTimestamp() + 60);

        vm.prank(creator);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        zapRouter.swapExactHypeToQuote{value: 1 ether}(address(kntq), 1, 3000, block.timestamp - 1);

        vm.prank(creator);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        zapRouter.swapExactHypeToQuote{value: 1 ether}(address(kntq), 10 ether, 3000, vm.getBlockTimestamp() + 60);

        uint256 beforeBal = kntq.balanceOf(creator);
        vm.prank(creator);
        uint256 quoteOut =
            zapRouter.swapExactHypeToQuote{value: 1 ether}(address(kntq), 0.9 ether, 3000, vm.getBlockTimestamp() + 60);
        assertGe(quoteOut, 0.9 ether);
        assertEq(kntq.balanceOf(creator) - beforeBal, quoteOut);
    }
}
