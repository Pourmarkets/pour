// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPourAlphaVault, IPourAlphaVaultFactory} from "./interfaces/IPourAlphaVault.sol";

/// @title PourAlphaVaultFactory
/// @notice Deploys isolated EIP-1167 `PourAlphaVault` clones with mechanical `[AI]` operator enforcement.
/// @dev Strictly omits any admin sweep or withdrawal function.
contract PourAlphaVaultFactory is IPourAlphaVaultFactory, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant MIN_MANAGER_SEED_KNTQ = 100e18;
    uint16 public constant MAX_TOKEN_WEIGHT_BPS = 2500;
    uint16 public constant MIN_TOKEN_WEIGHT_BPS = 500;
    uint16 public constant MAX_DAILY_DRAWDOWN_BPS = 3000;
    uint16 public constant MIN_DAILY_DRAWDOWN_BPS = 500;
    uint32 public constant MIN_TOKEN_AGE_FLOOR = 60;
    uint256 public constant MAX_NAME_LEN = 48;

    address public immutable vaultImplementation;
    address public immutable kntq;
    address public immutable poolManager;
    address public immutable launchHook;
    address public immutable dividendVault;
    address public immutable buybackVault;

    address public governance;
    address public pendingGovernance;
    bool public creationPaused;

    mapping(address vault => bool) public override isVault;
    address[] private _vaults;

    modifier onlyGovernance() {
        if (msg.sender != governance) revert Unauthorized();
        _;
    }

    constructor(
        address vaultImplementation_,
        address kntq_,
        address poolManager_,
        address launchHook_,
        address dividendVault_,
        address buybackVault_,
        address governance_
    ) {
        if (
            vaultImplementation_ == address(0) || kntq_ == address(0) || poolManager_ == address(0)
                || launchHook_ == address(0) || dividendVault_ == address(0) || buybackVault_ == address(0)
                || governance_ == address(0)
        ) {
            revert ZeroAddress();
        }
        if (vaultImplementation_.code.length == 0) revert InvalidParams();

        vaultImplementation = vaultImplementation_;
        kntq = kntq_;
        poolManager = poolManager_;
        launchHook = launchHook_;
        dividendVault = dividendVault_;
        buybackVault = buybackVault_;
        governance = governance_;

        emit GovernanceTransferred(address(0), governance_);
    }

    /// @inheritdoc IPourAlphaVaultFactory
    function createVault(
        string calldata name,
        bool isAiAgent,
        address operator,
        uint256 managerSeedKntq,
        uint16 maxTokenWeightBps,
        uint16 dailyDrawdownLimitBps,
        uint32 minTokenAgeSec
    ) external override nonReentrant returns (address vault) {
        if (creationPaused) revert CreationPaused();
        uint256 nameLen = bytes(name).length;
        if (nameLen == 0 || nameLen > MAX_NAME_LEN) revert InvalidParams();
        if (managerSeedKntq < MIN_MANAGER_SEED_KNTQ) revert InvalidParams();
        if (maxTokenWeightBps < MIN_TOKEN_WEIGHT_BPS || maxTokenWeightBps > MAX_TOKEN_WEIGHT_BPS) {
            revert InvalidParams();
        }
        if (dailyDrawdownLimitBps < MIN_DAILY_DRAWDOWN_BPS || dailyDrawdownLimitBps > MAX_DAILY_DRAWDOWN_BPS) {
            revert InvalidParams();
        }
        if (minTokenAgeSec < MIN_TOKEN_AGE_FLOOR) revert InvalidParams();
        if (isAiAgent && (operator == address(0) || operator == msg.sender)) revert InvalidAiOperator();

        vault = Clones.clone(vaultImplementation);
        uint256 balBefore = IERC20(kntq).balanceOf(vault);
        IERC20(kntq).safeTransferFrom(msg.sender, vault, managerSeedKntq);
        // Exact balance-delta check intentionally rejects fee-on-transfer seed tokens.
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (IERC20(kntq).balanceOf(vault) - balBefore != managerSeedKntq) revert ExactTransferRequired();

        IPourAlphaVault(vault)
            .initialize(
                msg.sender,
                address(this),
                kntq,
                poolManager,
                launchHook,
                dividendVault,
                buybackVault,
                name,
                isAiAgent,
                operator,
                managerSeedKntq,
                maxTokenWeightBps,
                dailyDrawdownLimitBps,
                minTokenAgeSec
            );

        isVault[vault] = true;
        _vaults.push(vault);

        // Emitted under `nonReentrant` once the clone is funded, initialized, and registered.
        // forge-lint: disable-start(reentrancy-events)
        emit VaultCreated(
            vault,
            msg.sender,
            operator,
            isAiAgent,
            name,
            managerSeedKntq,
            maxTokenWeightBps,
            dailyDrawdownLimitBps,
            minTokenAgeSec
        );
        // forge-lint: disable-end(reentrancy-events)
    }

    /// @inheritdoc IPourAlphaVaultFactory
    function transferGovernance(address newGovernance) external override onlyGovernance {
        if (newGovernance == address(0)) revert ZeroAddress();
        pendingGovernance = newGovernance;
        emit GovernanceTransferStarted(governance, newGovernance);
    }

    /// @inheritdoc IPourAlphaVaultFactory
    function acceptGovernance() external override {
        address nextGov = pendingGovernance;
        if (nextGov == address(0) || msg.sender != nextGov) revert Unauthorized();

        address prevGov = governance;
        governance = nextGov;
        delete pendingGovernance;
        emit GovernanceTransferred(prevGov, nextGov);
    }

    /// @inheritdoc IPourAlphaVaultFactory
    function setCreationPaused(bool paused) external override onlyGovernance {
        creationPaused = paused;
        emit CreationPausedUpdated(paused);
    }

    /// @inheritdoc IPourAlphaVaultFactory
    function vaultCount() external view override returns (uint256) {
        return _vaults.length;
    }

    /// @inheritdoc IPourAlphaVaultFactory
    function vaultAt(uint256 index) external view override returns (address) {
        return _vaults[index];
    }
}
