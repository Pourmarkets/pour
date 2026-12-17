// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ILaunchHook, ISocialFeeVault} from "./interfaces/IPourInterfaces.sol";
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
        "ClaimAttestation(address token,bytes32 handleHash,uint256 xUserId,address quoteAsset,address recipient,uint256 nonce,uint256 deadline)"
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

    /// @notice Emitted when governance immediately revokes the active OAuth attestor.
    event AttestorRevoked(address indexed previousAttestor);

    /// @notice Emitted whenever `launchHook` credits social creator fees to `(token, handleHash)`.
    event SocialFeeCredited(
        address indexed token, bytes32 indexed handleHash, address indexed quoteAsset, uint256 amount
    );

    /// @notice Emitted once when an X handle hash is permanently bound to an on-chain wallet and numeric X user ID.
    event HandleBound(bytes32 indexed handleHash, uint256 indexed xUserId, address indexed wallet);

    /// @notice Emitted whenever accrued social fees are claimed for `(token, handleHash)`.
    event SocialFeeClaimed(
        address indexed token, bytes32 indexed handleHash, address indexed quoteAsset, address recipient, uint256 amount
    );

    /// @notice Emitted when the owner of a bound X handle transfers payout authority to a new wallet.
    event BoundWalletTransferred(bytes32 indexed handleHash, address indexed previousWallet, address indexed newWallet);

    /// @notice Emitted when unclaimed fees from an unbound handle expire after 60 days and sweep to token buyback.
    event ExpiredSocialFeeSwept(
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
        // 24-hour rotation timelock tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < attestorRotationReadyAt) revert PourErrors.CooldownActive();

        address previousAttestor = oauthAttestor;
        oauthAttestor = newAttestor;
        delete pendingAttestor;
        delete attestorRotationReadyAt;

        emit AttestorRotated(previousAttestor, newAttestor);
    }

    /// @notice Immediately revokes the active OAuth attestor with zero delay and clears any pending rotation.
    /// @dev Blocks new `claimWithAttestation` calls while allowing already-bound handles to claim via `claimBound`.
    function emergencyRevokeAttestor() external onlyGovernance {
        address previousAttestor = oauthAttestor;
        oauthAttestor = address(0);
        delete pendingAttestor;
        delete attestorRotationReadyAt;

        emit AttestorRevoked(previousAttestor);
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

        uint256 received;
        if (quoteAsset == address(0)) {
            if (msg.value != amount) revert PourErrors.ValueMismatch();
            received = amount;
        } else {
            if (msg.value != 0) revert PourErrors.ValueMismatch();
            uint256 balBefore = IERC20(quoteAsset).balanceOf(address(this));
            IERC20(quoteAsset).safeTransferFrom(msg.sender, address(this), amount);
            received = IERC20(quoteAsset).balanceOf(address(this)) - balBefore;
            if (received == 0) revert PourErrors.ZeroAmount();
        }

        if (firstAccruedAt[token][handleHash] == 0) {
            firstAccruedAt[token][handleHash] = block.timestamp;
        }

        unclaimed[token][handleHash][quoteAsset] += received;

        emit SocialFeeCredited(token, handleHash, quoteAsset, received);
    }

    /// @notice Claims initial accrued fees for an unbound X handle using a short-lived EIP-712 OAuth attestation.
    /// @dev Permanently binds `handleHash` to `recipient` and records `xUserId`, blocking any future attestor override.
    /// @param token Launched token address whose accrued social fees are being claimed.
    /// @param handleHash `keccak256` hash of the normalized X handle.
    /// @param xUserId Immutable numeric X account ID verified by the OAuth attestor.
    /// @param quoteAsset Quote currency to claim (`address(0)` denotes native `HYPE`).
    /// @param recipient Wallet address receiving the payout and permanent binding for `handleHash`.
    /// @param deadline Unix timestamp after which the attestation expires (at most `MAX_CLAIM_DEADLINE_WINDOW` ahead).
    /// @param sig EIP-712 ECDSA signature from `oauthAttestor`.
    function claimWithAttestation(
        address token,
        bytes32 handleHash,
        uint256 xUserId,
        address quoteAsset,
        address recipient,
        uint256 deadline,
        bytes calldata sig
    ) external nonReentrant {
        if (boundWallet[handleHash] != address(0)) revert PourErrors.HandleAlreadyBound();
        address attestor = oauthAttestor;
        if (attestor == address(0)) revert PourErrors.Unauthorized();
        if (token == address(0) || recipient == address(0)) revert PourErrors.ZeroAddress();
        if (handleHash == bytes32(0) || xUserId == 0) revert PourErrors.ZeroAmount();
        // Attestation expiry window is minutes long and safe against minor block timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        // forge-lint: disable-next-line(block-timestamp)
        if (deadline > block.timestamp + MAX_CLAIM_DEADLINE_WINDOW) revert PourErrors.DeadlineTooFar();

        uint256 nonce = nonces[handleHash];
        bytes32 structHash =
            keccak256(abi.encode(CLAIM_TYPEHASH, token, handleHash, xUserId, quoteAsset, recipient, nonce, deadline));
        bytes32 digest = _hashTypedDataV4(structHash);
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest, sig);
        if (err != ECDSA.RecoverError.NoError || signer != attestor) revert PourErrors.InvalidSignature();

        uint256 amount = unclaimed[token][handleHash][quoteAsset];

        nonces[handleHash] = nonce + 1;
        boundWallet[handleHash] = recipient;
        boundXUserId[handleHash] = xUserId;

        emit HandleBound(handleHash, xUserId, recipient);

        if (amount > 0) {
            unclaimed[token][handleHash][quoteAsset] = 0;
            emit SocialFeeClaimed(token, handleHash, quoteAsset, recipient, amount);
            _transferOut(quoteAsset, recipient, amount);
        }
    }

    /// @notice Trustlessly claims accrued fees for an already-bound X handle from its bound wallet.
    /// @param token Launched token address whose accrued social fees are being claimed.
    /// @param handleHash `keccak256` hash of the bound X handle.
    /// @param quoteAsset Quote currency to claim (`address(0)` denotes native `HYPE`).
    function claimBound(address token, bytes32 handleHash, address quoteAsset) external nonReentrant {
        address owner = boundWallet[handleHash];
        if (owner == address(0)) revert PourErrors.HandleNotBound();
        if (msg.sender != owner) revert PourErrors.Unauthorized();

        uint256 amount = unclaimed[token][handleHash][quoteAsset];
        if (amount == 0) revert PourErrors.NothingToClaim();

        unclaimed[token][handleHash][quoteAsset] = 0;

        emit SocialFeeClaimed(token, handleHash, quoteAsset, owner, amount);

        _transferOut(quoteAsset, owner, amount);
    }

    /// @notice Transfers permanent payout control for a bound X handle to `newWallet`.
    /// @param handleHash `keccak256` hash of the bound X handle.
    /// @param newWallet Non-zero wallet address taking over future trustless claims.
    function transferBoundWallet(bytes32 handleHash, address newWallet) external {
        address owner = boundWallet[handleHash];
        if (owner == address(0)) revert PourErrors.HandleNotBound();
        if (msg.sender != owner) revert PourErrors.Unauthorized();
        if (newWallet == address(0)) revert PourErrors.ZeroAddress();

        boundWallet[handleHash] = newWallet;

        emit BoundWalletTransferred(handleHash, owner, newWallet);
    }

    /// @notice Permissionlessly sweeps unclaimed fees for an unbound handle to `launchHook` buyback after 60 days.
    /// @param token Launched token address receiving the buyback-and-burn accrual.
    /// @param handleHash `keccak256` hash of the unbound X handle.
    /// @param quoteAsset Quote currency to sweep (`address(0)` denotes native `HYPE`).
    function sweepExpiredToBurn(address token, bytes32 handleHash, address quoteAsset) external nonReentrant {
        if (boundWallet[handleHash] != address(0)) revert PourErrors.HandleAlreadyBound();

        uint256 firstAt = firstAccruedAt[token][handleHash];
        // 60-day unclaimed sweep expiry is unaffected by validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (firstAt == 0 || block.timestamp < firstAt + UNCLAIMED_EXPIRY) revert PourErrors.ExpiryNotReached();

        uint256 amount = unclaimed[token][handleHash][quoteAsset];
        if (amount == 0) revert PourErrors.NothingToClaim();

        unclaimed[token][handleHash][quoteAsset] = 0;
        firstAccruedAt[token][handleHash] = 0;

        emit ExpiredSocialFeeSwept(token, handleHash, quoteAsset, amount);

        address hook = launchHook;
        if (quoteAsset == address(0)) {
            // Sweeps expired funds strictly to the governance-bound LaunchHook buyback contract.
            // forge-lint: disable-next-line(arbitrary-send-eth)
            ILaunchHook(hook).accrueTokenBuyback{value: amount}(token, address(0), amount);
        } else {
            IERC20(quoteAsset).forceApprove(hook, amount);
            ILaunchHook(hook).accrueTokenBuyback(token, quoteAsset, amount);
            IERC20(quoteAsset).forceApprove(hook, 0);
        }
    }

    /// @notice Returns the EIP-712 domain separator for the current chain and vault address.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @dev Transfers `amount` of native `HYPE` or an ERC-20 `quoteAsset` to `recipient`.
    function _transferOut(address quoteAsset, address recipient, uint256 amount) internal {
        if (quoteAsset == address(0)) {
            // Recipient is either the attested X-handle owner or the already-bound wallet (`msg.sender`).
            // forge-lint: disable-next-line(arbitrary-send-eth)
            (bool ok,) = recipient.call{value: amount}("");
            if (!ok) revert PourErrors.NativeTransferFailed();
        } else {
            IERC20(quoteAsset).safeTransfer(recipient, amount);
        }
    }
}
