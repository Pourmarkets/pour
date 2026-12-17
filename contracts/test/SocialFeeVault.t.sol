// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

contract MockSocialQuoteERC20 is ERC20 {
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

contract MockFeeOnTransferSocialERC20 is ERC20 {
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

contract MockSocialLaunchHook {
    using SafeERC20 for IERC20;

    struct BuybackCall {
        address token;
        address quoteAsset;
        uint256 amount;
        uint256 msgValue;
    }

    BuybackCall[] public buybackCalls;

    function creditNative(SocialFeeVault vault, address token, bytes32 handleHash, uint256 amount) external payable {
        vault.credit{value: msg.value}(token, handleHash, address(0), amount);
    }

    function creditERC20(SocialFeeVault vault, address token, bytes32 handleHash, address quoteAsset, uint256 amount)
        external
    {
        IERC20(quoteAsset).forceApprove(address(vault), amount);
        vault.credit(token, handleHash, quoteAsset, amount);
    }

    function accrueTokenBuyback(address token, address quoteAsset, uint256 amount) external payable {
        if (quoteAsset == address(0)) {
            require(msg.value == amount, "BAD_NATIVE_VALUE");
        } else {
            require(msg.value == 0, "UNEXPECTED_NATIVE");
            IERC20(quoteAsset).safeTransferFrom(msg.sender, address(this), amount);
        }

        buybackCalls.push(BuybackCall({token: token, quoteAsset: quoteAsset, amount: amount, msgValue: msg.value}));
    }

    function buybackCallCount() external view returns (uint256) {
        return buybackCalls.length;
    }
}

contract ReentrantSocialReceiver {
    SocialFeeVault public immutable vault;

    address public targetToken;
    bytes32 public targetHandle;
    uint256 public targetXUserId;
    uint256 public targetDeadline;
    bytes public targetSig;

    bool public reentryAttestationSucceeded;
    bool public reentryBoundSucceeded;
    bytes4 public attestationRevertSelector;
    bytes4 public boundRevertSelector;
    uint256 public receiveCalls;

    constructor(SocialFeeVault vault_) {
        vault = vault_;
    }

    function attackFirstClaim(address token, bytes32 handleHash, uint256 xUserId, uint256 deadline, bytes calldata sig)
        external
    {
        targetToken = token;
        targetHandle = handleHash;
        targetXUserId = xUserId;
        targetDeadline = deadline;
        targetSig = sig;
        _resetTracking();

        vault.claimWithAttestation(token, handleHash, xUserId, address(0), address(this), deadline, sig);
    }

    function attackBoundClaim(address token, bytes32 handleHash) external {
        targetToken = token;
        targetHandle = handleHash;
        _resetTracking();

        vault.claimBound(token, handleHash, address(0));
    }

    function _resetTracking() internal {
        reentryAttestationSucceeded = false;
        reentryBoundSucceeded = false;
        attestationRevertSelector = bytes4(0);
        boundRevertSelector = bytes4(0);
    }

    receive() external payable {
        ++receiveCalls;

        try vault.claimWithAttestation(
            targetToken, targetHandle, targetXUserId, address(0), address(this), targetDeadline, targetSig
        ) {
            reentryAttestationSucceeded = true;
        } catch (bytes memory reason) {
            attestationRevertSelector = bytes4(reason);
        }

        try vault.claimBound(targetToken, targetHandle, address(0)) {
            reentryBoundSucceeded = true;
        } catch (bytes memory reason) {
            boundRevertSelector = bytes4(reason);
        }
    }
}

contract RejectingSocialReceiver {
    receive() external payable {
        revert("REJECT_NATIVE");
    }
}

contract SocialFeeVaultTest is Test {
    address internal constant DEPLOYER = address(0xD391);
    address internal constant GOVERNANCE = address(0x60A1);
    address internal constant NEW_GOVERNANCE = address(0x60A2);
    address internal constant STRANGER = address(0xBAD);
    address internal constant ALICE = address(0xA11CE);
    address internal constant ALICE_COLD = address(0xA11C2);
    address internal constant ATTACKER = address(0xE111);
    address internal constant TOKEN_A = address(0x1001);
    address internal constant TOKEN_B = address(0x1002);
    address internal constant NATIVE_HYPE = address(0);

    bytes32 internal constant HANDLE_A = keccak256("pour_creator_a");
    bytes32 internal constant HANDLE_B = keccak256("pour_creator_b");
    uint256 internal constant X_USER_ID_A = 144_291_883_101;
    uint256 internal constant X_USER_ID_B = 998_771_220_334;

    uint256 internal constant START_TS = 1_700_000_000;
    uint256 internal constant ATTESTOR_PK = 0xA77E5701;
    uint256 internal constant NEW_ATTESTOR_PK = 0xA77E5702;
    uint256 internal constant WRONG_PK = 0xBADD0001;

    address internal attestor;
    address internal newAttestor;

    SocialFeeVault internal vault;
    MockSocialLaunchHook internal mockHook;
    MockSocialQuoteERC20 internal usdc;

    function setUp() public {
        vm.warp(START_TS);

        attestor = vm.addr(ATTESTOR_PK);
        newAttestor = vm.addr(NEW_ATTESTOR_PK);

        vm.prank(DEPLOYER);
        vault = new SocialFeeVault(GOVERNANCE, attestor);

        mockHook = new MockSocialLaunchHook();
        usdc = new MockSocialQuoteERC20("USD Coin", "USDC", 6);

        vm.deal(address(mockHook), 100 ether);
        vm.deal(STRANGER, 10 ether);
        usdc.mint(address(mockHook), 1_000_000e6);
    }

    function _wireHook() internal {
        vm.prank(DEPLOYER);
        vault.setHookOnce(address(mockHook));
    }

    function _signClaim(
        uint256 signerPk,
        address token,
        bytes32 handleHash,
        uint256 xUserId,
        address quoteAsset,
        address recipient,
        uint256 nonce,
        uint256 deadline
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(vault.CLAIM_TYPEHASH(), token, handleHash, xUserId, quoteAsset, recipient, nonce, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", vault.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_claim_with_valid_eip712_attestation_binds_wallet_and_blocks_replay() public {
        // Constructor guards against zero governance and zero attestor.
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new SocialFeeVault(address(0), attestor);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        new SocialFeeVault(GOVERNANCE, address(0));

        // Direct ETH transfers are rejected (no receive/fallback).
        vm.prank(STRANGER);
        (bool sent,) = address(vault).call{value: 0.1 ether}("");
        assertFalse(sent);

        // setHookOnce enforces deployer-only, non-zero, single-use wiring.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.setHookOnce(address(mockHook));

        vm.prank(DEPLOYER);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.setHookOnce(address(0));

        // Unwired vault rejects credits.
        vm.expectRevert(PourErrors.Unauthorized.selector);
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);

        vm.prank(DEPLOYER);
        vm.expectEmit(true, false, false, false);
        emit SocialFeeVault.HookSet(address(mockHook));
        vault.setHookOnce(address(mockHook));

        vm.prank(DEPLOYER);
        vm.expectRevert(PourErrors.ConfigLocked.selector);
        vault.setHookOnce(address(0x9999));

        // Credit input validation.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.credit{value: 1 ether}(TOKEN_A, HANDLE_A, NATIVE_HYPE, 1 ether);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        mockHook.creditNative{value: 1 ether}(vault, address(0), HANDLE_A, 1 ether);

        vm.expectRevert(PourErrors.ZeroAmount.selector);
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, bytes32(0), 1 ether);

        vm.expectRevert(PourErrors.ZeroAmount.selector);
        mockHook.creditNative{value: 0}(vault, TOKEN_A, HANDLE_A, 0);

        vm.expectRevert(PourErrors.ValueMismatch.selector);
        mockHook.creditNative{value: 0.5 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);

        vm.prank(address(mockHook));
        vm.expectRevert(PourErrors.ValueMismatch.selector);
        vault.credit{value: 1 wei}(TOKEN_A, HANDLE_A, address(usdc), 100e6);

        // Credit native HYPE and ERC-20 USDC; firstAccruedAt records initial timestamp only.
        vm.expectEmit(true, true, true, true);
        emit SocialFeeVault.SocialFeeCredited(TOKEN_A, HANDLE_A, NATIVE_HYPE, 2 ether);
        mockHook.creditNative{value: 2 ether}(vault, TOKEN_A, HANDLE_A, 2 ether);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_A), START_TS);

        vm.warp(START_TS + 1 days);
        mockHook.creditERC20(vault, TOKEN_A, HANDLE_A, address(usdc), 500e6);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_A), START_TS);

        // Input guards on claimWithAttestation.
        uint256 deadline = START_TS + 1 days + 300;
        bytes memory sig = _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, deadline);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.claimWithAttestation(address(0), HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline, sig);

        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, address(0), deadline, sig);

        vm.expectRevert(PourErrors.ZeroAmount.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, 0, NATIVE_HYPE, ALICE, deadline, sig);

        // Valid EIP-712 claim binds wallet permanently, increments nonce, and transfers native HYPE.
        uint256 aliceBefore = ALICE.balance;
        vm.expectEmit(true, true, true, false);
        emit SocialFeeVault.HandleBound(HANDLE_A, X_USER_ID_A, ALICE);
        vm.expectEmit(true, true, true, true);
        emit SocialFeeVault.SocialFeeClaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE, ALICE, 2 ether);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline, sig);

        assertEq(ALICE.balance - aliceBefore, 2 ether);
        assertEq(vault.boundWallet(HANDLE_A), ALICE);
        assertEq(vault.boundXUserId(HANDLE_A), X_USER_ID_A);
        assertEq(vault.nonces(HANDLE_A), 1);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE), 0);

        // Replaying the exact same attestation is blocked permanently.
        vm.expectRevert(PourErrors.HandleAlreadyBound.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline, sig);

        // Bound wallet claims the remaining ERC-20 balance trustlessly without another signature.
        vm.prank(ALICE);
        vault.claimBound(TOKEN_A, HANDLE_A, address(usdc));
        assertEq(usdc.balanceOf(ALICE), 500e6);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, address(usdc)), 0);
    }

    function test_rejects_expired_deadline_or_deadline_beyond_300s_or_bad_signer() public {
        _wireHook();
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);

        // Expired deadline reverts SignatureExpired.
        uint256 expiredDeadline = block.timestamp - 1;
        bytes memory expiredSig =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, expiredDeadline);
        vm.expectRevert(PourErrors.SignatureExpired.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, expiredDeadline, expiredSig);

        // Deadline beyond MAX_CLAIM_DEADLINE_WINDOW (300s) reverts DeadlineTooFar.
        uint256 farDeadline = block.timestamp + vault.MAX_CLAIM_DEADLINE_WINDOW() + 1;
        bytes memory farSig =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, farDeadline);
        vm.expectRevert(PourErrors.DeadlineTooFar.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, farDeadline, farSig);

        // Valid window but wrong signer reverts InvalidSignature.
        uint256 okDeadline = block.timestamp + vault.MAX_CLAIM_DEADLINE_WINDOW();
        bytes memory wrongSignerSig =
            _signClaim(WRONG_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, okDeadline);
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, okDeadline, wrongSignerSig);

        // Tampered recipient or xUserId reverts InvalidSignature.
        bytes memory aliceSig =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, okDeadline);
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ATTACKER, okDeadline, aliceSig);

        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_B, NATIVE_HYPE, ALICE, okDeadline, aliceSig);

        // Malformed signature length reverts InvalidSignature.
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, okDeadline, hex"deadbeef");

        // Nothing was mutated by failed attempts.
        assertEq(vault.boundWallet(HANDLE_A), address(0));
        assertEq(vault.nonces(HANDLE_A), 0);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE), 1 ether);

        // Exact boundary deadline (block.timestamp == deadline) succeeds.
        uint256 exactDeadline = block.timestamp;
        bytes memory exactSig =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, exactDeadline);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, exactDeadline, exactSig);
        assertEq(vault.boundWallet(HANDLE_A), ALICE);
    }

    function test_bound_wallet_claims_trustlessly_and_attestor_cannot_hijack_bound_handle() public {
        _wireHook();

        // Unbound handle cannot call claimBound or transferBoundWallet.
        vm.prank(ALICE);
        vm.expectRevert(PourErrors.HandleNotBound.selector);
        vault.claimBound(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        vm.prank(ALICE);
        vm.expectRevert(PourErrors.HandleNotBound.selector);
        vault.transferBoundWallet(HANDLE_A, ALICE_COLD);

        // Initial credit and binding to ALICE.
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);
        uint256 deadline = block.timestamp + 120;
        bytes memory firstSig = _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, deadline);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline, firstSig);

        // Subsequent credits arrive across multiple tokens/assets.
        mockHook.creditNative{value: 3 ether}(vault, TOKEN_A, HANDLE_A, 3 ether);
        mockHook.creditERC20(vault, TOKEN_B, HANDLE_A, address(usdc), 750e6);

        // Even a compromised attestor signing a brand-new valid attestation at nonce 1 cannot hijack the handle.
        uint256 hijackDeadline = block.timestamp + 120;
        bytes memory hijackSig =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ATTACKER, 1, hijackDeadline);
        vm.prank(ATTACKER);
        vm.expectRevert(PourErrors.HandleAlreadyBound.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ATTACKER, hijackDeadline, hijackSig);

        // Unauthorized callers cannot claim or transfer the bound wallet.
        vm.prank(ATTACKER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.claimBound(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        vm.prank(ATTACKER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.transferBoundWallet(HANDLE_A, ATTACKER);

        // ALICE claims subsequent native HYPE trustlessly.
        uint256 aliceBefore = ALICE.balance;
        vm.prank(ALICE);
        vm.expectEmit(true, true, true, true);
        emit SocialFeeVault.SocialFeeClaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE, ALICE, 3 ether);
        vault.claimBound(TOKEN_A, HANDLE_A, NATIVE_HYPE);
        assertEq(ALICE.balance - aliceBefore, 3 ether);

        vm.prank(ALICE);
        vm.expectRevert(PourErrors.NothingToClaim.selector);
        vault.claimBound(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        // ALICE transfers bound wallet control to ALICE_COLD (rejects zero address).
        vm.prank(ALICE);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.transferBoundWallet(HANDLE_A, address(0));

        vm.prank(ALICE);
        vm.expectEmit(true, true, true, false);
        emit SocialFeeVault.BoundWalletTransferred(HANDLE_A, ALICE, ALICE_COLD);
        vault.transferBoundWallet(HANDLE_A, ALICE_COLD);

        assertEq(vault.boundWallet(HANDLE_A), ALICE_COLD);
        assertEq(vault.boundXUserId(HANDLE_A), X_USER_ID_A);

        // Previous wallet loses authority; new wallet claims ERC-20 fees trustlessly.
        vm.prank(ALICE);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.claimBound(TOKEN_B, HANDLE_A, address(usdc));

        vm.prank(ALICE_COLD);
        vault.claimBound(TOKEN_B, HANDLE_A, address(usdc));
        assertEq(usdc.balanceOf(ALICE_COLD), 750e6);
    }

    function test_attestor_rotation_enforces_24h_timelock_and_governance_only() public {
        _wireHook();

        // Only governance can schedule or execute attestor rotation.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.scheduleAttestorRotation(newAttestor);

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.executeAttestorRotation();

        // Zero attestor and unscheduled execution revert.
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.scheduleAttestorRotation(address(0));

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.executeAttestorRotation();

        // Governance schedules rotation with a mandatory 24-hour timelock.
        uint256 expectedReadyAt = START_TS + vault.ATTESTOR_ROTATION_TIMELOCK();
        vm.prank(GOVERNANCE);
        vm.expectEmit(true, true, false, true);
        emit SocialFeeVault.AttestorRotationScheduled(attestor, newAttestor, expectedReadyAt);
        vault.scheduleAttestorRotation(newAttestor);

        assertEq(vault.pendingAttestor(), newAttestor);
        assertEq(vault.attestorRotationReadyAt(), expectedReadyAt);
        assertEq(vault.oauthAttestor(), attestor);

        // Execution before 24 hours reverts CooldownActive.
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executeAttestorRotation();

        vm.warp(expectedReadyAt - 1);
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executeAttestorRotation();

        // New attestor is not yet active before timelock expiry.
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);
        uint256 preDeadline = expectedReadyAt - 1 + 60;
        bytes memory prematureNewSig =
            _signClaim(NEW_ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, preDeadline);
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, preDeadline, prematureNewSig);

        // Two-step governance transfer preserves zero-address and caller guards.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.transferGovernance(NEW_GOVERNANCE);

        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.ZeroAddress.selector);
        vault.transferGovernance(address(0));

        vm.prank(GOVERNANCE);
        vm.expectEmit(true, true, false, false);
        emit SocialFeeVault.GovernanceTransferStarted(GOVERNANCE, NEW_GOVERNANCE);
        vault.transferGovernance(NEW_GOVERNANCE);

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.acceptGovernance();

        vm.prank(NEW_GOVERNANCE);
        vm.expectEmit(true, true, false, false);
        emit SocialFeeVault.GovernanceTransferred(GOVERNANCE, NEW_GOVERNANCE);
        vault.acceptGovernance();
        assertEq(vault.governance(), NEW_GOVERNANCE);
        assertEq(vault.pendingGovernance(), address(0));

        // Old governance can no longer execute rotation after transfer.
        vm.warp(expectedReadyAt);
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.executeAttestorRotation();

        // New governance executes rotation once 24 hours have elapsed.
        vm.prank(NEW_GOVERNANCE);
        vm.expectEmit(true, true, false, false);
        emit SocialFeeVault.AttestorRotated(attestor, newAttestor);
        vault.executeAttestorRotation();

        assertEq(vault.oauthAttestor(), newAttestor);
        assertEq(vault.pendingAttestor(), address(0));
        assertEq(vault.attestorRotationReadyAt(), 0);

        // Old attestor is immediately invalidated; new attestor can now authorize claims.
        uint256 postDeadline = expectedReadyAt + 60;
        bytes memory oldSig =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, postDeadline);
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, postDeadline, oldSig);

        bytes memory validNewSig =
            _signClaim(NEW_ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, postDeadline);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, postDeadline, validNewSig);
        assertEq(vault.boundWallet(HANDLE_A), ALICE);
    }

    function test_60_day_unclaimed_expiry_sweeps_to_launch_hook_buyback_and_blocks_if_bound() public {
        _wireHook();

        // Uncredited handle cannot be swept.
        vm.expectRevert(PourErrors.ExpiryNotReached.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        mockHook.creditNative{value: 2.5 ether}(vault, TOKEN_A, HANDLE_A, 2.5 ether);
        mockHook.creditERC20(vault, TOKEN_B, HANDLE_A, address(usdc), 1200e6);

        // HANDLE_B accrues fees, binds to ALICE, then accrues more fees.
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_B, 1 ether);
        uint256 deadline = START_TS + 60;
        bytes memory sigB = _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE, 0, deadline);
        vault.claimWithAttestation(TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE, deadline, sigB);
        mockHook.creditNative{value: 4 ether}(vault, TOKEN_A, HANDLE_B, 4 ether);

        // One second before 60-day expiry still reverts ExpiryNotReached.
        vm.warp(START_TS + vault.UNCLAIMED_EXPIRY() - 1);
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.ExpiryNotReached.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        // At exact 60-day expiry: bound handle NEVER expires.
        vm.warp(START_TS + vault.UNCLAIMED_EXPIRY());
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.HandleAlreadyBound.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_B, NATIVE_HYPE);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_B, NATIVE_HYPE), 4 ether);

        // Permissionless caller sweeps unbound native HYPE directly into LaunchHook.accrueTokenBuyback.
        uint256 hookHypeBefore = address(mockHook).balance;
        vm.prank(STRANGER);
        vm.expectEmit(true, true, true, true);
        emit SocialFeeVault.ExpiredSocialFeeSwept(TOKEN_A, HANDLE_A, NATIVE_HYPE, 2.5 ether);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE), 0);
        assertEq(address(mockHook).balance - hookHypeBefore, 2.5 ether);
        assertEq(mockHook.buybackCallCount(), 1);
        (address callToken, address callQuote, uint256 callAmount, uint256 callValue) = mockHook.buybackCalls(0);
        assertEq(callToken, TOKEN_A);
        assertEq(callQuote, NATIVE_HYPE);
        assertEq(callAmount, 2.5 ether);
        assertEq(callValue, 2.5 ether);

        // Second sweep of the same asset reverts ExpiryNotReached because firstAccruedAt was reset.
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_A), 0);
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.ExpiryNotReached.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        // Permissionless caller sweeps unbound ERC-20 USDC into LaunchHook.accrueTokenBuyback with zero residual allowance.
        uint256 hookUsdcBefore = usdc.balanceOf(address(mockHook));
        vm.prank(STRANGER);
        vm.expectEmit(true, true, true, true);
        emit SocialFeeVault.ExpiredSocialFeeSwept(TOKEN_B, HANDLE_A, address(usdc), 1200e6);
        vault.sweepExpiredToBurn(TOKEN_B, HANDLE_A, address(usdc));

        assertEq(vault.unclaimed(TOKEN_B, HANDLE_A, address(usdc)), 0);
        assertEq(vault.firstAccruedAt(TOKEN_B, HANDLE_A), 0);
        assertEq(usdc.balanceOf(address(mockHook)) - hookUsdcBefore, 1200e6);
        assertEq(usdc.allowance(address(vault), address(mockHook)), 0);
        assertEq(mockHook.buybackCallCount(), 2);
        (callToken, callQuote, callAmount, callValue) = mockHook.buybackCalls(1);
        assertEq(callToken, TOKEN_B);
        assertEq(callQuote, address(usdc));
        assertEq(callAmount, 1200e6);
        assertEq(callValue, 0);
    }

    function test_reentrancy_blocked_on_native_claim() public {
        _wireHook();

        ReentrantSocialReceiver attacker = new ReentrantSocialReceiver(vault);

        // Fund both attacker's handle and HANDLE_B so extra native HYPE sits in the vault.
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);
        mockHook.creditNative{value: 5 ether}(vault, TOKEN_A, HANDLE_B, 5 ether);

        uint256 deadline = block.timestamp + 120;
        bytes memory sig =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, address(attacker), 0, deadline);

        attacker.attackFirstClaim(TOKEN_A, HANDLE_A, X_USER_ID_A, deadline, sig);

        assertEq(attacker.receiveCalls(), 1);
        assertFalse(attacker.reentryAttestationSucceeded());
        assertFalse(attacker.reentryBoundSucceeded());
        assertEq(attacker.attestationRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(attacker.boundRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(address(attacker).balance, 1 ether);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE), 0);
        assertEq(address(vault).balance, 5 ether);

        // Credit the now-bound attacker handle again and verify claimBound also blocks reentrancy.
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);
        attacker.attackBoundClaim(TOKEN_A, HANDLE_A);

        assertEq(attacker.receiveCalls(), 2);
        assertFalse(attacker.reentryAttestationSucceeded());
        assertFalse(attacker.reentryBoundSucceeded());
        assertEq(attacker.attestationRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(attacker.boundRevertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(address(attacker).balance, 2 ether);
        assertEq(address(vault).balance, 5 ether);

        // Verify a rejecting native receiver reverts NativeTransferFailed and preserves accounting.
        RejectingSocialReceiver rejector = new RejectingSocialReceiver();
        bytes memory sigReject =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, address(rejector), 0, deadline);
        vm.expectRevert(PourErrors.NativeTransferFailed.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, address(rejector), deadline, sigReject);

        assertEq(vault.boundWallet(HANDLE_B), address(0));
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_B, NATIVE_HYPE), 5 ether);
    }

    function test_handle_swept_at_60_days_can_still_bind_wallet_and_claim_future_fees() public {
        _wireHook();

        // Accrue initial fees, wait 60 days, and sweep everything to buyback so unclaimed becomes 0.
        mockHook.creditNative{value: 2 ether}(vault, TOKEN_A, HANDLE_A, 2 ether);
        vm.warp(START_TS + vault.UNCLAIMED_EXPIRY() + 1 days);

        vm.prank(STRANGER);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE), 0);
        assertEq(vault.boundWallet(HANDLE_A), address(0));

        // Handle owner can still bind their wallet via claimWithAttestation even when unclaimed == 0.
        uint256 deadline = block.timestamp + 120;
        bytes memory sig = _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, deadline);
        uint256 aliceBefore = ALICE.balance;

        vm.expectEmit(true, true, true, false);
        emit SocialFeeVault.HandleBound(HANDLE_A, X_USER_ID_A, ALICE);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline, sig);

        assertEq(vault.boundWallet(HANDLE_A), ALICE);
        assertEq(vault.boundXUserId(HANDLE_A), X_USER_ID_A);
        assertEq(vault.nonces(HANDLE_A), 1);
        assertEq(ALICE.balance, aliceBefore);

        // Future fees accrue cleanly, cannot be swept because handle is now bound, and ALICE claims trustlessly.
        mockHook.creditNative{value: 1.5 ether}(vault, TOKEN_A, HANDLE_A, 1.5 ether);

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.HandleAlreadyBound.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        vm.prank(ALICE);
        vault.claimBound(TOKEN_A, HANDLE_A, NATIVE_HYPE);
        assertEq(ALICE.balance - aliceBefore, 1.5 ether);
    }

    function test_fee_on_transfer_erc20_credits_actual_received_balance() public {
        _wireHook();

        MockFeeOnTransferSocialERC20 fot = new MockFeeOnTransferSocialERC20(500); // 5% transfer fee
        fot.mint(address(mockHook), 1000e18);

        mockHook.creditERC20(vault, TOKEN_A, HANDLE_A, address(fot), 1000e18);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, address(fot)), 950e18);
        assertEq(fot.balanceOf(address(vault)), 950e18);
    }

    function test_emergency_revoke_attestor_is_instant_blocks_attestations_and_preserves_bound_claims() public {
        _wireHook();

        // Credit HANDLE_A (bound before revoke) and HANDLE_B (still unbound when key leaks).
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);
        mockHook.creditNative{value: 2 ether}(vault, TOKEN_A, HANDLE_B, 2 ether);

        uint256 deadline1 = block.timestamp + 120;
        bytes memory sigA = _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, deadline1);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline1, sigA);
        assertEq(vault.boundWallet(HANDLE_A), ALICE);

        // Credit additional fees to already-bound HANDLE_A.
        mockHook.creditNative{value: 1.25 ether}(vault, TOKEN_A, HANDLE_A, 1.25 ether);

        // Only governance can revoke.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.emergencyRevokeAttestor();

        // Governance revokes immediately with zero delay.
        vm.prank(GOVERNANCE);
        vm.expectEmit(true, false, false, false);
        emit SocialFeeVault.AttestorRevoked(attestor);
        vault.emergencyRevokeAttestor();
        assertEq(vault.oauthAttestor(), address(0));

        // Attested claims for unbound handles fail cleanly while revoked.
        uint256 deadline2 = block.timestamp + 120;
        bytes memory sigB =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE_COLD, 0, deadline2);
        vm.expectRevert(PourErrors.Unauthorized.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE_COLD, deadline2, sigB);
        assertEq(vault.boundWallet(HANDLE_B), address(0));

        // Already-bound handles keep claiming trustlessly via claimBound while attestor is zeroed.
        uint256 aliceBefore = ALICE.balance;
        vm.prank(ALICE);
        vault.claimBound(TOKEN_A, HANDLE_A, NATIVE_HYPE);
        assertEq(ALICE.balance - aliceBefore, 1.25 ether);

        // Installing a replacement attestor still enforces the full 24-hour timelock.
        vm.prank(GOVERNANCE);
        vault.scheduleAttestorRotation(newAttestor);

        uint256 tAfterTimelock = START_TS + vault.ATTESTOR_ROTATION_TIMELOCK();
        vm.warp(tAfterTimelock - 1);
        vm.prank(GOVERNANCE);
        vm.expectRevert(PourErrors.CooldownActive.selector);
        vault.executeAttestorRotation();

        vm.warp(tAfterTimelock);
        vm.prank(GOVERNANCE);
        vault.executeAttestorRotation();
        assertEq(vault.oauthAttestor(), newAttestor);

        // New attestor can now attest unbound handles again.
        uint256 deadline3 = tAfterTimelock + 120;
        bytes memory sigBNew =
            _signClaim(NEW_ATTESTOR_PK, TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE_COLD, 0, deadline3);
        uint256 coldBefore = ALICE_COLD.balance;
        vault.claimWithAttestation(TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE_COLD, deadline3, sigBNew);
        assertEq(vault.boundWallet(HANDLE_B), ALICE_COLD);
        assertEq(ALICE_COLD.balance - coldBefore, 2 ether);
    }

    function test_sweep_resets_60_day_window_for_new_tranche_and_allows_binding_in_between() public {
        _wireHook();

        uint256 expiry = vault.UNCLAIMED_EXPIRY();

        // Tranche 1 arrives at START_TS for HANDLE_A and HANDLE_B.
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);
        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_B, 1 ether);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_A), START_TS);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_B), START_TS);

        // Warp to day 60 and sweep both unbound handles.
        uint256 tSweep1 = START_TS + expiry;
        vm.warp(tSweep1);
        vm.prank(STRANGER);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);
        vm.prank(STRANGER);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_B, NATIVE_HYPE);

        // firstAccruedAt is cleared so the next tranche gets a fresh 60-day clock.
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_A), 0);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_B), 0);

        // Tranche 2 arrives 10 days later.
        uint256 tTranche2 = tSweep1 + 10 days;
        vm.warp(tTranche2);
        mockHook.creditNative{value: 2 ether}(vault, TOKEN_A, HANDLE_A, 2 ether);
        mockHook.creditNative{value: 3 ether}(vault, TOKEN_A, HANDLE_B, 3 ether);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_A), tTranche2);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_B), tTranche2);

        // Same-block sweep and sweep 1 second before the new 60-day expiry both revert.
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.ExpiryNotReached.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        // HANDLE_B binds and claims mid-window (day 30 of tranche 2) without being sweepable.
        uint256 tMid = tTranche2 + 30 days;
        vm.warp(tMid);
        uint256 deadlineB = tMid + 120;
        bytes memory sigB = _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE, 0, deadlineB);
        uint256 aliceBefore = ALICE.balance;
        vault.claimWithAttestation(TOKEN_A, HANDLE_B, X_USER_ID_B, NATIVE_HYPE, ALICE, deadlineB, sigB);
        assertEq(vault.boundWallet(HANDLE_B), ALICE);
        assertEq(ALICE.balance - aliceBefore, 3 ether);

        // Subsequent fees for bound HANDLE_B claim directly via claimBound and can never be swept.
        mockHook.creditNative{value: 0.5 ether}(vault, TOKEN_A, HANDLE_B, 0.5 ether);
        uint256 tTranche2Expiry = tTranche2 + expiry;
        vm.warp(tTranche2Expiry - 1);
        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.ExpiryNotReached.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);

        // At exact 60 days after tranche 2 started, HANDLE_A sweeps cleanly while bound HANDLE_B stays protected.
        vm.warp(tTranche2Expiry);
        vm.prank(STRANGER);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_A, NATIVE_HYPE);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE), 0);
        assertEq(vault.firstAccruedAt(TOKEN_A, HANDLE_A), 0);

        vm.prank(STRANGER);
        vm.expectRevert(PourErrors.HandleAlreadyBound.selector);
        vault.sweepExpiredToBurn(TOKEN_A, HANDLE_B, NATIVE_HYPE);

        uint256 aliceBefore2 = ALICE.balance;
        vm.prank(ALICE);
        vault.claimBound(TOKEN_A, HANDLE_B, NATIVE_HYPE);
        assertEq(ALICE.balance - aliceBefore2, 0.5 ether);
    }

    function test_attestation_is_bound_to_token_and_quote_asset() public {
        _wireHook();

        mockHook.creditNative{value: 1 ether}(vault, TOKEN_A, HANDLE_A, 1 ether);
        mockHook.creditNative{value: 2 ether}(vault, TOKEN_B, HANDLE_A, 2 ether);
        mockHook.creditERC20(vault, TOKEN_A, HANDLE_A, address(usdc), 500e6);

        uint256 deadline = block.timestamp + 120;
        bytes memory sigTokenAHype =
            _signClaim(ATTESTOR_PK, TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, 0, deadline);

        // Signature minted for TOKEN_A / NATIVE_HYPE cannot be replayed against TOKEN_B.
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_B, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline, sigTokenAHype);

        // Signature minted for TOKEN_A / NATIVE_HYPE cannot be replayed against USDC on TOKEN_A.
        vm.expectRevert(PourErrors.InvalidSignature.selector);
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, address(usdc), ALICE, deadline, sigTokenAHype);

        // Handle remains unbound and all vaults untouched after cross-token / cross-quote attempts.
        assertEq(vault.boundWallet(HANDLE_A), address(0));
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, NATIVE_HYPE), 1 ether);
        assertEq(vault.unclaimed(TOKEN_B, HANDLE_A, NATIVE_HYPE), 2 ether);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, address(usdc)), 500e6);

        // Matching (TOKEN_A, NATIVE_HYPE) succeeds and claims only TOKEN_A's native HYPE.
        uint256 aliceBefore = ALICE.balance;
        vault.claimWithAttestation(TOKEN_A, HANDLE_A, X_USER_ID_A, NATIVE_HYPE, ALICE, deadline, sigTokenAHype);
        assertEq(ALICE.balance - aliceBefore, 1 ether);
        assertEq(vault.boundWallet(HANDLE_A), ALICE);
        assertEq(vault.unclaimed(TOKEN_B, HANDLE_A, NATIVE_HYPE), 2 ether);
        assertEq(vault.unclaimed(TOKEN_A, HANDLE_A, address(usdc)), 500e6);
    }
}
