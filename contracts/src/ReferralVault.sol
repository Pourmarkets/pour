// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IReferralVault} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title ReferralVault
/// @notice Pull-based, non-custodial escrow vault for instant on-chain referral kickbacks.
contract ReferralVault is IReferralVault, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Immutable deployer authorized to bind `launchHook` exactly once.
    address public immutable deployer;

    /// @notice Canonical `LaunchHook` authorized to credit referral balances.
    address public launchHook;

    /// @notice Claimable referral balance per referrer and asset (`address(0)` denotes native `HYPE`).
    mapping(address referrer => mapping(address asset => uint256)) public claimable;

    /// @notice Aggregate unclaimed liability held by this vault per asset (`address(0)` denotes native `HYPE`).
    mapping(address asset => uint256) public totalUnclaimed;

    /// @notice Emitted once when the canonical `LaunchHook` is permanently bound.
    event HookSet(address indexed hook);

    /// @notice Emitted whenever `launchHook` credits referral fees to `referrer`.
    event ReferralCredited(address indexed referrer, address indexed asset, uint256 amount);

    /// @notice Emitted whenever `referrer` claims accrued referral fees in `asset`.
    event ReferralClaimed(address indexed referrer, address indexed asset, uint256 amount);

    /// @notice Records the deploying account for one-time hook wiring.
    constructor() {
        deployer = msg.sender;
    }

    /// @inheritdoc IReferralVault
    function setHookOnce(address hook) external override {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (launchHook != address(0)) revert PourErrors.ConfigLocked();
        if (hook == address(0)) revert PourErrors.ZeroAddress();

        launchHook = hook;
        emit HookSet(hook);
    }

    /// @inheritdoc IReferralVault
    function credit(address referrer, address asset, uint256 amount) external payable override nonReentrant {
        address hook = launchHook;
        if (hook == address(0) || msg.sender != hook) revert PourErrors.Unauthorized();
        if (referrer == address(0)) revert PourErrors.ZeroAddress();
        if (amount == 0) revert PourErrors.ZeroAmount();

        uint256 received;
        if (asset == address(0)) {
            if (msg.value != amount) revert PourErrors.ValueMismatch();
            received = amount;
        } else {
            if (msg.value != 0) revert PourErrors.ValueMismatch();
            uint256 balBefore = IERC20(asset).balanceOf(address(this));
            IERC20(asset).safeTransferFrom(msg.sender, address(this), amount);
            received = IERC20(asset).balanceOf(address(this)) - balBefore;
            if (received == 0) revert PourErrors.ZeroAmount();
        }

        claimable[referrer][asset] += received;
        totalUnclaimed[asset] += received;

        emit ReferralCredited(referrer, asset, received);
    }

    /// @notice Claims the caller's full accrued referral balance in `asset` (`address(0)` for native `HYPE`).
    /// @param asset Token address to claim, or `address(0)` for native `HYPE`.
    function claim(address asset) external nonReentrant {
        uint256 amount = claimable[msg.sender][asset];
        if (amount == 0) revert PourErrors.NothingToClaim();

        _payout(msg.sender, asset, amount);
    }

    /// @notice Claims the caller's accrued referral balances across multiple assets in one transaction.
    /// @dev Skips empty or duplicate entries and reverts if nothing is claimable across `assets`.
    /// @param assets Ordered list of asset addresses (`address(0)` denotes native `HYPE`).
    function claimBatch(address[] calldata assets) external nonReentrant {
        uint256 len = assets.length;
        bool claimedAny = false;

        for (uint256 i; i < len; ++i) {
            address asset = assets[i];
            uint256 amount = claimable[msg.sender][asset];
            if (amount == 0) continue;

            claimedAny = true;
            _payout(msg.sender, asset, amount);
        }

        if (!claimedAny) revert PourErrors.NothingToClaim();
    }

    /// @dev Zeroes accounting before transferring `amount` of `asset` to `referrer` (CEI).
    function _payout(address referrer, address asset, uint256 amount) internal {
        claimable[referrer][asset] = 0;
        totalUnclaimed[asset] -= amount;

        // Caller is restricted to self-claim (`msg.sender`) under `nonReentrant` and strict CEI.
        // forge-lint: disable-next-line(reentrancy-events)
        emit ReferralClaimed(referrer, asset, amount);

        if (asset == address(0)) {
            // Self-claim batch payout under `nonReentrant`; atomic revert protects caller balance.
            // forge-lint: disable-next-line(calls-loop, arbitrary-send-eth)
            (bool ok,) = referrer.call{value: amount}("");
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            IERC20(asset).safeTransfer(referrer, amount);
        }
    }
}
