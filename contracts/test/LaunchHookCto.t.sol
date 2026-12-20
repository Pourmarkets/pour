// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {
    AssetConfig,
    PendingCtoTakeover,
    PoolConfig,
    SplitRecipient,
    VaultMode
} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {
    DummyRouter,
    DummyWHYPE,
    FlashDrainDustRouter,
    HookCreate2Deployer,
    MockLaunchFactory,
    TestSwapRouter
} from "./LaunchHook.t.sol";

/// @dev Callback-enabled ERC-20 quote attempting cross-function reentrancy into `vetoCtoTakeover` during claim flush.
contract ReentrantVetoQuoteERC20 is ERC20 {
    LaunchHook public hook;
    address public targetToken;
    bool public armed;
    bool public attempted;
    bool public blocked;
    bytes4 public revertSelector;

    constructor() ERC20("Reentrant Quote", "RQT") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(LaunchHook hook_, address targetToken_) external {
        hook = hook_;
        targetToken = targetToken_;
        armed = true;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (armed && !attempted && to == address(hook)) {
            attempted = true;
            try hook.vetoCtoTakeover(targetToken) {}
            catch (bytes memory reason) {
                blocked = true;
                if (reason.length >= 4) revertSelector = bytes4(reason);
            }
        }
    }
}

contract LaunchHookCtoTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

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
    MockLaunchFactory internal factory;
    TestSwapRouter internal swapRouter;
    FlashDrainDustRouter internal flashRouter;
    HookCreate2Deployer internal hookDeployer;
    DummyWHYPE internal whype;
    DummyRouter internal v3Router;

    address internal governance = makeAddr("governance");
    address internal keeper = makeAddr("keeper");
    address internal treasury = makeAddr("treasury");
    address internal oauthAttestor = makeAddr("oauthAttestor");
    address internal creator = makeAddr("creator");
    address internal oldDev2 = makeAddr("oldDev2");
    address internal ctoLead = makeAddr("ctoLead");
    address internal ctoPartner = makeAddr("ctoPartner");
    address internal marketing = makeAddr("marketing");
    address internal trader = makeAddr("trader");
    address internal outsider = makeAddr("outsider");

    uint256 internal saltNonce = 1;

    struct PoolFixture {
        address token;
        PoolKey key;
        PoolId poolId;
    }

    function setUp() public {
        vm.warp(1_700_000_000);

        poolManager = IPoolManager(deployCode("PoolManager.sol:PoolManager", abi.encode(address(this))));
        whype = new DummyWHYPE();
        v3Router = new DummyRouter();
        registry = new AssetRegistry(governance, address(poolManager), makeAddr("v3Factory"), address(whype));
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
        hookDeployer = new HookCreate2Deployer();
        swapRouter = new TestSwapRouter(poolManager);
        flashRouter = new FlashDrainDustRouter(poolManager);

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
        bytes32 salt;
        address predicted;
        for (uint256 i; i < 200_000; ++i) {
            salt = bytes32(i);
            predicted = hookDeployer.predict(salt, initCodeHash);
            if ((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) break;
        }
        require((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS, "SALT_NOT_FOUND");
        hook = LaunchHook(payable(hookDeployer.deploy(salt, creationCode)));

        factory = new MockLaunchFactory(poolManager, hook, dividendVault, address(memeImpl));

        hook.setLaunchFactoryOnce(address(factory));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        pourBuybackVault.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));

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
                minConvertAmount: 0.1 ether,
                maxClipQuote: 10 ether,
                twapPool: address(0),
                v3FeeTier: 3000
            })
        );

        vm.deal(trader, 500 ether);
    }

    function _launchMode(VaultMode mode, SplitRecipient[] memory splits, address rewardAsset, bytes32 handleHash)
        internal
        returns (PoolFixture memory fx)
    {
        bytes32 baseSalt = keccak256(abi.encode("cto", saltNonce++));
        fx.token = factory.deployCloneWithOrder(baseSalt, address(0), false);
        fx.key = PoolKey({
            currency0: Currency.wrap(address(0)),
            currency1: Currency.wrap(fx.token),
            fee: 0,
            tickSpacing: 60,
            hooks: hook
        });
        fx.poolId = fx.key.toId();

        PoolConfig memory cfg = PoolConfig({
            token: fx.token,
            quoteAsset: address(0),
            creator: creator,
            launchedAt: 0,
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: mode,
            dividendRewardAsset: rewardAsset,
            xHandleHash: handleHash
        });

        bool regDiv =
            (mode == VaultMode.HARD_ASSET_DIVIDEND || mode == VaultMode.COMBO_50_50 || mode == VaultMode.POUR_SPLIT);
        factory.launchPool(
            fx.token, fx.key, cfg, splits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, regDiv
        );
    }

    function _defaultOldSplits() internal view returns (SplitRecipient[] memory s) {
        s = new SplitRecipient[](2);
        s[0] = SplitRecipient({account: creator, bps: 7000});
        s[1] = SplitRecipient({account: oldDev2, bps: 3000});
    }

    function _defaultNewSplits() internal view returns (SplitRecipient[] memory s) {
        s = new SplitRecipient[](2);
        s[0] = SplitRecipient({account: ctoLead, bps: 6000});
        s[1] = SplitRecipient({account: ctoPartner, bps: 4000});
    }

    function _swapBuy(PoolKey memory key, uint256 amountIn) internal {
        vm.prank(trader, trader);
        swapRouter.swap{value: amountIn}(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -int256(amountIn), sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
    }

    function test_propose_reverts_when_token_younger_than_7_days() public {
        assertEq(hook.CTO_MIN_TOKEN_AGE(), 7 days);
        assertEq(hook.CTO_TAKEOVER_TIMELOCK(), 48 hours);
        assertEq(hook.CTO_VETO_COOLDOWN(), 14 days);
        assertEq(hook.MAX_ACTIVE_CTO_PROPOSALS(), 3);

        PoolFixture memory fx = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        uint256 launchedAt = block.timestamp;
        SplitRecipient[] memory newSplits = _defaultNewSplits();

        // Unregistered token reverts PoolNotAuthorized.
        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        hook.proposeCtoTakeover(makeAddr("unregistered"), ctoLead, newSplits);

        // Non-governance reverts Unauthorized.
        vm.prank(outsider);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        // Too early at t = 0 and t = 7 days - 1.
        vm.prank(governance);
        vm.expectRevert(PourErrors.CtoTooEarly.selector);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        vm.warp(launchedAt + 7 days - 1);
        vm.prank(governance);
        vm.expectRevert(PourErrors.CtoTooEarly.selector);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        // Succeeds at exact 7-day boundary.
        vm.warp(launchedAt + 7 days);
        uint40 expectedExec = uint40(block.timestamp + 48 hours);
        vm.expectEmit(true, true, true, true, address(hook));
        emit LaunchHook.CtoTakeoverProposed(fx.poolId, fx.token, creator, ctoLead, expectedExec, newSplits);

        vm.prank(governance);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        (PendingCtoTakeover memory proposal, SplitRecipient[] memory splits, uint40 cooldownUntil) =
            hook.getPendingCtoTakeover(fx.token);
        assertTrue(proposal.active);
        assertEq(proposal.proposedLead, ctoLead);
        assertEq(proposal.proposedAt, uint40(block.timestamp));
        assertEq(proposal.executableAt, expectedExec);
        assertEq(cooldownUntil, 0);
        assertEq(splits.length, 2);
        assertEq(splits[0].account, ctoLead);
        assertEq(splits[0].bps, 6000);
        assertEq(splits[1].account, ctoPartner);
        assertEq(splits[1].bps, 4000);
        assertEq(hook.activeCtoProposalCount(), 1);
    }

    function test_propose_reverts_for_pour_split_mode_5() public {
        SplitRecipient[] memory pourSplits = new SplitRecipient[](2);
        pourSplits[0] = SplitRecipient({account: marketing, bps: 1500});
        pourSplits[1] = SplitRecipient({account: treasury, bps: 1500});

        ReentrantVetoQuoteERC20 kntq = new ReentrantVetoQuoteERC20();
        address kntqAddr = address(kntq);
        address token = factory.deployCloneWithOrder(bytes32("cto-pour-split"), kntqAddr, false);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(kntqAddr),
            currency1: Currency.wrap(token),
            fee: 0,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        PoolConfig memory cfg = PoolConfig({
            token: token,
            quoteAsset: kntqAddr,
            creator: creator,
            launchedAt: 0,
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: kntqAddr,
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            token, key, cfg, pourSplits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, true
        );
        vm.warp(block.timestamp + 7 days);

        vm.prank(governance);
        vm.expectRevert(PourErrors.InvalidVaultMode.selector);
        hook.proposeCtoTakeover(token, ctoLead, new SplitRecipient[](0));
    }

    function test_propose_reverts_for_same_creator_or_zero_lead() public {
        PoolFixture memory fxTeam = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        PoolFixture memory fxDiv =
            _launchMode(VaultMode.HARD_ASSET_DIVIDEND, new SplitRecipient[](0), address(0), bytes32(0));
        PoolFixture memory fxSocial =
            _launchMode(VaultMode.X_HANDLE_SOCIAL, new SplitRecipient[](0), address(0), keccak256("alice"));
        PoolFixture memory fxCombo =
            _launchMode(VaultMode.COMBO_50_50, new SplitRecipient[](0), address(0), keccak256("bob"));
        PoolFixture memory fxBurn = _launchMode(VaultMode.BUYBACK_BURN, new SplitRecipient[](0), address(0), bytes32(0));

        vm.warp(block.timestamp + 7 days);

        SplitRecipient[] memory empty = new SplitRecipient[](0);
        SplitRecipient[] memory newSplits = _defaultNewSplits();

        vm.startPrank(governance);
        // Zero lead rejected on both Mode 4 and Mode 0.
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        hook.proposeCtoTakeover(fxTeam.token, address(0), newSplits);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        hook.proposeCtoTakeover(fxDiv.token, address(0), empty);

        // Same creator unconditionally rejected across all modes 0-4.
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxDiv.token, creator, empty);
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxSocial.token, creator, empty);
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxCombo.token, creator, empty);
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxBurn.token, creator, empty);
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxTeam.token, creator, newSplits);
        vm.stopPrank();
    }

    function test_propose_reverts_when_non_team_mode_passes_splits_or_mode4_invalid_splits() public {
        PoolFixture memory fxTeam = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        PoolFixture memory fxDiv =
            _launchMode(VaultMode.HARD_ASSET_DIVIDEND, new SplitRecipient[](0), address(0), bytes32(0));
        PoolFixture memory fxSocial =
            _launchMode(VaultMode.X_HANDLE_SOCIAL, new SplitRecipient[](0), address(0), keccak256("social"));
        PoolFixture memory fxCombo =
            _launchMode(VaultMode.COMBO_50_50, new SplitRecipient[](0), address(0), keccak256("combo"));
        PoolFixture memory fxBurn = _launchMode(VaultMode.BUYBACK_BURN, new SplitRecipient[](0), address(0), bytes32(0));

        vm.warp(block.timestamp + 7 days);

        SplitRecipient[] memory oneSplit = new SplitRecipient[](1);
        oneSplit[0] = SplitRecipient({account: ctoLead, bps: 10_000});

        vm.startPrank(governance);
        // Modes 0-3 must pass empty splits.
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxDiv.token, ctoLead, oneSplit);
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxSocial.token, ctoLead, oneSplit);
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxCombo.token, ctoLead, oneSplit);
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxBurn.token, ctoLead, oneSplit);

        // Mode 4: empty splits.
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        hook.proposeCtoTakeover(fxTeam.token, ctoLead, new SplitRecipient[](0));

        // Mode 4: 6 splits (> max 5).
        SplitRecipient[] memory sixSplits = new SplitRecipient[](6);
        for (uint256 i; i < 6; ++i) {
            sixSplits[i] = SplitRecipient({account: address(uint160(0x100 + i)), bps: i < 5 ? 1666 : 1670});
        }
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        hook.proposeCtoTakeover(fxTeam.token, ctoLead, sixSplits);

        // Mode 4: duplicate wallet.
        SplitRecipient[] memory dupSplits = new SplitRecipient[](2);
        dupSplits[0] = SplitRecipient({account: ctoLead, bps: 5000});
        dupSplits[1] = SplitRecipient({account: ctoLead, bps: 5000});
        vm.expectRevert(PourErrors.InvalidTeamSplit.selector);
        hook.proposeCtoTakeover(fxTeam.token, ctoLead, dupSplits);

        // Mode 4: zero address recipient.
        SplitRecipient[] memory zeroSplits = new SplitRecipient[](2);
        zeroSplits[0] = SplitRecipient({account: ctoLead, bps: 5000});
        zeroSplits[1] = SplitRecipient({account: address(0), bps: 5000});
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        hook.proposeCtoTakeover(fxTeam.token, ctoLead, zeroSplits);

        // Mode 4: zero bps entry.
        SplitRecipient[] memory zeroBps = new SplitRecipient[](2);
        zeroBps[0] = SplitRecipient({account: ctoLead, bps: 10_000});
        zeroBps[1] = SplitRecipient({account: ctoPartner, bps: 0});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        hook.proposeCtoTakeover(fxTeam.token, ctoLead, zeroBps);

        // Mode 4: sum != 10_000.
        SplitRecipient[] memory badSum = new SplitRecipient[](2);
        badSum[0] = SplitRecipient({account: ctoLead, bps: 5000});
        badSum[1] = SplitRecipient({account: ctoPartner, bps: 4999});
        vm.expectRevert(PourErrors.InvalidSplitBps.selector);
        hook.proposeCtoTakeover(fxTeam.token, ctoLead, badSum);

        // Mode 4: 5 unique wallets summing to 10_000 succeeds.
        SplitRecipient[] memory fiveSplits = new SplitRecipient[](5);
        for (uint256 i; i < 5; ++i) {
            fiveSplits[i] = SplitRecipient({account: address(uint160(0x200 + i)), bps: 2000});
        }
        hook.proposeCtoTakeover(fxTeam.token, ctoLead, fiveSplits);
        vm.stopPrank();

        (, SplitRecipient[] memory stored,) = hook.getPendingCtoTakeover(fxTeam.token);
        assertEq(stored.length, 5);
    }

    function test_propose_enforces_max_3_active_proposals_and_decrements_on_veto_cancel_execute() public {
        PoolFixture memory p1 = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        PoolFixture memory p2 = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        PoolFixture memory p3 = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        PoolFixture memory p4 = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        SplitRecipient[] memory newSplits = _defaultNewSplits();

        vm.warp(block.timestamp + 7 days);

        vm.startPrank(governance);
        hook.proposeCtoTakeover(p1.token, ctoLead, newSplits);
        hook.proposeCtoTakeover(p2.token, ctoLead, newSplits);
        hook.proposeCtoTakeover(p3.token, ctoLead, newSplits);
        assertEq(hook.activeCtoProposalCount(), 3);

        // Duplicate active proposal on p1 reverts CtoAlreadyPending.
        vm.expectRevert(PourErrors.CtoAlreadyPending.selector);
        hook.proposeCtoTakeover(p1.token, ctoPartner, newSplits);

        // 4th distinct pool reverts CtoProposalLimitReached.
        vm.expectRevert(PourErrors.CtoProposalLimitReached.selector);
        hook.proposeCtoTakeover(p4.token, ctoLead, newSplits);
        vm.stopPrank();

        // Veto frees a slot.
        vm.prank(creator);
        hook.vetoCtoTakeover(p1.token);
        assertEq(hook.activeCtoProposalCount(), 2);

        vm.prank(governance);
        hook.proposeCtoTakeover(p4.token, ctoLead, newSplits);
        assertEq(hook.activeCtoProposalCount(), 3);

        // Cancel frees a slot.
        vm.prank(governance);
        hook.cancelCtoTakeover(p2.token);
        assertEq(hook.activeCtoProposalCount(), 2);

        vm.prank(governance);
        hook.proposeCtoTakeover(p2.token, ctoLead, newSplits);
        assertEq(hook.activeCtoProposalCount(), 3);

        // Execute frees a slot.
        skip(48 hours);
        vm.prank(governance);
        hook.executeCtoTakeover(p3.token);
        assertEq(hook.activeCtoProposalCount(), 2);

        // Drain remaining 2 cleanly and run one more full cycle verifying zero count drift.
        vm.prank(governance);
        hook.cancelCtoTakeover(p2.token);
        vm.prank(governance);
        hook.executeCtoTakeover(p4.token);
        assertEq(hook.activeCtoProposalCount(), 0);

        skip(14 days);
        vm.prank(governance);
        hook.proposeCtoTakeover(p1.token, ctoLead, newSplits);
        assertEq(hook.activeCtoProposalCount(), 1);
        skip(48 hours);
        vm.prank(governance);
        hook.executeCtoTakeover(p1.token);
        assertEq(hook.activeCtoProposalCount(), 0);
    }

    function test_creator_veto_cancels_proposal_and_enforces_14_day_cooldown() public {
        PoolFixture memory fx = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        SplitRecipient[] memory newSplits = _defaultNewSplits();
        vm.warp(block.timestamp + 7 days);

        // Unregistered / no pending checks.
        vm.prank(creator);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        hook.vetoCtoTakeover(makeAddr("missing"));

        vm.prank(creator);
        vm.expectRevert(PourErrors.NoPendingCto.selector);
        hook.vetoCtoTakeover(fx.token);

        vm.prank(governance);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        // Non-creators cannot veto.
        vm.prank(governance);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.vetoCtoTakeover(fx.token);
        vm.prank(ctoLead);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.vetoCtoTakeover(fx.token);
        vm.prank(outsider);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.vetoCtoTakeover(fx.token);

        uint40 expectedCooldown = uint40(block.timestamp + 14 days);
        vm.expectEmit(true, true, true, true, address(hook));
        emit LaunchHook.CtoTakeoverVetoed(fx.poolId, fx.token, creator, expectedCooldown);

        vm.prank(creator);
        hook.vetoCtoTakeover(fx.token);

        (PendingCtoTakeover memory proposal, SplitRecipient[] memory splits, uint40 cooldownUntil) =
            hook.getPendingCtoTakeover(fx.token);
        assertFalse(proposal.active);
        assertEq(proposal.proposedLead, address(0));
        assertEq(splits.length, 0);
        assertEq(cooldownUntil, expectedCooldown);
        assertEq(hook.ctoVetoCooldownUntil(fx.poolId), expectedCooldown);
        assertEq(hook.activeCtoProposalCount(), 0);

        // Re-propose blocked until exact 14-day boundary.
        vm.warp(expectedCooldown - 1);
        vm.prank(governance);
        vm.expectRevert(PourErrors.CtoVetoCooldownActive.selector);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        vm.warp(expectedCooldown);
        vm.prank(governance);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);
        assertEq(hook.activeCtoProposalCount(), 1);
    }

    function test_governance_cancel_clears_without_cooldown_and_allows_repropose() public {
        PoolFixture memory fx = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        SplitRecipient[] memory newSplits = _defaultNewSplits();
        vm.warp(block.timestamp + 7 days);

        vm.prank(outsider);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.cancelCtoTakeover(fx.token);

        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        hook.cancelCtoTakeover(makeAddr("missing"));

        vm.prank(governance);
        vm.expectRevert(PourErrors.NoPendingCto.selector);
        hook.cancelCtoTakeover(fx.token);

        vm.prank(governance);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        vm.expectEmit(true, true, true, true, address(hook));
        emit LaunchHook.CtoTakeoverCancelled(fx.poolId, fx.token, ctoLead);

        vm.prank(governance);
        hook.cancelCtoTakeover(fx.token);

        (PendingCtoTakeover memory proposal, SplitRecipient[] memory splits, uint40 cooldownUntil) =
            hook.getPendingCtoTakeover(fx.token);
        assertFalse(proposal.active);
        assertEq(splits.length, 0);
        assertEq(cooldownUntil, 0);
        assertEq(hook.activeCtoProposalCount(), 0);

        // Immediately re-propose with corrected splits succeeds.
        SplitRecipient[] memory fixedSplits = new SplitRecipient[](2);
        fixedSplits[0] = SplitRecipient({account: ctoLead, bps: 8000});
        fixedSplits[1] = SplitRecipient({account: ctoPartner, bps: 2000});
        vm.prank(governance);
        hook.proposeCtoTakeover(fx.token, ctoLead, fixedSplits);

        (, SplitRecipient[] memory stored,) = hook.getPendingCtoTakeover(fx.token);
        assertEq(stored[0].bps, 8000);
        assertEq(stored[1].bps, 2000);
    }

    function test_execute_mode4_flushes_pre_cto_deferred_fees_to_old_splits_and_routes_post_cto_fees_to_new_splits()
        public
    {
        PoolFixture memory fx = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        uint256 launchedAt = vm.getBlockTimestamp();
        SplitRecipient[] memory newSplits = _defaultNewSplits();

        // Prime swap with flush so old teamClaimable is settled and PoolManager holds physical ETH.
        _swapBuy(fx.key, 5 ether);
        if (hook.pendingPoolCreatorFees(fx.poolId) > 0) {
            hook.flushPoolCreatorFees(fx.poolId);
        }
        uint256 old1Settled = hook.teamClaimable(creator, address(0));
        uint256 old2Settled = hook.teamClaimable(oldDev2, address(0));
        assertGt(old1Settled, 0);
        assertGt(old2Settled, 0);

        // 2. Force ERC-6909 deferred creator fee via FlashDrainDustRouter (stays unflushed until execute).
        vm.prank(trader, trader);
        flashRouter.runDustAttack{value: 2 ether}(fx.key, 1 ether, 2);
        uint256 deferredCreatorFee = hook.pendingPoolCreatorFees(fx.poolId);
        assertGt(deferredCreatorFee, 0, "expected deferred pre-CTO creator fees");

        // 3. Warp 7 days and propose CTO.
        skip(7 days);
        vm.prank(governance);
        hook.proposeCtoTakeover(fx.token, ctoLead, newSplits);

        // Auth, missing pool, no pending, and timelock checks.
        vm.prank(outsider);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.executeCtoTakeover(fx.token);

        vm.prank(governance);
        vm.expectRevert(PourErrors.PoolNotAuthorized.selector);
        hook.executeCtoTakeover(makeAddr("missing"));

        skip(48 hours - 1);
        vm.prank(governance);
        vm.expectRevert(PourErrors.TimelockNotElapsed.selector);
        hook.executeCtoTakeover(fx.token);

        // 4. Execute at exact 48h timelock expiry.
        skip(1);
        vm.expectEmit(true, true, true, true, address(hook));
        emit LaunchHook.CtoTakeoverExecuted(fx.poolId, fx.token, creator, ctoLead, newSplits);

        vm.prank(governance);
        hook.executeCtoTakeover(fx.token);

        // Deferred pre-CTO fee was flushed to OLD splits, NOT new splits!
        assertEq(hook.pendingPoolCreatorFees(fx.poolId), 0);
        uint256 expectedOld2Delta = (deferredCreatorFee * 3000) / 10_000;
        uint256 expectedOld1Delta = deferredCreatorFee - expectedOld2Delta;
        assertEq(hook.teamClaimable(creator, address(0)) - old1Settled, expectedOld1Delta);
        assertEq(hook.teamClaimable(oldDev2, address(0)) - old2Settled, expectedOld2Delta);
        assertEq(hook.teamClaimable(ctoLead, address(0)), 0);
        assertEq(hook.teamClaimable(ctoPartner, address(0)), 0);

        // Config updated: creator transferred, isCto = true, splits replaced, proposal cleared.
        (,, address activeCreator, uint40 cfgLaunchedAt,,,, bool isCto,,,,) = hook.poolConfigs(fx.poolId);
        assertEq(activeCreator, ctoLead);
        assertEq(cfgLaunchedAt, uint40(launchedAt));
        assertTrue(isCto);
        assertGe(vm.getBlockTimestamp(), uint256(cfgLaunchedAt) + hook.CTO_BOOST_DURATION());
        assertEq(hook.activeCtoProposalCount(), 0);

        (PendingCtoTakeover memory afterProp, SplitRecipient[] memory afterPendingSplits,) =
            hook.getPendingCtoTakeover(fx.token);
        assertFalse(afterProp.active);
        assertEq(afterPendingSplits.length, 0);

        SplitRecipient[] memory liveSplits = hook.getTeamSplits(fx.poolId);
        assertEq(liveSplits.length, 2);
        assertEq(liveSplits[0].account, ctoLead);
        assertEq(liveSplits[0].bps, 6000);
        assertEq(liveSplits[1].account, ctoPartner);
        assertEq(liveSplits[1].bps, 4000);

        // 5. Post-CTO swap routes creator fee to new CTO splits only, never old devs.
        uint256 old1PrePostSwap = hook.teamClaimable(creator, address(0));
        uint256 old2PrePostSwap = hook.teamClaimable(oldDev2, address(0));
        _swapBuy(fx.key, 5 ether);
        if (hook.pendingPoolCreatorFees(fx.poolId) > 0) hook.flushPoolCreatorFees(fx.poolId);
        assertEq(hook.teamClaimable(creator, address(0)), old1PrePostSwap);
        assertEq(hook.teamClaimable(oldDev2, address(0)), old2PrePostSwap);
        uint256 new1Post = hook.teamClaimable(ctoLead, address(0));
        uint256 new2Post = hook.teamClaimable(ctoPartner, address(0));
        assertGt(new1Post, 0);
        assertGt(new2Post, 0);
        assertApproxEqAbs(new1Post * 4000, new2Post * 6000, 10_000);

        // 6. Old creator lost fee authority; new CTO lead gained lowerTotalFee and vetoCtoTakeover.
        vm.prank(creator);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.lowerTotalFee(PoolId.unwrap(fx.poolId), 100);

        vm.prank(ctoLead);
        hook.lowerTotalFee(PoolId.unwrap(fx.poolId), 100);

        // New lead can veto a future proposal.
        SplitRecipient[] memory thirdSplits = new SplitRecipient[](1);
        thirdSplits[0] = SplitRecipient({account: outsider, bps: 10_000});
        vm.prank(governance);
        hook.proposeCtoTakeover(fx.token, outsider, thirdSplits);

        vm.prank(creator);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        hook.vetoCtoTakeover(fx.token);

        vm.prank(ctoLead);
        hook.vetoCtoTakeover(fx.token);
        assertEq(hook.activeCtoProposalCount(), 0);
    }

    function test_execute_mode0_to_3_transfers_creator_without_altering_dividend_social_or_burn_routing() public {
        bytes32 handleSocial = keccak256("social_mode");
        bytes32 handleCombo = keccak256("combo_mode");
        SplitRecipient[] memory empty = new SplitRecipient[](0);

        PoolFixture memory fxDiv = _launchMode(VaultMode.HARD_ASSET_DIVIDEND, empty, address(0), bytes32(0));
        PoolFixture memory fxSocial = _launchMode(VaultMode.X_HANDLE_SOCIAL, empty, address(0), handleSocial);
        PoolFixture memory fxCombo = _launchMode(VaultMode.COMBO_50_50, empty, address(0), handleCombo);
        PoolFixture memory fxBurn = _launchMode(VaultMode.BUYBACK_BURN, empty, address(0), bytes32(0));

        skip(7 days);

        // Execute Modes 0, 1, 2 first (respecting MAX_ACTIVE_CTO_PROPOSALS = 3).
        vm.startPrank(governance);
        hook.proposeCtoTakeover(fxDiv.token, ctoLead, empty);
        hook.proposeCtoTakeover(fxSocial.token, ctoLead, empty);
        hook.proposeCtoTakeover(fxCombo.token, ctoLead, empty);
        vm.stopPrank();

        skip(48 hours);
        vm.startPrank(governance);
        hook.executeCtoTakeover(fxDiv.token);
        hook.executeCtoTakeover(fxSocial.token);
        hook.executeCtoTakeover(fxCombo.token);
        hook.proposeCtoTakeover(fxBurn.token, ctoLead, empty);
        vm.stopPrank();

        skip(48 hours);
        vm.prank(governance);
        hook.executeCtoTakeover(fxBurn.token);

        // Verify config mutations & preserved routing targets.
        (,, address c0,,,,, bool isCto0,, VaultMode m0, address rew0,) = hook.poolConfigs(fxDiv.poolId);
        (,, address c1,,,,, bool isCto1,, VaultMode m1,, bytes32 h1) = hook.poolConfigs(fxSocial.poolId);
        (,, address c2,,,,, bool isCto2,, VaultMode m2, address rew2, bytes32 h2) = hook.poolConfigs(fxCombo.poolId);
        (,, address c3,,,,, bool isCto3,, VaultMode m3,,) = hook.poolConfigs(fxBurn.poolId);

        assertEq(c0, ctoLead);
        assertTrue(isCto0);
        assertEq(uint8(m0), uint8(VaultMode.HARD_ASSET_DIVIDEND));
        assertEq(rew0, address(0));

        assertEq(c1, ctoLead);
        assertTrue(isCto1);
        assertEq(uint8(m1), uint8(VaultMode.X_HANDLE_SOCIAL));
        assertEq(h1, handleSocial);

        assertEq(c2, ctoLead);
        assertTrue(isCto2);
        assertEq(uint8(m2), uint8(VaultMode.COMBO_50_50));
        assertEq(rew2, address(0));
        assertEq(h2, handleCombo);

        assertEq(c3, ctoLead);
        assertTrue(isCto3);
        assertEq(uint8(m3), uint8(VaultMode.BUYBACK_BURN));

        // Verify post-CTO swaps route identically to original vaults and never to teamClaimable[ctoLead].
        _swapBuy(fxDiv.key, 4 ether);
        if (hook.pendingPoolCreatorFees(fxDiv.poolId) > 0) hook.flushPoolCreatorFees(fxDiv.poolId);
        (,,,, uint256 divPending,,,,,) = dividendVault.tokenStates(fxDiv.token);
        assertGt(divPending, 0);

        _swapBuy(fxSocial.key, 4 ether);
        if (hook.pendingPoolCreatorFees(fxSocial.poolId) > 0) hook.flushPoolCreatorFees(fxSocial.poolId);
        assertGt(socialFeeVault.unclaimed(fxSocial.token, handleSocial, address(0)), 0);

        _swapBuy(fxCombo.key, 4 ether);
        if (hook.pendingPoolCreatorFees(fxCombo.poolId) > 0) hook.flushPoolCreatorFees(fxCombo.poolId);
        (,,,, uint256 comboDivPending,,,,,) = dividendVault.tokenStates(fxCombo.token);
        assertGt(comboDivPending, 0);
        assertGt(socialFeeVault.unclaimed(fxCombo.token, handleCombo, address(0)), 0);

        _swapBuy(fxBurn.key, 4 ether);
        if (hook.pendingPoolCreatorFees(fxBurn.poolId) > 0) hook.flushPoolCreatorFees(fxBurn.poolId);
        assertGt(hook.tokenBuybackPending(fxBurn.token, address(0)), 0);

        assertEq(hook.teamClaimable(ctoLead, address(0)), 0);

        // New CTO lead controls lowerTotalFee on all four modes.
        vm.startPrank(ctoLead);
        hook.lowerTotalFee(PoolId.unwrap(fxDiv.poolId), 100);
        hook.lowerTotalFee(PoolId.unwrap(fxSocial.poolId), 100);
        hook.lowerTotalFee(PoolId.unwrap(fxCombo.poolId), 100);
        hook.lowerTotalFee(PoolId.unwrap(fxBurn.poolId), 100);
        vm.stopPrank();
    }

    function test_storage_layout_isolation_across_cto_lifecycle() public {
        PoolFixture memory poolA = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));
        PoolFixture memory poolB = _launchMode(VaultMode.TEAM_CTO_SPLIT, _defaultOldSplits(), address(0), bytes32(0));

        _swapBuy(poolA.key, 3 ether);
        _swapBuy(poolB.key, 3 ether);
        // Settle any deferred creator fee from the initial swap so executeCtoTakeover leaves teamClaimable untouched.
        if (hook.pendingPoolCreatorFees(poolA.poolId) > 0) hook.flushPoolCreatorFees(poolA.poolId);
        if (hook.pendingPoolCreatorFees(poolB.poolId) > 0) hook.flushPoolCreatorFees(poolB.poolId);

        // Record exact raw storage slots backing poolB, poolA identity/key, and old teamClaimable balances.
        vm.record();
        hook.poolConfigs(poolB.poolId);
        hook.poolKeys(poolB.poolId);
        hook.poolAuthorized(poolB.poolId);
        hook.tokenToPoolId(poolB.token);
        hook.getTeamSplits(poolB.poolId);
        hook.teamClaimable(creator, address(0));
        hook.teamClaimable(oldDev2, address(0));
        hook.poolKeys(poolA.poolId);
        hook.poolAuthorized(poolA.poolId);
        hook.tokenToPoolId(poolA.token);
        (bytes32[] memory watchedSlots,) = vm.accesses(address(hook));

        bytes32[] memory beforeVals = new bytes32[](watchedSlots.length);
        for (uint256 i; i < watchedSlots.length; ++i) {
            beforeVals[i] = vm.load(address(hook), watchedSlots[i]);
        }

        // Snapshot poolA immutable config fields (creator and isCto are the only mutated fields on execute).
        (
            address aTok,
            address aQuote,,
            uint40 aLaunched,
            uint16 aFee,
            bool aFeeLocked,
            bool aAntiSniper,,
            bool aIsC0,
            VaultMode aMode,
            address aRew,
            bytes32 aHandle
        ) = hook.poolConfigs(poolA.poolId);

        SplitRecipient[] memory newSplits = _defaultNewSplits();
        skip(7 days);

        // Full lifecycle: propose -> veto -> 14d cooldown -> propose -> cancel -> propose -> 48h -> execute.
        vm.prank(governance);
        hook.proposeCtoTakeover(poolA.token, ctoLead, newSplits);

        vm.prank(creator);
        hook.vetoCtoTakeover(poolA.token);

        skip(14 days);
        vm.prank(governance);
        hook.proposeCtoTakeover(poolA.token, ctoLead, newSplits);

        vm.prank(governance);
        hook.cancelCtoTakeover(poolA.token);

        vm.prank(governance);
        hook.proposeCtoTakeover(poolA.token, ctoLead, newSplits);

        skip(48 hours);
        vm.prank(governance);
        hook.executeCtoTakeover(poolA.token);

        // Assert every single watched raw storage slot is bit-identical.
        for (uint256 i; i < watchedSlots.length; ++i) {
            assertEq(vm.load(address(hook), watchedSlots[i]), beforeVals[i], "unrelated storage slot mutated");
        }

        // Assert immutable fields on poolA config were untouched while creator/isCto updated.
        (
            address aTokAfter,
            address aQuoteAfter,
            address aCreatorAfter,
            uint40 aLaunchedAfter,
            uint16 aFeeAfter,
            bool aFeeLockedAfter,
            bool aAntiSniperAfter,
            bool aIsCtoAfter,
            bool aIsC0After,
            VaultMode aModeAfter,
            address aRewAfter,
            bytes32 aHandleAfter
        ) = hook.poolConfigs(poolA.poolId);
        assertEq(aTokAfter, aTok);
        assertEq(aQuoteAfter, aQuote);
        assertEq(aCreatorAfter, ctoLead);
        assertEq(aLaunchedAfter, aLaunched);
        assertEq(aFeeAfter, aFee);
        assertEq(aFeeLockedAfter, aFeeLocked);
        assertEq(aAntiSniperAfter, aAntiSniper);
        assertTrue(aIsCtoAfter);
        assertEq(aIsC0After, aIsC0);
        assertEq(uint8(aModeAfter), uint8(aMode));
        assertEq(aRewAfter, aRew);
        assertEq(aHandleAfter, aHandle);
    }

    function test_execute_blocks_reentrant_veto_during_erc20_claim_redemption() public {
        ReentrantVetoQuoteERC20 quote = new ReentrantVetoQuoteERC20();
        address quoteAddr = address(quote);
        vm.prank(governance);
        registry.setAssetConfig(
            quoteAddr,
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

        address token = factory.deployCloneWithOrder(keccak256("reentrant-cto"), quoteAddr, false);
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(quoteAddr), currency1: Currency.wrap(token), fee: 0, tickSpacing: 60, hooks: hook
        });
        PoolId poolId = key.toId();

        SplitRecipient[] memory oldSplits = new SplitRecipient[](1);
        oldSplits[0] = SplitRecipient({account: quoteAddr, bps: 10_000});
        PoolConfig memory cfg = PoolConfig({
            token: token,
            quoteAsset: quoteAddr,
            creator: quoteAddr,
            launchedAt: 0,
            totalFeeBps: 200,
            feeLocked: false,
            antiSniperEnabled: false,
            isCto: false,
            tokenIsCurrency0: false,
            vaultMode: VaultMode.TEAM_CTO_SPLIT,
            dividendRewardAsset: address(0),
            xHandleHash: bytes32(0)
        });
        factory.launchPool(
            token, key, cfg, oldSplits, TickMath.getSqrtPriceAtTick(60_000), 0, 60_000, 10_000_000e18, false
        );

        // First swap on empty PoolManager balance mints ERC-6909 deferred creator fee.
        quote.mint(trader, 5 ether);
        vm.startPrank(trader, trader);
        quote.approve(address(swapRouter), 5 ether);
        swapRouter.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: true, amountSpecified: -int256(5 ether), sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
            }),
            ""
        );
        vm.stopPrank();
        uint256 deferred = hook.pendingPoolCreatorFees(poolId);
        assertGt(deferred, 0);

        skip(7 days);
        SplitRecipient[] memory newSplits = _defaultNewSplits();
        vm.prank(governance);
        hook.proposeCtoTakeover(token, ctoLead, newSplits);

        skip(48 hours);
        quote.arm(hook, token);

        vm.prank(governance);
        hook.executeCtoTakeover(token);

        assertTrue(quote.attempted(), "reentrancy callback did not fire");
        assertTrue(quote.blocked(), "reentrant vetoCtoTakeover must be blocked");
        assertEq(quote.revertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(hook.activeCtoProposalCount(), 0);
        assertEq(hook.pendingPoolCreatorFees(poolId), 0);
        assertEq(hook.teamClaimable(quoteAddr, quoteAddr), deferred);

        (,, address newCreator,,,,, bool isCto,,,,) = hook.poolConfigs(poolId);
        assertEq(newCreator, ctoLead);
        assertTrue(isCto);

        SplitRecipient[] memory liveSplits = hook.getTeamSplits(poolId);
        assertEq(liveSplits.length, 2);
        assertEq(liveSplits[0].account, ctoLead);
        assertEq(liveSplits[0].bps, 6000);
        assertEq(liveSplits[1].account, ctoPartner);
        assertEq(liveSplits[1].bps, 4000);
    }
}
