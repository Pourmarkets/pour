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

        if (asset == address(0)) {
            if (msg.value != amount) revert PourErrors.ZeroAmount();
        } else {
            if (msg.value != 0) revert PourErrors.ZeroAmount();
            IERC20(asset).safeTransferFrom(msg.sender, address(this), amount);
        }

        claimable[referrer][asset] += amount;
        totalUnclaimed[asset] += amount;

        emit ReferralCredited(referrer, asset, amount);
    }
}
