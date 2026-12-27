// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../../src/AssetRegistry.sol";
import {PourBuybackVault} from "../../src/PourBuybackVault.sol";
import {PourPredict} from "../../src/PourPredict.sol";
import {ILaunchHookPredict, IPourPredict} from "../../src/interfaces/IPourPredict.sol";
import {ISwapRouter02, IWHYPE, PoolConfig, VaultMode} from "../../src/interfaces/IPourInterfaces.sol";

contract InvPredictERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract InvPredictWHYPE is ERC20, IWHYPE {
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

contract InvPredictV3Router is ISwapRouter02 {
    function factory() external pure override returns (address) {
        return address(0);
    }

    function exactInputSingle(ExactInputSingleParams calldata) external payable override returns (uint256) {
        revert("UNUSED");
    }
}

contract InvPredictLaunchHook is ILaunchHookPredict {
    using PoolIdLibrary for PoolKey;

    mapping(address token => PoolId) public override tokenToPoolId;
    mapping(PoolId poolId => bool) public override poolAuthorized;
    mapping(PoolId poolId => PoolKey) private _poolKeys;
    mapping(PoolId poolId => PoolConfig) private _poolConfigs;

    function registerMockPool(PoolKey calldata key, address token, address quoteAsset, address creator) external {
        PoolId poolId = key.toId();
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

contract InvPredictV4Helper is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable poolManager;

    enum Action {
        SEED,
        MOVE
    }

    constructor(IPoolManager poolManager_) {
        poolManager = poolManager_;
    }

    receive() external payable {}

    function seed(PoolKey memory key, int24 tickLower, int24 tickUpper, int256 liquidityDelta) external payable {
        poolManager.unlock(abi.encode(Action.SEED, key, tickLower, tickUpper, liquidityDelta, int24(0)));
    }

    function movePoolToTick(PoolKey memory key, int24 desiredTick) external payable {
        poolManager.unlock(abi.encode(Action.MOVE, key, int24(0), int24(0), int256(0), desiredTick));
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

/// @notice Bounded multi-actor stateful handler driving all `PourPredict` market, tick, time, resolution, and claim paths.
contract PourPredictHandler is Test {
    using PoolIdLibrary for PoolKey;

    PourPredict public immutable predict;
    PourBuybackVault public immutable buybackVault;
    IPoolManager public immutable poolManager;
    InvPredictV4Helper public immutable v4Helper;
    InvPredictERC20 public immutable kntq;

    address public immutable curator;
    address public immutable creatorHype;
    address public immutable creatorKntq;
    address public immutable treasury;
    address public immutable tokenHype;
    address public immutable tokenKntq;

    PoolKey public poolKeyHype;
    PoolKey public poolKeyKntq;

    address[4] public bettors;
    address[3] public partnerRecipients;

    uint256 public ghostTotalStaked;
    uint256 public ghostTotalClaimed;
    uint256 public ghostTotalPartnerClaimed;
    uint256 public ghostMilestonesCreated;
    uint256 public ghostDeathmatchesCreated;
    uint256 public ghostBets;
    uint256 public ghostCheckpoints;
    uint256 public ghostChallenges;
    uint256 public ghostStartSamples;
    uint256 public ghostEndSamples;
    uint256 public ghostResolutions;
    uint256 public ghostClaims;
    uint256 public ghostPartnerClaims;

    mapping(uint256 marketId => uint256) public ghostMarketClaimed;

    constructor(
        PourPredict predict_,
        PourBuybackVault buybackVault_,
        IPoolManager poolManager_,
        InvPredictV4Helper v4Helper_,
        InvPredictERC20 kntq_,
        address curator_,
        address creatorHype_,
        address creatorKntq_,
        address treasury_,
        address tokenHype_,
        address tokenKntq_,
        PoolKey memory poolKeyHype_,
        PoolKey memory poolKeyKntq_,
        address[4] memory bettors_
    ) {
        predict = predict_;
        buybackVault = buybackVault_;
        poolManager = poolManager_;
        v4Helper = v4Helper_;
        kntq = kntq_;
        curator = curator_;
        creatorHype = creatorHype_;
        creatorKntq = creatorKntq_;
        treasury = treasury_;
        tokenHype = tokenHype_;
        tokenKntq = tokenKntq_;
        poolKeyHype = poolKeyHype_;
        poolKeyKntq = poolKeyKntq_;
        bettors = bettors_;
        partnerRecipients = [creatorHype_, creatorKntq_, treasury_];
    }

    function createMilestone(uint256 tokenSeed, uint256 offsetSeed, uint256 betWindowSeed, uint256 raceSeed) external {
        address token = (tokenSeed & 1) == 0 ? tokenHype : tokenKntq;
        if (predict.activeMilestoneMarket(token) != 0) return;

        // forge-lint: disable-next-line(unsafe-typecast)
        int24 offset = int24(int256(bound(offsetSeed, 1000, 6000)));
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 betWindow = uint32(bound(betWindowSeed, 60, 600));
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 raceDuration = uint32(bound(raceSeed, 960, 1800));

        vm.prank(curator);
        predict.createMilestoneMarket(token, offset, betWindow, raceDuration);
        ++ghostMilestonesCreated;
    }

    function createDeathmatch(uint256 orderSeed, uint256 betWindowSeed, uint256 raceSeed) external {
        if (predict.activeDeathmatches() >= predict.MAX_ACTIVE_DEATHMATCHES()) return;

        (address tokA, address tokB) = (orderSeed & 1) == 0 ? (tokenHype, tokenKntq) : (tokenKntq, tokenHype);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 betWindow = uint32(bound(betWindowSeed, 60, 600));
        // forge-lint: disable-next-line(unsafe-typecast)
        uint32 raceDuration = uint32(bound(raceSeed, 960, 1800));

        vm.prank(curator);
        predict.createDeathmatchMarket(tokA, tokB, betWindow, raceDuration);
        ++ghostDeathmatchesCreated;
    }

    function placeBet(uint256 marketSeed, uint256 actorSeed, bool isYes, uint256 amountSeed) external {
        uint256 total = predict.nextMarketId() - 1;
        if (total == 0) return;
        uint256 marketId = bound(marketSeed, 1, total);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        if (m.outcome != IPourPredict.Outcome.UNRESOLVED || block.timestamp >= m.betCloseAt) return;

        uint256 remaining = m.maxTotalPotKntq - (m.yesPool + m.noPool);
        uint256 minBet = predict.minBetKntq();
        uint256 sidePool = isYes ? m.yesPool : m.noPool;
        uint256 sideCap = m.maxTotalPotKntq > minBet ? m.maxTotalPotKntq - minBet : m.maxTotalPotKntq;
        uint256 sideRemaining = sideCap > sidePool ? sideCap - sidePool : 0;
        uint256 allowed = remaining < sideRemaining ? remaining : sideRemaining;
        if (allowed < minBet) return;

        uint256 maxStake = allowed < 2000 ether ? allowed : 2000 ether;
        uint256 amount = bound(amountSeed, minBet, maxStake);
        address actor = bettors[actorSeed % bettors.length];

        kntq.mint(actor, amount);
        vm.startPrank(actor);
        kntq.approve(address(predict), amount);
        predict.bet(marketId, isYes ? IPourPredict.Side.YES : IPourPredict.Side.NO, amount);
        vm.stopPrank();

        ghostTotalStaked += amount;
        ++ghostBets;
    }

    function movePoolTick(uint256 poolSeed, int256 tickSeed) external {
        // Keep ticks well inside [-12000, +12000] so pools always have abundant active depth.
        // forge-lint: disable-next-line(unsafe-typecast)
        int24 desiredTick = int24(bound(tickSeed, -12_000, 12_000));
        PoolKey memory key = (poolSeed & 1) == 0 ? poolKeyHype : poolKeyKntq;
        v4Helper.movePoolToTick(key, desiredTick);
    }

    function warpTime(uint256 deltaSeed) external {
        uint256 delta = bound(deltaSeed, 60, 1200);
        skip(delta);
    }

    function checkpointMilestone(uint256 marketSeed) external {
        uint256 total = predict.nextMarketId() - 1;
        if (total == 0) return;
        uint256 marketId = bound(marketSeed, 1, total);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        if (
            m.kind != IPourPredict.MarketKind.MILESTONE || m.outcome != IPourPredict.Outcome.UNRESOLVED
                || m.milestoneHit
        ) {
            return;
        }
        if (block.timestamp < m.betCloseAt || block.timestamp >= m.resolveAt) return;
        if (m.hitCount > 0 && block.timestamp < uint256(m.lastHitAt) + predict.MIN_CHECKPOINT_GAP()) return;

        (, int24 liveTick,,) = StateLibrary.getSlot0(poolManager, m.poolIdA);
        bool met = m.isToken0A ? (liveTick >= m.targetTick) : (liveTick <= m.targetTick);
        if (!met) return;

        predict.checkpoint(marketId);
        ++ghostCheckpoints;
    }

    function challengeMilestone(uint256 marketSeed) external {
        uint256 total = predict.nextMarketId() - 1;
        if (total == 0) return;
        uint256 marketId = bound(marketSeed, 1, total);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        if (
            m.kind != IPourPredict.MarketKind.MILESTONE || m.outcome != IPourPredict.Outcome.UNRESOLVED
                || m.hitCount == 0 || m.hitCount >= 3 || block.timestamp >= m.resolveAt
        ) {
            return;
        }

        (, int24 liveTick,,) = StateLibrary.getSlot0(poolManager, m.poolIdA);
        bool below = m.isToken0A ? (liveTick < m.targetTick) : (liveTick > m.targetTick);
        if (!below) return;

        predict.challengeCheckpoint(marketId);
        ++ghostChallenges;
    }

    function sampleDeathmatchStart(uint256 marketSeed) external {
        uint256 total = predict.nextMarketId() - 1;
        if (total == 0) return;
        uint256 marketId = bound(marketSeed, 1, total);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        if (
            m.kind != IPourPredict.MarketKind.DEATHMATCH || m.outcome != IPourPredict.Outcome.UNRESOLVED
                || m.startLocked
        ) {
            return;
        }
        if (block.timestamp < m.betCloseAt || block.timestamp > uint256(m.betCloseAt) + predict.START_GRACE()) return;
        if (m.startSampleCount > 0 && block.timestamp < uint256(m.lastStartSampleAt) + predict.MIN_CHECKPOINT_GAP()) {
            return;
        }

        predict.checkpointStart(marketId);
        ++ghostStartSamples;
    }

    function sampleDeathmatchEnd(uint256 marketSeed) external {
        uint256 total = predict.nextMarketId() - 1;
        if (total == 0) return;
        uint256 marketId = bound(marketSeed, 1, total);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        if (
            m.kind != IPourPredict.MarketKind.DEATHMATCH || m.outcome != IPourPredict.Outcome.UNRESOLVED
                || !m.startLocked || m.endLocked
        ) {
            return;
        }
        if (block.timestamp < m.resolveAt || block.timestamp > uint256(m.resolveAt) + predict.END_GRACE()) return;
        if (m.endSampleCount > 0 && block.timestamp < uint256(m.lastEndSampleAt) + predict.MIN_CHECKPOINT_GAP()) {
            return;
        }

        predict.checkpointEnd(marketId);
        ++ghostEndSamples;
    }

    function resolveMarket(uint256 marketSeed) external {
        uint256 total = predict.nextMarketId() - 1;
        if (total == 0) return;
        uint256 marketId = bound(marketSeed, 1, total);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        if (m.outcome != IPourPredict.Outcome.UNRESOLVED) return;

        if (m.kind == IPourPredict.MarketKind.MILESTONE) {
            if (!m.milestoneHit && block.timestamp < m.resolveAt) return;
        } else {
            if (m.yesPool == 0 || m.noPool == 0) {
                if (block.timestamp < m.betCloseAt) return;
            } else if (!m.startLocked) {
                if (block.timestamp <= uint256(m.betCloseAt) + predict.START_GRACE()) return;
            } else if (!m.endLocked) {
                if (block.timestamp <= uint256(m.resolveAt) + predict.END_GRACE()) return;
            }
        }

        predict.resolve(marketId);
        ++ghostResolutions;
    }

    function claimWinnings(uint256 marketSeed, uint256 actorSeed) external {
        uint256 total = predict.nextMarketId() - 1;
        if (total == 0) return;
        uint256 marketId = bound(marketSeed, 1, total);

        IPourPredict.Market memory m = predict.getMarket(marketId);
        if (m.outcome == IPourPredict.Outcome.UNRESOLVED) return;

        address actor = bettors[actorSeed % bettors.length];
        uint256 expected;
        if (m.outcome == IPourPredict.Outcome.REFUND) {
            expected = predict.yesStakes(marketId, actor) + predict.noStakes(marketId, actor);
        } else if (m.outcome == IPourPredict.Outcome.YES) {
            uint256 stake = predict.yesStakes(marketId, actor);
            if (stake > 0) expected = (stake * m.distributablePot) / m.yesPool;
        } else {
            uint256 stake = predict.noStakes(marketId, actor);
            if (stake > 0) expected = (stake * m.distributablePot) / m.noPool;
        }
        if (expected == 0) return;

        vm.prank(actor);
        uint256 payout = predict.claim(marketId);
        ghostTotalClaimed += payout;
        ghostMarketClaimed[marketId] += payout;
        ++ghostClaims;
    }

    function claimPartner(uint256 recipientSeed) external {
        address recipient = partnerRecipients[recipientSeed % partnerRecipients.length];
        if (predict.feeClaimable(recipient) == 0) return;

        vm.prank(recipient);
        uint256 amt = predict.claimPartnerFees();
        ghostTotalPartnerClaimed += amt;
        ++ghostPartnerClaims;
    }

    function bettorCount() external pure returns (uint256) {
        return 4;
    }

    function partnerRecipientCount() external pure returns (uint256) {
        return 3;
    }
}

contract PourPredictInvariants is StdInvariant, Test {
    using PoolIdLibrary for PoolKey;

    IPoolManager internal poolManager;
    InvPredictV4Helper internal v4Helper;
    InvPredictWHYPE internal whype;
    InvPredictV3Router internal v3Router;
    AssetRegistry internal registry;
    PourBuybackVault internal buybackVault;
    InvPredictLaunchHook internal mockHook;
    PourPredict internal predict;
    PourPredictHandler internal handler;

    InvPredictERC20 internal kntq;
    InvPredictERC20 internal tokenHype;
    InvPredictERC20 internal tokenKntq;

    address internal governance = makeAddr("invGovernance");
    address internal curator = makeAddr("invCurator");
    address internal treasury = makeAddr("invTreasury");
    address internal keeper = makeAddr("invKeeper");
    address internal creatorHype = makeAddr("invCreatorHype");
    address internal creatorKntq = makeAddr("invCreatorKntq");

    function setUp() public {
        vm.warp(1_750_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        v4Helper = new InvPredictV4Helper(poolManager);
        whype = new InvPredictWHYPE();
        v3Router = new InvPredictV3Router();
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
        mockHook = new InvPredictLaunchHook();

        kntq = new InvPredictERC20("Kinetiq", "KNTQ");
        address highKntqAddr = address(uint160(1) << 159);
        vm.etch(highKntqAddr, address(kntq).code);
        kntq = InvPredictERC20(highKntqAddr);

        InvPredictERC20 tempTk = new InvPredictERC20("TokenKNTQ", "TKNTQ");
        address lowTokenKntqAddr = address(uint160(1) << 120);
        vm.etch(lowTokenKntqAddr, address(tempTk).code);
        tokenKntq = InvPredictERC20(lowTokenKntqAddr);

        tokenHype = new InvPredictERC20("TokenHYPE", "THYPE");

        vm.prank(governance);
        registry.setInitialCollarBounds(address(0), address(kntq), 45 ether, 55 ether);

        PoolKey memory keyHype = _initAndSeedPool(address(0), address(tokenHype), 0, 500_000 ether);
        mockHook.registerMockPool(keyHype, address(tokenHype), address(0), creatorHype);

        PoolKey memory keyKntq = _initAndSeedPool(address(tokenKntq), address(kntq), 0, 500_000 ether);
        mockHook.registerMockPool(keyKntq, address(tokenKntq), address(kntq), creatorKntq);

        predict = new PourPredict(
            governance,
            curator,
            treasury,
            address(kntq),
            address(mockHook),
            address(poolManager),
            address(registry),
            address(buybackVault),
            100 ether,
            50_000 ether
        );

        address[4] memory bettors = [makeAddr("b0"), makeAddr("b1"), makeAddr("b2"), makeAddr("b3")];
        handler = new PourPredictHandler(
            predict,
            buybackVault,
            poolManager,
            v4Helper,
            kntq,
            curator,
            creatorHype,
            creatorKntq,
            treasury,
            address(tokenHype),
            address(tokenKntq),
            keyHype,
            keyKntq,
            bettors
        );

        targetContract(address(handler));
    }

    function _initAndSeedPool(address c0, address c1, int24 startTick, int256 liquidity)
        internal
        returns (PoolKey memory key)
    {
        key = PoolKey({
            currency0: Currency.wrap(c0),
            currency1: Currency.wrap(c1),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        poolManager.initialize(key, TickMath.getSqrtPriceAtTick(startTick));

        vm.deal(address(v4Helper), 10_000_000 ether);
        if (c0 != address(0)) InvPredictERC20(c0).mint(address(v4Helper), 1e33);
        if (c1 != address(0)) InvPredictERC20(c1).mint(address(v4Helper), 1e33);
        v4Helper.seed(key, -600_000, 600_000, liquidity);
    }

    /// @notice Exact KNTQ conservation and solvency across `PourPredict`, `PourBuybackVault`, and all unclaimed obligations.
    function invariant_predictSolvency() public view {
        uint256 predictBal = kntq.balanceOf(address(predict));
        uint256 burnedToVault = buybackVault.pendingErc20(address(kntq));

        // Exact conservation: every staked KNTQ is either in PourPredict, claimed by bettors, claimed by partners, or in buybackVault.
        assertEq(
            predictBal + handler.ghostTotalClaimed() + handler.ghostTotalPartnerClaimed() + burnedToVault,
            handler.ghostTotalStaked(),
            "KNTQ conservation mismatch"
        );
        assertGe(kntq.balanceOf(address(buybackVault)), burnedToVault, "buyback vault insolvent");

        // Compute total outstanding obligations inside PourPredict.
        uint256 obligations;
        uint256 totalMarkets = predict.nextMarketId() - 1;
        for (uint256 id = 1; id <= totalMarkets; ++id) {
            IPourPredict.Market memory m = predict.getMarket(id);
            if (m.outcome == IPourPredict.Outcome.UNRESOLVED) {
                obligations += m.yesPool + m.noPool;
            } else {
                uint256 claimed = handler.ghostMarketClaimed(id);
                obligations += m.distributablePot - claimed;
            }
        }

        uint256 partnerCount = handler.partnerRecipientCount();
        for (uint256 i; i < partnerCount; ++i) {
            obligations += predict.feeClaimable(handler.partnerRecipients(i));
        }

        assertGe(predictBal, obligations, "PourPredict insolvent against outstanding obligations");
    }

    /// @notice No market can ever pay out more than its `distributablePot`, exceed its pot cap, or corrupt active counters.
    function invariant_zeroOverclaim() public view {
        uint256 totalMarkets = predict.nextMarketId() - 1;
        uint256 expectedActiveDeathmatches;

        for (uint256 id = 1; id <= totalMarkets; ++id) {
            IPourPredict.Market memory m = predict.getMarket(id);
            assertLe(m.yesPool + m.noPool, m.maxTotalPotKntq, "market pot exceeded maxTotalPotKntq");

            uint256 claimed = handler.ghostMarketClaimed(id);
            if (m.outcome == IPourPredict.Outcome.UNRESOLVED) {
                assertEq(claimed, 0, "unresolved market had claims");
                if (m.kind == IPourPredict.MarketKind.DEATHMATCH) {
                    ++expectedActiveDeathmatches;
                } else {
                    assertEq(predict.activeMilestoneMarket(m.tokenA), id, "active milestone slot mismatch");
                }
            } else {
                assertLe(claimed, m.distributablePot, "market overclaimed beyond distributablePot");
            }
        }

        assertEq(predict.activeDeathmatches(), expectedActiveDeathmatches, "activeDeathmatches counter drift");
    }

    /// @notice Every unresolved market is guaranteed resolvable (with full grace-refund liveness for abandoned deathmatches).
    function invariant_graceRefundLiveness() public {
        uint256 snap = vm.snapshotState();
        uint256 totalMarkets = predict.nextMarketId() - 1;

        for (uint256 id = 1; id <= totalMarkets; ++id) {
            IPourPredict.Market memory m = predict.getMarket(id);
            if (m.outcome != IPourPredict.Outcome.UNRESOLVED) continue;

            uint256 targetTs;
            bool mustRefund;
            if (m.kind == IPourPredict.MarketKind.MILESTONE) {
                targetTs = m.resolveAt;
                mustRefund = (m.yesPool == 0 || m.noPool == 0);
            } else {
                if (m.yesPool == 0 || m.noPool == 0) {
                    targetTs = m.betCloseAt;
                    mustRefund = true;
                } else if (!m.startLocked) {
                    targetTs = uint256(m.betCloseAt) + predict.START_GRACE() + 1;
                    mustRefund = true;
                } else if (!m.endLocked) {
                    targetTs = uint256(m.resolveAt) + predict.END_GRACE() + 1;
                    mustRefund = true;
                } else {
                    targetTs = block.timestamp;
                }
            }

            if (block.timestamp < targetTs) {
                vm.warp(targetTs);
            }

            predict.resolve(id);
            IPourPredict.Market memory afterM = predict.getMarket(id);
            assertTrue(afterM.outcome != IPourPredict.Outcome.UNRESOLVED, "market failed to resolve");
            if (mustRefund) {
                assertEq(
                    uint256(afterM.outcome), uint256(IPourPredict.Outcome.REFUND), "abandoned market did not refund"
                );
                uint256 bCount = handler.bettorCount();
                for (uint256 b; b < bCount; ++b) {
                    address actor = handler.bettors(b);
                    uint256 principal = predict.yesStakes(id, actor) + predict.noStakes(id, actor);
                    if (principal > 0) {
                        vm.prank(actor);
                        uint256 refunded = predict.claim(id);
                        assertEq(refunded, principal, "grace refund did not return exact principal");
                    }
                }
            }
        }

        vm.revertToState(snap);
    }

    /// @notice Non-vacuity test confirming the handler exercises creation, betting, ticks, checkpoints, challenges, resolution, and claims.
    function test_handlerExercisesAllPredictPaths() public {
        handler.createMilestone(0, 2000, 120, 600);
        handler.placeBet(1, 0, true, 100 ether);
        handler.placeBet(1, 1, false, 100 ether);
        handler.warpTime(120);
        handler.movePoolTick(0, -5000);
        handler.checkpointMilestone(1);
        handler.movePoolTick(0, 0);
        handler.challengeMilestone(1);
        handler.movePoolTick(0, -5000);
        handler.checkpointMilestone(1);
        handler.warpTime(60);
        handler.checkpointMilestone(1);
        handler.warpTime(60);
        handler.checkpointMilestone(1);
        handler.resolveMarket(1);
        handler.claimWinnings(1, 0);
        handler.claimPartner(0);

        handler.createDeathmatch(0, 120, 1200);
        handler.placeBet(2, 2, true, 100 ether);
        handler.placeBet(2, 3, false, 150 ether);
        handler.warpTime(120);
        handler.sampleDeathmatchStart(2);
        handler.warpTime(60);
        handler.sampleDeathmatchStart(2);
        handler.warpTime(60);
        handler.sampleDeathmatchStart(2);
        handler.warpTime(1200);
        handler.movePoolTick(1, 3000);
        handler.sampleDeathmatchEnd(2);
        handler.warpTime(60);
        handler.sampleDeathmatchEnd(2);
        handler.warpTime(60);
        handler.sampleDeathmatchEnd(2);
        handler.resolveMarket(2);
        handler.claimWinnings(2, 3);
        handler.claimPartner(2);

        assertGt(handler.ghostMilestonesCreated(), 0);
        assertGt(handler.ghostDeathmatchesCreated(), 0);
        assertGt(handler.ghostBets(), 0);
        assertGt(handler.ghostCheckpoints(), 0);
        assertGt(handler.ghostChallenges(), 0);
        assertGt(handler.ghostStartSamples(), 0);
        assertGt(handler.ghostEndSamples(), 0);
        assertGt(handler.ghostResolutions(), 0);
        assertGt(handler.ghostClaims(), 0);
        assertGt(handler.ghostPartnerClaims(), 0);

        invariant_predictSolvency();
        invariant_zeroOverclaim();
        invariant_graceRefundLiveness();
    }
}
