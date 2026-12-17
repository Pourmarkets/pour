// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract MockQuoteERC20 is ERC20 {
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

contract MockFeeOnTransferReferralERC20 is ERC20 {
    uint16 public immutable feeBps;

    constructor(uint16 feeBps_) ERC20("Fee Token", "FEE") {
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

contract ReentrantReferralReceiver {
    ReferralVault public immutable vault;
    address public targetAsset;
    bool public reentrySingleSucceeded;
    bool public reentryBatchSucceeded;
    bytes4 public singleRevertSelector;
    bytes4 public batchRevertSelector;
    uint256 public receiveCalls;

    constructor(ReferralVault vault_) {
        vault = vault_;
    }

    function attackSingle(address assetToReenter) external {
        targetAsset = assetToReenter;
        reentrySingleSucceeded = false;
        reentryBatchSucceeded = false;
        singleRevertSelector = bytes4(0);
        batchRevertSelector = bytes4(0);
        vault.claim(address(0));
    }

    function attackBatch(address[] calldata assets, address assetToReenter) external {
        targetAsset = assetToReenter;
        reentrySingleSucceeded = false;
        reentryBatchSucceeded = false;
        singleRevertSelector = bytes4(0);
        batchRevertSelector = bytes4(0);
        vault.claimBatch(assets);
    }

    receive() external payable {
        ++receiveCalls;
        try vault.claim(targetAsset) {
            reentrySingleSucceeded = true;
        } catch (bytes memory reason) {
            singleRevertSelector = bytes4(reason);
        }

        address[] memory batch = new address[](1);
        batch[0] = targetAsset;
        try vault.claimBatch(batch) {
            reentryBatchSucceeded = true;
        } catch (bytes memory reason) {
            batchRevertSelector = bytes4(reason);
        }
    }
}

contract RejectingReceiver {
    function claimNative(ReferralVault vault) external {
        vault.claim(address(0));
    }

    receive() external payable {
        revert("REJECT_NATIVE");
    }
}

contract ReferralVaultTest is Test {
    address internal constant DEPLOYER = address(0xD391);
    address internal constant HOOK = address(0x4004);
    address internal constant OTHER_HOOK = address(0x4005);
    address internal constant STRANGER = address(0xBAD);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);

    address internal constant NATIVE_HYPE = address(0);

    ReferralVault internal vault;
    MockQuoteERC20 internal usdc;
    MockQuoteERC20 internal eqspcx;

    function setUp() public {
        vm.prank(DEPLOYER);
        vault = new ReferralVault();

        usdc = new MockQuoteERC20("USD Coin", "USDC", 6);
        eqspcx = new MockQuoteERC20("SpaceX Equity", "EQSPCX", 18);

        vm.deal(HOOK, 100 ether);
        vm.deal(STRANGER, 10 ether);
        usdc.mint(HOOK, 1_000_000e6);
        eqspcx.mint(HOOK, 1_000_000e18);
    }

    function _wireHook() internal {
        vm.prank(DEPLOYER);
        vault.setHookOnce(HOOK);
    }

    function test_set_hook_once_only_deployer_and_immutable() public {
        assertEq(vault.deployer(), DEPLOYER);
        assertEq(vault.launchHook(), address(0));

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.setHookOnce(HOOK);

        vm.prank(DEPLOYER);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.setHookOnce(address(0));

        vm.prank(DEPLOYER);
        vm.expectEmit(true, false, false, false);
        emit ReferralVault.HookSet(HOOK);
        vault.setHookOnce(HOOK);

        assertEq(vault.launchHook(), HOOK);

        vm.prank(DEPLOYER);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.setHookOnce(OTHER_HOOK);

        vm.prank(DEPLOYER);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.setHookOnce(address(0));

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.setHookOnce(OTHER_HOOK);
    }

    function test_only_hook_can_credit_and_validates_inputs() public {
        // Unwired vault rejects credits, including from the zero address.
        vm.prank(HOOK);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.credit{value: 1 ether}(ALICE, NATIVE_HYPE, 1 ether);

        vm.deal(address(0), 1 ether);
        vm.prank(address(0));
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.credit{value: 1 ether}(ALICE, NATIVE_HYPE, 1 ether);

        _wireHook();

        // Non-hook caller rejected.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.credit{value: 1 ether}(ALICE, NATIVE_HYPE, 1 ether);

        // Zero referrer rejected.
        vm.prank(HOOK);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.credit{value: 1 ether}(address(0), NATIVE_HYPE, 1 ether);

        // Zero amount rejected for both native HYPE and ERC-20.
        vm.prank(HOOK);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        vault.credit(ALICE, NATIVE_HYPE, 0);

        vm.prank(HOOK);
        vm.expectRevert(PourErrors.ZeroAmount.selector);
        vault.credit(ALICE, address(usdc), 0);

        // Native HYPE msg.value mismatch (underpaid or overpaid) rejected.
        vm.prank(HOOK);
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.credit{value: 0.5 ether}(ALICE, NATIVE_HYPE, 1 ether);

        vm.prank(HOOK);
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.credit{value: 2 ether}(ALICE, NATIVE_HYPE, 1 ether);

        // ERC-20 credit with non-zero msg.value rejected.
        vm.startPrank(HOOK);
        usdc.approve(address(vault), 100e6);
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.credit{value: 1 wei}(ALICE, address(usdc), 100e6);

        // Valid native HYPE credit updates claimable and totalUnclaimed.
        vm.expectEmit(true, true, false, true);
        emit ReferralVault.ReferralCredited(ALICE, NATIVE_HYPE, 1.5 ether);
        vault.credit{value: 1.5 ether}(ALICE, NATIVE_HYPE, 1.5 ether);

        assertEq(vault.claimable(ALICE, NATIVE_HYPE), 1.5 ether);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 1.5 ether);
        assertEq(address(vault).balance, 1.5 ether);

        // Valid ERC-20 credit pulls exact tokens and updates accounting.
        vm.expectEmit(true, true, false, true);
        emit ReferralVault.ReferralCredited(ALICE, address(usdc), 100e6);
        vault.credit(ALICE, address(usdc), 100e6);
        vm.stopPrank();

        assertEq(vault.claimable(ALICE, address(usdc)), 100e6);
        assertEq(vault.totalUnclaimed(address(usdc)), 100e6);
        assertEq(usdc.balanceOf(address(vault)), 100e6);
    }

    function test_credit_and_claim_native_hype_and_erc20() public {
        _wireHook();

        vm.startPrank(HOOK);
        vault.credit{value: 1 ether}(ALICE, NATIVE_HYPE, 1 ether);
        vault.credit{value: 0.75 ether}(ALICE, NATIVE_HYPE, 0.75 ether);
        vault.credit{value: 2.25 ether}(BOB, NATIVE_HYPE, 2.25 ether);

        usdc.approve(address(vault), 600e6);
        vault.credit(ALICE, address(usdc), 250e6);
        vault.credit(BOB, address(usdc), 350e6);
        vm.stopPrank();

        assertEq(vault.claimable(ALICE, NATIVE_HYPE), 1.75 ether);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 4 ether);
        assertEq(vault.claimable(ALICE, address(usdc)), 250e6);
        assertEq(vault.totalUnclaimed(address(usdc)), 600e6);

        // Alice claims native HYPE.
        uint256 aliceHypeBefore = ALICE.balance;
        vm.prank(ALICE);
        vm.expectEmit(true, true, false, true);
        emit ReferralVault.ReferralClaimed(ALICE, NATIVE_HYPE, 1.75 ether);
        vault.claim(NATIVE_HYPE);

        assertEq(ALICE.balance - aliceHypeBefore, 1.75 ether);
        assertEq(vault.claimable(ALICE, NATIVE_HYPE), 0);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 2.25 ether);

        // Second native claim reverts.
        vm.prank(ALICE);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claim(NATIVE_HYPE);

        // Alice claims ERC-20 USDC.
        vm.prank(ALICE);
        vm.expectEmit(true, true, false, true);
        emit ReferralVault.ReferralClaimed(ALICE, address(usdc), 250e6);
        vault.claim(address(usdc));

        assertEq(usdc.balanceOf(ALICE), 250e6);
        assertEq(vault.claimable(ALICE, address(usdc)), 0);
        assertEq(vault.totalUnclaimed(address(usdc)), 350e6);

        // Second ERC-20 claim reverts.
        vm.prank(ALICE);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claim(address(usdc));

        // Bob claims remaining balances; totalUnclaimed returns to zero.
        uint256 bobHypeBefore = BOB.balance;
        vm.startPrank(BOB);
        vault.claim(NATIVE_HYPE);
        vault.claim(address(usdc));
        vm.stopPrank();

        assertEq(BOB.balance - bobHypeBefore, 2.25 ether);
        assertEq(usdc.balanceOf(BOB), 350e6);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 0);
        assertEq(vault.totalUnclaimed(address(usdc)), 0);
        assertEq(address(vault).balance, 0);
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    function test_claim_batch_skips_empty_and_reverts_when_all_zero() public {
        _wireHook();

        // Empty array reverts NothingToClaim.
        address[] memory emptyAssets = new address[](0);
        vm.prank(ALICE);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claimBatch(emptyAssets);

        // Non-empty array with all zero balances reverts NothingToClaim.
        address[] memory allAssets = new address[](3);
        allAssets[0] = NATIVE_HYPE;
        allAssets[1] = address(usdc);
        allAssets[2] = address(eqspcx);

        vm.prank(ALICE);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claimBatch(allAssets);

        // Credit Alice with HYPE, USDC, and EQSPCX.
        vm.startPrank(HOOK);
        vault.credit{value: 3 ether}(ALICE, NATIVE_HYPE, 3 ether);
        usdc.approve(address(vault), 420e6);
        vault.credit(ALICE, address(usdc), 420e6);
        eqspcx.approve(address(vault), 15e18);
        vault.credit(ALICE, address(eqspcx), 15e18);
        vm.stopPrank();

        // Batch includes an uncredited asset and duplicate entries; all are handled cleanly.
        address[] memory batch = new address[](6);
        batch[0] = address(0x9999);
        batch[1] = NATIVE_HYPE;
        batch[2] = address(usdc);
        batch[3] = NATIVE_HYPE;
        batch[4] = address(eqspcx);
        batch[5] = address(usdc);

        uint256 aliceHypeBefore = ALICE.balance;
        vm.prank(ALICE);
        vm.expectEmit(true, true, false, true);
        emit ReferralVault.ReferralClaimed(ALICE, NATIVE_HYPE, 3 ether);
        vm.expectEmit(true, true, false, true);
        emit ReferralVault.ReferralClaimed(ALICE, address(usdc), 420e6);
        vm.expectEmit(true, true, false, true);
        emit ReferralVault.ReferralClaimed(ALICE, address(eqspcx), 15e18);
        vault.claimBatch(batch);

        assertEq(ALICE.balance - aliceHypeBefore, 3 ether);
        assertEq(usdc.balanceOf(ALICE), 420e6);
        assertEq(eqspcx.balanceOf(ALICE), 15e18);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 0);
        assertEq(vault.totalUnclaimed(address(usdc)), 0);
        assertEq(vault.totalUnclaimed(address(eqspcx)), 0);

        // Repeating the batch now reverts NothingToClaim.
        vm.prank(ALICE);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claimBatch(batch);
    }

    function test_reentrant_receiver_cannot_double_claim_native_hype() public {
        _wireHook();

        ReentrantReferralReceiver attacker = new ReentrantReferralReceiver(vault);

        // Fund both attacker and Bob so the vault holds extra native HYPE that a reentrancy bug would drain.
        vm.startPrank(HOOK);
        vault.credit{value: 1 ether}(address(attacker), NATIVE_HYPE, 1 ether);
        vault.credit{value: 5 ether}(BOB, NATIVE_HYPE, 5 ether);
        vm.stopPrank();

        attacker.attackSingle(NATIVE_HYPE);

        assertEq(attacker.receiveCalls(), 1);
        assertFalse(attacker.reentrySingleSucceeded());
        assertFalse(attacker.reentryBatchSucceeded());
        assertEq(attacker.singleRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(attacker.batchRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(address(attacker).balance, 1 ether);
        assertEq(vault.claimable(address(attacker), NATIVE_HYPE), 0);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 5 ether);
        assertEq(address(vault).balance, 5 ether);

        // Also block reentrancy from inside claimBatch targeting a second credited asset.
        vm.startPrank(HOOK);
        vault.credit{value: 1 ether}(address(attacker), NATIVE_HYPE, 1 ether);
        usdc.approve(address(vault), 50e6);
        vault.credit(address(attacker), address(usdc), 50e6);
        vm.stopPrank();

        address[] memory assets = new address[](2);
        assets[0] = NATIVE_HYPE;
        assets[1] = address(usdc);
        attacker.attackBatch(assets, address(usdc));

        assertEq(attacker.receiveCalls(), 2);
        assertFalse(attacker.reentrySingleSucceeded());
        assertFalse(attacker.reentryBatchSucceeded());
        assertEq(attacker.singleRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(attacker.batchRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(address(attacker).balance, 2 ether);
        assertEq(usdc.balanceOf(address(attacker)), 50e6);
        assertEq(vault.totalUnclaimed(address(usdc)), 0);

        // Bob's 5 HYPE remains completely intact and claimable.
        uint256 bobBefore = BOB.balance;
        vm.prank(BOB);
        vault.claim(NATIVE_HYPE);
        assertEq(BOB.balance - bobBefore, 5 ether);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 0);
        assertEq(address(vault).balance, 0);
    }

    function test_claim_reverts_when_native_receiver_rejects_transfer() public {
        _wireHook();

        RejectingReceiver receiver = new RejectingReceiver();
        vm.prank(HOOK);
        vault.credit{value: 1 ether}(address(receiver), NATIVE_HYPE, 1 ether);

        vm.expectRevert(PourErrors.NativeTransferFailed.selector);
        receiver.claimNative(vault);

        assertEq(vault.claimable(address(receiver), NATIVE_HYPE), 1 ether);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 1 ether);
        assertEq(address(vault).balance, 1 ether);
    }

    function testFuzz_credit_and_claim_preserves_accounting(uint96 aliceAmount, uint96 bobAmount) public {
        aliceAmount = uint96(bound(aliceAmount, 1, 10 ether));
        bobAmount = uint96(bound(bobAmount, 1, 10 ether));

        _wireHook();

        vm.deal(HOOK, uint256(aliceAmount) + uint256(bobAmount));
        usdc.mint(HOOK, uint256(aliceAmount) + uint256(bobAmount));

        vm.startPrank(HOOK);
        vault.credit{value: aliceAmount}(ALICE, NATIVE_HYPE, aliceAmount);
        vault.credit{value: bobAmount}(BOB, NATIVE_HYPE, bobAmount);

        usdc.approve(address(vault), uint256(aliceAmount) + uint256(bobAmount));
        vault.credit(ALICE, address(usdc), aliceAmount);
        vault.credit(BOB, address(usdc), bobAmount);
        vm.stopPrank();

        assertEq(vault.totalUnclaimed(NATIVE_HYPE), uint256(aliceAmount) + uint256(bobAmount));
        assertEq(vault.totalUnclaimed(address(usdc)), uint256(aliceAmount) + uint256(bobAmount));

        address[] memory assets = new address[](2);
        assets[0] = NATIVE_HYPE;
        assets[1] = address(usdc);

        uint256 aliceHypeBefore = ALICE.balance;
        vm.prank(ALICE);
        vault.claimBatch(assets);

        uint256 bobHypeBefore = BOB.balance;
        vm.prank(BOB);
        vault.claimBatch(assets);

        assertEq(ALICE.balance - aliceHypeBefore, aliceAmount);
        assertEq(BOB.balance - bobHypeBefore, bobAmount);
        assertEq(usdc.balanceOf(ALICE), aliceAmount);
        assertEq(usdc.balanceOf(BOB), bobAmount);
        assertEq(vault.totalUnclaimed(NATIVE_HYPE), 0);
        assertEq(vault.totalUnclaimed(address(usdc)), 0);
        assertEq(address(vault).balance, 0);
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    function test_fee_on_transfer_erc20_credits_actual_received_balance() public {
        _wireHook();

        MockFeeOnTransferReferralERC20 fot = new MockFeeOnTransferReferralERC20(200); // 2% fee
        fot.mint(HOOK, 1000e18);

        vm.startPrank(HOOK);
        fot.approve(address(vault), 1000e18);
        vault.credit(ALICE, address(fot), 1000e18);
        vm.stopPrank();

        assertEq(vault.claimable(ALICE, address(fot)), 980e18);
        assertEq(vault.totalUnclaimed(address(fot)), 980e18);
        assertEq(fot.balanceOf(address(vault)), 980e18);
    }
}
