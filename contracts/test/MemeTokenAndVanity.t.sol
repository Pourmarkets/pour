// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Errors} from "@openzeppelin/contracts/utils/Errors.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {IDividendHook} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

contract VanityCloneHarness {
    function predictClone(address implementation, bytes32 salt, address deployer) external pure returns (address) {
        return VanityCloneLib.predictClone(implementation, salt, deployer);
    }

    function hasSuffix(address addr, uint256 suffix, uint256 mask) external pure returns (bool) {
        return VanityCloneLib.hasSuffix(addr, suffix, mask);
    }

    function deployClone(address implementation, bytes32 salt) external returns (address) {
        if (implementation == address(0)) revert PourErrors.ZeroAddress();
        return Clones.cloneDeterministic(implementation, salt);
    }

    function deployVanityClone(address implementation, bytes32 salt, uint256 suffix, uint256 mask)
        external
        returns (address)
    {
        return VanityCloneLib.deployVanityClone(implementation, salt, suffix, mask);
    }
}

contract MockDividendHook is IDividendHook {
    struct TransferRecord {
        address token;
        address from;
        address to;
        uint256 value;
        uint256 toBalanceAfter;
    }

    TransferRecord[] private _records;

    function onTokenTransfer(address from, address to, uint256 value) external override {
        uint256 balanceAfter = MemeToken(msg.sender).balanceOf(to);
        _records.push(
            TransferRecord({token: msg.sender, from: from, to: to, value: value, toBalanceAfter: balanceAfter})
        );
    }

    function recordCount() external view returns (uint256) {
        return _records.length;
    }

    function getRecord(uint256 index) external view returns (TransferRecord memory) {
        return _records[index];
    }
}

contract MemeTokenAndVanityTest is Test {
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant CHARLIE = address(0xCAFE);

    MemeToken internal implementation;
    VanityCloneHarness internal harness;

    function setUp() public {
        implementation = new MemeToken();
        harness = new VanityCloneHarness();
    }

    function _mineSalt(address impl, address deployer, uint256 suffix, uint256 mask)
        internal
        pure
        returns (bytes32 salt, address predicted)
    {
        for (uint256 nonce;; ++nonce) {
            salt = bytes32(nonce);
            predicted = VanityCloneLib.predictClone(impl, salt, deployer);
            if (VanityCloneLib.hasSuffix(predicted, suffix, mask)) {
                return (salt, predicted);
            }
        }
    }

    function test_vanity_clone_mines_predicts_and_verifies_901d_suffix() public {
        uint256 suffix = VanityCloneLib.DEFAULT_VANITY_SUFFIX;
        uint256 mask = VanityCloneLib.DEFAULT_VANITY_MASK;
        assertEq(suffix, 0x901d);
        assertEq(mask, 0xffff);

        (bytes32 salt, address predicted) = _mineSalt(address(implementation), address(harness), suffix, mask);

        assertEq(harness.predictClone(address(implementation), salt, address(harness)), predicted);
        assertTrue(harness.hasSuffix(predicted, suffix, mask));
        assertEq(uint160(predicted) & 0xffff, 0x901d);

        address clone = harness.deployVanityClone(address(implementation), salt, suffix, mask);
        assertEq(clone, predicted);
        assertEq(uint160(clone) & 0xffff, 0x901d);
        assertEq(clone.code.length, 45);
    }

    function test_vanity_clone_reverts_on_non_matching_suffix_and_zero_impl() public {
        uint256 suffix = VanityCloneLib.DEFAULT_VANITY_SUFFIX;
        uint256 mask = VanityCloneLib.DEFAULT_VANITY_MASK;

        bytes32 badSalt;
        for (uint256 nonce;; ++nonce) {
            badSalt = bytes32(nonce);
            address predicted = VanityCloneLib.predictClone(address(implementation), badSalt, address(harness));
            if (!VanityCloneLib.hasSuffix(predicted, suffix, mask)) {
                break;
            }
        }

        vm.expectRevert(PourErrors.InvalidVanitySuffix.selector);
        harness.deployVanityClone(address(implementation), badSalt, suffix, mask);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        harness.deployClone(address(0), bytes32(uint256(1)));

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        harness.deployVanityClone(address(0), bytes32(uint256(1)), suffix, mask);
    }

    function test_implementation_contract_cannot_be_initialized() public {
        vm.expectRevert(PourErrors.AlreadyInitialized.selector);
        implementation.initialize("POUR Token", "POUR", ALICE, address(0));

        assertEq(implementation.totalSupply(), 0);
        assertEq(implementation.balanceOf(ALICE), 0);
        assertEq(implementation.dividendVault(), address(0));
    }

    function test_clone_initialize_once_fixed_1b_supply_and_zero_transfer_tax() public {
        bytes32 salt = keccak256("clone-basic");
        address cloneAddr = harness.deployClone(address(implementation), salt);
        assertEq(cloneAddr, harness.predictClone(address(implementation), salt, address(harness)));

        MemeToken token = MemeToken(cloneAddr);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        token.initialize("Gold Meme", "GMEME", address(0), address(0));

        token.initialize("Gold Meme", "GMEME", ALICE, address(0));

        assertEq(token.name(), "Gold Meme");
        assertEq(token.symbol(), "GMEME");
        assertEq(token.decimals(), 18);
        assertEq(token.FIXED_SUPPLY(), 1_000_000_000e18);
        assertEq(token.totalSupply(), 1_000_000_000e18);
        assertEq(token.balanceOf(ALICE), 1_000_000_000e18);
        assertEq(token.dividendVault(), address(0));

        vm.expectRevert(PourErrors.AlreadyInitialized.selector);
        token.initialize("Other", "OTH", BOB, address(0));

        uint256 transferAmount = 123_456_789e18;
        vm.prank(ALICE);
        assertTrue(token.transfer(BOB, transferAmount));

        assertEq(token.balanceOf(BOB), transferAmount);
        assertEq(token.balanceOf(ALICE), 1_000_000_000e18 - transferAmount);
        assertEq(token.totalSupply(), 1_000_000_000e18);

        uint256 delegatedAmount = 50_000e18;
        vm.prank(BOB);
        assertTrue(token.approve(CHARLIE, delegatedAmount));

        vm.prank(CHARLIE);
        assertTrue(token.transferFrom(BOB, CHARLIE, delegatedAmount));

        assertEq(token.balanceOf(CHARLIE), delegatedAmount);
        assertEq(token.balanceOf(BOB), transferAmount - delegatedAmount);
    }

    function test_transfer_notifies_dividend_vault_hook_and_skips_when_zero() public {
        MockDividendHook hook = new MockDividendHook();

        MemeToken tokenWithHook = MemeToken(harness.deployClone(address(implementation), keccak256("clone-hook")));
        tokenWithHook.initialize("Dividend Meme", "DMEME", ALICE, address(hook));

        assertEq(tokenWithHook.dividendVault(), address(hook));
        assertEq(hook.recordCount(), 1);

        MockDividendHook.TransferRecord memory mintRec = hook.getRecord(0);
        assertEq(mintRec.token, address(tokenWithHook));
        assertEq(mintRec.from, address(0));
        assertEq(mintRec.to, ALICE);
        assertEq(mintRec.value, 1_000_000_000e18);
        assertEq(mintRec.toBalanceAfter, 1_000_000_000e18);

        uint256 firstTransfer = 250_000e18;
        vm.prank(ALICE);
        assertTrue(tokenWithHook.transfer(BOB, firstTransfer));

        assertEq(hook.recordCount(), 2);
        MockDividendHook.TransferRecord memory transferRec = hook.getRecord(1);
        assertEq(transferRec.token, address(tokenWithHook));
        assertEq(transferRec.from, ALICE);
        assertEq(transferRec.to, BOB);
        assertEq(transferRec.value, firstTransfer);
        assertEq(transferRec.toBalanceAfter, firstTransfer);

        // Zero-value transfer must not invoke the dividend hook.
        vm.prank(ALICE);
        assertTrue(tokenWithHook.transfer(BOB, 0));
        assertEq(hook.recordCount(), 2);

        // Delegated transferFrom invokes the dividend hook with exact transfer args.
        uint256 secondTransfer = 100_000e18;
        vm.prank(BOB);
        assertTrue(tokenWithHook.approve(CHARLIE, secondTransfer));
        vm.prank(CHARLIE);
        assertTrue(tokenWithHook.transferFrom(BOB, CHARLIE, secondTransfer));

        assertEq(hook.recordCount(), 3);
        MockDividendHook.TransferRecord memory transferFromRec = hook.getRecord(2);
        assertEq(transferFromRec.from, BOB);
        assertEq(transferFromRec.to, CHARLIE);
        assertEq(transferFromRec.value, secondTransfer);
        assertEq(transferFromRec.toBalanceAfter, secondTransfer);

        // Clone without a dividend vault transfers cleanly without calling any hook.
        MemeToken tokenNoHook = MemeToken(harness.deployClone(address(implementation), keccak256("clone-no-hook")));
        tokenNoHook.initialize("Plain Meme", "PMEME", ALICE, address(0));

        vm.prank(ALICE);
        assertTrue(tokenNoHook.transfer(BOB, 100_000e18));
        assertEq(tokenNoHook.balanceOf(BOB), 100_000e18);
        assertEq(hook.recordCount(), 3);
    }

    function test_duplicate_salt_clone_reverts() public {
        uint256 suffix = VanityCloneLib.DEFAULT_VANITY_SUFFIX;
        uint256 mask = VanityCloneLib.DEFAULT_VANITY_MASK;
        (bytes32 vanitySalt,) = _mineSalt(address(implementation), address(harness), suffix, mask);

        bytes32 salt = keccak256("duplicate-salt");
        harness.deployClone(address(implementation), salt);

        vm.expectRevert(Errors.FailedDeployment.selector);
        harness.deployClone(address(implementation), salt);

        harness.deployVanityClone(address(implementation), vanitySalt, suffix, mask);

        vm.expectRevert(Errors.FailedDeployment.selector);
        harness.deployVanityClone(address(implementation), vanitySalt, suffix, mask);
    }

    function test_self_transfer_skips_dividend_hook_and_preserves_balance() public {
        MockDividendHook hook = new MockDividendHook();
        MemeToken token = MemeToken(harness.deployClone(address(implementation), keccak256("clone-self-transfer")));
        token.initialize("Self Transfer Meme", "SMEME", ALICE, address(hook));

        assertEq(hook.recordCount(), 1);
        uint256 balanceBefore = token.balanceOf(ALICE);

        vm.prank(ALICE);
        assertTrue(token.transfer(ALICE, 500_000e18));

        assertEq(token.balanceOf(ALICE), balanceBefore);
        assertEq(hook.recordCount(), 1);

        vm.prank(ALICE);
        assertTrue(token.approve(BOB, 250_000e18));
        vm.prank(BOB);
        assertTrue(token.transferFrom(ALICE, ALICE, 250_000e18));

        assertEq(token.balanceOf(ALICE), balanceBefore);
        assertEq(hook.recordCount(), 1);
    }
}
