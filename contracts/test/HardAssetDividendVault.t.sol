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
import {AssetConfig, ISwapRouter02, IWHYPE} from "../src/interfaces/IPourInterfaces.sol";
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
    bool public enforceMinOut;
    uint256 public swapCount;

    function setNextAmountOut(uint256 amountOut, bool enforceMinOut_) external {
        nextAmountOut = amountOut;
        enforceMinOut = enforceMinOut_;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        IERC20(params.tokenIn).safeTransferFrom(msg.sender, address(this), params.amountIn);

        amountOut = nextAmountOut;
        if (enforceMinOut && amountOut < params.amountOutMinimum) {
            revert("ROUTER_TOO_LITTLE_RECEIVED");
        }

        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
        unchecked {
            ++swapCount;
        }
    }
}

contract MockV3TwapPool {
    address public token0;
    address public token1;
    int56 public tickCumulativeOlder;
    int56 public tickCumulativeNow;

    constructor(address token0_, address token1_) {
        token0 = token0_;
        token1 = token1_;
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
    MemeToken internal tokenImpl;
    MockWHYPE internal whype;
    MockSwapRouter02 internal router;
    HardAssetFiller internal filler;
    HardAssetDividendVault internal vault;

    MockHardAssetERC20 internal wNVDAx;
    MockHardAssetERC20 internal xaut0;
    MockHardAssetERC20 internal slvr;
    MockHardAssetERC20 internal usdc;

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

    function setUp() public {
        vm.warp(1_750_000_000);

        registry = new AssetRegistry(governance);
        tokenImpl = new MemeToken();
        whype = new MockWHYPE();
        router = new MockSwapRouter02();

        wNVDAx = new MockHardAssetERC20("Wrapped NVDAx", "wNVDAx", 18);
        xaut0 = new MockHardAssetERC20("Tether Gold", "XAUT0", 18);
        slvr = new MockHardAssetERC20("Silver Token", "SLVR", 18);
        usdc = new MockHardAssetERC20("USD Coin", "USDC", 18);

        filler = new HardAssetFiller(governance, treasury, keeper);
        vault = new HardAssetDividendVault(
            governance, keeper, address(registry), address(router), address(whype), address(filler)
        );

        filler.setDividendVaultOnce(address(vault));
        vault.setFactoryAndHookOnce(launchFactory, launchHook);

        // Configure HYPE (native), wNVDAx, XAUT0, SLVR in AssetRegistry.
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
                v3FeeTier: 3000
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
                v3FeeTier: 3000
            })
        );
        vm.stopPrank();

        // Fund router liquidity & launchHook gas balances.
        wNVDAx.mint(address(router), 1_000_000 ether);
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

        _accrueNative(address(token), 10 ether);

        router.setNextAmountOut(100 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 10 ether, 97 ether, false);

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
        vault.convertAndDistribute(address(token), 5 ether, 48 ether, false);

        // Even after 24h emergency stall, emergency fallback must still revert cleanly.
        vm.warp(block.timestamp + vault.EMERGENCY_STALL_WINDOW());
        vm.prank(stranger);
        vm.expectRevert(PourErrors.ZeroEligibleSupply.selector);
        vault.emergencyConvertWithTwap(address(token), 5 ether);

        // Alice buys then burns 100% of her balance to DEAD -> eligible supply returns to 0.
        vm.prank(poolManager);
        token.transfer(alice, 10_000_000 ether);
        vm.prank(alice);
        token.transfer(DEAD, 10_000_000 ether);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.ZeroEligibleSupply.selector);
        vault.convertAndDistribute(address(token), 5 ether, 48 ether, false);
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
        vault.convertAndDistribute(address(token), 10 ether, 95 ether, false);

        // Late buyer Bob enters after distribution (receives 50% from Alice).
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

        // Round 2: Alice and Bob hold 50/50 -> next 100 wNVDAx splits 50/50.
        vm.warp(block.timestamp + 300);
        _accrueNative(address(token), 10 ether);
        router.setNextAmountOut(100 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 10 ether, 95 ether, false);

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
              4. KEEPER GATING, CLIP BOUNDS & COOLDOWN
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
        vault.convertAndDistribute(address(token), 10 ether, 45 ether, false);

        // Zero clip reverts ZeroAmount.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        vault.convertAndDistribute(address(token), 0, 1 ether, false);

        // Clip above maxClipQuote (50 ether) reverts ExceedsMaxClip.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsMaxClip.selector);
        vault.convertAndDistribute(address(token), 51 ether, 45 ether, false);

        // Clip below minConvertAmount (1 ether) reverts InvalidClipConfig.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        vault.convertAndDistribute(address(token), 0.5 ether, 1 ether, false);

        // Zero minRewardOut reverts SlippageExceeded.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.convertAndDistribute(address(token), 10 ether, 0, false);

        // Valid clip succeeds and clears router approval back to 0.
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 20 ether, 48 ether, false);
        assertEq(IERC20(address(whype)).allowance(address(vault), address(router)), 0);

        // Immediate second call inside cooldown (300s) reverts CooldownActive.
        vm.warp(block.timestamp + 299);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.convertAndDistribute(address(token), 20 ether, 48 ether, false);

        // Once cooldown expires, next clip succeeds.
        vm.warp(block.timestamp + 1);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 20 ether, 48 ether, false);
        assertEq(vault.pendingReward(address(token), alice), 100 ether);
    }

    /*//////////////////////////////////////////////////////////////
              5. HARD ASSET FILLER (GOLD & SILVER <= 3%)
    //////////////////////////////////////////////////////////////*/

    function test_hard_asset_filler_converts_thin_gold_and_silver_within_3pct_spread() public {
        MemeToken goldToken = _deployAndRegisterToken("Gold Meme", "GOLDM", address(0), address(xaut0));
        MemeToken silverToken = _deployAndRegisterToken("Silver Meme", "SLVRM", address(usdc), address(slvr));

        vm.startPrank(poolManager);
        goldToken.transfer(alice, 100_000_000 ether);
        silverToken.transfer(bob, 100_000_000 ether);
        vm.stopPrank();

        // Spread > MAX_SPREAD_BPS (300) reverts InvalidImpactCap.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InvalidImpactCap.selector);
        filler.setRate(address(0), address(xaut0), 1e16, 600, 301);

        // Direct non-vault call to filler reverts Unauthorized.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        filler.fillQuoteToAsset{value: 0}(address(0), address(xaut0), 1 ether, 1);

        // Configure fresh rates: 1 HYPE = 0.01 XAUT0 with 250 bps (2.5%) spread; 1 USDC = 0.03 SLVR with 150 bps spread.
        vm.startPrank(keeper);
        filler.setRate(address(0), address(xaut0), 1e16, 600, 250);
        filler.setRate(address(usdc), address(slvr), 3e16, 600, 150);
        vm.stopPrank();

        // Fund filler with Gold & Silver inventory from Treasury.
        xaut0.mint(address(filler), 10 ether);
        slvr.mint(address(filler), 10 ether);

        // Accrue 10 HYPE for goldToken and 100 USDC for silverToken.
        _accrueNative(address(goldToken), 10 ether);
        usdc.mint(launchHook, 100 ether);
        vm.startPrank(launchHook);
        usdc.approve(address(vault), 100 ether);
        vault.accrueQuote(address(silverToken), 100 ether);
        vm.stopPrank();

        uint256 treasuryHypeBefore = treasury.balance;
        uint256 expectedGold = (10 ether * 1e16 * (10_000 - 250)) / (1e18 * 10_000);
        vm.prank(keeper);
        vault.convertAndDistribute(address(goldToken), 10 ether, expectedGold, true);

        // Verify Treasury received exact native HYPE proceeds and Alice claims exact Gold.
        assertEq(treasury.balance - treasuryHypeBefore, 10 ether);
        vm.prank(alice);
        vault.claim(address(goldToken));
        assertEq(xaut0.balanceOf(alice), expectedGold);

        // Convert ERC-20 quote (20 USDC) into Silver via filler.
        uint256 expectedSilver = (20 ether * 3e16 * (10_000 - 150)) / (1e18 * 10_000);
        vm.prank(keeper);
        vault.convertAndDistribute(address(silverToken), 20 ether, expectedSilver, true);

        assertEq(usdc.balanceOf(treasury), 20 ether);
        assertEq(usdc.allowance(address(vault), address(filler)), 0);
        vm.prank(bob);
        vault.claim(address(silverToken));
        assertEq(slvr.balanceOf(bob), expectedSilver);

        // Stale rate reverts InsufficientLiquidity.
        vm.warp(block.timestamp + 601);
        _accrueNative(address(goldToken), 5 ether);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertAndDistribute(address(goldToken), 5 ether, 1, true);

        // Refresh rate, drain inventory via Treasury rebalancing, and verify InsufficientLiquidity revert.
        vm.prank(keeper);
        filler.setRate(address(0), address(xaut0), 1e16, 600, 250);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        filler.withdrawInventory(address(xaut0), 1 ether);

        uint256 remainingGold = xaut0.balanceOf(address(filler));
        vm.prank(treasury);
        filler.withdrawInventory(address(xaut0), remainingGold);
        assertEq(xaut0.balanceOf(treasury), remainingGold);

        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertAndDistribute(address(goldToken), 5 ether, 1, true);
    }

    /*//////////////////////////////////////////////////////////////
              6. 24H STALLED EMERGENCY TWAP FALLBACK
    //////////////////////////////////////////////////////////////*/

    function test_24h_stalled_emergency_fallback_requires_twap_bound() public {
        // Case A: token0 = WHYPE, token1 = wNVDAx, positive mean tick (+23027 -> price ~= 10.0x).
        MockV3TwapPool twapPoolForward = new MockV3TwapPool(address(whype), address(wNVDAx));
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

        _accrueNative(address(token), 20 ether);

        // Before 24 hours elapse -> EmergencyNotReady.
        vm.warp(block.timestamp + vault.EMERGENCY_STALL_WINDOW() - 1);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        vault.emergencyConvertWithTwap(address(token), 10 ether);

        // Compute exact expected TWAP output at forwardTick.
        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(forwardTick);
        uint256 ratioX192 = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
        uint256 expectedOut = FullMath.mulDiv(10 ether, ratioX192, uint256(1) << 192);
        uint256 twapMinOut = FullMath.mulDiv(expectedOut, 10_000 - 300, 10_000);

        // At 24h: router delivering 1 wei below TWAP minus 3% MUST revert SlippageExceeded (even when router skips check).
        vm.warp(block.timestamp + 1);
        router.setNextAmountOut(twapMinOut - 1, false);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.emergencyConvertWithTwap(address(token), 10 ether);

        // Router delivering exactly twapMinOut succeeds permissionlessly.
        router.setNextAmountOut(twapMinOut, true);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(token), 10 ether);
        uint256 expectedAliceForward = FullMath.mulDiv(
            100_000_000 ether,
            FullMath.mulDiv(twapMinOut, vault.ACC_PRECISION(), 100_000_000 ether),
            vault.ACC_PRECISION()
        );
        assertEq(vault.pendingReward(address(token), alice), expectedAliceForward);
        assertLe(twapMinOut - expectedAliceForward, 100_000_000);

        // Immediate second emergency call is blocked because stall clock refreshed.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.EmergencyNotReady.selector);
        vault.emergencyConvertWithTwap(address(token), 10 ether);

        // Unconfigured twapPool == address(0) reverts InsufficientLiquidity after 24h stall.
        MemeToken noTwapToken = _deployAndRegisterToken("No TWAP", "NOTW", address(0), address(slvr));
        vm.prank(poolManager);
        noTwapToken.transfer(alice, 100_000_000 ether);
        _accrueNative(address(noTwapToken), 5 ether);
        vm.warp(block.timestamp + vault.EMERGENCY_STALL_WINDOW());
        vm.prank(stranger);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.emergencyConvertWithTwap(address(noTwapToken), 5 ether);

        // Case B: reverse token ordering (token0 = xaut0, token1 = WHYPE) with negative tick floor division!
        // tickCumulativesDelta = -1800 * 23027 - 1 => floor meanTick = -23028 (price token1/token0 ~= 0.1, so token1->token0 ~= 10x).
        MockV3TwapPool twapPoolReverse = new MockV3TwapPool(address(xaut0), address(whype));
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

        vm.warp(block.timestamp + vault.EMERGENCY_STALL_WINDOW());
        uint160 revSqrtPrice = TickMath.getSqrtPriceAtTick(-23_028);
        uint256 revRatioX192 = uint256(revSqrtPrice) * uint256(revSqrtPrice);
        uint256 revExpected = FullMath.mulDiv(5 ether, uint256(1) << 192, revRatioX192);
        uint256 revMinOut = FullMath.mulDiv(revExpected, 10_000 - 200, 10_000);

        router.setNextAmountOut(revMinOut - 1, false);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.emergencyConvertWithTwap(address(revToken), 5 ether);

        router.setNextAmountOut(revMinOut, true);
        vm.prank(stranger);
        vault.emergencyConvertWithTwap(address(revToken), 5 ether);
        uint256 expectedBobReverse = FullMath.mulDiv(
            100_000_000 ether,
            FullMath.mulDiv(revMinOut, vault.ACC_PRECISION(), 100_000_000 ether),
            vault.ACC_PRECISION()
        );
        assertEq(vault.pendingReward(address(revToken), bob), expectedBobReverse);
        assertLe(revMinOut - expectedBobReverse, 100_000_000);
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
        vault.convertAndDistribute(address(hypeToken), 12 ether, 12 ether, false);
        assertEq(router.swapCount(), 0);

        router.setNextAmountOut(75 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(nvdaToken), 5 ether, 70 ether, false);
        assertEq(router.swapCount(), 1);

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
           8. SECURITY: REENTRANCY, SELF-TRANSFER, WIRING & UNWRAP
    //////////////////////////////////////////////////////////////*/

    function test_reentrancy_blocked_on_native_claim() public {
        MemeToken hypeToken = _deployAndRegisterToken("Reentrant Hype", "RHYPE", address(0), address(0));
        ReentrantDividendClaimer attacker = new ReentrantDividendClaimer(vault, hypeToken, bob);

        vm.prank(poolManager);
        hypeToken.transfer(address(attacker), 100_000_000 ether);

        _accrueNative(address(hypeToken), 10 ether);
        vm.prank(keeper);
        vault.convertAndDistribute(address(hypeToken), 10 ether, 10 ether, false);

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

        // Seed router with real WHYPE backed by native HYPE.
        vm.deal(address(this), 20 ether);
        whype.deposit{value: 20 ether}();
        whype.transfer(address(router), 20 ether);

        usdc.mint(launchHook, 50 ether);
        vm.startPrank(launchHook);
        usdc.approve(address(vault), 50 ether);
        vault.accrueQuote(address(token), 50 ether);
        vm.stopPrank();

        router.setNextAmountOut(15 ether, true);
        vm.prank(keeper);
        vault.convertAndDistribute(address(token), 50 ether, 14 ether, false);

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
}
