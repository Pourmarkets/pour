// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {PourAlphaVault} from "../src/PourAlphaVault.sol";
import {PourAlphaVaultFactory} from "../src/PourAlphaVaultFactory.sol";

/// @title DeployPourAlphaVaults
/// @notice Env-driven, dry-run-by-default deployment script for standalone `PourAlphaVault` and `PourAlphaVaultFactory`.
contract DeployPourAlphaVaults is Script {
    bytes32 private constant CONFIRM_YES_HASH = keccak256("yes");

    /// @notice Injectable inputs allowing deterministic unit and fork testing without mutating process env vars.
    struct DeployInput {
        uint256 deployerPk;
        address deployerCaller;
        address governance;
        address kntq;
        address poolManager;
        address launchHook;
        address dividendVault;
        address buybackVault;
        bool confirmDeploy;
    }

    /// @notice Loads configuration strictly from environment variables and runs dry-run or confirmed deployment.
    function run() external returns (address implementation, address factory, bool executed) {
        DeployInput memory input = _loadInputFromEnv();
        return executeDeploy(input);
    }

    /// @notice Validates all required non-zero addresses and confirms live dependency bytecode exists.
    function validateConfig(DeployInput memory input) public view {
        address caller = input.deployerPk != 0 ? vm.addr(input.deployerPk) : input.deployerCaller;
        require(caller != address(0), "DEPLOY_ALPHA:ZERO_CALLER");
        require(input.governance != address(0), "DEPLOY_ALPHA:ZERO_GOVERNANCE");
        require(input.kntq != address(0) && input.kntq.code.length > 0, "DEPLOY_ALPHA:INVALID_KNTQ");
        require(
            input.poolManager != address(0) && input.poolManager.code.length > 0, "DEPLOY_ALPHA:INVALID_POOL_MANAGER"
        );
        require(input.launchHook != address(0) && input.launchHook.code.length > 0, "DEPLOY_ALPHA:INVALID_HOOK");
        require(
            input.dividendVault != address(0) && input.dividendVault.code.length > 0,
            "DEPLOY_ALPHA:INVALID_DIVIDEND_VAULT"
        );
        require(
            input.buybackVault != address(0) && input.buybackVault.code.length > 0, "DEPLOY_ALPHA:INVALID_BUYBACK_VAULT"
        );
    }

    /// @notice Logs the validated deployment summary and deploys only when `input.confirmDeploy == true`.
    function executeDeploy(DeployInput memory input)
        public
        returns (address implementation, address factory, bool executed)
    {
        validateConfig(input);
        _logSummary(input);

        if (!input.confirmDeploy) {
            console2.log("Status:               DRY RUN ONLY (set CONFIRM_DEPLOY_POUR_ALPHA_VAULTS=yes to broadcast)");
            return (address(0), address(0), false);
        }

        if (input.deployerPk != 0) {
            vm.startBroadcast(input.deployerPk);
        } else {
            vm.startBroadcast(input.deployerCaller);
        }

        PourAlphaVault impl = new PourAlphaVault();
        PourAlphaVaultFactory fac = new PourAlphaVaultFactory(
            address(impl),
            input.kntq,
            input.poolManager,
            input.launchHook,
            input.dividendVault,
            input.buybackVault,
            input.governance
        );

        vm.stopBroadcast();

        implementation = address(impl);
        factory = address(fac);
        require(implementation.code.length > 0, "DEPLOY_ALPHA:NO_IMPL_CODE");
        require(factory.code.length > 0, "DEPLOY_ALPHA:NO_FACTORY_CODE");
        require(fac.vaultImplementation() == implementation, "DEPLOY_ALPHA:IMPL_MISMATCH");
        require(fac.kntq() == input.kntq, "DEPLOY_ALPHA:KNTQ_MISMATCH");
        require(fac.poolManager() == input.poolManager, "DEPLOY_ALPHA:PM_MISMATCH");
        require(fac.launchHook() == input.launchHook, "DEPLOY_ALPHA:HOOK_MISMATCH");
        require(fac.dividendVault() == input.dividendVault, "DEPLOY_ALPHA:DIV_MISMATCH");
        require(fac.buybackVault() == input.buybackVault, "DEPLOY_ALPHA:BBV_MISMATCH");
        require(fac.governance() == input.governance, "DEPLOY_ALPHA:GOV_MISMATCH");

        console2.log("PourAlphaVault impl:  ", implementation);
        console2.log("PourAlphaVaultFactory:", factory);
        return (implementation, factory, true);
    }

    function _loadInputFromEnv() internal view returns (DeployInput memory input) {
        uint256 pk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        string memory confirm = vm.envOr("CONFIRM_DEPLOY_POUR_ALPHA_VAULTS", string(""));

        input.deployerPk = pk;
        input.deployerCaller = pk != 0 ? vm.addr(pk) : msg.sender;
        input.governance = vm.envAddress("POUR_GOVERNANCE");
        input.kntq = vm.envAddress("POUR_KNTQ");
        input.poolManager = vm.envAddress("POUR_POOL_MANAGER");
        input.launchHook = vm.envAddress("POUR_LAUNCH_HOOK");
        input.dividendVault = vm.envAddress("POUR_DIVIDEND_VAULT");
        input.buybackVault = vm.envAddress("POUR_BUYBACK_VAULT");
        input.confirmDeploy = keccak256(bytes(confirm)) == CONFIRM_YES_HASH;
    }

    function _logSummary(DeployInput memory input) internal pure {
        console2.log("=== DeployPourAlphaVaults Summary ===");
        console2.log("Governance:           ", input.governance);
        console2.log("KNTQ:                 ", input.kntq);
        console2.log("PoolManager:          ", input.poolManager);
        console2.log("LaunchHook:           ", input.launchHook);
        console2.log("DividendVault:        ", input.dividendVault);
        console2.log("BuybackVault:         ", input.buybackVault);
    }
}
