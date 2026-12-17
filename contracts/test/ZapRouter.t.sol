// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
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
    AssetConfig,
    IMontraRegistry,
    ISwapRouter02,
    IWHYPE,
    LaunchParams,
    SplitRecipient,
    VaultMode
} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

contract ZapMockERC20 is ERC20 {
    uint8 private immutable _decimals;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract ZapMockWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_WITHDRAW_FAILED");
    }

    receive() external payable {
        _mint(msg.sender, msg.value);
    }
}

/// @notice Deterministic rate-based Uniswap V3 SwapRouter02 mock for realistic multi-hop Zap testing.
contract ZapMockSwapRouter02 is ISwapRouter02 {
    using SafeERC20 for IERC20;

    /// @notice Exchange rate in 1e18 fixed-point: `amountOut = amountIn * rate / 1e18`.
    mapping(address tokenIn => mapping(address tokenOut => uint256)) public rateX18;
    uint16 public fillBps = 10_000;
    uint256 public swapCount;
    uint24 public lastFeeTier;

    function setRate(address tokenIn, address tokenOut, uint256 rate) external {
        rateX18[tokenIn][tokenOut] = rate;
    }

    function setFillBps(uint16 bps) external {
        fillBps = bps;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        uint256 rate = rateX18[params.tokenIn][params.tokenOut];
        require(rate > 0, "NO_V3_ROUTE");

        uint256 actualIn = (params.amountIn * fillBps) / 10_000;
        IERC20(params.tokenIn).safeTransferFrom(msg.sender, address(this), actualIn);
        amountOut = (actualIn * rate) / 1e18;
        require(amountOut >= params.amountOutMinimum, "V3_SLIPPAGE");

        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
        lastFeeTier = params.fee;
        unchecked {
            ++swapCount;
        }
    }
}

contract ZapMockMontraRegistry is IMontraRegistry {
    function isRegistered(address) external pure override returns (bool) {
        return false;
    }
}

contract ZapHookCreate2Deployer {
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

/// @notice Helper that rejects native ETH transfers to verify `NativeTransferFailed`.
contract NativeRejectingSeller {
    function sell(
        ZapRouter router,
        PoolKey calldata key,
        address token,
        uint256 memeIn,
        uint256 minOut,
        bool keepQuote,
        uint24 v3FeeTier,
        uint256 deadline
    ) external returns (uint256) {
        IERC20(token).approve(address(router), memeIn);
        return router.sellExactMeme(key, memeIn, minOut, address(0), keepQuote, v3FeeTier, deadline);
    }
}

/// @notice Smart-contract wallet caller (`msg.sender != tx.origin`) used to verify self-referral normalization.
contract SmartWalletCaller {
    receive() external payable {}

    function buy(
        ZapRouter router,
        PoolKey calldata key,
        uint256 minMemeOut,
        address ref,
        uint24 v3FeeTier,
        uint256 deadline
    ) external payable returns (uint256) {
        return router.buyExactHype{value: msg.value}(key, minMemeOut, ref, v3FeeTier, deadline);
    }

    function sell(
        ZapRouter router,
        PoolKey calldata key,
        address token,
        uint256 memeIn,
        uint256 minOut,
        address ref,
        bool keepQuote,
        uint24 v3FeeTier,
        uint256 deadline
    ) external returns (uint256) {
        IERC20(token).approve(address(router), memeIn);
        return router.sellExactMeme(key, memeIn, minOut, ref, keepQuote, v3FeeTier, deadline);
    }
}

/// @notice Helper used to attempt an unprompted `unlockCallback` directly from `PoolManager`.
contract SpoofedUnlockCaller is IUnlockCallback {
    IPoolManager public immutable pm;
    ZapRouter public immutable router;

    constructor(IPoolManager pm_, ZapRouter router_) {
        pm = pm_;
        router = router_;
    }

    function attemptSpoof() external {
        pm.unlock("");
    }

    function unlockCallback(bytes calldata) external override returns (bytes memory) {
        router.unlockCallback("");
        return "";
    }
}

contract ZapRouterTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    address internal constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    address internal constant EQSPCX_MID_ADDR = address(0x80000000000000000000000000000000000059c8);

    IPoolManager internal poolManager;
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
    ZapRouter internal zapRouter;
    ZapHookCreate2Deployer internal hookDeployer;
    ZapMockWHYPE internal whype;
    ZapMockSwapRouter02 internal v3Router;
    ZapMockMontraRegistry internal montraRegistry;
    ZapMockERC20 internal eqspcx;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal treasury = makeAddr("treasury");
    address internal oauthAttestor = makeAddr("oauthAttestor");
    address internal creator = makeAddr("creator");
    address internal trader = makeAddr("trader");
    address internal referrer = makeAddr("referrer");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_700_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        whype = new ZapMockWHYPE();
        v3Router = new ZapMockSwapRouter02();
        montraRegistry = new ZapMockMontraRegistry();
        registry = new AssetRegistry(governance, address(poolManager));
        referralVault = new ReferralVault();
        socialFeeVault = new SocialFeeVault(governance, oauthAttestor);
        filler = new HardAssetFiller(governance, keeper, treasury);
        dividendVault = new HardAssetDividendVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            address(filler)
        );
        dailyArena = new DailyArena();
        pourBuybackVault = new PourBuybackVault(
            governance, keeper, address(registry), address(v3Router), address(whype), 50 ether, 300
        );
        memeImpl = new MemeToken();
        hookDeployer = new ZapHookCreate2Deployer();

        // Deploy 8-decimal EQSPCX at a mid-range address so clones land on both sides (token < quote & quote < token).
        deployCodeTo("ZapRouter.t.sol:ZapMockERC20", abi.encode("SpaceX Equity", "EQSPCX", uint8(8)), EQSPCX_MID_ADDR);
        eqspcx = ZapMockERC20(EQSPCX_MID_ADDR);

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

        zapRouter = new ZapRouter(address(poolManager), address(hook), address(v3Router), address(whype));

        factory = new LaunchFactory(
            address(poolManager),
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            address(whype),
            address(montraRegistry),
            governance,
            address(0)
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
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(whype),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 60_000,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(eqspcx),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: 368_400,
                lpRangeTicks: 60_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1e6,
                maxClipQuote: 100e8,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        vm.stopPrank();

        // Seed V3 router liquidity and deterministic 1 HYPE <-> 0.1 EQSPCX (8-dec) rates.
        // 1e18 WHYPE -> 1e7 EQSPCX: rateX18 = 1e7.
        // 1e7 EQSPCX -> 1e18 WHYPE: rateX18 = 1e29.
        vm.deal(address(this), 100_000 ether);
        whype.deposit{value: 50_000 ether}();
        whype.transfer(address(v3Router), 50_000 ether);
        eqspcx.mint(address(v3Router), 100_000e8);
        v3Router.setRate(address(whype), address(eqspcx), 1e7);
        v3Router.setRate(address(eqspcx), address(whype), 1e29);

        vm.deal(creator, 100_000 ether);
        vm.deal(trader, 100_000 ether);
        vm.deal(stranger, 100 ether);
    }

    /*//////////////////////////////////////////////////////////////
                              TEST HELPERS
    //////////////////////////////////////////////////////////////*/

    function _hashCreatorSalt(address who, bytes32 userSalt) internal pure returns (bytes32 effectiveSalt) {
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, shl(96, who))
            mstore(add(ptr, 20), userSalt)
            effectiveSalt := keccak256(ptr, 52)
        }
    }

    function _mineClientSalt(address caller, uint256 startNonce)
        internal
        view
        returns (bytes32 userSalt, address predicted)
    {
        for (uint256 i = startNonce; i < startNonce + 500_000; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt = _hashCreatorSalt(caller, userSalt);
            predicted = VanityCloneLib.predictClone(address(memeImpl), effectiveSalt, address(factory));
            if ((uint160(predicted) & VanityCloneLib.DEFAULT_VANITY_MASK) == VanityCloneLib.DEFAULT_VANITY_SUFFIX) {
                return (userSalt, predicted);
            }
        }
        revert("VANITY_SALT_NOT_FOUND");
    }

    function _mineOrderedSalt(address caller, address quote, bool wantTokenLower, uint256 startNonce)
        internal
        view
        returns (bytes32 userSalt, address predicted)
    {
        for (uint256 i = startNonce; i < startNonce + 1_000_000; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt = _hashCreatorSalt(caller, userSalt);
            predicted = VanityCloneLib.predictClone(address(memeImpl), effectiveSalt, address(factory));
            if ((uint160(predicted) & VanityCloneLib.DEFAULT_VANITY_MASK) != VanityCloneLib.DEFAULT_VANITY_SUFFIX) {
                continue;
            }
            if ((predicted < quote) == wantTokenLower) {
                return (userSalt, predicted);
            }
        }
        revert("ORDERED_SALT_NOT_FOUND");
    }

    function _launchPool(address quoteAsset, string memory name_, string memory symbol_, bytes32 userSalt)
        internal
        returns (address token, PoolKey memory key, PoolId poolId)
    {
        SplitRecipient[] memory emptySplits = new SplitRecipient[](0);
        LaunchParams memory p = LaunchParams({
            name: name_,
            symbol: symbol_,
            quoteAsset: quoteAsset,
            totalFeeBps: 200,
            antiSniperEnabled: false,
            vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
            dividendRewardAsset: address(eqspcx),
            xHandleHash: bytes32(0),
            teamSplits: emptySplits,
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });

        vm.prank(creator);
        bytes32 rawPoolId;
        (token, rawPoolId) = factory.launch(p);
        poolId = PoolId.wrap(rawPoolId);

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});
    }

    /*//////////////////////////////////////////////////////////////
      REQUIRED TEST 1: DIRECT HYPE BUY & SELL, 10 BPS REFERRAL & ARENA
    //////////////////////////////////////////////////////////////*/

    function test_buy_and_sell_direct_hype_pool_credits_referrer_10bps_and_updates_daily_arena() public {
        (bytes32 salt,) = _mineClientSalt(creator, 1);
        (address token, PoolKey memory key,) = _launchPool(address(0), "Pour Dog", "PDOG", salt);

        uint256 buyIn = 10 ether;
        uint256 epoch = dailyArena.currentEpoch();

        // Buy 10 HYPE via ZapRouter with referrer; prank sets both msg.sender and tx.origin to trader.
        vm.prank(trader, trader);
        uint256 memeOut = zapRouter.buyExactHype{value: buyIn}(key, 1, referrer, 0, block.timestamp + 60);

        assertGt(memeOut, 0);
        assertEq(IERC20(token).balanceOf(trader), memeOut);
        assertEq(address(zapRouter).balance, 0);
        assertEq(IERC20(token).balanceOf(address(zapRouter)), 0);

        // Referrer credited exactly 10 bps of 10 HYPE = 0.01 HYPE directly in ReferralVault.
        uint256 expectedBuyRef = (buyIn * 10) / 10_000;
        assertEq(referralVault.claimable(referrer, address(0)), expectedBuyRef);

        // DailyArena recorded trader as unique buyer, referrer stats, protocol fee (40 bps), and 6 bps pot.
        uint256 expectedBuyProtocolFee = (buyIn * 40) / 10_000;
        uint256 expectedBuyPot = (buyIn * 6) / 10_000;
        assertEq(dailyArena.epochTokenUniqueBuyers(epoch, token), 1);
        assertEq(dailyArena.epochTokenFees(epoch, token), expectedBuyProtocolFee);
        assertEq(dailyArena.epochRefUniqueUsers(epoch, referrer), 1);
        assertEq(dailyArena.epochRefFees(epoch, referrer), expectedBuyProtocolFee);
        assertEq(dailyArena.epochPot(epoch), expectedBuyPot);

        // Sell half of meme tokens back to native HYPE via ZapRouter with referrer.
        uint256 sellIn = memeOut / 2;
        uint256 traderHypeBefore = trader.balance;
        uint256 refBefore = referralVault.claimable(referrer, address(0));
        uint256 arenaFeesBefore = dailyArena.epochTokenFees(epoch, token);

        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), sellIn);
        uint256 hypeOut = zapRouter.sellExactMeme(key, sellIn, 1, referrer, false, 0, block.timestamp + 60);
        vm.stopPrank();

        assertGt(hypeOut, 0);
        assertEq(trader.balance - traderHypeBefore, hypeOut);
        assertEq(IERC20(token).balanceOf(trader), memeOut - sellIn);
        assertEq(address(zapRouter).balance, 0);
        assertEq(IERC20(token).balanceOf(address(zapRouter)), 0);

        // Sell also credited 10 bps referral and updated DailyArena protocol fees.
        assertGt(referralVault.claimable(referrer, address(0)), refBefore);
        assertGt(dailyArena.epochTokenFees(epoch, token), arenaFeesBefore);
    }

    /*//////////////////////////////////////////////////////////////
      REQUIRED TEST 2: MULTI-HOP 8-DEC EQSPCX ZAP & KEEPQUOTE FLAG
    //////////////////////////////////////////////////////////////*/

    function test_zap_buy_and_sell_spacex_quoted_pool_using_native_hype_and_keep_quote_flag() public {
        // Test BOTH currency orderings: token < EQSPCX (tokenIsCurrency0 == true) AND EQSPCX < token (false).
        (bytes32 saltLower, address predictedLower) = _mineOrderedSalt(creator, address(eqspcx), true, 1);
        assertTrue(predictedLower < address(eqspcx));
        (address token0Case, PoolKey memory key0Case,) = _launchPool(address(eqspcx), "Mars Zero", "MARS0", saltLower);
        assertEq(token0Case, predictedLower);
        assertEq(Currency.unwrap(key0Case.currency0), token0Case);

        (bytes32 saltHigher, address predictedHigher) = _mineOrderedSalt(creator, address(eqspcx), false, 1);
        assertTrue(predictedHigher > address(eqspcx));
        (address token1Case, PoolKey memory key1Case,) = _launchPool(address(eqspcx), "Mars One", "MARS1", saltHigher);
        assertEq(token1Case, predictedHigher);
        assertEq(Currency.unwrap(key1Case.currency1), token1Case);

        // Exercise BOTH orderings with buy -> sell(keepQuote=true -> 8-dec EQSPCX) -> sell(keepQuote=false -> native HYPE).
        _exerciseEqspcxRoundTrip(token0Case, key0Case);
        _exerciseEqspcxRoundTrip(token1Case, key1Case);
    }

    function _exerciseEqspcxRoundTrip(address token, PoolKey memory key) internal {
        uint256 buyHype = 20 ether; // 20 HYPE -> 2.0 EQSPCX (2e8 raw units) at V3 mock rate
        uint256 refEqBefore = referralVault.claimable(referrer, address(eqspcx));

        vm.prank(trader, trader);
        uint256 memeOut = zapRouter.buyExactHype{value: buyHype}(key, 1, referrer, 3000, block.timestamp + 60);

        assertGt(memeOut, 0);
        assertEq(IERC20(token).balanceOf(trader), memeOut);
        // Referral fee of 10 bps on 2.0 EQSPCX = 0.002 EQSPCX = 200_000 raw units.
        assertEq(referralVault.claimable(referrer, address(eqspcx)) - refEqBefore, (2e8 * 10) / 10_000);
        // Zero residual approvals and zero stranded balances on ZapRouter.
        assertEq(whype.allowance(address(zapRouter), address(v3Router)), 0);
        assertEq(eqspcx.allowance(address(zapRouter), address(v3Router)), 0);
        assertEq(address(zapRouter).balance, 0);
        assertEq(whype.balanceOf(address(zapRouter)), 0);
        assertEq(eqspcx.balanceOf(address(zapRouter)), 0);
        assertEq(IERC20(token).balanceOf(address(zapRouter)), 0);

        // Sell 40% with keepQuote == true -> trader receives real 8-decimal EQSPCX directly.
        uint256 sellKeep = (memeOut * 40) / 100;
        uint256 eqBefore = eqspcx.balanceOf(trader);
        uint256 v3SwapsBefore = v3Router.swapCount();

        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), sellKeep);
        uint256 eqOut = zapRouter.sellExactMeme(key, sellKeep, 1, referrer, true, 3000, block.timestamp + 60);
        vm.stopPrank();

        assertGt(eqOut, 0);
        assertEq(eqspcx.balanceOf(trader) - eqBefore, eqOut);
        assertEq(v3Router.swapCount(), v3SwapsBefore, "keepQuote must skip V3 swap");

        // Sell remaining 40% with keepQuote == false -> ZapRouter swaps EQSPCX -> WHYPE -> unwraps native HYPE.
        uint256 sellToHype = (memeOut * 40) / 100;
        uint256 hypeBefore = trader.balance;

        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), sellToHype);
        uint256 hypeOut = zapRouter.sellExactMeme(key, sellToHype, 1, referrer, false, 3000, block.timestamp + 60);
        vm.stopPrank();

        assertGt(hypeOut, 0);
        assertEq(trader.balance - hypeBefore, hypeOut);
        assertEq(v3Router.swapCount(), v3SwapsBefore + 1);
        assertEq(eqspcx.allowance(address(zapRouter), address(v3Router)), 0);
        assertEq(whype.allowance(address(zapRouter), address(v3Router)), 0);
        assertEq(address(zapRouter).balance, 0);
        assertEq(whype.balanceOf(address(zapRouter)), 0);
        assertEq(eqspcx.balanceOf(address(zapRouter)), 0);
    }

    /*//////////////////////////////////////////////////////////////
      REQUIRED TEST 3: SLIPPAGE, DEADLINE & UNAUTHORIZED POOL GUARDS
    //////////////////////////////////////////////////////////////*/

    function test_slippage_and_deadline_guards_and_unauthorized_pool_revert() public {
        (bytes32 salt,) = _mineClientSalt(creator, 50);
        (address token, PoolKey memory key,) = _launchPool(address(0), "Guard Coin", "GRD", salt);

        // Expired deadline reverts SignatureExpired on both buy and sell.
        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        zapRouter.buyExactHype{value: 1 ether}(key, 1, address(0), 0, block.timestamp - 1);

        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        zapRouter.sellExactMeme(key, 1 ether, 1, address(0), false, 0, block.timestamp - 1);

        // Zero amount reverts ZeroAmount.
        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        zapRouter.buyExactHype{value: 0}(key, 1, address(0), 0, block.timestamp + 60);

        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        zapRouter.sellExactMeme(key, 0, 1, address(0), false, 0, block.timestamp + 60);

        // Zero minOut reverts SlippageExceeded.
        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        zapRouter.buyExactHype{value: 1 ether}(key, 0, address(0), 0, block.timestamp + 60);

        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        zapRouter.sellExactMeme(key, 1 ether, 0, address(0), false, 0, block.timestamp + 60);

        // Excessive minMemeOut on buy reverts SlippageExceeded.
        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        zapRouter.buyExactHype{value: 1 ether}(key, type(uint256).max, address(0), 0, block.timestamp + 60);

        // Buy legitimately so trader has tokens to test sell slippage.
        vm.prank(trader, trader);
        uint256 memeOut = zapRouter.buyExactHype{value: 5 ether}(key, 1, address(0), 0, block.timestamp + 60);

        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), memeOut);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        zapRouter.sellExactMeme(key, memeOut, 100 ether, address(0), false, 0, block.timestamp + 60);
        vm.stopPrank();

        // Unauthorized pool (unregistered PoolKey with real hook, AND wrong hook address) reverts PoolNotAuthorized.
        PoolKey memory unregisteredKey = PoolKey({
            currency0: Currency.wrap(address(0)),
            currency1: Currency.wrap(address(eqspcx)),
            fee: 0,
            tickSpacing: 200,
            hooks: IHooks(address(hook))
        });
        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        zapRouter.buyExactHype{value: 1 ether}(unregisteredKey, 1, address(0), 0, block.timestamp + 60);

        PoolKey memory wrongHookKey = PoolKey({
            currency0: key.currency0,
            currency1: key.currency1,
            fee: key.fee,
            tickSpacing: key.tickSpacing,
            hooks: IHooks(address(0))
        });
        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        zapRouter.sellExactMeme(wrongHookKey, 1 ether, 1, address(0), false, 0, block.timestamp + 60);

        // Seller contract rejecting native HYPE triggers NativeTransferFailed on native sell.
        NativeRejectingSeller rejectingSeller = new NativeRejectingSeller();
        vm.prank(trader);
        IERC20(token).transfer(address(rejectingSeller), memeOut / 4);

        vm.expectRevert(PourErrors.NativeTransferFailed.selector);
        rejectingSeller.sell(zapRouter, key, token, memeOut / 4, 1, false, 0, block.timestamp + 60);
    }

    /*//////////////////////////////////////////////////////////////
      REQUIRED TEST 4: REAL POURBUYBACKVAULT -> ZAPROUTER -> DEAD
    //////////////////////////////////////////////////////////////*/

    function test_pour_buyback_vault_executes_real_v4_buyback_burn_via_zap_router() public {
        // Launch $POUR on a native HYPE pool via LaunchFactory.
        (bytes32 salt,) = _mineClientSalt(creator, 100);
        (address pourToken, PoolKey memory pourKey, PoolId pourPoolId) = _launchPool(address(0), "POUR", "POUR", salt);

        // Propose and lock the $POUR pool + router on PourBuybackVault after the 48-hour timelock.
        uint256 tStart = block.timestamp;
        vm.startPrank(governance);
        pourBuybackVault.proposeBuybackRouter(address(zapRouter));
        pourBuybackVault.proposePourPool(pourToken, PoolId.unwrap(pourPoolId));
        vm.stopPrank();

        uint256 tLocked = tStart + pourBuybackVault.CONFIG_TIMELOCK();
        vm.warp(tLocked);
        vm.startPrank(governance);
        pourBuybackVault.executeBuybackRouter();
        pourBuybackVault.executePourPool();
        vm.stopPrank();

        // Execute a real swap first so PoolManager holds native HYPE and fees flow into PourBuybackVault.
        vm.prank(trader, trader);
        zapRouter.buyExactHype{value: 10 ether}(pourKey, 1, address(0), 0, tLocked + 60);

        // Also accrue 15 HYPE of protocol revenue into PourBuybackVault.
        pourBuybackVault.accrueFee{value: 15 ether}(address(0), 15 ether);
        uint256 pendingBefore = pourBuybackVault.pendingHype();
        assertGt(pendingBefore, 15 ether);

        // Execute real PourBuybackVault -> LaunchHook.executePourBuybackBurn -> PoolManager -> DEAD_ADDRESS
        // at 0% swap fee and with ZERO DailyArena buyer/fee pollution.
        uint256 epoch = dailyArena.currentEpoch();
        uint256 arenaFeesBefore = dailyArena.epochTokenFees(epoch, pourToken);
        uint256 arenaBuyersBefore = dailyArena.epochTokenUniqueBuyers(epoch, pourToken);
        uint256 arenaPotBefore = dailyArena.epochPot(epoch);
        uint256 treasuryBefore = hook.teamClaimable(treasury, address(0));
        uint256 deadBefore = IERC20(pourToken).balanceOf(DEAD_ADDRESS);
        uint256 clip = 10 ether;

        vm.prank(keeper, keeper);
        pourBuybackVault.executeBuybackBurn(clip, 1, tLocked + 60);

        uint256 burned = IERC20(pourToken).balanceOf(DEAD_ADDRESS) - deadBefore;
        assertGt(burned, 0);
        assertEq(pourBuybackVault.totalPourBurned(), burned);
        assertEq(pourBuybackVault.totalHypeSpent(), clip);
        assertEq(address(zapRouter).balance, 0);
        assertEq(IERC20(pourToken).balanceOf(address(zapRouter)), 0);

        // Strictly 0% swap fee: 100% of clip went into the pool with zero recycled fees and zero arena/treasury pollution.
        assertEq(pourBuybackVault.pendingHype(), pendingBefore - clip);
        assertEq(address(pourBuybackVault).balance, pourBuybackVault.pendingHype());
        assertEq(dailyArena.epochTokenFees(epoch, pourToken), arenaFeesBefore);
        assertEq(dailyArena.epochTokenUniqueBuyers(epoch, pourToken), arenaBuyersBefore);
        assertEq(dailyArena.epochPot(epoch), arenaPotBefore);
        assertEq(hook.teamClaimable(treasury, address(0)), treasuryBefore);

        // Unauthorized direct calls to LaunchHook.executePourBuybackBurn revert.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.executePourBuybackBurn{value: 1 ether}(PoolId.unwrap(pourPoolId), pourToken, 1);

        // Direct ZapRouter.buyExactHypeToDead fallback also burns directly to DEAD_ADDRESS cleanly.
        uint256 deadBeforeZap = IERC20(pourToken).balanceOf(DEAD_ADDRESS);
        vm.prank(stranger, stranger);
        uint256 zapOut = zapRouter.buyExactHypeToDead{value: 1 ether}(PoolId.unwrap(pourPoolId), pourToken, 1);
        assertEq(IERC20(pourToken).balanceOf(DEAD_ADDRESS) - deadBeforeZap, zapOut);
        assertGt(zapOut, 0);

        // Guard checks on direct buyExactHypeToDead calls: non-HYPE pool and wrong pourToken revert PoolNotAuthorized.
        (bytes32 eqSalt,) = _mineClientSalt(creator, uint256(salt) + 1);
        (address eqToken,, PoolId eqPoolId) = _launchPool(address(eqspcx), "Eq Token", "EQT", eqSalt);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        zapRouter.buyExactHypeToDead{value: 1 ether}(PoolId.unwrap(eqPoolId), eqToken, 1);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        zapRouter.buyExactHypeToDead{value: 1 ether}(PoolId.unwrap(pourPoolId), eqToken, 1);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        zapRouter.buyExactHypeToDead{value: 0}(PoolId.unwrap(pourPoolId), pourToken, 1);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        zapRouter.buyExactHypeToDead{value: 1 ether}(PoolId.unwrap(pourPoolId), pourToken, 0);
    }

    /*//////////////////////////////////////////////////////////////
      REQUIRED TEST 5: DIRECT ETH REJECTION & SPOOFED UNLOCK CALLBACK
    //////////////////////////////////////////////////////////////*/

    function test_rejects_direct_eth_sends_and_spoofed_unlock_callback() public {
        // Direct ETH send from EOA must revert Unauthorized.
        vm.prank(stranger);
        (bool ok, bytes memory ret) = address(zapRouter).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(bytes4(ret), PourErrors.Unauthorized.selector);

        // Spoofed unlockCallback from non-PoolManager reverts Unauthorized.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        zapRouter.unlockCallback("");

        // Spoofed unlockCallback called directly by PoolManager while _unlockInFlight is false reverts Unauthorized.
        vm.prank(address(poolManager));
        vm.expectRevert(PourErrors.Unauthorized.selector);
        zapRouter.unlockCallback("");

        // Spoofed unlockCallback from inside an unrelated PoolManager.unlock reverts Unauthorized.
        SpoofedUnlockCaller spoofer = new SpoofedUnlockCaller(poolManager, zapRouter);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        spoofer.attemptSpoof();

        // Constructor rejects zero or EOA addresses for every dependency.
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new ZapRouter(stranger, address(hook), address(v3Router), address(whype));
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new ZapRouter(address(poolManager), stranger, address(v3Router), address(whype));
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new ZapRouter(address(poolManager), address(hook), stranger, address(whype));
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new ZapRouter(address(poolManager), address(hook), address(v3Router), stranger);
    }

    /*//////////////////////////////////////////////////////////////
         EXTRA EDGE CASE: WHYPE-QUOTED POOL 1:1 WRAP/UNWRAP (NO V3)
    //////////////////////////////////////////////////////////////*/

    function test_zap_buy_and_sell_whype_quoted_pool_skips_v3_router() public {
        (bytes32 salt,) = _mineClientSalt(creator, 300);
        (address token, PoolKey memory key,) = _launchPool(address(whype), "Wrapped Meme", "WMEME", salt);

        uint256 v3Before = v3Router.swapCount();

        // Buy using native HYPE on WHYPE-quoted pool: wraps 1:1 with zero V3 swap calls.
        vm.prank(trader, trader);
        uint256 memeOut = zapRouter.buyExactHype{value: 5 ether}(key, 1, referrer, 0, block.timestamp + 60);
        assertGt(memeOut, 0);
        assertEq(v3Router.swapCount(), v3Before);

        // Sell with keepQuote == false: unwraps WHYPE 1:1 back to native HYPE with zero V3 swap calls.
        uint256 hypeBefore = trader.balance;
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), memeOut / 2);
        uint256 hypeOut = zapRouter.sellExactMeme(key, memeOut / 2, 1, referrer, false, 0, block.timestamp + 60);
        vm.stopPrank();

        assertGt(hypeOut, 0);
        assertEq(trader.balance - hypeBefore, hypeOut);
        assertEq(v3Router.swapCount(), v3Before);
        assertEq(address(zapRouter).balance, 0);
        assertEq(whype.balanceOf(address(zapRouter)), 0);
    }

    /*//////////////////////////////////////////////////////////////
      REGRESSION: V3 PARTIAL-FILL STRANDING & SMART-WALLET SELF-REF
    //////////////////////////////////////////////////////////////*/

    function test_v3_partial_fill_reverts_insufficient_liquidity_on_buy_and_sell() public {
        (bytes32 salt,) = _mineOrderedSalt(creator, address(eqspcx), false, 400);
        (address token, PoolKey memory key,) = _launchPool(address(eqspcx), "Partial Guard", "PGRD", salt);

        // V3 partial fill on buy (consumes only 50% of WHYPE input) MUST revert InsufficientLiquidity.
        v3Router.setFillBps(5000);
        vm.prank(trader, trader);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        zapRouter.buyExactHype{value: 10 ether}(key, 1, address(0), 3000, block.timestamp + 60);

        // Full V3 fill succeeds and gives trader meme tokens for the sell regression check.
        v3Router.setFillBps(10_000);
        vm.prank(trader, trader);
        uint256 memeOut = zapRouter.buyExactHype{value: 10 ether}(key, 1, address(0), 3000, block.timestamp + 60);
        assertGt(memeOut, 0);

        // V3 partial fill on sell (consumes only 50% of EQSPCX quote) MUST revert InsufficientLiquidity.
        v3Router.setFillBps(5000);
        vm.startPrank(trader, trader);
        IERC20(token).approve(address(zapRouter), memeOut / 2);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        zapRouter.sellExactMeme(key, memeOut / 2, 1, address(0), false, 3000, block.timestamp + 60);
        vm.stopPrank();

        // Zero stranded dust left on ZapRouter.
        assertEq(whype.balanceOf(address(zapRouter)), 0);
        assertEq(eqspcx.balanceOf(address(zapRouter)), 0);
        assertEq(address(zapRouter).balance, 0);
    }

    function test_smart_contract_wallet_self_referral_is_stripped_in_hook_and_events() public {
        (bytes32 salt,) = _mineClientSalt(creator, 500);
        (address token, PoolKey memory key,) = _launchPool(address(0), "Wallet Ref", "WREF", salt);

        SmartWalletCaller wallet = new SmartWalletCaller();
        bytes32 zapBuyTopic = keccak256("ZapBuy(bytes32,address,address,address,uint256,uint256,address)");
        bytes32 zapSellTopic = keccak256("ZapSell(bytes32,address,address,address,uint256,uint256,bool,address)");

        // Smart-contract caller (msg.sender == wallet != tx.origin == trader) passes itself as referrer on buy.
        vm.recordLogs();
        vm.prank(trader, trader);
        uint256 memeOut = wallet.buy{value: 5 ether}(zapRouter, key, 1, address(wallet), 0, block.timestamp + 60);
        assertGt(memeOut, 0);

        // ReferralVault must credit 0 to the smart-contract wallet, and ZapBuy must emit referrer == address(0).
        assertEq(referralVault.claimable(address(wallet), address(0)), 0);
        assertEq(hook.pendingReferralFees(address(wallet), address(0)), 0);

        Vm.Log[] memory buyLogs = vm.getRecordedLogs();
        bool foundBuyLog;
        for (uint256 i; i < buyLogs.length; ++i) {
            if (buyLogs[i].emitter == address(zapRouter) && buyLogs[i].topics[0] == zapBuyTopic) {
                (,,, address emittedRef) = abi.decode(buyLogs[i].data, (address, uint256, uint256, address));
                assertEq(emittedRef, address(0));
                foundBuyLog = true;
            }
        }
        assertTrue(foundBuyLog);

        // Smart-contract caller passes itself as referrer on sell.
        vm.recordLogs();
        vm.prank(trader, trader);
        uint256 hypeOut =
            wallet.sell(zapRouter, key, token, memeOut / 2, 1, address(wallet), false, 0, block.timestamp + 60);
        assertGt(hypeOut, 0);

        assertEq(referralVault.claimable(address(wallet), address(0)), 0);
        assertEq(hook.pendingReferralFees(address(wallet), address(0)), 0);

        Vm.Log[] memory sellLogs = vm.getRecordedLogs();
        bool foundSellLog;
        for (uint256 i; i < sellLogs.length; ++i) {
            if (sellLogs[i].emitter == address(zapRouter) && sellLogs[i].topics[0] == zapSellTopic) {
                (,,,, address emittedRef) = abi.decode(sellLogs[i].data, (address, uint256, uint256, bool, address));
                assertEq(emittedRef, address(0));
                foundSellLog = true;
            }
        }
        assertTrue(foundSellLog);
    }

    function test_smart_contract_wallet_earns_arena_credit_and_not_eoa_origin() public {
        (bytes32 salt,) = _mineClientSalt(creator, 501);
        (address token, PoolKey memory key,) = _launchPool(address(0), "Smart Wallet Arena", "SWAR", salt);

        SmartWalletCaller wallet = new SmartWalletCaller();
        uint256 epoch = dailyArena.currentEpoch();

        // EOA trader invokes SmartWalletCaller to buy through ZapRouter with a valid referrer.
        vm.prank(trader, trader);
        uint256 memeOut = wallet.buy{value: 5 ether}(zapRouter, key, 1, referrer, 0, block.timestamp + 60);
        assertGt(memeOut, 0);

        // DailyArena attributes buyer volume and unique-buyer count to the smart wallet, never tx.origin (trader).
        assertEq(dailyArena.epochBuyerVolume(epoch, token, address(wallet)), 5 ether);
        assertEq(dailyArena.epochBuyerVolume(epoch, token, trader), 0);
        assertEq(dailyArena.epochTokenUniqueBuyers(epoch, token), 1);
        assertEq(dailyArena.epochRefUniqueUsers(epoch, referrer), 1);
    }
}
