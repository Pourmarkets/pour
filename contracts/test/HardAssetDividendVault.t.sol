// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {AssetConfig, ISwapRouter02, IWHYPE, PairRoute, RouteVenue} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract MockHardAssetERC20 is ERC20 {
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

contract MockFeeOnTransferDividendERC20 is ERC20 {
    uint16 public immutable feeBps;

    constructor(uint16 feeBps_) ERC20("Fee Quote", "FQT") {
        feeBps = feeBps_;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = (value * feeBps) / 10_000;
            super._update(from, address(0), fee);
            super._update(from, to, value - fee);
            return;
        }
        super._update(from, to, value);
    }
}

contract MockWHYPE is ERC20, IWHYPE {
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

contract MockSwapRouter02 is ISwapRouter02 {
    using SafeERC20 for IERC20;

    uint256 public nextAmountOut;
    uint256 public nextAmountInConsumed;
    bool public usePartialFill;
    bool public enforceMinOut;
    uint256 public swapCount;
    uint256 public lastAmountIn;
    uint24 public lastFeeTier;

    function setNextAmountOut(uint256 amountOut, bool enforceMinOut_) external {
        nextAmountOut = amountOut;
        usePartialFill = false;
        nextAmountInConsumed = 0;
        enforceMinOut = enforceMinOut_;
    }

    function setPartialFill(uint256 amountInConsumed, uint256 amountOut) external {
        nextAmountInConsumed = amountInConsumed;
        usePartialFill = true;
        nextAmountOut = amountOut;
        enforceMinOut = true;
    }

    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        uint256 consumed = usePartialFill ? nextAmountInConsumed : params.amountIn;
        IERC20(params.tokenIn).safeTransferFrom(msg.sender, address(this), consumed);

        amountOut = nextAmountOut;
        if (enforceMinOut && amountOut < params.amountOutMinimum) {
            revert("ROUTER_TOO_LITTLE_RECEIVED");
        }

        lastAmountIn = consumed;
        lastFeeTier = params.fee;

        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
        unchecked {
            ++swapCount;
        }
    }
}

contract MockV3TwapPool {
    address public token0;
    address public token1;
    uint24 public fee = 3000;
    int56 public tickCumulativeOlder;
    int56 public tickCumulativeNow;

    constructor(address token0_, address token1_) {
        token0 = token0_;
        token1 = token1_;
    }

    function setFee(uint24 fee_) external {
        fee = fee_;
    }

    function slot0() external pure returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (1 << 96, 0, 0, 64, 64, 0, true);
    }

    function setTickCumulatives(int56 older, int56 latest) external {
        tickCumulativeOlder = older;
        tickCumulativeNow = latest;
    }

    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        require(secondsAgos.length == 2, "BAD_SECONDS_AGOS");
        tickCumulatives = new int56[](2);
        secondsPerLiquidityCumulativeX128s = new uint160[](2);
        tickCumulatives[0] = tickCumulativeOlder;
        tickCumulatives[1] = tickCumulativeNow;
    }
}

contract MockV3Factory {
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

contract ReentrantDividendClaimer {
    HardAssetDividendVault public immutable vault;
    MemeToken public immutable token;
    address public immutable accomplice;

    bool public reentryClaimSucceeded;
    bool public reentryBatchSucceeded;
    bytes4 public claimRevertSelector;
    bytes4 public batchRevertSelector;
    uint256 public receiveCalls;

    constructor(HardAssetDividendVault vault_, MemeToken token_, address accomplice_) {
        vault = vault_;
        token = token_;
        accomplice = accomplice_;
    }

    function attack() external {
        vault.claim(address(token));
    }

    receive() external payable {
        receiveCalls++;
        if (receiveCalls == 1) {
            // Attempt direct reentrancy into `claim`.
            try vault.claim(address(token)) {
                reentryClaimSucceeded = true;
            } catch (bytes memory reason) {
                claimRevertSelector = bytes4(reason);
            }

            // Attempt cross-function reentrancy into `claimBatch`.
            address[] memory tokens = new address[](1);
            tokens[0] = address(token);
            try vault.claimBatch(tokens) {
                reentryBatchSucceeded = true;
            } catch (bytes memory reason) {
                batchRevertSelector = bytes4(reason);
            }

            // Transfer full token balance to accomplice mid-callback to test settlement safety.
            uint256 bal = token.balanceOf(address(this));
            if (bal > 0) {
                token.transfer(accomplice, bal);
            }
        }
    }
}

contract HardAssetDividendVaultTest is Test {
    address internal constant DEAD = 0x000000000000000000000000000000000000dEaD;

    AssetRegistry internal registry;
    MockV3Factory internal v3Factory;
    MemeToken internal tokenImpl;
    MockWHYPE internal whype;
    MockSwapRouter02 internal router;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal vault;

    MockHardAssetERC20 internal wNVDAx;
    MockHardAssetERC20 internal xaut0;
    MockHardAssetERC20 internal slvr;
    MockHardAssetERC20 internal usdc;
    MockHardAssetERC20 internal ubtc;
    MockHardAssetERC20 internal eqspcx;

    address internal governance = makeAddr("governance");
    address internal treasury = makeAddr("treasury");
    address internal keeper = makeAddr("keeper");
    address internal launchFactory = makeAddr("launchFactory");
    address internal launchHook = makeAddr("launchHook");
    address internal poolManager = makeAddr("poolManager");
    address internal zapRouter = makeAddr("zapRouter");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal stranger = makeAddr("stranger");

    function _v3Route(address twapPool, uint24 v3FeeTier) internal pure returns (PairRoute memory r) {
        r.venue = RouteVenue.V3;
        r.twapPool = twapPool;
        r.v3FeeTier = v3FeeTier;
    }

    function setUp() public {
        vm.warp(1_750_000_000);

        v3Factory = new MockV3Factory();
        whype = new MockWHYPE();
        registry = new AssetRegistry(governance, poolManager, address(v3Factory), address(whype));
        tokenImpl = new MemeToken();
        router = new MockSwapRouter02();

        // Realistic multi-decimal assets matching live Elysium deployments.
        wNVDAx = new MockHardAssetERC20("Wrapped NVDAx", "wNVDAx", 18);
        xaut0 = new MockHardAssetERC20("Tether Gold", "XAUT0", 6);
        slvr = new MockHardAssetERC20("Silver Token", "SLVR", 18);
        usdc = new MockHardAssetERC20("USD Coin", "USDC", 6);
        ubtc = new MockHardAssetERC20("Unit Bitcoin", "UBTC", 8);
        eqspcx = new MockHardAssetERC20("SpaceX Equity", "EQSPCX", 8);

        filler = new HardAssetFiller(governance, treasury, keeper);
        vault = new HardAssetDividendVault(
            governance, keeper, address(registry), poolManager, address(router), address(whype), address(filler)
        );

        filler.setDividendVaultOnce(address(vault));
        vault.setFactoryAndHookOnce(launchFactory, launchHook);

        // Configure HYPE (18-dec), USDC (6-dec), wNVDAx (18-dec), XAUT0 (6-dec), SLVR (18-dec), UBTC (8-dec), EQSPCX (8-dec).
        vm.startPrank(governance);
        registry.setAssetConfig(
            address(0),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -200_000,
                lpRangeTicks: 200_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(usdc),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -200_000,
                lpRangeTicks: 200_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 100e6,
                maxClipQuote: 1000e6,
                twapPool: address(0),
                v3FeeTier: 500
            })
        );
        registry.setAssetConfig(
            address(wNVDAx),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(xaut0),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 25 ether,
                twapPool: address(0),
                v3FeeTier: 0
            })
        );
        registry.setAssetConfig(
            address(slvr),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 25 ether,
                twapPool: address(0),
                v3FeeTier: 0
            })
        );
        registry.setAssetConfig(
            address(ubtc),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        registry.setAssetConfig(
            address(eqspcx),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );
        // Seed unit-test collars for V3-routed assets (leave xaut0/slvr unseeded so filler tests exercise collar guards).
        registry.setInitialCollarBounds(address(0), address(wNVDAx), 1, 1e24);
        registry.setInitialCollarBounds(address(0), address(usdc), 1, 1e12);
        registry.setInitialCollarBounds(address(0), address(ubtc), 1, 1e12);
        registry.setInitialCollarBounds(address(0), address(eqspcx), 1, 1e12);
        registry.setInitialCollarBounds(address(usdc), address(eqspcx), 1e12, 1e30);
        vm.stopPrank();

        // Fund router liquidity & launchHook gas balances.
        wNVDAx.mint(address(router), 1_000_000 ether);
        usdc.mint(address(router), 10_000_000e6);
        xaut0.mint(address(router), 10_000_000e6);
        ubtc.mint(address(router), 10_000e8);
        eqspcx.mint(address(router), 1_000_000e8);
        vm.deal(launchHook, 1000 ether);
        vm.deal(address(router), 1000 ether);
    }

    function _deployAndRegisterToken(
        string memory name_,
        string memory symbol_,
        address quoteAsset,
        address rewardAsset
    ) internal returns (MemeToken token) {
        token = MemeToken(Clones.clone(address(tokenImpl)));

        address[] memory excluded = new address[](3);
        excluded[0] = poolManager;
        excluded[1] = launchHook;
        excluded[2] = zapRouter;

        vm.prank(launchFactory);
        vault.registerToken(address(token), quoteAsset, rewardAsset, excluded);

        token.initialize(name_, symbol_, poolManager, address(vault));
    }

    function _accrueNative(address token, uint256 amount) internal {
        vm.prank(launchHook);
        vault.accrueQuote{value: amount}(token, amount);
    }

    function _accrueERC20(address token, MockHardAssetERC20 quote, uint256 amount) internal {
        quote.mint(launchHook, amount);
        vm.startPrank(launchHook);
        quote.approve(address(vault), amount);
        vault.accrueQuote(token, amount);
        vm.stopPrank();
    }

    /*//////////////////////////////////////////////////////////////
                  1. EXCLUDED ADDRESSES & 100% HOLDER SHARE
    //////////////////////////////////////////////////////////////*/

    function test_excluded_pool_manager_earns_zero_dividends_and_holders_get_100_percent() public {
        MemeToken token = _deployAndRegisterToken("NVDA Meme", "NVDAM", address(0), address(wNVDAx));

        // PoolManager keeps 900M tokens; Alice gets 60M (60% eligible), Bob gets 40M (40% eligible).
        vm.startPrank(poolManager);
        token.transfer(alice, 60_000_000 ether);
        token.transfer(bob, 40_000_000 ether);
        vm.stopPrank();

        assertTrue(vault.isExcluded(address(token), poolManager));
        assertTrue(vault.isExcluded(address(token), address(0)));
        assertTrue(vault.isExcluded(address(token), DEAD));
        assertTrue(vault.isExcluded(address(token), address(vault)));
        assertTrue(vault.isExcluded(address(token), address(token)));

        _accrueNative(address(token), 10 ether);

        router.setNextAmountOut(100 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 10 ether, 97 ether, block.timestamp + 60);

        // Immediately at t = 0 post-conversion, zero reward is claimable (linear stream prevents flash-loan sniping).
        assertEq(vault.pendingReward(address(token), alice), 0);
        assertEq(vault.pendingReward(address(token), bob), 0);

        skip(vault.REWARD_STREAM_DURATION());

        assertEq(vault.pendingReward(address(token), poolManager), 0);
        assertEq(vault.pendingReward(address(token), alice), 60 ether);
        assertEq(vault.pendingReward(address(token), bob), 40 ether);

        vm.prank(poolManager);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claim(address(token));

        vm.prank(alice);
        vault.claim(address(token));
        vm.prank(bob);
        vault.claim(address(token));

        assertEq(wNVDAx.balanceOf(alice), 60 ether);
        assertEq(wNVDAx.balanceOf(bob), 40 ether);
        assertEq(vault.pendingReward(address(token), alice), 0);
        assertEq(vault.pendingReward(address(token), bob), 0);
    }

    /*//////////////////////////////////////////////////////////////
                  2. ZERO ELIGIBLE SUPPLY GUARD
    //////////////////////////////////////////////////////////////*/

    function test_zero_eligible_supply_reverts_cleanly() public {
        MemeToken token = _deployAndRegisterToken("Zero Eligible", "ZERO", address(0), address(wNVDAx));

        // All 1B tokens sit in excluded poolManager.
        _accrueNative(address(token), 5 ether);
        router.setNextAmountOut(50 ether, true);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.ZeroEligibleSupply.selector);
        vault.convertAndDistribute(address(token), 5 ether, 48 ether, block.timestamp + 60);

        // Even after 24h emergency stall, emergency fallback must still revert cleanly.
        skip(vault.EMERGENCY_STALL_WINDOW());
        vm.prank(stranger);
        vm.expectRevert(PourErrors.ZeroEligibleSupply.selector);
        vault.emergencyConvertWithTwap(address(token));

        // Alice buys then burns 100% of her balance to DEAD -> eligible supply returns to 0.
        vm.prank(poolManager);
        token.transfer(alice, 10_000_000 ether);
        vm.prank(alice);
        token.transfer(DEAD, 10_000_000 ether);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.ZeroEligibleSupply.selector);
        vault.convertAndDistribute(address(token), 5 ether, 48 ether, vm.getBlockTimestamp() + 60);
    }

    /*//////////////////////////////////////////////////////////////
                  3. LATE BUYER ANTI-SNIPE ACCOUNTING
    //////////////////////////////////////////////////////////////*/

    function test_late_buyer_cannot_steal_prior_dividends() public {
        MemeToken token = _deployAndRegisterToken("Fair Divs", "FAIR", address(0), address(wNVDAx));

        // Round 1: Alice holds 100% of eligible supply.
        vm.prank(poolManager);
        token.transfer(alice, 100_000_000 ether);

        _accrueNative(address(token), 10 ether);
        router.setNextAmountOut(100 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 10 ether, 95 ether, block.timestamp + 60);
        skip(vault.REWARD_STREAM_DURATION());

        // Late buyer Bob enters after distribution stream completes (receives 50% from Alice).
        vm.prank(alice);
        token.transfer(bob, 50_000_000 ether);

        assertEq(vault.pendingReward(address(token), alice), 100 ether);
        assertEq(vault.pendingReward(address(token), bob), 0);

        vm.prank(bob);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claim(address(token));

        vm.prank(alice);
        vault.claim(address(token));
        assertEq(wNVDAx.balanceOf(alice), 100 ether);

        // Round 2: Alice and Bob hold 50/50 -> next 100 wNVDAx splits 50/50 across the 6h stream.
        skip(300);
        _accrueNative(address(token), 10 ether);
        router.setNextAmountOut(100 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 10 ether, 95 ether, vm.getBlockTimestamp() + 60);
        skip(vault.REWARD_STREAM_DURATION());

        assertEq(vault.pendingReward(address(token), alice), 50 ether);
        assertEq(vault.pendingReward(address(token), bob), 50 ether);

        // Second late buyer (stranger) buys directly from excluded poolManager -> gets 0 from round 2.
        vm.prank(poolManager);
        token.transfer(stranger, 100_000_000 ether);
        assertEq(vault.pendingReward(address(token), stranger), 0);

        vm.prank(alice);
        vault.claim(address(token));
        vm.prank(bob);
        vault.claim(address(token));

        assertEq(wNVDAx.balanceOf(alice), 150 ether);
        assertEq(wNVDAx.balanceOf(bob), 50 ether);
    }

    /*//////////////////////////////////////////////////////////////
              4. KEEPER GATING, CLIP BOUNDS, DEADLINE & COOLDOWN
    //////////////////////////////////////////////////////////////*/

    function test_keeper_gated_clip_size_and_cooldown_block_sandwich_calls() public {
        MemeToken token = _deployAndRegisterToken("Anti Sandwich", "SAND", address(0), address(wNVDAx));

        vm.prank(poolManager);
        token.transfer(alice, 100_000_000 ether);

        _accrueNative(address(token), 80 ether);
        router.setNextAmountOut(50 ether, true);

        // Non-keeper reverts Unauthorized.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.convertAndDistribute(address(token), 10 ether, 45 ether, block.timestamp + 60);

        // Expired deadline reverts SignatureExpired.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        vault.convertAndDistribute(address(token), 10 ether, 45 ether, block.timestamp - 1);

        // Zero clip reverts ZeroAmount.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        vault.convertAndDistribute(address(token), 0, 1 ether, block.timestamp + 60);

        // Clip above maxClipQuote (50 ether) reverts ExceedsMaxClip.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsMaxClip.selector);
        vault.convertAndDistribute(address(token), 51 ether, 45 ether, block.timestamp + 60);

        // Clip below minConvertAmount (1 ether) reverts InvalidClipConfig.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        vault.convertAndDistribute(address(token), 0.5 ether, 1 ether, block.timestamp + 60);

        // Zero minRewardOut reverts SlippageExceeded.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.convertAndDistribute(address(token), 10 ether, 0, block.timestamp + 60);

        // Exact-timestamp deadline succeeds and clears router approval back to 0.
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 20 ether, 48 ether, block.timestamp);
        assertEq(IERC20(address(whype)).allowance(address(vault), address(router)), 0);

        // Immediate second call inside cooldown (300s) reverts CooldownActive.
        skip(299);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.convertAndDistribute(address(token), 20 ether, 48 ether, vm.getBlockTimestamp() + 60);

        // Once cooldown expires, next clip succeeds and carries unstreamed remainder into the new 6h stream.
        skip(1);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 20 ether, 48 ether, vm.getBlockTimestamp() + 60);
        skip(vault.REWARD_STREAM_DURATION());
        assertLe(vault.pendingReward(address(token), alice), 100 ether);
        assertApproxEqAbs(vault.pendingReward(address(token), alice), 100 ether, 1);
    }

    /*//////////////////////////////////////////////////////////////
              5. HARD ASSET FILLER (GOLD, SILVER & RATE BOUNDS)
    //////////////////////////////////////////////////////////////*/

    function test_hard_asset_filler_converts_thin_gold_and_silver_within_3pct_spread() public {
        MemeToken goldToken = _deployAndRegisterToken("Gold Meme", "GOLDM", address(0), address(xaut0));
        MemeToken silverToken = _deployAndRegisterToken("Silver Meme", "SLVRM", address(usdc), address(slvr));

        vm.startPrank(poolManager);
        goldToken.transfer(alice, 100_000_000 ether);
        silverToken.transfer(bob, 100_000_000 ether);
        vm.stopPrank();

        // Keeper cannot set a rate before governance sets rate bounds.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), address(xaut0), 1e4, 600, 250);

        // Non-governance cannot configure rate bounds; invalid bounds revert.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        filler.setRateBounds(address(0), address(xaut0), 1e3, 1e5);

        vm.prank(governance);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRateBounds(address(0), address(xaut0), 1e5, 1e4);

        // Governance sets bounded collars:
        // HYPE (18-dec) -> XAUT0 (6-dec): 1 HYPE (~$30) ~= 0.01 XAUT0 = 1e4 raw units => rateE18 = 1e4.
        // USDC (6-dec)  -> SLVR (18-dec): 1 USDC (1e6 raw) ~= 0.03 SLVR (3e16 raw) => rateE18 = 3e28.
        vm.startPrank(governance);
        filler.setRateBounds(address(0), address(xaut0), 8e3, 12e3);
        filler.setRateBounds(address(usdc), address(slvr), 25e27, 35e27);
        vm.stopPrank();

        // Out-of-bounds rate by keeper OR governance reverts InvalidImpactCap (collar is unconditional).
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), address(xaut0), 100e3, 600, 250);

        vm.prank(governance);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), address(xaut0), 100e3, 600, 250);

        // Spread > MAX_SPREAD_BPS (300) reverts InvalidImpactCap.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), address(xaut0), 1e4, 600, 301);

        // Direct non-vault call to filler reverts Unauthorized.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        filler.fillQuoteToAsset{value: 0}(address(0), address(xaut0), 1 ether, 1);

        // Keeper sets valid bounded rates within collars.
        vm.startPrank(keeper);
        filler.setRate(address(0), address(xaut0), 1e4, 600, 250);
        filler.setRate(address(usdc), address(slvr), 3e28, 600, 150);
        vm.stopPrank();

        // Fund filler with 6-dec Gold & 18-dec Silver inventory from Treasury.
        xaut0.mint(address(filler), 100e6);
        slvr.mint(address(filler), 100 ether);

        // Accrue 10 HYPE for goldToken and 200 USDC (6-dec) for silverToken.
        _accrueNative(address(goldToken), 10 ether);
        _accrueERC20(address(silverToken), usdc, 200e6);

        uint256 treasuryHypeBefore = treasury.balance;
        uint256 expectedGold = (10 ether * 1e4 * (10_000 - 250)) / (1e18 * 10_000);
        assertEq(expectedGold, 97_500); // 0.0975 XAUT0 (6 decimals)

        vm.prank(keeper);
        vault.convertAndDistribute(address(goldToken), 10 ether, expectedGold, block.timestamp + 60);

        // Verify Treasury received exact native HYPE proceeds.
        assertEq(treasury.balance - treasuryHypeBefore, 10 ether);

        // Convert 200 USDC (6-dec) into 18-dec Silver via filler before advancing the 6h dividend stream.
        uint256 expectedSilver = FullMath.mulDiv(200e6, 3e28 * (10_000 - 150), 1e18 * 10_000);
        vm.prank(keeper);
        vault.convertAndDistribute(address(silverToken), 200e6, expectedSilver, block.timestamp + 60);

        assertEq(usdc.balanceOf(treasury), 200e6);
        assertEq(usdc.allowance(address(vault), address(filler)), 0);

        // Advance full 6h linear stream so Alice claims exact 6-dec Gold and Bob claims exact 18-dec Silver.
        skip(vault.REWARD_STREAM_DURATION());
        vm.prank(alice);
        vault.claim(address(goldToken));
        assertEq(xaut0.balanceOf(alice), expectedGold);

        vm.prank(bob);
        vault.claim(address(silverToken));
        assertEq(slvr.balanceOf(bob), expectedSilver);

        // Refresh rate after the 6h warp before verifying collar tightening and staleness checks.
        vm.prank(keeper);
        filler.setRate(address(0), address(xaut0), 1e4, 600, 250);

        // Tightening governance bounds immediately invalidates an active rate outside the new collar.
        _accrueNative(address(goldToken), 5 ether);
        skip(300);
        vm.prank(governance);
        filler.setRateBounds(address(0), address(xaut0), 11e3, 12e3);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        vault.convertAndDistribute(address(goldToken), 5 ether, 1, vm.getBlockTimestamp() + 60);

        // Restore collar, then warp past maxAge -> stale rate reverts InsufficientLiquidity.
        vm.prank(governance);
        filler.setRateBounds(address(0), address(xaut0), 8e3, 12e3);
        skip(301);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertAndDistribute(address(goldToken), 5 ether, 1, vm.getBlockTimestamp() + 60);

        // Refresh rate, drain inventory via Treasury rebalancing, and verify InsufficientLiquidity revert.
        vm.prank(keeper);
        filler.setRate(address(0), address(xaut0), 1e4, 600, 250);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        filler.withdrawInventory(address(xaut0), 1e6);

        uint256 remainingGold = xaut0.balanceOf(address(filler));
        vm.prank(treasury);
        filler.withdrawInventory(address(xaut0), remainingGold);
        assertEq(xaut0.balanceOf(treasury), remainingGold);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertAndDistribute(address(goldToken), 5 ether, 1, vm.getBlockTimestamp() + 60);
    }

    /*//////////////////////////////////////////////////////////////
              6. 24H STALLED EMERGENCY TWAP & ANTI-GRIEFING
    //////////////////////////////////////////////////////////////*/

    function test_24h_stalled_emergency_fallback_requires_twap_bound_and_prevents_griefing() public {
        // Case A: token0 = WHYPE, token1 = wNVDAx, positive mean tick (+23027 -> price ~= 10.0x).
        MockV3TwapPool twapPoolForward = new MockV3TwapPool(address(whype), address(wNVDAx));
        v3Factory.setPool(address(whype), address(wNVDAx), 3000, address(twapPoolForward));
        int24 forwardTick = 23_027;
        twapPoolForward.setTickCumulatives(0, int56(forwardTick) * int56(uint56(vault.EMERGENCY_TWAP_SECONDS())));

        vm.prank(governance);
        registry.setAssetConfig(
            address(wNVDAx),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 50 ether,
                twapPool: address(twapPoolForward),
                v3FeeTier: 3000
            })
        );

        MemeToken token = _deployAndRegisterToken("Stalled Div", "STALL", address(0), address(wNVDAx));
        vm.prank(poolManager);
        token.transfer(alice, 100_000_000 ether);

        // Accrue 120 HYPE (> 2x maxClipQuote of 50 HYPE) to verify multi-clip backlog drain without 24h reset.
        _accrueNative(address(token), 120 ether);

        // Before 24 hours elapse -> EmergencyNotReady.
        skip(vault.EMERGENCY_STALL_WINDOW() - 1);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        vault.emergencyConvertWithTwap(address(token));

        // Compute exact expected TWAP output for forced maxClipQuote = 50 ether at forwardTick.
        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(forwardTick);
        uint256 ratioX192 = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
        uint256 expected50 = FullMath.mulDiv(50 ether, ratioX192, uint256(1) << 192);
        uint256 twapMin50 = FullMath.mulDiv(expected50, 10_000 - 300, 10_000);

        // At 24h: router delivering 1 wei below TWAP minus 3% MUST revert SlippageExceeded.
        skip(1);
        router.setNextAmountOut(twapMin50 - 1, false);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.emergencyConvertWithTwap(address(token));

        // Clip 1 (forced 50 ether) succeeds; 70 ether remains pending and firstPendingSince is NOT reset!
        router.setNextAmountOut(twapMin50, true);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(token));
        assertEq(router.lastAmountIn(), 50 ether);

        // Immediate second emergency call is rate-limited by cooldownSeconds (300s), NOT 24 hours.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.emergencyConvertWithTwap(address(token));

        // After 300s cooldown, Clip 2 drains another 50 ether (20 ether remains).
        skip(300);
        router.setNextAmountOut(twapMin50, true);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(token));
        assertEq(router.lastAmountIn(), 50 ether);

        // After another 300s cooldown, Clip 3 drains final 20 ether and clears firstPendingSince to 0.
        skip(300);
        uint256 expected20 = FullMath.mulDiv(20 ether, ratioX192, uint256(1) << 192);
        uint256 twapMin20 = FullMath.mulDiv(expected20, 10_000 - 300, 10_000);
        router.setNextAmountOut(twapMin20, true);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(token));
        assertEq(router.lastAmountIn(), 20 ether);

        // Now drained -> next emergency call reverts EmergencyNotReady.
        skip(300);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        vault.emergencyConvertWithTwap(address(token));

        // Unconfigured twapPool == address(0) reverts InsufficientLiquidity after 24h stall.
        MemeToken noTwapToken = _deployAndRegisterToken("No TWAP", "NOTW", address(0), address(slvr));
        vm.prank(poolManager);
        noTwapToken.transfer(alice, 100_000_000 ether);
        _accrueNative(address(noTwapToken), 5 ether);
        skip(vault.EMERGENCY_STALL_WINDOW());
        vm.prank(stranger);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.emergencyConvertWithTwap(address(noTwapToken));

        // Case B: reverse token ordering (token0 = xaut0, token1 = WHYPE) with negative tick floor division!
        // tickCumulativesDelta = -1800 * 23027 - 1 => floor meanTick = -23028.
        MockV3TwapPool twapPoolReverse = new MockV3TwapPool(address(xaut0), address(whype));
        v3Factory.setPool(address(xaut0), address(whype), 3000, address(twapPoolReverse));
        int56 negDelta = -(int56(23_027) * int56(uint56(vault.EMERGENCY_TWAP_SECONDS()))) - 1;
        twapPoolReverse.setTickCumulatives(0, negDelta);

        vm.prank(governance);
        registry.setAssetConfig(
            address(xaut0),
            AssetConfig({
                directQuoteEnabled: false,
                dividendRewardEnabled: true,
                startTick: 0,
                lpRangeTicks: 0,
                maxImpactBps: 200,
                cooldownSeconds: 300,
                minConvertAmount: 1 ether,
                maxClipQuote: 25 ether,
                twapPool: address(twapPoolReverse),
                v3FeeTier: 3000
            })
        );

        xaut0.mint(address(router), 1_000_000 ether);
        MemeToken revToken = _deployAndRegisterToken("Reverse TWAP", "RTWAP", address(0), address(xaut0));
        vm.prank(poolManager);
        revToken.transfer(bob, 100_000_000 ether);
        _accrueNative(address(revToken), 5 ether);

        skip(vault.EMERGENCY_STALL_WINDOW());
        uint160 revSqrtPrice = TickMath.getSqrtPriceAtTick(-23_028);
        uint256 revRatioX192 = uint256(revSqrtPrice) * uint256(revSqrtPrice);
        uint256 revExpected = FullMath.mulDiv(5 ether, uint256(1) << 192, revRatioX192);
        uint256 revMinOut = FullMath.mulDiv(revExpected, 10_000 - 200, 10_000);

        router.setNextAmountOut(revMinOut - 1, false);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.emergencyConvertWithTwap(address(revToken));

        router.setNextAmountOut(revMinOut, true);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(revToken));
        skip(vault.REWARD_STREAM_DURATION());
        assertEq(vault.pendingReward(address(revToken), bob), revMinOut);
    }

    /*//////////////////////////////////////////////////////////////
              7. SAME-ASSET DIRECT DISTRIBUTION & BATCH CLAIM
    //////////////////////////////////////////////////////////////*/

    function test_same_asset_quote_and_reward_and_batch_claim() public {
        MemeToken hypeToken = _deployAndRegisterToken("Hype Div", "HYPED", address(0), address(0));
        MemeToken nvdaToken = _deployAndRegisterToken("Nvda Div", "NVDAD", address(0), address(wNVDAx));

        vm.startPrank(poolManager);
        hypeToken.transfer(alice, 100_000_000 ether);
        nvdaToken.transfer(alice, 100_000_000 ether);
        vm.stopPrank();

        _accrueNative(address(hypeToken), 12 ether);
        _accrueNative(address(nvdaToken), 5 ether);

        // Same-asset quote == reward distributes directly with ZERO router calls.
        vm.prank(keeper);
        vault.convertAndDistribute(address(hypeToken), 12 ether, 12 ether, block.timestamp + 60);
        assertEq(router.swapCount(), 0);

        router.setNextAmountOut(75 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(nvdaToken), 5 ether, 70 ether, block.timestamp + 60);
        assertEq(router.swapCount(), 1);

        skip(vault.REWARD_STREAM_DURATION());

        uint256 aliceHypeBefore = alice.balance;
        address[] memory batch = new address[](3);
        batch[0] = address(hypeToken);
        batch[1] = address(nvdaToken);
        batch[2] = address(hypeToken); // Duplicate must be safely skipped.

        vm.prank(alice);
        vault.claimBatch(batch);

        assertEq(alice.balance - aliceHypeBefore, 12 ether);
        assertEq(wNVDAx.balanceOf(alice), 75 ether);

        // Second claimBatch has nothing left to claim.
        vm.prank(alice);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claimBatch(batch);
    }

    /*//////////////////////////////////////////////////////////////
       8. FIX #1: 6-DEC & 8-DEC REWARD PRECISION AT FULL 1B SUPPLY
    //////////////////////////////////////////////////////////////*/

    function test_six_and_eight_decimal_rewards_distribute_accurately_at_full_1b_supply() public {
        MemeToken usdcDivToken = _deployAndRegisterToken("USDC Div", "UDIV", address(0), address(usdc));
        MemeToken ubtcDivToken = _deployAndRegisterToken("UBTC Div", "BDIV", address(0), address(ubtc));
        MemeToken spcxDivToken = _deployAndRegisterToken("SPCX Div", "SDIV", address(0), address(eqspcx));

        // Transfer 100% of FIXED_SUPPLY (1e27 wei) to Alice (60%) and Bob (40%)!
        vm.startPrank(poolManager);
        usdcDivToken.transfer(alice, 600_000_000 ether);
        usdcDivToken.transfer(bob, 400_000_000 ether);

        ubtcDivToken.transfer(alice, 600_000_000 ether);
        ubtcDivToken.transfer(bob, 400_000_000 ether);

        spcxDivToken.transfer(alice, 600_000_000 ether);
        spcxDivToken.transfer(bob, 400_000_000 ether);
        vm.stopPrank();

        // Small realistic clips at full 1B supply: 100 USDC (100e6), 0.05 UBTC (5e6), 2 EQSPCX (2e8).
        _accrueNative(address(usdcDivToken), 3 ether);
        router.setNextAmountOut(100e6, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(usdcDivToken), 3 ether, 100e6, block.timestamp + 60);

        _accrueNative(address(ubtcDivToken), 5 ether);
        router.setNextAmountOut(5_000_000, true); // 0.05 UBTC (8 decimals)
        vm.prank(keeper);
        vault.convertAndDistribute(address(ubtcDivToken), 5 ether, 5_000_000, block.timestamp + 60);

        _accrueNative(address(spcxDivToken), 2 ether);
        router.setNextAmountOut(2e8, true); // 2 EQSPCX (8 decimals)
        vm.prank(keeper);
        vault.convertAndDistribute(address(spcxDivToken), 2 ether, 2e8, block.timestamp + 60);

        skip(vault.REWARD_STREAM_DURATION());

        vm.startPrank(alice);
        vault.claim(address(usdcDivToken));
        vault.claim(address(ubtcDivToken));
        vault.claim(address(spcxDivToken));
        vm.stopPrank();

        vm.startPrank(bob);
        vault.claim(address(usdcDivToken));
        vault.claim(address(ubtcDivToken));
        vault.claim(address(spcxDivToken));
        vm.stopPrank();

        // Exact 60/40 distribution with ZERO wei lost on 6-dec & 8-dec rewards at full 1e27 supply!
        assertEq(usdc.balanceOf(alice), 60e6);
        assertEq(usdc.balanceOf(bob), 40e6);
        assertEq(ubtc.balanceOf(alice), 3_000_000);
        assertEq(ubtc.balanceOf(bob), 2_000_000);
        assertEq(eqspcx.balanceOf(alice), 120_000_000);
        assertEq(eqspcx.balanceOf(bob), 80_000_000);
    }

    /*//////////////////////////////////////////////////////////////
       9. FIX #2: 999-SYBIL SPLIT-TRANSFER SOLVENCY POC
    //////////////////////////////////////////////////////////////*/

    function test_999_sybil_split_transfer_cannot_break_solvency_or_drain_sibling_token() public {
        // Two tokens sharing the exact same rewardAsset (6-dec USDC).
        MemeToken tokenA = _deployAndRegisterToken("Token A", "TOKA", address(0), address(usdc));
        MemeToken tokenB = _deployAndRegisterToken("Token B", "TOKB", address(0), address(usdc));

        vm.startPrank(poolManager);
        tokenA.transfer(alice, 1_000_000_000 ether);
        tokenB.transfer(bob, 1_000_000_000 ether);
        vm.stopPrank();

        // Token B holds 10,000 USDC unclaimed inside the shared vault.
        _accrueNative(address(tokenB), 10 ether);
        router.setNextAmountOut(10_000e6, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(tokenB), 10 ether, 10_000e6, block.timestamp + 60);

        // Round 1 on Token A: odd prime reward (997 raw USDC units) creates non-zero fractional remainder.
        _accrueNative(address(tokenA), 1 ether);
        router.setNextAmountOut(997, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(tokenA), 1 ether, 997, block.timestamp + 60);
        skip(vault.REWARD_STREAM_DURATION());

        // Alice splits 1,000,000 tokens each across 999 sybil wallets (retaining 1,000,000 tokens herself).
        address[] memory sybils = new address[](999);
        vm.startPrank(alice);
        for (uint256 i; i < 999; ++i) {
            address sybil = address(uint160(0x5000 + i));
            sybils[i] = sybil;
            tokenA.transfer(sybil, 1_000_000 ether);
        }
        vm.stopPrank();

        // None of the 999 late sybils can claim 1 wei from Round 1.
        for (uint256 i; i < 999; ++i) {
            assertEq(vault.pendingReward(address(tokenA), sybils[i]), 0);
        }

        // Alice claims Round 1 before Round 2 — verify claim does not lower her rounded-up rewardDebt.
        vm.prank(alice);
        vault.claim(address(tokenA));
        uint256 totalClaimedByAttackers = usdc.balanceOf(alice);

        // Round 2 on Token A: another odd prime (997 raw units) across all 1,000 wallets (Alice + 999 sybils).
        skip(300);
        _accrueNative(address(tokenA), 1 ether);
        router.setNextAmountOut(997, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(tokenA), 1 ether, 997, vm.getBlockTimestamp() + 60);
        skip(vault.REWARD_STREAM_DURATION());

        // Every sybil + Alice attempts to claim everything owed.
        if (vault.pendingReward(address(tokenA), alice) > 0) {
            uint256 beforeAlice = usdc.balanceOf(alice);
            vm.prank(alice);
            vault.claim(address(tokenA));
            totalClaimedByAttackers += usdc.balanceOf(alice) - beforeAlice;
        }
        for (uint256 i; i < 999; ++i) {
            if (vault.pendingReward(address(tokenA), sybils[i]) > 0) {
                vm.prank(sybils[i]);
                vault.claim(address(tokenA));
                totalClaimedByAttackers += usdc.balanceOf(sybils[i]);
            }
        }

        // Strict per-token solvency: Token A totalClaimed NEVER exceeds totalConverted (1994).
        (,,,,, uint256 tokenAConverted, uint256 tokenAClaimed,,,) = vault.tokenStates(address(tokenA));
        assertEq(tokenAConverted, 1994);
        assertEq(totalClaimedByAttackers, tokenAClaimed);
        assertLe(tokenAClaimed, tokenAConverted);

        // Token B's holder still claims 100% of Token B's 10,000 USDC untouched!
        vm.prank(bob);
        vault.claim(address(tokenB));
        assertEq(usdc.balanceOf(bob), 10_000e6);
    }

    /*//////////////////////////////////////////////////////////////
       10. FIX #3: 6-DEC USDC-QUOTED LAUNCH WITH PAIR ROUTE
    //////////////////////////////////////////////////////////////*/

    function test_six_decimal_usdc_quoted_launch_uses_quote_clip_bounds_and_pair_route() public {
        MemeToken token = _deployAndRegisterToken("USDC Quote SPCX", "USPCX", address(usdc), address(eqspcx));

        vm.prank(poolManager);
        token.transfer(alice, 1_000_000_000 ether);

        // Accrue 500 USDC (6 decimals) — well above USDC minConvertAmount (100e6) and below maxClipQuote (1_000e6).
        // Previously this would fail because rewardCfg.minConvertAmount was 1e18!
        _accrueERC20(address(token), usdc, 500e6);

        // Without an explicit (USDC, EQSPCX) pair route, router swap MUST NOT fall back to HYPE/EQSPCX v3FeeTier.
        router.setNextAmountOut(5e8, true);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertAndDistribute(address(token), 250e6, 5e8, block.timestamp + 60);

        // Configure explicit Uniswap V3 pair route for (USDC 6-dec -> EQSPCX 8-dec).
        // Suppose 1 USDC (1e6) = 0.02 EQSPCX (2e6 raw units) => price = 2.0 in raw units => tick = 6931.
        MockV3TwapPool usdcSpcxPool = new MockV3TwapPool(address(usdc), address(eqspcx));
        usdcSpcxPool.setFee(500);
        v3Factory.setPool(address(usdc), address(eqspcx), 500, address(usdcSpcxPool));
        int24 pairTick = 6931;
        usdcSpcxPool.setTickCumulatives(0, int56(pairTick) * int56(uint56(vault.EMERGENCY_TWAP_SECONDS())));

        vm.prank(governance);
        registry.setPairRoute(address(usdc), address(eqspcx), _v3Route(address(usdcSpcxPool), 500));

        // Keeper converts 250 USDC clip via the explicit 500-fee route.
        router.setNextAmountOut(5e8, true); // 5 EQSPCX (8 decimals)
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 250e6, 5e8, block.timestamp + 60);
        assertEq(router.lastFeeTier(), 500);

        // Remaining 250 USDC sits for 24h -> permissionless emergency TWAP uses usdcSpcxPool cleanly!
        skip(vault.EMERGENCY_STALL_WINDOW());
        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(pairTick);
        uint256 ratioX192 = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
        uint256 expectedOut = FullMath.mulDiv(250e6, ratioX192, uint256(1) << 192);
        uint256 twapMinOut = FullMath.mulDiv(expectedOut, 10_000 - 300, 10_000);

        router.setNextAmountOut(twapMinOut, true);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(token));

        skip(vault.REWARD_STREAM_DURATION());
        vm.prank(alice);
        vault.claim(address(token));
        assertEq(eqspcx.balanceOf(alice), 5e8 + twapMinOut);
    }

    /*//////////////////////////////////////////////////////////////
          11. SECURITY: REENTRANCY, SELF-TRANSFER, WIRING & UNWRAP
    //////////////////////////////////////////////////////////////*/

    function test_reentrancy_blocked_on_native_claim() public {
        MemeToken hypeToken = _deployAndRegisterToken("Reentrant Hype", "RHYPE", address(0), address(0));
        ReentrantDividendClaimer attacker = new ReentrantDividendClaimer(vault, hypeToken, bob);

        vm.prank(poolManager);
        hypeToken.transfer(address(attacker), 100_000_000 ether);

        _accrueNative(address(hypeToken), 10 ether);
        vm.prank(keeper);
        vault.convertAndDistribute(address(hypeToken), 10 ether, 10 ether, block.timestamp + 60);
        skip(vault.REWARD_STREAM_DURATION());

        attacker.attack();

        assertEq(address(attacker).balance, 10 ether);
        assertFalse(attacker.reentryClaimSucceeded());
        assertFalse(attacker.reentryBatchSucceeded());
        assertEq(attacker.claimRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(attacker.batchRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(vault.pendingReward(address(hypeToken), address(attacker)), 0);
        assertEq(vault.pendingReward(address(hypeToken), bob), 0);
    }

    function test_erc20_quote_to_native_hype_reward_unwrap_and_stray_hype_rejected() public {
        MemeToken token = _deployAndRegisterToken("USDC to HYPE", "U2H", address(usdc), address(0));
        vm.prank(poolManager);
        token.transfer(alice, 100_000_000 ether);

        vm.prank(governance);
        registry.setPairRoute(address(usdc), address(0), _v3Route(address(0), 500));

        // Seed router with real WHYPE backed by native HYPE.
        vm.deal(address(this), 20 ether);
        whype.deposit{value: 20 ether}();
        whype.transfer(address(router), 20 ether);

        _accrueERC20(address(token), usdc, 500e6);

        router.setNextAmountOut(15 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 500e6, 14 ether, block.timestamp + 60);
        skip(vault.REWARD_STREAM_DURATION());

        uint256 aliceBefore = alice.balance;
        vm.prank(alice);
        vault.claim(address(token));
        assertEq(alice.balance - aliceBefore, 15 ether);

        // Stray native HYPE sent from non-WHYPE address reverts Unauthorized.
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(vault).call{value: 1 ether}("");
        assertFalse(ok);

        // One-time wiring setters cannot be called again.
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.setFactoryAndHookOnce(launchFactory, launchHook);

        vm.expectRevert(PourErrors.ConfigLocked.selector);
        filler.setDividendVaultOnce(address(vault));
    }

    function test_self_transfer_and_zero_amount_on_token_transfer_are_noops() public {
        MemeToken token = _deployAndRegisterToken("Noop Test", "NOOP", address(0), address(wNVDAx));

        vm.prank(poolManager);
        token.transfer(alice, 100_000_000 ether);

        // Direct callback with from == to and amount == 0 must be harmless no-ops.
        vm.startPrank(address(token));
        vault.onTokenTransfer(alice, alice, 50_000_000 ether);
        vault.onTokenTransfer(alice, bob, 0);
        vm.stopPrank();

        assertEq(vault.holderBalance(address(token), alice), 100_000_000 ether);
        assertEq(vault.holderBalance(address(token), bob), 0);

        // Non-registered caller reverts Unauthorized.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.onTokenTransfer(alice, bob, 1 ether);
    }

    function test_v3_partial_fill_reverts_without_stranding_whype_or_erc20_quote() public {
        // Case A: Native HYPE quote wrapped into WHYPE -> partial fill consuming 6 of 10 WHYPE must revert.
        MemeToken hypeQuoteToken = _deployAndRegisterToken("Partial HYPE", "PHYPE", address(0), address(wNVDAx));
        vm.prank(poolManager);
        hypeQuoteToken.transfer(alice, 100_000_000 ether);
        _accrueNative(address(hypeQuoteToken), 10 ether);

        uint256 vaultNativeBefore = address(vault).balance;
        router.setPartialFill(6 ether, 100 ether);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertAndDistribute(address(hypeQuoteToken), 10 ether, 95 ether, block.timestamp + 60);

        (,,,, uint256 hypePending,,,,,) = vault.tokenStates(address(hypeQuoteToken));
        assertEq(whype.balanceOf(address(vault)), 0);
        assertEq(whype.allowance(address(vault), address(router)), 0);
        assertEq(address(vault).balance, vaultNativeBefore);
        assertEq(hypePending, 10 ether);

        // Full fill succeeds cleanly with zero WHYPE left in the vault.
        router.setNextAmountOut(100 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(hypeQuoteToken), 10 ether, 95 ether, block.timestamp + 60);
        assertEq(whype.balanceOf(address(vault)), 0);
        skip(vault.REWARD_STREAM_DURATION());
        assertEq(vault.pendingReward(address(hypeQuoteToken), alice), 100 ether);

        // Case B: ERC-20 USDC quote -> partial fill consuming 200 of 250 USDC must revert without stranding USDC.
        MemeToken usdcQuoteToken = _deployAndRegisterToken("Partial USDC", "PUSDC", address(usdc), address(eqspcx));
        vm.prank(poolManager);
        usdcQuoteToken.transfer(bob, 100_000_000 ether);

        vm.prank(governance);
        registry.setPairRoute(address(usdc), address(eqspcx), _v3Route(address(0), 500));
        _accrueERC20(address(usdcQuoteToken), usdc, 500e6);

        uint256 vaultUsdcBefore = usdc.balanceOf(address(vault));
        router.setPartialFill(200e6, 5e8);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertAndDistribute(address(usdcQuoteToken), 250e6, 5e8, vm.getBlockTimestamp() + 60);

        (,,,, uint256 usdcPending,,,,,) = vault.tokenStates(address(usdcQuoteToken));
        assertEq(usdc.balanceOf(address(vault)), vaultUsdcBefore);
        assertEq(usdc.allowance(address(vault), address(router)), 0);
        assertEq(usdcPending, 500e6);

        // Full fill succeeds cleanly and consumes the exact 250 USDC clip.
        router.setNextAmountOut(5e8, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(usdcQuoteToken), 250e6, 5e8, vm.getBlockTimestamp() + 60);
        (,,,, uint256 usdcPendingAfter,,,,,) = vault.tokenStates(address(usdcQuoteToken));
        assertEq(usdcPendingAfter, 250e6);
        assertEq(usdc.balanceOf(address(vault)), vaultUsdcBefore - 250e6);
        skip(vault.REWARD_STREAM_DURATION());
        assertEq(vault.pendingReward(address(usdcQuoteToken), bob), 5e8);
    }

    /*//////////////////////////////////////////////////////////////
      12. [H-01] FLASH-LOAN / MEV DIVIDEND SNIPING & LINEAR STREAMING
    //////////////////////////////////////////////////////////////*/

    function test_atomic_single_block_flash_loan_dividend_snipe_captures_zero_and_linear_stream_carries_remainder()
        public
    {
        // Configure TWAP pool for emergency conversion.
        MockV3TwapPool twapPool = new MockV3TwapPool(address(whype), address(wNVDAx));
        v3Factory.setPool(address(whype), address(wNVDAx), 3000, address(twapPool));
        int24 meanTick = 23_027;
        twapPool.setTickCumulatives(0, int56(meanTick) * int56(uint56(vault.EMERGENCY_TWAP_SECONDS())));

        vm.prank(governance);
        registry.setPairRoute(address(0), address(wNVDAx), _v3Route(address(twapPool), 3000));

        MemeToken token = _deployAndRegisterToken("Anti Flash", "AFLASH", address(0), address(wNVDAx));

        // Genuine long-term holder Alice holds 10M tokens (100% of eligible supply).
        vm.prank(poolManager);
        token.transfer(alice, 10_000_000 ether);

        // 10 HYPE of dividend fees stall for 24h until emergencyConvertWithTwap is open to anyone.
        _accrueNative(address(token), 10 ether);
        skip(vault.EMERGENCY_STALL_WINDOW());

        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(meanTick);
        uint256 ratioX192 = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
        uint256 expectedOut = FullMath.mulDiv(10 ether, ratioX192, uint256(1) << 192);
        uint256 clipReward = FullMath.mulDiv(expectedOut, 10_000 - 300, 10_000);
        router.setNextAmountOut(clipReward, true);

        // === ATOMIC SINGLE-BLOCK FLASH-LOAN ATTACK ===
        // 1. Attacker flash-buys 90M tokens from poolManager (90% of eligible supply) in block T.
        address attacker = makeAddr("flashAttacker");
        vm.prank(poolManager);
        token.transfer(attacker, 90_000_000 ether);

        // 2. Attacker triggers permissionless emergencyConvertWithTwap in the exact same block T.
        vm.prank(attacker);
        vault.emergencyConvertWithTwap(address(token));

        // 3. Attacker attempts to claim immediately in block T -> strictly 0 reward, reverts NothingToClaim!
        assertEq(vault.pendingReward(address(token), attacker), 0);
        vm.prank(attacker);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claim(address(token));

        // 4. Attacker sells/returns all 90M tokens back to poolManager in the same block T to repay flash loan.
        vm.prank(attacker);
        token.transfer(poolManager, 90_000_000 ether);

        // 5. After half the 6h stream, Alice has linearly accrued ~50% while attacker still has 0.
        skip(vault.REWARD_STREAM_DURATION() / 2);
        assertEq(vault.pendingReward(address(token), attacker), 0);
        assertApproxEqAbs(vault.pendingReward(address(token), alice), clipReward / 2, 1e12);

        // 6. Overlapping second clip arrives mid-stream: leftover unstreamed reward MUST roll into the new 6h stream.
        _accrueNative(address(token), 5 ether);
        uint256 clip2Reward = 50 ether;
        router.setNextAmountOut(clip2Reward, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 5 ether, clip2Reward, vm.getBlockTimestamp() + 60);

        // Advance full 6h from second clip: Alice captures ~100% of both clips (within <= 1 wei floor rounding);
        // attacker captures strictly 0.
        skip(vault.REWARD_STREAM_DURATION());
        assertEq(vault.pendingReward(address(token), attacker), 0);
        uint256 aliceOwed = vault.pendingReward(address(token), alice);
        assertLe(aliceOwed, clipReward + clip2Reward);
        assertApproxEqAbs(aliceOwed, clipReward + clip2Reward, 1);

        vm.prank(alice);
        vault.claim(address(token));
        assertEq(wNVDAx.balanceOf(alice), aliceOwed);
    }

    function test_fee_on_transfer_erc20_accrueQuote_credits_actual_received_balance() public {
        MockFeeOnTransferDividendERC20 fot = new MockFeeOnTransferDividendERC20(400); // 4% fee
        vm.prank(governance);
        registry.setAssetConfig(
            address(fot),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -200_000,
                lpRangeTicks: 200_000,
                maxImpactBps: 300,
                cooldownSeconds: 300,
                minConvertAmount: 100e18,
                maxClipQuote: 1000e18,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );

        MemeToken token = _deployAndRegisterToken("FOT Quote", "FOTQ", address(fot), address(wNVDAx));
        fot.mint(launchHook, 500e18);

        vm.startPrank(launchHook);
        fot.approve(address(vault), 500e18);
        vault.accrueQuote(address(token), 500e18);
        vm.stopPrank();

        (,,,, uint256 pendingQuote,,,,,) = vault.tokenStates(address(token));
        assertEq(pendingQuote, 480e18);
        assertEq(fot.balanceOf(address(vault)), 480e18);
    }

    function test_many_small_streams_stay_solvent_and_keep_dust_below_one_wei_per_holder_per_stream() public {
        MemeToken token = _deployAndRegisterToken("Dust Proof", "DUST", address(0), address(usdc));
        address[4] memory holders = [alice, bob, makeAddr("charlie"), makeAddr("dave")];
        uint256[4] memory allocs = [
            uint256(333_333_333 ether),
            uint256(277_777_777 ether),
            uint256(211_111_111 ether),
            uint256(177_777_779 ether)
        ];

        vm.startPrank(poolManager);
        for (uint256 i; i < holders.length; ++i) {
            token.transfer(holders[i], allocs[i]);
        }
        vm.stopPrank();

        uint256 streamCount = 30;
        uint256 totalSent = 0;
        for (uint256 s = 0; s < streamCount; ++s) {
            // Prime tiny reward amounts (7..37 wei of 6-dec USDC) across uneven balances to maximize rounding stress.
            uint256 rewardOut = 7 + s;
            totalSent += rewardOut;

            _accrueNative(address(token), 1 ether);
            router.setNextAmountOut(rewardOut, true);
            vm.prank(keeper);
            vault.convertAndDistribute(address(token), 1 ether, rewardOut, vm.getBlockTimestamp() + 60);

            // Advance 1/3 stream, do an intermittent transfer on every 3rd stream, then finish the stream.
            skip(vault.REWARD_STREAM_DURATION() / 3);
            if (s % 3 == 0) {
                vm.prank(holders[0]);
                token.transfer(holders[1], 1000 ether);
            }
            skip(vault.REWARD_STREAM_DURATION());
        }

        uint256 totalClaimedByHolders = 0;
        for (uint256 i; i < holders.length; ++i) {
            uint256 owed = vault.pendingReward(address(token), holders[i]);
            if (owed > 0) {
                vm.prank(holders[i]);
                vault.claim(address(token));
                totalClaimedByHolders += owed;
            }
        }

        (,,,,, uint256 totalConverted, uint256 totalClaimed,,,) = vault.tokenStates(address(token));
        assertEq(totalConverted, totalSent);
        assertEq(totalClaimed, totalClaimedByHolders);
        assertLe(totalClaimed, totalConverted);
        assertGe(usdc.balanceOf(address(vault)), totalConverted - totalClaimed);

        uint256 dust = totalConverted - totalClaimed;
        // Residual dust must remain strictly below 1 wei per holder per stream.
        assertLt(dust, holders.length * streamCount);
    }

    function test_solvency_cap_emits_event_when_remaining_budget_binds() public {
        MemeToken token = _deployAndRegisterToken("Cap Event", "CAPE", address(0), address(wNVDAx));
        vm.prank(poolManager);
        token.transfer(alice, 100_000_000 ether);

        _accrueNative(address(token), 2 ether);
        router.setNextAmountOut(100 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 2 ether, 100 ether, vm.getBlockTimestamp() + 60);
        skip(vault.REWARD_STREAM_DURATION());

        // Artificially raise `accruedRewards[token][alice]` above `totalConverted - totalClaimed` to verify the
        // solvency-cap event never fires silently if invariant pressure ever binds.
        // Slot of `accruedRewards` mapping: locate via storage write or verify exact slot by testing `vm.record`.
        uint256 budget = 100 ether;
        uint256 inflated = 150 ether;
        // Locate `accruedRewards[token][alice]` slot deterministically via Solidity storage layout (mapping at slot 10? Discover via `vm.accesses`).
        vm.record();
        vault.accruedRewards(address(token), alice);
        (bytes32[] memory reads,) = vm.accesses(address(vault));
        vm.store(address(vault), reads[0], bytes32(inflated));

        vm.expectEmit(true, true, false, true);
        emit HardAssetDividendVault.SolvencyCapApplied(address(token), alice, inflated + budget, budget);
        vm.prank(alice);
        vault.claim(address(token));
        assertEq(wNVDAx.balanceOf(alice), budget);
    }

    function test_accrueQuote_reverts_valueMismatch_on_wrong_msg_value() public {
        MemeToken nativeToken = _deployAndRegisterToken("Native Val", "NVAL", address(0), address(wNVDAx));
        vm.prank(launchHook);
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.accrueQuote{value: 0.5 ether}(address(nativeToken), 1 ether);

        MemeToken ercToken = _deployAndRegisterToken("ERC Val", "EVAL", address(usdc), address(wNVDAx));
        vm.prank(launchHook);
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.accrueQuote{value: 1 wei}(address(ercToken), 100e6);
    }

    function test_keeper_rotation_timelock_cancel_and_emergency_revoke() public {
        address newKeeper = makeAddr("newKeeper");
        address altKeeper = makeAddr("altKeeper");
        MemeToken token = _deployAndRegisterToken("Timelock Div", "TLDIV", address(0), address(wNVDAx));
        vm.prank(poolManager);
        token.transfer(alice, 100_000_000 ether);
        _accrueNative(address(token), 5 ether);
        router.setNextAmountOut(50 ether, true);

        // Unauthorized callers cannot propose, execute, cancel, or emergency revoke.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.proposeKeeper(newKeeper);

        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.proposeKeeper(address(0));

        // Governance proposes newKeeper -> 24h timelock required.
        uint40 expectedReadyAt = uint40(block.timestamp + vault.KEEPER_ROTATION_TIMELOCK());
        vm.expectEmit(true, false, false, true);
        emit HardAssetDividendVault.KeeperProposed(newKeeper, expectedReadyAt);
        vm.prank(governance);
        vault.proposeKeeper(newKeeper);
        assertEq(vault.pendingKeeper(), newKeeper);
        assertEq(vault.keeperReadyAt(), expectedReadyAt);

        // Executing before 24h reverts CooldownActive.
        skip(vault.KEEPER_ROTATION_TIMELOCK() - 1);
        vm.prank(governance);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executeKeeperRotation();

        // Cancel clears the pending proposal and blocks execution.
        vm.expectEmit(true, false, false, false);
        emit HardAssetDividendVault.KeeperProposalCancelled(newKeeper);
        vm.prank(governance);
        vault.cancelKeeperProposal();
        assertEq(vault.pendingKeeper(), address(0));
        assertEq(vault.keeperReadyAt(), 0);
        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.executeKeeperRotation();

        // Re-propose altKeeper, wait full 24h, and execute rotation.
        vm.prank(governance);
        vault.proposeKeeper(altKeeper);
        skip(vault.KEEPER_ROTATION_TIMELOCK());
        vm.expectEmit(true, true, false, false);
        emit HardAssetDividendVault.KeeperUpdated(keeper, altKeeper);
        vm.prank(governance);
        vault.executeKeeperRotation();
        assertEq(vault.keeper(), altKeeper);
        assertEq(vault.pendingKeeper(), address(0));
        assertEq(vault.keeperReadyAt(), 0);

        // Queue another proposal, then emergency-revoke the active keeper instantaneously.
        vm.prank(governance);
        vault.proposeKeeper(newKeeper);
        vm.expectEmit(true, true, false, false);
        emit HardAssetDividendVault.KeeperUpdated(altKeeper, address(0));
        vm.prank(governance);
        vault.emergencyRevokeKeeper();
        assertEq(vault.keeper(), address(0));
        assertEq(vault.pendingKeeper(), address(0));
        assertEq(vault.keeperReadyAt(), 0);

        // Compromised keeper is immediately blocked from convertAndDistribute.
        vm.prank(altKeeper);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.convertAndDistribute(address(token), 5 ether, 1, vm.getBlockTimestamp() + 60);
    }
}
