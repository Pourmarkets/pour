// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {PourPredict} from "../src/PourPredict.sol";
import {ILaunchHookPredict, IPourPredict} from "../src/interfaces/IPourPredict.sol";
import {ISwapRouter02, IWHYPE, PoolConfig, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {DeployPourPredict} from "../script/DeployPourPredict.s.sol";

contract MockPredictERC20 is ERC20 {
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

contract MockFeeOnTransferERC20 is ERC20 {
    constructor() ERC20("Taxed KNTQ", "tKNTQ") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 burnAmt = value / 100;
            super._update(from, address(0), burnAmt);
            super._update(from, to, value - burnAmt);
        } else {
            super._update(from, to, value);
        }
    }
}

contract MockPredictWHYPE is ERC20, IWHYPE {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WHYPE_WITHDRAW_FAIL");
    }
}

contract MockPredictV3Router is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("UNUSED");
    }
}

contract MockPredictLaunchHook is ILaunchHookPredict {
    using PoolIdLibrary for PoolKey;

    mapping(address token => PoolId) public override tokenToPoolId;
    mapping(PoolId poolId => bool) public override poolAuthorized;
    mapping(PoolId poolId => PoolKey) private _poolKeys;
    mapping(PoolId poolId => PoolConfig) private _poolConfigs;

    function registerMockPool(PoolKey calldata key, address token, address quoteAsset, address creator)
        external
        returns (PoolId poolId)
    {
        poolId = key.toId();
        bool isToken0 = Currency.unwrap(key.currency0) == token;
        tokenToPoolId[token] = poolId;
        poolAuthorized[poolId] = true;
        _poolKeys[poolId] = key;
        _poolConfigs[poolId] = PoolConfig({
            token: token,
            quoteAsset: quoteAsset,
            creator: creator,
            // forge-lint: disable-next-line(unsafe-typecast)
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 100,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: isToken0,
            vaultMode: VaultMode.HARD_ASSET_DIVIDEND,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
    }

    function poolKeys(PoolId poolId)
        external
        view
        override
        returns (Currency currency0, Currency currency1, uint24 fee, int24 tickSpacing, IHooks hooks)
    {
        PoolKey storage k = _poolKeys[poolId];
        return (k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks);
    }

    function poolConfigs(PoolId poolId)
        external
        view
        override
        returns (
            address token,
            address quoteAsset,
            address creator,
            uint40 launchedAt,
            uint16 totalFeeBps,
            bool feeLocked,
            bool antiSniperEnabled,
            bool isCto,
            bool tokenIsCurrency0,
            VaultMode vaultMode,
            address dividendRewardAsset,
            bytes32 xHandleHash
        )
    {
        PoolConfig storage c = _poolConfigs[poolId];
        return (
            c.token,
            c.quoteAsset,
            c.creator,
            c.launchedAt,
            c.totalFeeBps,
            c.feeLocked,
            c.antiSniperEnabled,
            c.isCto,
            c.tokenIsCurrency0,
            c.vaultMode,
            c.dividendRewardAsset,
            c.xHandleHash
        );
    }
}

/// @notice Real Uniswap V4 PoolManager helper to seed full-range liquidity and move pool ticks via live swaps.
contract PredictV4PoolHelper is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    enum Action {
        SEED,
        SWAP_TO_TICK
    }

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function seed(PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) external payable {
        poolManager.unlock(abi.encode(Action.SEED, key, tickLower, tickUpper, liquidityDelta, int24(0)));
    }

    function movePoolToTick(PoolKey memory key, int24 desiredTick) external payable {
        poolManager.unlock(abi.encode(Action.SWAP_TO_TICK, key, int24(0), int24(0), int256(0), desiredTick));
    }

    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        require(msg.sender == address(poolManager), "ONLY_PM");
        (
            Action action,
            PoolKey memory key,
            int24 tickLower,
            int24 tickUpper,
            int256 liquidityDelta,
            int24 desiredTick
        ) = abi.decode(data, (Action, PoolKey, int24, int24, int256, int24));

        BalanceDelta delta;
        if (action == Action.SEED) {
            (delta,) = poolManager.modifyLiquidity(
                key,
                IPoolManager.ModifyLiquidityParams({
                    tickLower: tickLower, tickUpper: tickUpper, liquidityDelta: liquidityDelta, salt: bytes32(0)
                }),
                ""
            );
        } else {
            (uint160 currentSqrt,,,) = StateLibrary.getSlot0(poolManager, key.toId());
            uint160 targetSqrt = TickMath.getSqrtPriceAtTick(desiredTick);
            if (targetSqrt == currentSqrt) return "";
            bool zeroForOne = targetSqrt < currentSqrt;
            // Exact-input large swap bounded strictly by sqrtPriceLimitX96 = targetSqrt.
            delta = poolManager.swap(
                key,
                IPoolManager.SwapParams({
                    zeroForOne: zeroForOne, amountSpecified: -int256(1e30), sqrtPriceLimitX96: targetSqrt
                }),
                ""
            );
        }

        _settleOrTake(key.currency0, delta.amount0());
        _settleOrTake(key.currency1, delta.amount1());
        return "";
    }

    function _settleOrTake(Currency currency, int128 amountDelta) internal {
        if (amountDelta < 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            uint256 owe = uint256(int256(-amountDelta));
            if (currency.isAddressZero()) {
                poolManager.settle{value: owe}();
            } else {
                poolManager.sync(currency);
                require(IERC20(Currency.unwrap(currency)).transfer(address(poolManager), owe), "SETTLE_XFER_FAIL");
                poolManager.settle();
            }
        } else if (amountDelta > 0) {
            // forge-lint: disable-next-line(unsafe-typecast)
            poolManager.take(currency, address(this), uint256(int256(amountDelta)));
        }
    }
}

contract PourPredictTest is Test {
    using PoolIdLibrary for PoolKey;

    uint256 internal constant MIN_DEPTH_KNTQ = 100 ether;
    uint256 internal constant GLOBAL_POT_CEILING_KNTQ = 50_000 ether;
    uint256 internal constant HYPE_TO_KNTQ_E18 = 50 ether; // 1 HYPE = 50 KNTQ
    uint256 internal constant HYPE_TO_USDC_E18 = 25e6; // 1 HYPE = 25 USDC (6 dec)

    IPoolManager internal poolManager;
    PredictV4PoolHelper internal v4Helper;
    MockPredictWHYPE internal whype;
    MockPredictV3Router internal v3Router;
    AssetRegistry internal registry;
    PourBuybackVault internal buybackVault;
    MockPredictLaunchHook internal mockHook;
    PourPredict internal predict;

    MockPredictERC20 internal kntq;
    MockPredictERC20 internal usdc;
    MockPredictERC20 internal tokenHype; // paired with HYPE (address(0)), so isToken0 == false
    MockPredictERC20 internal tokenKntq; // deployed with address < address(kntq), so isToken0 == true
    MockPredictERC20 internal tokenUsdc; // paired with USDC for 2-hop collar test

    PoolKey internal poolKeyHype;
    PoolKey internal poolKeyKntq;
    PoolKey internal poolKeyUsdc;

    address internal governance = makeAddr("governance");
    address internal curator = makeAddr("curator");
    address internal treasury = makeAddr("treasury");
    address internal keeper = makeAddr("keeper");
    address internal creatorHype = makeAddr("creatorHype");
    address internal creatorKntq = makeAddr("creatorKntq");
    address internal creatorUsdc = makeAddr("creatorUsdc");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_750_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        v4Helper = new PredictV4PoolHelper(poolManager);
        whype = new MockPredictWHYPE();
        v3Router = new MockPredictV3Router();
        registry = new AssetRegistry(governance, address(poolManager), address(0x1234), address(whype));
        buybackVault = new PourBuybackVault(
            governance,
            keeper,
            address(registry),
            address(poolManager),
            address(v3Router),
            address(whype),
            50 ether,
            300
        );
        mockHook = new MockPredictLaunchHook();

        // Deploy KNTQ at a high address so tokenKntq can reliably have address < address(kntq) (isToken0 == true).
        kntq = new MockPredictERC20("Kinetiq", "KNTQ", 18);
        address highKntqAddr = address(uint160(1) << 159);
        vm.etch(highKntqAddr, address(kntq).code);
        kntq = MockPredictERC20(highKntqAddr);

        // Deploy tokenKntq at a lower address (< highKntqAddr) so tokenKntq is currency0 (isToken0 == true).
        MockPredictERC20 tempTk = new MockPredictERC20("TokenKNTQ", "TKNTQ", 18);
        address lowTokenKntqAddr = address(uint160(1) << 120);
        vm.etch(lowTokenKntqAddr, address(tempTk).code);
        tokenKntq = MockPredictERC20(lowTokenKntqAddr);

        // Deploy tokenHype (native HYPE is address(0), so any non-zero token is currency1 => isToken0 == false).
        tokenHype = new MockPredictERC20("TokenHYPE", "THYPE", 18);

        // Deploy USDC (6 dec) and tokenUsdc for 2-hop collar conversion test.
        usdc = new MockPredictERC20("USD Coin", "USDC", 6);
        tokenUsdc = new MockPredictERC20("TokenUSDC", "TUSDC", 18);

        // Seed AssetRegistry price collars: HYPE -> KNTQ (center 50e18), HYPE -> USDC (center 25e6).
        vm.startPrank(governance);
        registry.setInitialCollarBounds(address(0), address(kntq), 45 ether, 55 ether);
        registry.setInitialCollarBounds(address(0), address(usdc), 20e6, 30e6);
        vm.stopPrank();

        // Initialize and seed V4 pools with real liquidity.
        poolKeyHype = _initAndSeedPool(address(0), address(tokenHype), 0, 500_000 ether);
        mockHook.registerMockPool(poolKeyHype, address(tokenHype), address(0), creatorHype);

        poolKeyKntq = _initAndSeedPool(address(tokenKntq), address(kntq), 0, 500_000 ether);
        mockHook.registerMockPool(poolKeyKntq, address(tokenKntq), address(kntq), creatorKntq);

        (address u0, address u1) = address(tokenUsdc) < address(usdc)
            ? (address(tokenUsdc), address(usdc))
            : (address(usdc), address(tokenUsdc));
        poolKeyUsdc = _initAndSeedPool(u0, u1, 0, 500_000e12);
        mockHook.registerMockPool(poolKeyUsdc, address(tokenUsdc), address(usdc), creatorUsdc);

        // Deploy PourPredict.
        predict = new PourPredict(
            governance,
            curator,
            treasury,
            address(kntq),
            address(mockHook),
            address(poolManager),
            address(registry),
            address(buybackVault),
            MIN_DEPTH_KNTQ,
            GLOBAL_POT_CEILING_KNTQ
        );

        // Fund bettors with KNTQ and approve PourPredict.
        _fundBettor(alice, 100_000 ether);
        _fundBettor(bob, 100_000 ether);
        _fundBettor(carol, 100_000 ether);
    }

    function _fundBettor(address user, uint256 amount) internal {
        kntq.mint(user, amount);
        vm.prank(user);
        kntq.approve(address(predict), type(uint256).max);
    }

    function _initAndSeedPool(address c0, address c1, int24 startTick, int256 liquidity)
        internal
        returns (PoolKey memory key)
    {
        require(c0 < c1, "UNSORTED");
        key = PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        poolManager.initialize(key, TickMath.getSqrtPriceAtTick(startTick));

        vm.deal(address(v4Helper), 10_000_000 ether);
        if (c0 != address(0)) MockPredictERC20(c0).mint(address(v4Helper), 1e33);
        if (c1 != address(0)) MockPredictERC20(c1).mint(address(v4Helper), 1e33);

        v4Helper.seed(key, -600_000, 600_000, liquidity);
    }

    /*//////////////////////////////////////////////////////////////
              SCENARIO 1: MILESTONE (isToken0 == false, HYPE QUOTE)
    //////////////////////////////////////////////////////////////*/

    function test_milestone_isToken0False_fullLifecycle_challengeAndWin() public {
        int24 offset = 6931; // ~2x upward price move
        uint32 betWindow = 300;
        uint32 raceDuration = 3600;

        // Compute exact expected LP-depth pot cap for HYPE quote (currency0).
        PoolId pid = poolKeyHype.toId();
        (uint160 currSqrt, int24 startTick,,) = StateLibrary.getSlot0(poolManager, pid);
        uint128 liq = StateLibrary.getLiquidity(poolManager, pid);
        int24 expectedTargetTick = startTick - offset;
        uint160 targetSqrt = TickMath.getSqrtPriceAtTick(expectedTargetTick);
        uint256 expectedQuoteMoveHype = SqrtPriceMath.getAmount0Delta(targetSqrt, currSqrt, liq, false);
        uint256 expectedMoveKntq = Math.mulDiv(expectedQuoteMoveHype, HYPE_TO_KNTQ_E18, 1e18);
        uint256 expectedMaxPot = Math.min(GLOBAL_POT_CEILING_KNTQ, Math.mulDiv(expectedMoveKntq, 2500, 10_000));

        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenHype), offset, betWindow, raceDuration);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        assertEq(uint256(m.kind), uint256(IPourPredict.MarketKind.MILESTONE));
        assertFalse(m.isToken0A);
        assertEq(m.startTickA, startTick);
        assertEq(m.targetTick, expectedTargetTick);
        assertEq(m.maxTotalPotKntq, expectedMaxPot);
        assertEq(m.partnerRecipient, creatorHype);
        assertEq(predict.activeMilestoneMarket(address(tokenHype)), marketId);

        // Bets open: Alice 100 KNTQ YES, Carol 300 KNTQ YES, Bob 600 KNTQ NO (total 1000 KNTQ).
        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 100 ether);
        vm.prank(carol);
        predict.bet(marketId, IPourPredict.Side.YES, 300 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 600 ether);

        // Early checkpoint before betCloseAt MUST revert.
        v4Helper.movePoolToTick(poolKeyHype, expectedTargetTick - 60);
        vm.expectRevert(IPourPredict.CheckpointWindowClosed.selector);
        predict.checkpoint(marketId);

        // Advance to betCloseAt -> late bet MUST revert.
        vm.warp(m.betCloseAt);
        vm.prank(alice);
        vm.expectRevert(IPourPredict.BettingClosed.selector);
        predict.bet(marketId, IPourPredict.Side.YES, 10 ether);

        // Hit 1 succeeds (liveTick <= expectedTargetTick since isToken0 == false).
        predict.checkpoint(marketId);
        assertEq(predict.getMarket(marketId).hitCount, 1);

        // Immediate hit 2 before MIN_CHECKPOINT_GAP (60s) reverts.
        vm.expectRevert(IPourPredict.CheckpointCooldown.selector);
        predict.checkpoint(marketId);

        // Challenge while still at target MUST revert.
        vm.expectRevert(IPourPredict.TargetStillMet.selector);
        predict.challengeCheckpoint(marketId);

        // Price drops back below target (tick moves UP above expectedTargetTick) -> challenge resets streak!
        v4Helper.movePoolToTick(poolKeyHype, expectedTargetTick + 300);
        predict.challengeCheckpoint(marketId);
        assertEq(predict.getMarket(marketId).hitCount, 0);
        assertEq(predict.getMarket(marketId).lastHitAt, 0);

        // Challenging again with hitCount == 0 reverts.
        vm.expectRevert(IPourPredict.NothingToChallenge.selector);
        predict.challengeCheckpoint(marketId);

        // Price rallies back to target -> 3 consecutive hits spaced >= 60s.
        v4Helper.movePoolToTick(poolKeyHype, expectedTargetTick - 120);
        predict.checkpoint(marketId);
        assertEq(predict.getMarket(marketId).hitCount, 1);

        skip(60);
        predict.checkpoint(marketId);
        assertEq(predict.getMarket(marketId).hitCount, 2);

        // Resolve before 3rd hit and before resolveAt reverts.
        vm.expectRevert(IPourPredict.MarketNotReadyToResolve.selector);
        predict.resolve(marketId);

        skip(60);
        predict.checkpoint(marketId);
        m = predict.getMarket(marketId);
        assertEq(m.hitCount, 3);
        assertTrue(m.milestoneHit);

        // Early resolution immediately after 3rd hit!
        uint256 vaultBefore = buybackVault.pendingErc20(address(kntq));
        predict.resolve(marketId);

        m = predict.getMarket(marketId);
        assertEq(uint256(m.outcome), uint256(IPourPredict.Outcome.YES));
        // Total pot = 1000 KNTQ; 3% fee = 30 KNTQ -> 20 KNTQ burn, 10 KNTQ creator partner fee, 970 KNTQ distributable.
        assertEq(buybackVault.pendingErc20(address(kntq)) - vaultBefore, 20 ether);
        assertEq(predict.feeClaimable(creatorHype), 10 ether);
        assertEq(m.distributablePot, 970 ether);
        // Active milestone slot cleared!
        assertEq(predict.activeMilestoneMarket(address(tokenHype)), 0);

        // Alice (100/400 of 970 = 242.5 KNTQ) and Carol (300/400 of 970 = 727.5 KNTQ) claim.
        uint256 aliceBefore = kntq.balanceOf(alice);
        vm.prank(alice);
        uint256 alicePayout = predict.claim(marketId);
        assertEq(alicePayout, 242.5 ether);
        assertEq(kntq.balanceOf(alice) - aliceBefore, 242.5 ether);

        // Double claim reverts.
        vm.prank(alice);
        vm.expectRevert(IPourPredict.NothingToClaim.selector);
        predict.claim(marketId);

        vm.prank(carol);
        uint256 carolPayout = predict.claim(marketId);
        assertEq(carolPayout, 727.5 ether);

        // Losing bettor Bob has nothing to claim.
        vm.prank(bob);
        vm.expectRevert(IPourPredict.NothingToClaim.selector);
        predict.claim(marketId);

        // Creator claims partner fees.
        uint256 creatorBefore = kntq.balanceOf(creatorHype);
        vm.prank(creatorHype);
        uint256 partnerClaimed = predict.claimPartnerFees();
        assertEq(partnerClaimed, 10 ether);
        assertEq(kntq.balanceOf(creatorHype) - creatorBefore, 10 ether);
        assertEq(predict.feeClaimable(creatorHype), 0);

        // New milestone for same token can now be created.
        vm.prank(curator);
        uint256 nextId = predict.createMilestoneMarket(address(tokenHype), 4055, 300, 3600);
        assertEq(nextId, 2);
    }

    /*//////////////////////////////////////////////////////////////
              SCENARIO 2: MILESTONE (isToken0 == true, KNTQ QUOTE)
    //////////////////////////////////////////////////////////////*/

    function test_milestone_isToken0True_kntqQuote_expiresNoWins() public {
        int24 offset = 4055; // ~+50% upward move
        PoolId pid = poolKeyKntq.toId();
        (uint160 currSqrt, int24 startTick,,) = StateLibrary.getSlot0(poolManager, pid);
        uint128 liq = StateLibrary.getLiquidity(poolManager, pid);
        int24 expectedTargetTick = startTick + offset;
        uint160 targetSqrt = TickMath.getSqrtPriceAtTick(expectedTargetTick);
        uint256 expectedQuoteMoveKntq = SqrtPriceMath.getAmount1Delta(currSqrt, targetSqrt, liq, false);
        uint256 expectedMaxPot = Math.min(GLOBAL_POT_CEILING_KNTQ, Math.mulDiv(expectedQuoteMoveKntq, 2500, 10_000));

        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenKntq), offset, 120, 600);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        assertTrue(m.isToken0A);
        assertEq(m.targetTick, expectedTargetTick);
        assertEq(m.maxTotalPotKntq, expectedMaxPot);

        // Duplicate active milestone on same token MUST revert.
        vm.prank(curator);
        vm.expectRevert(IPourPredict.ActiveMilestoneExists.selector);
        predict.createMilestoneMarket(address(tokenKntq), offset, 120, 600);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 50 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 50 ether);

        // Move tick UP slightly, still below target -> checkpoint MUST revert.
        vm.warp(m.betCloseAt);
        v4Helper.movePoolToTick(poolKeyKntq, expectedTargetTick - 120);
        vm.expectRevert(IPourPredict.TargetNotMet.selector);
        predict.checkpoint(marketId);

        // Expire without reaching target -> NO wins!
        vm.warp(m.resolveAt);
        predict.resolve(marketId);
        m = predict.getMarket(marketId);
        assertEq(uint256(m.outcome), uint256(IPourPredict.Outcome.NO));
        assertEq(m.distributablePot, 97 ether);
        assertEq(predict.feeClaimable(creatorKntq), 1 ether);

        vm.prank(bob);
        assertEq(predict.claim(marketId), 97 ether);
    }

    function test_milestone_isToken0True_hitsTargetYesWins() public {
        int24 offset = 4055;
        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenKntq), offset, 120, 1800);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 100 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 100 ether);

        vm.warp(m.betCloseAt);
        v4Helper.movePoolToTick(poolKeyKntq, m.targetTick + 60);
        predict.checkpoint(marketId);
        skip(60);
        predict.checkpoint(marketId);
        skip(60);
        predict.checkpoint(marketId);

        predict.resolve(marketId);
        assertEq(uint256(predict.getMarket(marketId).outcome), uint256(IPourPredict.Outcome.YES));
    }

    /*//////////////////////////////////////////////////////////////
              SCENARIO 3: MILESTONE SINGLE-SIDED REFUND (0% FEE)
    //////////////////////////////////////////////////////////////*/

    function test_milestone_singleSided_refundsZeroFee() public {
        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenHype), 4055, 120, 600);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 100 ether);

        uint256 vaultBefore = buybackVault.pendingErc20(address(kntq));
        vm.warp(m.resolveAt);
        predict.resolve(marketId);

        m = predict.getMarket(marketId);
        assertEq(uint256(m.outcome), uint256(IPourPredict.Outcome.REFUND));
        assertEq(buybackVault.pendingErc20(address(kntq)), vaultBefore);
        assertEq(predict.feeClaimable(creatorHype), 0);

        vm.prank(alice);
        assertEq(predict.claim(marketId), 100 ether);
    }

    /*//////////////////////////////////////////////////////////////
              SCENARIO 4: DEATHMATCH MEDIAN, CAP & TIE REFUND
    //////////////////////////////////////////////////////////////*/

    function test_deathmatch_3SampleMedian_mixedDirections_andTreasuryFee() public {
        // tokenHype (isToken0 == false, HYPE quote) vs tokenKntq (isToken0 == true, KNTQ quote).
        vm.prank(curator);
        uint256 marketId = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        assertEq(uint256(m.kind), uint256(IPourPredict.MarketKind.DEATHMATCH));
        assertFalse(m.isToken0A);
        assertTrue(m.isToken0B);
        assertEq(m.partnerRecipient, treasury);
        assertEq(predict.activeDeathmatches(), 1);

        // Verify LP-depth cap uses min(costA, costB) at +1823 ticks.
        uint256 costA;
        {
            (uint160 sA, int24 tA,,) = StateLibrary.getSlot0(poolManager, poolKeyHype.toId());
            uint128 lA = StateLibrary.getLiquidity(poolManager, poolKeyHype.toId());
            uint256 qA = SqrtPriceMath.getAmount0Delta(TickMath.getSqrtPriceAtTick(tA - 1823), sA, lA, false);
            costA = Math.mulDiv(qA, HYPE_TO_KNTQ_E18, 1e18);
        }
        uint256 costB;
        {
            (uint160 sB, int24 tB,,) = StateLibrary.getSlot0(poolManager, poolKeyKntq.toId());
            uint128 lB = StateLibrary.getLiquidity(poolManager, poolKeyKntq.toId());
            costB = SqrtPriceMath.getAmount1Delta(sB, TickMath.getSqrtPriceAtTick(tB + 1823), lB, false);
        }
        uint256 expectedCap = Math.min(GLOBAL_POT_CEILING_KNTQ, Math.mulDiv(Math.min(costA, costB), 2500, 10_000));
        assertEq(m.maxTotalPotKntq, expectedCap);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 400 ether); // bets on tokenHype (A)
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 600 ether); // bets on tokenKntq (B)

        // Start sampling: sample 1 = (0, 0), sample 2 = outlier spike on B, sample 3 = (0, 0) -> median filters outlier!
        vm.warp(m.betCloseAt);
        predict.checkpointStart(marketId);

        skip(60);
        v4Helper.movePoolToTick(poolKeyKntq, 5000); // transient spike
        predict.checkpointStart(marketId);

        skip(60);
        v4Helper.movePoolToTick(poolKeyKntq, 0); // back to 0
        predict.checkpointStart(marketId);

        m = predict.getMarket(marketId);
        assertTrue(m.startLocked);
        assertEq(m.startTickA, 0);
        assertEq(m.startTickB, 0);

        // End sampling at resolveAt: tokenHype rallies +3000 ticks (tick moves DOWN to -3000 because isToken0 == false);
        // tokenKntq rallies +1500 ticks (tick moves UP to +1500 because isToken0 == true).
        // Inject a fake downward outlier on sample 1 of A to prove end median filters it too.
        vm.warp(m.resolveAt);
        v4Helper.movePoolToTick(poolKeyHype, 4000); // bad spike on sample 1
        v4Helper.movePoolToTick(poolKeyKntq, 1500);
        predict.checkpointEnd(marketId);

        skip(60);
        v4Helper.movePoolToTick(poolKeyHype, -3000);
        predict.checkpointEnd(marketId);

        skip(60);
        v4Helper.movePoolToTick(poolKeyHype, -3000);
        predict.checkpointEnd(marketId);

        m = predict.getMarket(marketId);
        assertTrue(m.endLocked);
        assertEq(m.endTickA, -3000);
        assertEq(m.endTickB, 1500);

        // Resolve: signedReturnA = 0 - (-3000) = +3000 > signedReturnB = 1500 - 0 = +1500 -> YES (tokenA) wins!
        predict.resolve(marketId);
        m = predict.getMarket(marketId);
        assertEq(uint256(m.outcome), uint256(IPourPredict.Outcome.YES));
        assertEq(predict.activeDeathmatches(), 0);
        assertEq(predict.feeClaimable(treasury), 10 ether);
        assertEq(m.distributablePot, 970 ether);

        vm.prank(alice);
        assertEq(predict.claim(marketId), 970 ether);

        vm.prank(treasury);
        assertEq(predict.claimPartnerFees(), 10 ether);
    }

    function test_deathmatch_tie_refundsZeroFee() public {
        vm.prank(curator);
        uint256 marketId = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 100 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 200 ether);

        // Lock start at (0, 0).
        vm.warp(m.betCloseAt);
        predict.checkpointStart(marketId);
        skip(60);
        predict.checkpointStart(marketId);
        skip(60);
        predict.checkpointStart(marketId);

        // Equal +1200 return on both pools: tokenHype tick = -1200, tokenKntq tick = +1200.
        vm.warp(m.resolveAt);
        v4Helper.movePoolToTick(poolKeyHype, -1200);
        v4Helper.movePoolToTick(poolKeyKntq, 1200);
        predict.checkpointEnd(marketId);
        skip(60);
        predict.checkpointEnd(marketId);
        skip(60);
        predict.checkpointEnd(marketId);

        uint256 vaultBefore = buybackVault.pendingErc20(address(kntq));
        predict.resolve(marketId);

        assertEq(uint256(predict.getMarket(marketId).outcome), uint256(IPourPredict.Outcome.REFUND));
        assertEq(buybackVault.pendingErc20(address(kntq)), vaultBefore);
        assertEq(predict.feeClaimable(treasury), 0);

        vm.prank(alice);
        assertEq(predict.claim(marketId), 100 ether);
        vm.prank(bob);
        assertEq(predict.claim(marketId), 200 ether);
    }

    /*//////////////////////////////////////////////////////////////
         SCENARIO 5: DEATHMATCH GRACE & SINGLE-SIDED REFUNDS
    //////////////////////////////////////////////////////////////*/

    function test_deathmatch_singleSided_refundsAtBetClose() public {
        vm.prank(curator);
        uint256 marketId = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 50 ether);

        // Before betCloseAt -> cannot resolve yet.
        vm.expectRevert(IPourPredict.MarketNotReadyToResolve.selector);
        predict.resolve(marketId);

        // Exactly at betCloseAt -> single-sided refunds immediately!
        vm.warp(m.betCloseAt);
        predict.resolve(marketId);
        assertEq(uint256(predict.getMarket(marketId).outcome), uint256(IPourPredict.Outcome.REFUND));
        assertEq(predict.activeDeathmatches(), 0);

        vm.prank(alice);
        assertEq(predict.claim(marketId), 50 ether);
    }

    function test_deathmatch_missedStartGrace_refundsZeroFee() public {
        vm.prank(curator);
        uint256 marketId = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 50 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 75 ether);

        // At exact START_GRACE boundary, resolve still reverts (start checkpoint still allowed).
        vm.warp(uint256(m.betCloseAt) + predict.START_GRACE());
        vm.expectRevert(IPourPredict.MarketNotReadyToResolve.selector);
        predict.resolve(marketId);

        // 1 second past START_GRACE -> checkpointStart closed, resolve -> REFUND.
        vm.warp(uint256(m.betCloseAt) + predict.START_GRACE() + 1);
        vm.expectRevert(IPourPredict.CheckpointWindowClosed.selector);
        predict.checkpointStart(marketId);

        predict.resolve(marketId);
        assertEq(uint256(predict.getMarket(marketId).outcome), uint256(IPourPredict.Outcome.REFUND));
        assertEq(predict.activeDeathmatches(), 0);

        vm.prank(alice);
        assertEq(predict.claim(marketId), 50 ether);
        vm.prank(bob);
        assertEq(predict.claim(marketId), 75 ether);
    }

    function test_deathmatch_missedEndGrace_refundsZeroFee() public {
        vm.prank(curator);
        uint256 marketId = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 60 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 40 ether);

        // Complete start checkpoint.
        vm.warp(m.betCloseAt);
        predict.checkpointStart(marketId);
        skip(60);
        predict.checkpointStart(marketId);
        skip(60);
        predict.checkpointStart(marketId);

        // At exact END_GRACE boundary, resolve still reverts.
        vm.warp(uint256(m.resolveAt) + predict.END_GRACE());
        vm.expectRevert(IPourPredict.MarketNotReadyToResolve.selector);
        predict.resolve(marketId);

        // 1 second past END_GRACE -> checkpointEnd closed, resolve -> REFUND.
        vm.warp(uint256(m.resolveAt) + predict.END_GRACE() + 1);
        vm.expectRevert(IPourPredict.CheckpointWindowClosed.selector);
        predict.checkpointEnd(marketId);

        predict.resolve(marketId);
        assertEq(uint256(predict.getMarket(marketId).outcome), uint256(IPourPredict.Outcome.REFUND));

        vm.prank(alice);
        assertEq(predict.claim(marketId), 60 ether);
        vm.prank(bob);
        assertEq(predict.claim(marketId), 40 ether);
    }

    function test_deathmatch_maxActiveCapEnforced() public {
        vm.startPrank(curator);
        for (uint256 i; i < 20; ++i) {
            predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);
        }
        assertEq(predict.activeDeathmatches(), 20);

        vm.expectRevert(IPourPredict.MaxActiveDeathmatchesReached.selector);
        predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);
        vm.stopPrank();
    }

    /*//////////////////////////////////////////////////////////////
              SCENARIO 6: GOVERNANCE, PAUSE, 2-HOP COLLAR & GUARDS
    //////////////////////////////////////////////////////////////*/

    function test_twoHopCollarConversion_usdcQuote() public {
        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenUsdc), 4055, 300, 1800);
        IPourPredict.Market memory m = predict.getMarket(marketId);
        assertGt(m.maxTotalPotKntq, 0);
        assertLe(m.maxTotalPotKntq, GLOBAL_POT_CEILING_KNTQ);
    }

    function test_governance_twoStep_pauseDoesNotBlockClaims_andBounds() public {
        address newGov = makeAddr("newGov");

        // Unauthorized governance call reverts.
        vm.prank(stranger);
        vm.expectRevert(IPourPredict.Unauthorized.selector);
        predict.setCreationPaused(true);

        // Create market before pause.
        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenHype), 4055, 120, 600);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        // Governance pauses creation.
        vm.prank(governance);
        predict.setCreationPaused(true);

        // New market creation reverts while paused.
        vm.prank(curator);
        vm.expectRevert(IPourPredict.CreationPaused.selector);
        predict.createMilestoneMarket(address(tokenKntq), 4055, 120, 600);

        // Existing market STILL allows bet, resolve, and claim while creationPaused == true!
        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 20 ether);
        vm.warp(m.resolveAt);
        predict.resolve(marketId);
        vm.prank(alice);
        assertEq(predict.claim(marketId), 20 ether);

        // Two-step governance transfer.
        vm.prank(governance);
        predict.transferGovernance(newGov);
        vm.prank(stranger);
        vm.expectRevert(IPourPredict.Unauthorized.selector);
        predict.acceptGovernance();
        vm.prank(newGov);
        predict.acceptGovernance();
        assertEq(predict.governance(), newGov);

        // Bounded params enforcement.
        vm.startPrank(newGov);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.setParams(501, 2500, 5 ether, 100 ether, 50_000 ether);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.setParams(300, 5001, 5 ether, 100 ether, 50_000 ether);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.setParams(300, 2500, 0, 100 ether, 50_000 ether);

        predict.setParams(250, 2000, 10 ether, 200 ether, 40_000 ether);
        predict.setCurator(stranger);
        predict.setTreasury(carol);
        predict.setCreationPaused(false);
        vm.stopPrank();

        assertEq(predict.feeBps(), 250);
        assertEq(predict.potDepthCapBps(), 2000);
        assertEq(predict.minBetKntq(), 10 ether);
        assertEq(predict.curator(), stranger);
        assertEq(predict.treasury(), carol);
    }

    function test_bet_rejectsFeeOnTransferToken() public {
        MockFeeOnTransferERC20 taxKntq = new MockFeeOnTransferERC20();
        vm.prank(governance);
        registry.setInitialCollarBounds(address(0), address(taxKntq), 45 ether, 55 ether);

        PourPredict taxPredict = new PourPredict(
            governance,
            curator,
            treasury,
            address(taxKntq),
            address(mockHook),
            address(poolManager),
            address(registry),
            address(buybackVault),
            MIN_DEPTH_KNTQ,
            GLOBAL_POT_CEILING_KNTQ
        );

        vm.prank(curator);
        uint256 marketId = taxPredict.createMilestoneMarket(address(tokenHype), 4055, 300, 1800);

        taxKntq.mint(alice, 100 ether);
        vm.startPrank(alice);
        taxKntq.approve(address(taxPredict), 100 ether);
        vm.expectRevert(IPourPredict.ExactTransferRequired.selector);
        taxPredict.bet(marketId, IPourPredict.Side.YES, 50 ether);
        vm.stopPrank();
    }

    function test_validationReverts_boundsAndPotCap() public {
        // Unauthorized creator.
        vm.prank(stranger);
        vm.expectRevert(IPourPredict.Unauthorized.selector);
        predict.createMilestoneMarket(address(tokenHype), 4055, 300, 1800);

        // Same token deathmatch.
        vm.prank(curator);
        vm.expectRevert(IPourPredict.SameToken.selector);
        predict.createDeathmatchMarket(address(tokenHype), address(tokenHype), 300, 1800);

        // Unauthorized token.
        vm.prank(curator);
        vm.expectRevert(IPourPredict.PoolNotAuthorized.selector);
        predict.createMilestoneMarket(makeAddr("unregistered"), 4055, 300, 1800);

        // Invalid tickOffset / betWindow / raceDuration.
        vm.startPrank(curator);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.createMilestoneMarket(address(tokenHype), 999, 300, 1800);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.createMilestoneMarket(address(tokenHype), 50_001, 300, 1800);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.createMilestoneMarket(address(tokenHype), 4055, 59, 1800);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.createMilestoneMarket(address(tokenHype), 4055, 300, 299);
        vm.stopPrank();

        // Bet below minBetKntq and above maxTotalPotKntq.
        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenHype), 4055, 300, 1800);
        uint256 cap = predict.getMarket(marketId).maxTotalPotKntq;

        vm.prank(alice);
        vm.expectRevert(IPourPredict.BetBelowMinimum.selector);
        predict.bet(marketId, IPourPredict.Side.YES, 4 ether);

        vm.prank(alice);
        vm.expectRevert(IPourPredict.InvalidSide.selector);
        predict.bet(marketId, IPourPredict.Side.NONE, 10 ether);

        kntq.mint(alice, cap + 10 ether);
        vm.prank(alice);
        vm.expectRevert(IPourPredict.PotCapExceeded.selector);
        predict.bet(marketId, IPourPredict.Side.YES, cap + 1);
    }

    function test_deployScript_dryRunAndDeploy() public {
        DeployPourPredict script = new DeployPourPredict();
        DeployPourPredict.DeployInput memory input = DeployPourPredict.DeployInput({
            deployerPk: 0,
            deployerCaller: address(this),
            governance: governance,
            curator: curator,
            treasury: treasury,
            kntq: address(kntq),
            launchHook: address(mockHook),
            poolManager: address(poolManager),
            assetRegistry: address(registry),
            pourBuybackVault: address(buybackVault),
            minDepthKntq: MIN_DEPTH_KNTQ,
            globalPotCeilingKntq: GLOBAL_POT_CEILING_KNTQ,
            confirmDeploy: false
        });

        (address deployedDry, bool executedDry) = script.executeDeploy(input);
        assertEq(deployedDry, address(0));
        assertFalse(executedDry);

        // Verified local deployment path (no network broadcast).
        input.confirmDeploy = true;
        (address deployedLive, bool executedLive) = script.executeDeploy(input);
        assertTrue(executedLive);
        assertTrue(deployedLive.code.length > 0);
        assertEq(PourPredict(deployedLive).governance(), governance);
        assertEq(PourPredict(deployedLive).curator(), curator);
        assertEq(PourPredict(deployedLive).treasury(), treasury);
    }

    function test_deathmatch_tokenBWins_andStartNotLockedGuard() public {
        vm.prank(curator);
        uint256 marketId = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 1800);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        // checkpointEnd before startLocked MUST revert.
        vm.expectRevert(IPourPredict.StartNotLocked.selector);
        predict.checkpointEnd(marketId);

        // challengeCheckpoint on DEATHMATCH MUST revert.
        vm.expectRevert(IPourPredict.InvalidMarketKind.selector);
        predict.challengeCheckpoint(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 200 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 300 ether);

        vm.warp(m.betCloseAt);
        predict.checkpointStart(marketId);
        skip(60);
        predict.checkpointStart(marketId);
        skip(60);
        predict.checkpointStart(marketId);

        // tokenKntq (B, isToken0 == true) pumps +2400 ticks; tokenHype (A, isToken0 == false) drops (tick +600).
        vm.warp(m.resolveAt);
        v4Helper.movePoolToTick(poolKeyHype, 600);
        v4Helper.movePoolToTick(poolKeyKntq, 2400);
        predict.checkpointEnd(marketId);
        skip(60);
        predict.checkpointEnd(marketId);
        skip(60);
        predict.checkpointEnd(marketId);

        predict.resolve(marketId);
        m = predict.getMarket(marketId);
        assertEq(uint256(m.outcome), uint256(IPourPredict.Outcome.NO));
        // Total pot 500 -> 3% fee = 15 (10 burn, 5 treasury), 485 distributable to Bob.
        assertEq(m.distributablePot, 485 ether);
        vm.prank(bob);
        assertEq(predict.claim(marketId), 485 ether);
    }

    function test_dualSideBettor_refundReturnsBothSides_andZeroFeeBpsResolvesCleanly() public {
        vm.prank(governance);
        predict.setParams(0, 2500, 5 ether, MIN_DEPTH_KNTQ, GLOBAL_POT_CEILING_KNTQ);

        vm.prank(curator);
        uint256 m1 = predict.createMilestoneMarket(address(tokenHype), 4055, 120, 600);
        IPourPredict.Market memory market1 = predict.getMarket(m1);

        // Alice bets both sides -> two-sided market resolves NO with 0% fee (accrueFee skipped on burnFee == 0).
        vm.startPrank(alice);
        predict.bet(m1, IPourPredict.Side.YES, 50 ether);
        predict.bet(m1, IPourPredict.Side.NO, 100 ether);
        vm.stopPrank();

        vm.warp(market1.resolveAt);
        predict.resolve(m1);
        assertEq(uint256(predict.getMarket(m1).outcome), uint256(IPourPredict.Outcome.NO));
        vm.prank(alice);
        assertEq(predict.claim(m1), 150 ether);

        // Refund market where Alice bet both sides returns exact sum yes + no.
        vm.prank(curator);
        uint256 m2 = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 120, 1200);
        IPourPredict.Market memory market2 = predict.getMarket(m2);
        vm.startPrank(alice);
        predict.bet(m2, IPourPredict.Side.YES, 40 ether);
        predict.bet(m2, IPourPredict.Side.NO, 60 ether);
        vm.stopPrank();

        vm.warp(uint256(market2.betCloseAt) + predict.START_GRACE() + 1);
        predict.resolve(m2);
        assertEq(uint256(predict.getMarket(m2).outcome), uint256(IPourPredict.Outcome.REFUND));
        vm.prank(alice);
        assertEq(predict.claim(m2), 100 ether);
    }

    function test_missingCollarAndThinPoolDepth_revert() public {
        // Unconfigured quote asset collar reverts with CollarNotConfigured.
        MockPredictERC20 unconfiguredQuote = new MockPredictERC20("UnknownQuote", "UNK", 18);
        MockPredictERC20 tokenUnk = new MockPredictERC20("TokenUnk", "TUNK", 18);
        (address c0, address c1) = address(tokenUnk) < address(unconfiguredQuote)
            ? (address(tokenUnk), address(unconfiguredQuote))
            : (address(unconfiguredQuote), address(tokenUnk));
        PoolKey memory unkKey = _initAndSeedPool(c0, c1, 0, 500_000 ether);
        mockHook.registerMockPool(unkKey, address(tokenUnk), address(unconfiguredQuote), creatorHype);

        vm.prank(curator);
        vm.expectRevert(IPourPredict.CollarNotConfigured.selector);
        predict.createMilestoneMarket(address(tokenUnk), 4055, 300, 1800);

        // Thin liquidity pool below minDepthKntq reverts with InsufficientPoolDepth.
        MockPredictERC20 thinToken = new MockPredictERC20("ThinToken", "THIN", 18);
        PoolKey memory thinKey = _initAndSeedPool(address(0), address(thinToken), 0, 1 ether);
        mockHook.registerMockPool(thinKey, address(thinToken), address(0), creatorHype);

        vm.prank(curator);
        vm.expectRevert(IPourPredict.InsufficientPoolDepth.selector);
        predict.createMilestoneMarket(address(thinToken), 4055, 300, 1800);
    }

    function test_deathmatch_rejectsRaceDurationAtOrBelowStartGrace() public {
        uint32 grace = uint32(predict.START_GRACE());
        vm.startPrank(curator);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, 600);
        vm.expectRevert(IPourPredict.InvalidParams.selector);
        predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, grace);
        // Strictly above START_GRACE succeeds.
        uint256 marketId = predict.createDeathmatchMarket(address(tokenHype), address(tokenKntq), 300, grace + 1);
        vm.stopPrank();

        IPourPredict.Market memory m = predict.getMarket(marketId);
        assertGt(uint256(m.resolveAt), uint256(m.betCloseAt) + predict.START_GRACE());
    }

    function test_marketFeeBps_snapshottedAtCreation() public {
        // Create milestone market while feeBps is 300 (3%).
        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenHype), 4055, 120, 600);
        IPourPredict.Market memory m = predict.getMarket(marketId);

        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, 100 ether);
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, 100 ether);

        // Governance raises global feeBps to 500 (5%) BEFORE market resolves.
        vm.prank(governance);
        predict.setParams(500, 2500, 5 ether, MIN_DEPTH_KNTQ, GLOBAL_POT_CEILING_KNTQ);

        vm.warp(m.resolveAt);
        uint256 vaultBefore = buybackVault.pendingErc20(address(kntq));
        predict.resolve(marketId);

        // Must use snapshotted 3% fee (6 KNTQ: 4 burn + 2 partner, 194 distributable), NOT 5% (10 KNTQ).
        m = predict.getMarket(marketId);
        assertEq(m.distributablePot, 194 ether);
        assertEq(buybackVault.pendingErc20(address(kntq)) - vaultBefore, 4 ether);
        assertEq(predict.feeClaimable(creatorHype), 2 ether);
    }

    function test_bet_extremeAmountAndSingleSidedStuffingGuards() public {
        vm.prank(curator);
        uint256 marketId = predict.createMilestoneMarket(address(tokenHype), 4055, 300, 1800);
        uint256 cap = predict.getMarket(marketId).maxTotalPotKntq;
        uint256 minBet = predict.minBetKntq();

        // Single-sided stuffing past (maxTotalPotKntq - minBetKntq) reverts cleanly.
        kntq.mint(alice, cap);
        vm.prank(alice);
        vm.expectRevert(IPourPredict.PotCapExceeded.selector);
        predict.bet(marketId, IPourPredict.Side.YES, cap - minBet + 1);

        // Normal two-sided betting up to exact maxTotalPotKntq succeeds.
        vm.prank(alice);
        predict.bet(marketId, IPourPredict.Side.YES, cap - minBet);

        // Extreme amount on a non-empty pot reverts cleanly with PotCapExceeded (not arithmetic overflow panic).
        vm.prank(bob);
        vm.expectRevert(IPourPredict.PotCapExceeded.selector);
        predict.bet(marketId, IPourPredict.Side.NO, type(uint256).max);

        // Opposing side still has room for minBetKntq, filling the pot to exact cap.
        vm.prank(bob);
        predict.bet(marketId, IPourPredict.Side.NO, minBet);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        assertEq(m.yesPool + m.noPool, cap);
    }
}
