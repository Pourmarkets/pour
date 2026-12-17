// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {
    AssetConfig,
    ILaunchHook,
    IPourBuybackRouter,
    ISwapRouter02,
    IWHYPE,
    PoolConfig,
    SplitRecipient,
    VaultMode
} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract MockArenaERC20 is ERC20 {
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

contract MockArenaWHYPE is ERC20, IWHYPE {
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

contract MockArenaSwapRouter02 is ISwapRouter02 {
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
            revert("ROUTER_SLIPPAGE");
        }

        lastAmountIn = consumed;
        lastFeeTier = params.fee;

        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
        unchecked {
            ++swapCount;
        }
    }
}

contract MockPourBuybackRouter is IPourBuybackRouter {
    using SafeERC20 for IERC20;

    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    uint256 public nextBurnOut;
    uint256 public reportedOut;
    bool public useCustomReportedOut;
    bytes32 public lastPoolId;
    address public lastPourToken;
    uint256 public lastHypeIn;
    uint256 public callCount;

    function setNextBurnOut(uint256 actualOut) external {
        nextBurnOut = actualOut;
        useCustomReportedOut = false;
    }

    function setLyingBurnOut(uint256 actualOut, uint256 fakeReturn) external {
        nextBurnOut = actualOut;
        reportedOut = fakeReturn;
        useCustomReportedOut = true;
    }

    function buyExactHypeToDead(bytes32 poolId, address pourToken, uint256 minPourOut)
        external
        payable
        override
        returns (uint256 pourOut)
    {
        lastPoolId = poolId;
        lastPourToken = pourToken;
        lastHypeIn = msg.value;
        unchecked {
            ++callCount;
        }

        if (nextBurnOut > 0) {
            IERC20(pourToken).safeTransfer(DEAD_ADDRESS, nextBurnOut);
        }

        pourOut = useCustomReportedOut ? reportedOut : nextBurnOut;
        if (!useCustomReportedOut && pourOut < minPourOut) {
            revert("BUYBACK_SLIPPAGE");
        }
    }
}

contract MockLaunchHook is ILaunchHook {
    mapping(address token => uint256) public accruedNativeBuyback;
    address public lastBuybackToken;
    address public lastBuybackQuote;
    uint256 public lastBuybackAmount;
    uint256 public buybackCalls;

    address public override launchFactory;
    address public override zapRouter;
    mapping(PoolId poolId => bool) public override poolAuthorized;
    mapping(address token => PoolId) public override tokenToPoolId;
    mapping(PoolId poolId => PoolConfig) private _configs;
    MockPourBuybackRouter public buybackTarget;

    function setMockFactoryAndRouter(address factory_, MockPourBuybackRouter router_) external {
        launchFactory = factory_;
        buybackTarget = router_;
    }

    function authorizeMockPourPool(address token, bytes32 poolId, address quoteAsset) external {
        PoolId id = PoolId.wrap(poolId);
        poolAuthorized[id] = true;
        tokenToPoolId[token] = id;
        _configs[id] = PoolConfig({
            token: token,
            quoteAsset: quoteAsset,
            creator: address(1),
            launchedAt: uint40(block.timestamp),
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: true,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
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
        PoolConfig storage c = _configs[poolId];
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

    function registerPool(PoolKey calldata, PoolConfig calldata, SplitRecipient[] calldata) external pure override {}

    function setDevBuyBypass(bytes32, bool) external pure override {}

    function addInitialLiquidity(PoolKey calldata, int24, int24, int256)
        external
        payable
        override
        returns (BalanceDelta)
    {
        return BalanceDelta.wrap(0);
    }

    function setLaunchFactoryOnce(address factory_) external override {
        launchFactory = factory_;
    }

    function setZapRouterOnce(address router_) external override {
        zapRouter = router_;
    }

    function executePourBuybackBurn(bytes32 poolId, address pourToken, uint256 minPourOut)
        external
        payable
        override
        returns (uint256)
    {
        return buybackTarget.buyExactHypeToDead{value: msg.value}(poolId, pourToken, minPourOut);
    }

    function accrueTokenBuyback(address token, address quoteAsset, uint256 amount) external payable override {
        require(quoteAsset == address(0) && msg.value == amount, "BAD_BUYBACK");
        accruedNativeBuyback[token] += amount;
        lastBuybackToken = token;
        lastBuybackQuote = quoteAsset;
        lastBuybackAmount = amount;
        unchecked {
            ++buybackCalls;
        }
    }
}

contract ReentrantPrizeClaimer {
    DailyArena public immutable arena;
    bool public attemptedReentry;
    bool public reentryReverted;

    constructor(DailyArena arena_) {
        arena = arena_;
    }

    function claim() external {
        arena.claimPrize();
    }

    receive() external payable {
        if (!attemptedReentry) {
            attemptedReentry = true;
            try arena.claimPrize() {
                reentryReverted = false;
            } catch {
                reentryReverted = true;
            }
        }
    }
}

contract DailyArenaAndPourBuybackTest is Test {
    address internal constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    uint256 internal constant START_EPOCH = 100;
    uint256 internal constant EPOCH_DURATION = 1 days;
    uint256 internal constant CHALLENGE_WINDOW = 15 minutes;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal stranger = makeAddr("stranger");

    DailyArena internal arena;
    MockLaunchHook internal mockHook;

    AssetRegistry internal registry;
    MockArenaWHYPE internal whype;
    MockArenaSwapRouter02 internal swapRouter;
    MockPourBuybackRouter internal buybackRouter;
    MockArenaERC20 internal usdc;
    MockArenaERC20 internal pourToken;
    PourBuybackVault internal vault;

    bytes32 internal pourPoolId = keccak256("HYPE_POUR_V4_POOL");

    function setUp() public {
        vm.warp(START_EPOCH * EPOCH_DURATION + 1 hours);

        // Deploy DailyArena and wire mock LaunchHook.
        arena = new DailyArena();
        mockHook = new MockLaunchHook();
        arena.setHookOnce(address(mockHook));

        // Deploy PourBuybackVault dependencies.
        registry = new AssetRegistry(governance, makeAddr("poolManager"));
        whype = new MockArenaWHYPE();
        swapRouter = new MockArenaSwapRouter02();
        buybackRouter = new MockPourBuybackRouter();
        usdc = new MockArenaERC20("USD Coin", "USDC", 6);
        pourToken = new MockArenaERC20("POUR", "POUR", 18);

        vm.prank(governance);
        registry.setAssetConfig(
            address(usdc),
            AssetConfig({
                directQuoteEnabled: true,
                dividendRewardEnabled: true,
                startTick: -100,
                lpRangeTicks: 1000,
                maxImpactBps: 200,
                cooldownSeconds: 300,
                minConvertAmount: 10e6,
                maxClipQuote: 5000e6,
                twapPool: address(0),
                v3FeeTier: 500
            })
        );

        vault = new PourBuybackVault(
            governance, keeper, address(registry), address(swapRouter), address(whype), 25 ether, 10 minutes
        );
        mockHook.setMockFactoryAndRouter(makeAddr("launchFactory"), buybackRouter);
        mockHook.authorizeMockPourPool(address(pourToken), pourPoolId, address(0));
        vault.setHookOnce(address(mockHook));

        // Fund mocks with liquidity.
        vm.deal(address(mockHook), 1000 ether);
        vm.deal(address(this), 1000 ether);
        vm.deal(address(whype), 500 ether);
        whype.deposit{value: 200 ether}();
        whype.transfer(address(swapRouter), 200 ether);
        pourToken.mint(address(buybackRouter), 10_000_000 ether);
    }

    function _recordSwap(
        address token,
        address buyer,
        address referrer,
        uint256 buyHypeVolume,
        uint256 protocolFeeHype,
        uint256 potContributionHype,
        bool isCtoDayOne
    ) internal {
        vm.prank(address(mockHook));
        arena.recordHypeSwap{value: potContributionHype}(
            token, buyer, referrer, buyHypeVolume, protocolFeeHype, potContributionHype, isCtoDayOne
        );
    }

    function _seedEligibleToken(
        address token,
        uint256 uniqueBuyersCount,
        uint256 totalFeesHype,
        uint256 potContributionHype,
        bool isCtoDayOne,
        uint256 buyerSeedOffset
    ) internal {
        uint256 feePerBuyer = totalFeesHype / uniqueBuyersCount;
        uint256 feeRemainder = totalFeesHype - (feePerBuyer * uniqueBuyersCount);
        uint256 potPerBuyer = potContributionHype / uniqueBuyersCount;
        uint256 potRemainder = potContributionHype - (potPerBuyer * uniqueBuyersCount);

        for (uint256 i; i < uniqueBuyersCount; ++i) {
            address buyer = address(uint160(0x10000 + buyerSeedOffset + i));
            uint256 fee = feePerBuyer + (i == 0 ? feeRemainder : 0);
            uint256 pot = potPerBuyer + (i == 0 ? potRemainder : 0);
            _recordSwap(token, buyer, address(0), 0.25 ether, fee, pot, isCtoDayOne);
        }
    }

    function _seedEligibleReferrer(
        address token,
        address referrer,
        uint256 uniqueUsersCount,
        uint256 totalFeesHype,
        uint256 potContributionHype,
        uint256 userSeedOffset
    ) internal {
        uint256 feePerUser = totalFeesHype / uniqueUsersCount;
        uint256 feeRemainder = totalFeesHype - (feePerUser * uniqueUsersCount);
        uint256 potPerUser = potContributionHype / uniqueUsersCount;
        uint256 potRemainder = potContributionHype - (potPerUser * uniqueUsersCount);

        for (uint256 i; i < uniqueUsersCount; ++i) {
            address buyer = address(uint160(0x50000 + userSeedOffset + i));
            uint256 fee = feePerUser + (i == 0 ? feeRemainder : 0);
            uint256 pot = potPerUser + (i == 0 ? potRemainder : 0);
            _recordSwap(token, buyer, referrer, 0.25 ether, fee, pot, false);
        }
    }

    /*//////////////////////////////////////////////////////////////
                       REQUIRED TEST 1: SYBIL & WINDOW
    //////////////////////////////////////////////////////////////*/

    function test_sybil_split_buy_counts_once_and_challenge_window_boundaries() public {
        uint256 epoch = arena.currentEpoch();
        address token = makeAddr("sybilToken");
        address sybilBuyer = makeAddr("sybilBuyer");
        address subThresholdBuyer = makeAddr("subThresholdBuyer");

        // 24 x 0.01 HYPE = 0.24 HYPE must remain uncounted.
        for (uint256 i; i < 24; ++i) {
            _recordSwap(token, sybilBuyer, address(0), 0.01 ether, 0.001 ether, 0.001 ether, false);
        }
        assertEq(arena.epochTokenUniqueBuyers(epoch, token), 0);
        assertFalse(arena.epochBuyerCounted(epoch, token, sybilBuyer));

        // 25th x 0.01 HYPE reaches 0.25 HYPE threshold -> counts ONCE.
        _recordSwap(token, sybilBuyer, address(0), 0.01 ether, 0.001 ether, 0.001 ether, false);
        assertEq(arena.epochTokenUniqueBuyers(epoch, token), 1);
        assertTrue(arena.epochBuyerCounted(epoch, token, sybilBuyer));

        // Additional buys from the same buyer NEVER double-count.
        _recordSwap(token, sybilBuyer, address(0), 10 ether, 0.1 ether, 0.1 ether, false);
        assertEq(arena.epochTokenUniqueBuyers(epoch, token), 1);

        // Separate wallet with 0.24 HYPE stays 0.
        _recordSwap(token, subThresholdBuyer, address(0), 0.24 ether, 0.01 ether, 0.01 ether, false);
        assertEq(arena.epochTokenUniqueBuyers(epoch, token), 1);
        assertFalse(arena.epochBuyerCounted(epoch, token, subThresholdBuyer));

        // Seed 14 more eligible buyers so token reaches 15 unique buyers.
        _seedEligibleToken(token, 14, 1.4 ether, 1.4 ether, false, 100);
        assertEq(arena.epochTokenUniqueBuyers(epoch, token), 15);
        assertGt(arena.tokenScore(epoch, token), 0);

        uint256 epochEnd = (epoch + 1) * EPOCH_DURATION;

        // 1 second before epoch end: propose and finalize both revert EpochNotEnded.
        vm.warp(epochEnd - 1);
        vm.expectRevert(PourErrors.EpochNotEnded.selector);
        arena.proposeTokenWinner(epoch, token);

        vm.expectRevert(PourErrors.EpochNotEnded.selector);
        arena.finalizeEpoch(epoch);

        // Exact epochEnd: challenge window opens; propose succeeds, finalize reverts ChallengeWindowActive.
        vm.warp(epochEnd);
        arena.proposeTokenWinner(epoch, token);
        assertEq(arena.leadingToken(epoch), token);

        vm.expectRevert(PourErrors.ChallengeWindowActive.selector);
        arena.finalizeEpoch(epoch);

        // Exact epochEnd + 900s: challenge window closed; propose reverts ChallengeWindowClosed, finalize succeeds.
        vm.warp(epochEnd + CHALLENGE_WINDOW);
        vm.expectRevert(PourErrors.ChallengeWindowClosed.selector);
        arena.proposeTokenWinner(epoch, token);

        arena.finalizeEpoch(epoch);
        assertTrue(arena.epochFinalized(epoch));
    }

    /*//////////////////////////////////////////////////////////////
              REQUIRED TEST 2: 50% CAP, CTO RANKING & ROLLOVER
    //////////////////////////////////////////////////////////////*/

    function test_anti_wash_trade_50pct_cap_cto_ranking_only_and_surplus_rollover() public {
        // Scenario A: winner paid 10 HYPE fees while pot is 100 HYPE -> buyback strictly 5 HYPE, surplus rolls over.
        uint256 epoch1 = arena.currentEpoch();
        address winnerA = makeAddr("winnerA");
        _seedEligibleToken(winnerA, 16, 10 ether, 10 ether, false, 1000);
        arena.fundPot{value: 90 ether}(epoch1);
        assertEq(arena.epochPot(epoch1), 100 ether);

        uint256 epoch1End = (epoch1 + 1) * EPOCH_DURATION;
        vm.warp(epoch1End);
        arena.proposeTokenWinner(epoch1, winnerA);

        vm.warp(epoch1End + CHALLENGE_WINDOW);
        arena.finalizeEpoch(epoch1);

        // 70% of 100 = 70 HYPE, but wash cap = 50% * 10 HYPE = 5 HYPE. No referrers -> 95 HYPE rolls into epoch1 + 1.
        assertEq(mockHook.accruedNativeBuyback(winnerA), 5 ether);
        assertEq(arena.epochPot(epoch1 + 1), 95 ether);

        // Scenario B: CTO 1.2x lets a 9 HYPE fee CTO coin outrank a 10 HYPE fee non-CTO coin (same 16 buyers),
        // yet its buyback cap stays strictly <= 4.5 HYPE (NEVER 1.2x inflated!).
        uint256 epoch2 = arena.currentEpoch();
        assertEq(epoch2, epoch1 + 1);

        address nonCtoCoin = makeAddr("nonCtoCoin");
        address ctoCoin = makeAddr("ctoCoin");

        _seedEligibleToken(nonCtoCoin, 16, 10 ether, 2 ether, false, 2000);
        _seedEligibleToken(ctoCoin, 16, 9 ether, 3 ether, true, 3000);
        // Pot is now 95 + 2 + 3 = 100 HYPE.
        assertEq(arena.epochPot(epoch2), 100 ether);

        // Non-CTO score = 10e18 * sqrt(16) = 40e18.
        // CTO score = (9e18 * sqrt(16)) * 12 / 10 = 36e18 * 1.2 = 43.2e18 > 40e18!
        assertEq(arena.tokenScore(epoch2, nonCtoCoin), 40 ether);
        assertEq(arena.tokenScore(epoch2, ctoCoin), 43.2 ether);

        uint256 epoch2End = (epoch2 + 1) * EPOCH_DURATION;
        vm.warp(epoch2End);

        arena.proposeTokenWinner(epoch2, nonCtoCoin);
        assertEq(arena.leadingToken(epoch2), nonCtoCoin);

        arena.proposeTokenWinner(epoch2, ctoCoin);
        assertEq(arena.leadingToken(epoch2), ctoCoin);

        vm.warp(epoch2End + CHALLENGE_WINDOW);
        arena.finalizeEpoch(epoch2);

        // Buyback strictly capped at 50% * 9 HYPE = 4.5 HYPE (NEVER 5.4 HYPE).
        assertEq(mockHook.accruedNativeBuyback(ctoCoin), 4.5 ether);
        assertEq(arena.epochPot(epoch2 + 1), 95.5 ether);
    }

    /*//////////////////////////////////////////////////////////////
             REQUIRED TEST 3: OVERTAKE & TOP-5 REFERRER PULL CLAIM
    //////////////////////////////////////////////////////////////*/

    function test_higher_scorer_overtakes_mediocre_proposal_and_top5_referrers_pull_claim() public {
        uint256 epoch = arena.currentEpoch();
        address mediocreToken = makeAddr("mediocreToken");
        address realWinner = makeAddr("realWinner");

        _seedEligibleToken(mediocreToken, 16, 4 ether, 4 ether, false, 4000);
        _seedEligibleToken(realWinner, 25, 20 ether, 20 ether, false, 5000);

        // Create 6 eligible referrers (5 unique users each) with distinct fee totals so 6th is rejected/evicted.
        address ref1 = makeAddr("ref1");
        address ref2 = makeAddr("ref2");
        address ref3 = makeAddr("ref3");
        address ref4 = makeAddr("ref4");
        address ref5 = makeAddr("ref5");
        address ref6 = makeAddr("ref6");
        address lowRef = makeAddr("lowRef");

        // Use a dedicated token for referrer volume so winner fees stay clean.
        address refToken = makeAddr("refToken");
        _seedEligibleReferrer(refToken, ref1, 9, 10 ether, 10 ether, 100); // score 30e18, cap 5e18
        _seedEligibleReferrer(refToken, ref2, 9, 8 ether, 8 ether, 200); // score 24e18, cap 4e18
        _seedEligibleReferrer(refToken, ref3, 9, 6 ether, 6 ether, 300); // score 18e18, cap 3e18
        _seedEligibleReferrer(refToken, ref4, 9, 4 ether, 4 ether, 400); // score 12e18, cap 2e18
        _seedEligibleReferrer(refToken, ref5, 9, 2 ether, 2 ether, 500); // score 6e18, cap 1e18
        _seedEligibleReferrer(refToken, ref6, 9, 1 ether, 1 ether, 600); // score 3e18 (will be evicted)
        _seedEligibleReferrer(refToken, lowRef, 4, 50 ether, 1 ether, 700); // only 4 users -> ineligible!

        // Top up pot to exactly 100 HYPE.
        uint256 currentPot = arena.epochPot(epoch);
        arena.fundPot{value: 100 ether - currentPot}(epoch);
        assertEq(arena.epochPot(epoch), 100 ether);

        uint256 epochEnd = (epoch + 1) * EPOCH_DURATION;
        vm.warp(epochEnd);

        // Attacker proposes mediocre token first; honest challenger overtakes it.
        vm.prank(stranger);
        arena.proposeTokenWinner(epoch, mediocreToken);
        assertEq(arena.leadingToken(epoch), mediocreToken);

        arena.proposeTokenWinner(epoch, realWinner);
        assertEq(arena.leadingToken(epoch), realWinner);

        // Re-proposing mediocre token reverts ScoreNotHigher.
        vm.expectRevert(PourErrors.ScoreNotHigher.selector);
        arena.proposeTokenWinner(epoch, mediocreToken);

        // Ineligible referrer (< 5 users) reverts IneligibleCandidate.
        vm.expectRevert(PourErrors.IneligibleCandidate.selector);
        arena.proposeTopReferrer(epoch, lowRef);

        // Propose out of order, including ref6 first, then watch ref1..ref5 sort descending and evict ref6.
        arena.proposeTopReferrer(epoch, ref6);
        arena.proposeTopReferrer(epoch, ref4);
        arena.proposeTopReferrer(epoch, ref2);
        arena.proposeTopReferrer(epoch, ref5);
        arena.proposeTopReferrer(epoch, ref1);
        arena.proposeTopReferrer(epoch, ref3);

        // Duplicate referrer proposal reverts ScoreNotHigher.
        vm.expectRevert(PourErrors.ScoreNotHigher.selector);
        arena.proposeTopReferrer(epoch, ref1);

        // Re-proposing evicted ref6 reverts ScoreNotHigher.
        vm.expectRevert(PourErrors.ScoreNotHigher.selector);
        arena.proposeTopReferrer(epoch, ref6);

        address[5] memory board = arena.getTopReferrers(epoch);
        assertEq(board[0], ref1);
        assertEq(board[1], ref2);
        assertEq(board[2], ref3);
        assertEq(board[3], ref4);
        assertEq(board[4], ref5);

        vm.warp(epochEnd + CHALLENGE_WINDOW);
        arena.finalizeEpoch(epoch);

        // Winner buyback: min(70% * 100 = 70, 50% * 20 = 10) = 10 HYPE.
        assertEq(mockHook.accruedNativeBuyback(realWinner), 10 ether);

        // Referrer pool = 30% * 100 = 30 HYPE, strictly capped at 20% * epochRefFees (REF_ANTI_WASH_CAP_BPS):
        // Rank 1 (40% = 12) capped at 20% * 10 = 2.0 HYPE
        // Rank 2 (25% = 7.5) capped at 20% * 8 = 1.6 HYPE
        // Rank 3 (15% = 4.5) capped at 20% * 6 = 1.2 HYPE
        // Rank 4 (10% = 3.0) capped at 20% * 4 = 0.8 HYPE
        // Rank 5 (10% = 3.0) capped at 20% * 2 = 0.4 HYPE
        assertEq(arena.claimablePrizes(ref1), 2 ether);
        assertEq(arena.claimablePrizes(ref2), 1.6 ether);
        assertEq(arena.claimablePrizes(ref3), 1.2 ether);
        assertEq(arena.claimablePrizes(ref4), 0.8 ether);
        assertEq(arena.claimablePrizes(ref5), 0.4 ether);
        assertEq(arena.claimablePrizes(ref6), 0);
        assertEq(arena.totalClaimablePrizes(), 6 ether);

        // Surplus = 100 - 10 - 6 = 84 HYPE rolls to currentEpoch() (epoch + 1).
        assertEq(arena.epochPot(epoch + 1), 84 ether);

        // Pull-claim works and prevents double-claim.
        uint256 balBefore = ref1.balance;
        vm.prank(ref1);
        arena.claimPrize();
        assertEq(ref1.balance - balBefore, 2 ether);
        assertEq(arena.claimablePrizes(ref1), 0);
        assertEq(arena.totalClaimablePrizes(), 4 ether);

        vm.prank(ref1);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        arena.claimPrize();

        // Also verify < 5 referrers cleanly rolls unfilled slots to next epoch.
        uint256 nextEpoch = arena.currentEpoch();
        assertEq(nextEpoch, epoch + 1);
        address soloRef = makeAddr("soloRef");
        _seedEligibleReferrer(refToken, soloRef, 5, 100 ether, 5 ether, 900);
        // Pot = 84 + 5 = 89 HYPE; refPool = 26.7 HYPE; rank 1 gets 40% = 10.68 HYPE (cap = 20% * 100 = 20 HYPE).
        uint256 nextEnd = (nextEpoch + 1) * EPOCH_DURATION;
        vm.warp(nextEnd);
        arena.proposeTopReferrer(nextEpoch, soloRef);

        vm.warp(nextEnd + CHALLENGE_WINDOW);
        arena.finalizeEpoch(nextEpoch);

        assertEq(arena.claimablePrizes(soloRef), 10.68 ether);
        assertEq(arena.epochPot(nextEpoch + 1), 89 ether - 10.68 ether);
    }

    /*//////////////////////////////////////////////////////////////
            REQUIRED TEST 4: PRE-TGE LOCK & CLIP ENFORCEMENT
    //////////////////////////////////////////////////////////////*/

    function test_pre_tge_lock_single_pool_bind_and_clip_enforcement() public {
        // Accrue 40 HYPE pre-TGE.
        vault.accrueFee{value: 40 ether}(address(0), 40 ether);
        assertEq(vault.pendingHype(), 40 ether);
        assertFalse(vault.configLocked());

        // Pre-TGE executeBuybackBurn MUST revert PoolNotAuthorized.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        vault.executeBuybackBurn(10 ether, 1 ether, block.timestamp + 100);

        // Propose buybackRouter & authorized POUR pool, warp 48h, and lock permanently.
        uint256 tLockStart = vm.getBlockTimestamp();
        uint256 tLocked = tLockStart + vault.CONFIG_TIMELOCK();
        vm.startPrank(governance);
        vault.proposeBuybackRouter(address(buybackRouter));
        vault.proposePourPool(address(pourToken), pourPoolId);
        vm.stopPrank();

        vm.warp(tLocked);
        vm.startPrank(governance);
        vault.executeBuybackRouter();
        vault.executePourPool();
        vm.stopPrank();
        assertTrue(vault.configLocked());
        assertEq(vault.pourToken(), address(pourToken));
        assertEq(vault.pourPoolId(), pourPoolId);

        // Second proposePourPool MUST revert ConfigLocked.
        vm.prank(governance);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.proposePourPool(makeAddr("otherToken"), keccak256("OTHER"));

        // proposeBuybackRouter MUST revert ConfigLocked post-lock.
        vm.prank(governance);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.proposeBuybackRouter(makeAddr("evilRouter"));

        // Non-keeper cannot execute burn.
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.executeBuybackBurn(10 ether, 1 ether, tLocked + 100);

        // Clip > maxClipHype (25 HYPE) reverts ExceedsMaxClip.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsMaxClip.selector);
        vault.executeBuybackBurn(26 ether, 1 ether, tLocked + 100);

        // Past deadline reverts SignatureExpired.
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        vault.executeBuybackBurn(10 ether, 1 ether, tLocked - 1);

        // Execute valid Day-1 clip (15 HYPE).
        uint256 t0 = tLocked;
        buybackRouter.setNextBurnOut(1500 ether);
        vm.prank(keeper);
        vault.executeBuybackBurn(15 ether, 1000 ether, t0 + 100);
        assertEq(vault.pendingHype(), 25 ether);
        assertEq(pourToken.balanceOf(DEAD_ADDRESS), 1500 ether);

        // Inside 10-minute cooldown reverts CooldownActive (even at cooldown - 1s).
        uint256 tBeforeCooldown = t0 + 10 minutes - 1;
        vm.warp(tBeforeCooldown);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executeBuybackBurn(10 ether, 500 ether, tBeforeCooldown + 100);

        // At exact cooldown boundary, next clip succeeds.
        uint256 tAtCooldown = t0 + 10 minutes;
        vm.warp(tAtCooldown);
        buybackRouter.setNextBurnOut(1000 ether);
        vm.prank(keeper);
        vault.executeBuybackBurn(10 ether, 1000 ether, tAtCooldown + 100);
        assertEq(vault.pendingHype(), 15 ether);
        assertEq(vault.totalHypeSpent(), 25 ether);
        assertEq(vault.totalPourBurned(), 2500 ether);
        assertEq(pourToken.balanceOf(DEAD_ADDRESS), 2500 ether);
    }

    /*//////////////////////////////////////////////////////////////
        REQUIRED TEST 5: ERC-20 CONVERSION & DEAD ADDRESS BURN PROOF
    //////////////////////////////////////////////////////////////*/

    function test_pour_buyback_converts_erc20_fees_and_burns_to_dead_address() public {
        // Lock POUR buyback router & pool after 48h timelock.
        uint256 tStart = vm.getBlockTimestamp();
        vm.startPrank(governance);
        vault.proposeBuybackRouter(address(buybackRouter));
        vault.proposePourPool(address(pourToken), pourPoolId);
        vm.stopPrank();
        uint256 tReady = tStart + vault.CONFIG_TIMELOCK();
        vm.warp(tReady);
        vm.startPrank(governance);
        vault.executeBuybackRouter();
        vault.executePourPool();
        vm.stopPrank();

        // Accrue 5 HYPE native + 2,000 USDC (6 decimals).
        vault.accrueFee{value: 5 ether}(address(0), 5 ether);

        usdc.mint(address(this), 2000e6);
        usdc.approve(address(vault), 2000e6);
        vault.accrueFee(address(usdc), 2000e6);

        assertEq(vault.pendingHype(), 5 ether);
        assertEq(vault.pendingErc20(address(usdc)), 2000e6);

        // Direct ETH push from non-WHYPE reverts Unauthorized.
        vm.prank(stranger);
        vm.deal(stranger, 1 ether);
        (bool directPushOk,) = address(vault).call{value: 1 ether}("");
        assertFalse(directPushOk);

        // Convert 2,000 USDC -> 10 HYPE via SwapRouter02 + WHYPE unwrap.
        swapRouter.setNextAmountOut(10 ether, true);
        vm.prank(keeper);
        vault.convertErc20ToHype(address(usdc), 2000e6, 9.5 ether, tReady + 100);

        assertEq(vault.pendingErc20(address(usdc)), 0);
        assertEq(vault.pendingHype(), 15 ether);
        assertEq(swapRouter.lastFeeTier(), 500);
        assertEq(swapRouter.lastAmountIn(), 2000e6);

        // Lying hook/router that returns >= minPourOut while delivering < minPourOut to DEAD_ADDRESS MUST revert!
        buybackRouter.setLyingBurnOut(499 ether, 1000 ether);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.SlippageExceeded.selector);
        vault.executeBuybackBurn(15 ether, 500 ether, tReady + 100);

        // Honest burn: verify exact DEAD_ADDRESS balance delta.
        uint256 deadBefore = pourToken.balanceOf(DEAD_ADDRESS);
        buybackRouter.setNextBurnOut(7500 ether);
        vm.prank(keeper);
        vault.executeBuybackBurn(15 ether, 7000 ether, tReady + 100);

        uint256 deadDelta = pourToken.balanceOf(DEAD_ADDRESS) - deadBefore;
        assertEq(deadDelta, 7500 ether);
        assertEq(vault.pendingHype(), 0);
        assertEq(vault.totalHypeSpent(), 15 ether);
        assertEq(vault.totalPourBurned(), 7500 ether);
        assertEq(buybackRouter.lastPoolId(), pourPoolId);
        assertEq(buybackRouter.lastPourToken(), address(pourToken));
        assertEq(buybackRouter.lastHypeIn(), 15 ether);
    }

    /*//////////////////////////////////////////////////////////////
                         SECURITY & EDGE-CASE TESTS
    //////////////////////////////////////////////////////////////*/

    function test_claimPrize_blocks_reentrancy_and_late_finalize_does_not_strand_surplus() public {
        uint256 epoch1 = arena.currentEpoch();
        ReentrantPrizeClaimer claimer = new ReentrantPrizeClaimer(arena);
        address token = makeAddr("reentrancyToken");

        _seedEligibleReferrer(token, address(claimer), 5, 20 ether, 20 ether, 1200);
        uint256 epoch1End = (epoch1 + 1) * EPOCH_DURATION;
        vm.warp(epoch1End);
        arena.proposeTopReferrer(epoch1, address(claimer));

        // Finalize epoch1 normally, then test reentrant claimPrize.
        vm.warp(epoch1End + CHALLENGE_WINDOW);
        arena.finalizeEpoch(epoch1);

        uint256 expectedPrize = arena.claimablePrizes(address(claimer));
        assertGt(expectedPrize, 0);
        claimer.claim();
        assertTrue(claimer.attemptedReentry());
        assertTrue(claimer.reentryReverted());
        assertEq(address(claimer).balance, expectedPrize);
        assertEq(arena.claimablePrizes(address(claimer)), 0);

        // Late finalization edge case: epoch2 has pot, nobody finalizes epoch2 until AFTER epoch3 is finalized.
        uint256 epoch2 = epoch1 + 1;
        uint256 epoch3 = epoch1 + 2;
        assertGt(arena.epochPot(epoch2), 0);

        // Advance past epoch3 challenge window and finalize epoch3 first.
        uint256 epoch3End = (epoch3 + 1) * EPOCH_DURATION;
        vm.warp(epoch3End + CHALLENGE_WINDOW);
        arena.finalizeEpoch(epoch3);
        assertTrue(arena.epochFinalized(epoch3));

        // Now finalize epoch2 late: surplus MUST roll into currentEpoch() (not finalized epoch3!).
        uint256 expectedSurplus = arena.epochPot(epoch2);
        uint256 activeEpoch = arena.currentEpoch();
        uint256 activePotBefore = arena.epochPot(activeEpoch);

        arena.finalizeEpoch(epoch2);
        assertEq(arena.epochPot(activeEpoch), activePotBefore + expectedSurplus);
        assertFalse(arena.epochFinalized(activeEpoch));
    }

    function test_dailyArena_access_control_and_self_referral_ignored() public {
        // Second setHookOnce reverts ConfigLocked.
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        arena.setHookOnce(makeAddr("anotherHook"));

        // Non-hook caller reverts Unauthorized.
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        arena.recordHypeSwap{value: 1 ether}(makeAddr("t"), stranger, address(0), 1 ether, 0.1 ether, 1 ether, false);

        // Self-referral does NOT accrue referrer fees or unique users.
        uint256 epoch = arena.currentEpoch();
        address token = makeAddr("selfRefToken");
        address trader = makeAddr("trader");
        _recordSwap(token, trader, trader, 1 ether, 0.5 ether, 0.5 ether, false);

        assertEq(arena.epochTokenUniqueBuyers(epoch, token), 1);
        assertEq(arena.epochRefFees(epoch, trader), 0);
        assertEq(arena.epochRefUniqueUsers(epoch, trader), 0);
    }

    function test_late_finalize_cannot_stuff_closed_epoch_pot_and_rolls_to_current_epoch() public {
        uint256 epoch1 = arena.currentEpoch();
        uint256 epoch2 = epoch1 + 1;

        // Seed 50 HYPE into epoch1 pot and 10 HYPE into epoch2 pot.
        arena.fundPot{value: 50 ether}(epoch1);
        arena.fundPot{value: 10 ether}(epoch2);

        // Advance past epoch2's challenge window while leaving BOTH epoch1 and epoch2 unfinalized.
        uint256 epoch2End = (epoch2 + 1) * EPOCH_DURATION;
        vm.warp(epoch2End + CHALLENGE_WINDOW);
        uint256 liveEpoch = arena.currentEpoch();
        assertEq(liveEpoch, epoch1 + 2);
        assertFalse(arena.epochFinalized(epoch2));

        // Finalizing epoch1 late MUST roll its 50 HYPE surplus into live currentEpoch(), NOT closed epoch2!
        arena.finalizeEpoch(epoch1);
        assertEq(arena.epochPot(epoch2), 10 ether);
        assertEq(arena.epochPot(liveEpoch), 50 ether);
    }

    function test_dual_dipping_wash_trade_is_strictly_negative_ev() public {
        uint256 epoch = arena.currentEpoch();
        address washToken = makeAddr("washToken");
        address washRef = makeAddr("washRef");

        // Attacker wash-trades 10 HYPE of total protocol fees across 16 Sybil wallets all pointing to washRef.
        uint256 washFees = 10 ether;
        uint256 feePerWallet = washFees / 16;
        for (uint256 i; i < 16; ++i) {
            address sybil = address(uint160(0x90000 + i));
            _recordSwap(washToken, sybil, washRef, 0.25 ether, feePerWallet, feePerWallet, false);
        }

        // Seed a massive 1,000 HYPE pot so both slots hit their anti-wash caps.
        vm.deal(address(this), 1000 ether);
        arena.fundPot{value: 990 ether}(epoch);
        assertEq(arena.epochPot(epoch), 1000 ether);

        uint256 epochEnd = (epoch + 1) * EPOCH_DURATION;
        vm.warp(epochEnd);
        arena.proposeTokenWinner(epoch, washToken);
        arena.proposeTopReferrer(epoch, washRef);

        vm.warp(epochEnd + CHALLENGE_WINDOW);
        arena.finalizeEpoch(epoch);

        uint256 buybackAward = mockHook.accruedNativeBuyback(washToken);
        uint256 refArenaAward = arena.claimablePrizes(washRef);
        uint256 instantReferralKickback = (washFees * 2500) / 10_000;

        // 50% buyback (5 HYPE) + 20% arena referrer (2 HYPE) + 25% instant referral (2.5 HYPE) = 9.5 HYPE < 10 HYPE!
        assertEq(arena.REF_ANTI_WASH_CAP_BPS(), 2000);
        assertEq(buybackAward, 5 ether);
        assertEq(refArenaAward, 2 ether);
        assertEq(buybackAward + refArenaAward + instantReferralKickback, 9.5 ether);
        assertLt(buybackAward + refArenaAward + instantReferralKickback, washFees);
    }

    function test_pourBuyback_governance_two_step_and_whype_direct_unwrap() public {
        address newGov = makeAddr("newGovernance");
        address newKeeper = makeAddr("newKeeper");

        // Two-step governance transfer.
        vm.prank(governance);
        vault.transferGovernance(newGov);
        assertEq(vault.governance(), governance);

        vm.prank(stranger);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.acceptGovernance();

        vm.prank(newGov);
        vault.acceptGovernance();
        assertEq(vault.governance(), newGov);

        // New governance rotates keeper and updates burn bounds (zero bounds rejected).
        vm.prank(newGov);
        vault.setKeeper(newKeeper);
        assertEq(vault.keeper(), newKeeper);

        vm.prank(newGov);
        vm.expectRevert(PourErrors.InvalidClipConfig.selector);
        vault.setBurnParams(0, 60);

        vm.prank(newGov);
        vault.setBurnParams(50 ether, 5 minutes);
        assertEq(vault.maxClipHype(), 50 ether);
        assertEq(vault.cooldownSeconds(), 5 minutes);

        // Direct 1:1 WHYPE unwrap succeeds even when WHYPE is not registered in AssetRegistry, with no cooldown.
        whype.deposit{value: 5 ether}();
        whype.approve(address(vault), 5 ether);
        vault.accrueFee(address(whype), 5 ether);

        uint256 swapsBefore = swapRouter.swapCount();
        uint256 tNow = block.timestamp;
        vm.prank(newKeeper);
        vault.convertErc20ToHype(address(whype), 2 ether, 2 ether, tNow + 100);
        vm.prank(newKeeper);
        vault.convertErc20ToHype(address(whype), 3 ether, 3 ether, tNow + 100);

        assertEq(swapRouter.swapCount(), swapsBefore);
        assertEq(vault.pendingErc20(address(whype)), 0);
        assertEq(vault.pendingHype(), 5 ether);
    }

    function test_pourBuyback_erc20_conversion_cooldown_and_eoa_lock_rejection() public {
        // EOA typos for buybackRouter or pourToken MUST revert ZeroAddress before proposal.
        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.proposeBuybackRouter(makeAddr("eoaRouter"));

        vm.prank(governance);
        vault.proposeBuybackRouter(address(buybackRouter));

        vm.prank(governance);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.proposePourPool(makeAddr("eoaPourToken"), pourPoolId);

        // Accrue 4,000 USDC (configured cooldownSeconds = 300 in setUp).
        usdc.mint(address(this), 4000e6);
        usdc.approve(address(vault), 4000e6);
        vault.accrueFee(address(usdc), 4000e6);

        uint256 t0 = vm.getBlockTimestamp();
        swapRouter.setNextAmountOut(10 ether, true);
        vm.prank(keeper);
        vault.convertErc20ToHype(address(usdc), 2000e6, 9 ether, t0 + 100);
        assertEq(vault.lastConvertAt(address(usdc)), t0);
        assertEq(vault.pendingErc20(address(usdc)), 2000e6);
        assertEq(vault.pendingHype(), 10 ether);

        // Consecutive non-WHYPE conversion inside cooldown (t0 + 299s) MUST revert CooldownActive.
        uint256 tBefore = t0 + 299;
        vm.warp(tBefore);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.convertErc20ToHype(address(usdc), 2000e6, 9 ether, tBefore + 100);

        // At exact cooldown boundary (t0 + 300s), second conversion succeeds.
        uint256 tAtCooldown = t0 + 300;
        vm.warp(tAtCooldown);
        swapRouter.setNextAmountOut(10 ether, true);
        vm.prank(keeper);
        vault.convertErc20ToHype(address(usdc), 2000e6, 9 ether, tAtCooldown + 100);
        assertEq(vault.lastConvertAt(address(usdc)), tAtCooldown);
        assertEq(vault.pendingErc20(address(usdc)), 0);
        assertEq(vault.pendingHype(), 20 ether);
    }

    function test_pourBuyback_v3_partial_fill_reverts_without_stranding_erc20() public {
        usdc.mint(address(this), 2000e6);
        usdc.approve(address(vault), 2000e6);
        vault.accrueFee(address(usdc), 2000e6);

        // Simulate a Uniswap V3 partial fill consuming only 1,200 of 2,000 USDC while meeting minHypeOut.
        swapRouter.setPartialFill(1200e6, 10 ether);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        vault.convertErc20ToHype(address(usdc), 2000e6, 9.5 ether, block.timestamp + 100);

        // Revert restores state cleanly with zero stranded USDC or dangling allowance.
        assertEq(vault.pendingErc20(address(usdc)), 2000e6);
        assertEq(usdc.balanceOf(address(vault)), 2000e6);
        assertEq(usdc.allowance(address(vault), address(swapRouter)), 0);
        assertEq(vault.pendingHype(), 0);
        assertEq(vault.lastConvertAt(address(usdc)), 0);

        // Subsequent full fill consumes the exact 2,000 USDC clip and credits native HYPE.
        swapRouter.setNextAmountOut(10 ether, true);
        vm.prank(keeper);
        vault.convertErc20ToHype(address(usdc), 2000e6, 9.5 ether, block.timestamp + 100);

        assertEq(vault.pendingErc20(address(usdc)), 0);
        assertEq(usdc.balanceOf(address(vault)), 0);
        assertEq(vault.pendingHype(), 10 ether);
    }

    function test_fundPot_enforces_365_epoch_lookahead_bound() public {
        uint256 current = arena.currentEpoch();
        uint256 maxAllowed = current + arena.MAX_FUND_EPOCH_LOOKAHEAD();

        // Exact boundary (current + 365) succeeds.
        arena.fundPot{value: 1 ether}(maxAllowed);
        assertEq(arena.epochPot(maxAllowed), 1 ether);

        // One epoch past the 365-day lookahead reverts ChallengeWindowClosed.
        vm.expectRevert(PourErrors.ChallengeWindowClosed.selector);
        arena.fundPot{value: 1 ether}(maxAllowed + 1);
    }

    function test_finalizeEpoch_enforcesTotalClaimablePrizesSolvencyCheck() public {
        uint256 epoch = arena.currentEpoch();
        address token = makeAddr("solvencyToken");
        address ref = makeAddr("solvencyRef");

        for (uint256 i = 0; i < 15; ++i) {
            address buyer = makeAddr(string.concat("solvBuyer", vm.toString(i)));
            vm.prank(address(mockHook));
            arena.recordHypeSwap{value: 1 ether}(token, buyer, ref, 1 ether, 10 ether, 1 ether, false);
        }

        uint256 challengeStart = (epoch + 1) * arena.EPOCH_DURATION();
        vm.warp(challengeStart);
        arena.proposeTokenWinner(epoch, token);
        arena.proposeTopReferrer(epoch, ref);

        vm.warp(challengeStart + arena.CHALLENGE_WINDOW());

        // Simulate an underfunded contract balance below `totalClaimablePrizes + buybackAmount`: must revert.
        uint256 snapshotId = vm.snapshotState();
        vm.deal(address(arena), 1 ether);
        vm.expectRevert(PourErrors.InsufficientLiquidity.selector);
        arena.finalizeEpoch(epoch);
        vm.revertToState(snapshotId);

        // With full balance, finalization succeeds and remaining balance strictly covers totalClaimablePrizes.
        arena.finalizeEpoch(epoch);
        assertGe(address(arena).balance, arena.totalClaimablePrizes());
        assertGt(arena.totalClaimablePrizes(), 0);
    }

    function test_valueMismatch_and_exceedsPending_errors_used_accurately() public {
        address token = makeAddr("errToken");

        // DailyArena.recordHypeSwap msg.value mismatch reverts ValueMismatch.
        vm.prank(address(mockHook));
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        arena.recordHypeSwap{value: 0.5 ether}(token, address(0x1234), address(0), 1 ether, 0.1 ether, 1 ether, false);

        // PourBuybackVault.accrueFee msg.value mismatch reverts ValueMismatch.
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.accrueFee{value: 0.5 ether}(address(0), 1 ether);

        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.accrueFee{value: 1 wei}(address(usdc), 100e6);

        // PourBuybackVault.executeBuybackBurn clip > pendingHype reverts ExceedsPending.
        uint256 tStart = vm.getBlockTimestamp();
        vm.startPrank(governance);
        vault.proposeBuybackRouter(address(buybackRouter));
        vault.proposePourPool(address(pourToken), pourPoolId);
        vm.stopPrank();
        vm.warp(tStart + vault.CONFIG_TIMELOCK());
        vm.startPrank(governance);
        vault.executeBuybackRouter();
        vault.executePourPool();
        vm.stopPrank();

        vault.accrueFee{value: 1 ether}(address(0), 1 ether);
        vm.prank(keeper);
        vm.expectRevert(PourErrors.ExceedsPending.selector);
        vault.executeBuybackBurn(2 ether, 1, vm.getBlockTimestamp() + 60);
    }
}
