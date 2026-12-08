// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ISocialFeeVault} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title SocialFeeVault
/// @notice Non-custodial escrow vault holding creator fees for verified X handles with permanent wallet binding.
contract SocialFeeVault is ISocialFeeVault, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Maximum allowed lookahead window for EIP-712 OAuth claim attestations (5 minutes).
    uint256 public constant MAX_CLAIM_DEADLINE_WINDOW = 300;

    /// @notice Mandatory timelock delay before a scheduled OAuth attestor rotation can execute.
    uint256 public constant ATTESTOR_ROTATION_TIMELOCK = 24 hours;

    /// @notice Period after initial fee accrual during which an unbound handle may claim before buyback expiry.
    uint256 public constant UNCLAIMED_EXPIRY = 60 days;

    /// @notice EIP-712 typehash for first-time X-handle claim and wallet-binding attestations.
    bytes32 public constant CLAIM_TYPEHASH = keccak256(
        "ClaimAttestation(bytes32 handleHash,uint256 xUserId,address recipient,uint256 nonce,uint256 deadline)"
    );

    /// @notice Immutable deployer authorized to bind `launchHook` exactly once.
    address public immutable deployer;

    /// @notice Active governance address authorized to manage timelocked attestor rotations.
    address public governance;

    /// @notice Pending governance address nominated for two-step ownership transfer.
    address public pendingGovernance;

    /// @notice Canonical `LaunchHook` authorized to credit social creator fees and receive expired sweeps.
    address public launchHook;

    /// @notice Authorized off-chain OAuth attestor signer for first-time handle claims.
    address public oauthAttestor;

    /// @notice Queued OAuth attestor pending completion of the 24-hour rotation timelock.
    address public pendingAttestor;

    /// @notice Earliest timestamp when `pendingAttestor` may become active.
    uint256 public attestorRotationReadyAt;

    /// @notice Permanently bound payout wallet per normalized X handle hash.
    mapping(bytes32 handleHash => address) public boundWallet;

    /// @notice Immutable numeric X user ID recorded when `handleHash` is first bound.
    mapping(bytes32 handleHash => uint256) public boundXUserId;

    /// @notice Per-handle attestation nonce incremented on binding.
    mapping(bytes32 handleHash => uint256) public nonces;

    /// @notice Unclaimed social fee balance per launched token, X handle hash, and quote asset.
    mapping(address token => mapping(bytes32 handleHash => mapping(address quoteAsset => uint256))) public unclaimed;

    /// @notice Timestamp of the first non-zero credit for a `(token, handleHash)` pair.
    mapping(address token => mapping(bytes32 handleHash => uint256)) public firstAccruedAt;

    /// @notice Emitted when governance initiates a two-step transfer to `pendingGovernance`.
    event GovernanceTransferStarted(address indexed currentGovernance, address indexed pendingGovernance);

    /// @notice Emitted when governance control transfers from `previousGovernance` to `newGovernance`.
    event GovernanceTransferred(address indexed previousGovernance, address indexed newGovernance);

    /// @notice Emitted once when the canonical `LaunchHook` is permanently bound.
    event HookSet(address indexed hook);

    /// @notice Emitted when governance schedules a timelocked OAuth attestor rotation.
    event AttestorRotationScheduled(address indexed currentAttestor, address indexed pendingAttestor, uint256 readyAt);

    /// @notice Emitted when a scheduled OAuth attestor rotation executes after its timelock.
    event AttestorRotated(address indexed previousAttestor, address indexed newAttestor);

    /// @notice Emitted whenever `launchHook` credits social creator fees to `(token, handleHash)`.
    event SocialFeeCredited(
        address indexed token, bytes32 indexed handleHash, address indexed quoteAsset, uint256 amount
    );

    modifier onlyGovernance() {
        if (msg.sender != governance) revert PourErrors.Unauthorized();
        _;
    }

    /// @notice Deploys the vault with initial governance and OAuth attestor addresses.
    /// @param governance_ Non-zero address granted governance authority over attestor rotations.
    /// @param oauthAttestor_ Non-zero EIP-712 signer authorized to attest first-time X handle claims.
    constructor(address governance_, address oauthAttestor_) EIP712("POUR SocialFeeVault", "1") {
        if (governance_ == address(0) || oauthAttestor_ == address(0)) revert PourErrors.ZeroAddress();

        deployer = msg.sender;
        governance = governance_;
        oauthAttestor = oauthAttestor_;

        emit GovernanceTransferred(address(0), governance_);
    }

    /// @notice Starts a two-step governance transfer to `newGovernance`.
    /// @param newGovernance Non-zero address that must call `acceptGovernance` to complete transfer.
    function transferGovernance(address newGovernance) external onlyGovernance {
        if (newGovernance == address(0)) revert PourErrors.ZeroAddress();
        pendingGovernance = newGovernance;
        emit GovernanceTransferStarted(governance, newGovernance);
    }

    /// @notice Completes a pending two-step governance transfer.
    function acceptGovernance() external {
        address newGovernance = pendingGovernance;
        if (newGovernance == address(0) || msg.sender != newGovernance) revert PourErrors.Unauthorized();

        address previousGovernance = governance;
        governance = newGovernance;
        delete pendingGovernance;

        emit GovernanceTransferred(previousGovernance, newGovernance);
    }

    /// @inheritdoc ISocialFeeVault
    function setHookOnce(address hook) external override {
        if (msg.sender != deployer) revert PourErrors.Unauthorized();
        if (launchHook != address(0)) revert PourErrors.ConfigLocked();
        if (hook == address(0)) revert PourErrors.ZeroAddress();

        launchHook = hook;
        emit HookSet(hook);
    }

    /// @notice Schedules a replacement OAuth attestor subject to the mandatory 24-hour timelock.
    /// @param newAttestor Non-zero address proposed as the next OAuth attestor.
    function scheduleAttestorRotation(address newAttestor) external onlyGovernance {
        if (newAttestor == address(0)) revert PourErrors.ZeroAddress();

        uint256 readyAt = block.timestamp + ATTESTOR_ROTATION_TIMELOCK;
        pendingAttestor = newAttestor;
        attestorRotationReadyAt = readyAt;

        emit AttestorRotationScheduled(oauthAttestor, newAttestor, readyAt);
    }

    /// @notice Activates the scheduled OAuth attestor once the 24-hour timelock has elapsed.
    function executeAttestorRotation() external onlyGovernance {
        address newAttestor = pendingAttestor;
        if (newAttestor == address(0)) revert PourErrors.ZeroAddress();
        if (block.timestamp < attestorRotationReadyAt) revert PourErrors.CooldownActive();

        address previousAttestor = oauthAttestor;
        oauthAttestor = newAttestor;
        delete pendingAttestor;
        delete attestorRotationReadyAt;

        emit AttestorRotated(previousAttestor, newAttestor);
    }

    /// @inheritdoc ISocialFeeVault
    function credit(address token, bytes32 handleHash, address quoteAsset, uint256 amount)
        external
        payable
        override
        nonReentrant
    {
        address hook = launchHook;
        if (hook == address(0) || msg.sender != hook) revert PourErrors.Unauthorized();
        if (token == address(0)) revert PourErrors.ZeroAddress();
        if (handleHash == bytes32(0) || amount == 0) revert PourErrors.ZeroAmount();

        if (quoteAsset == address(0)) {
            if (msg.value != amount) revert PourErrors.ZeroAmount();
        } else {
            if (msg.value != 0) revert PourErrors.ZeroAmount();
            IERC20(quoteAsset).safeTransferFrom(msg.sender, address(this), amount);
        }

        if (firstAccruedAt[token][handleHash] == 0) {
            firstAccruedAt[token][handleHash] = block.timestamp;
        }

        unclaimed[token][handleHash][quoteAsset] += amount;

        emit SocialFeeCredited(token, handleHash, quoteAsset, amount);
    }

    /// @notice Returns the EIP-712 domain separator for the current chain and vault address.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }
}
