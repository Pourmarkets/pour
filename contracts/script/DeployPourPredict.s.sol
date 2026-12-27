// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {PourPredict} from "../src/PourPredict.sol";

/// @title DeployPourPredict
/// @notice Env-driven, dry-run-by-default deployment script for standalone `PourPredict`.
contract DeployPourPredict is Script {
    bytes32 private constant CONFIRM_YES_HASH = keccak256("yes");
    uint256 public constant DEFAULT_MIN_DEPTH_KNTQ = 100 ether;
    uint256 public constant DEFAULT_GLOBAL_POT_CEILING_KNTQ = 50_000 ether;

    /// @notice Injectable inputs allowing deterministic unit and fork testing without mutating process env vars.
    struct DeployInput {
        uint256 deployerPk;
        address deployerCaller;
        address governance;
        address curator;
        address treasury;
        address kntq;
        address launchHook;
        address poolManager;
        address assetRegistry;
        address pourBuybackVault;
        uint256 minDepthKntq;
        uint256 globalPotCeilingKntq;
        bool confirmDeploy;
    }

    /// @notice Loads configuration strictly from environment variables and runs dry-run or confirmed deployment.
    function run() external returns (address deployed, bool executed) {
        DeployInput memory input = _loadInputFromEnv();
        return executeDeploy(input);
    }

    /// @notice Validates all required non-zero addresses, deployed v5 dependency code, and risk parameter bounds.
    function validateConfig(DeployInput memory input) public view {
        address caller = input.deployerPk != 0 ? vm.addr(input.deployerPk) : input.deployerCaller;
        require(caller != address(0), "DEPLOY_PREDICT:ZERO_CALLER");
        require(input.governance != address(0), "DEPLOY_PREDICT:ZERO_GOVERNANCE");
        require(input.curator != address(0), "DEPLOY_PREDICT:ZERO_CURATOR");
        require(input.treasury != address(0), "DEPLOY_PREDICT:ZERO_TREASURY");
        require(input.kntq != address(0) && input.kntq.code.length > 0, "DEPLOY_PREDICT:INVALID_KNTQ");
        require(input.launchHook != address(0) && input.launchHook.code.length > 0, "DEPLOY_PREDICT:INVALID_HOOK");
        require(
            input.poolManager != address(0) && input.poolManager.code.length > 0, "DEPLOY_PREDICT:INVALID_POOL_MANAGER"
        );
        require(
            input.assetRegistry != address(0) && input.assetRegistry.code.length > 0,
            "DEPLOY_PREDICT:INVALID_ASSET_REGISTRY"
        );
        require(
            input.pourBuybackVault != address(0) && input.pourBuybackVault.code.length > 0,
            "DEPLOY_PREDICT:INVALID_BUYBACK_VAULT"
        );
        require(input.minDepthKntq > 0, "DEPLOY_PREDICT:ZERO_MIN_DEPTH");
        require(input.globalPotCeilingKntq >= 10 ether, "DEPLOY_PREDICT:POT_CEILING_TOO_LOW");
    }

    /// @notice Logs the validated deployment summary and deploys only when `input.confirmDeploy == true`.
    function executeDeploy(DeployInput memory input) public returns (address deployed, bool executed) {
        validateConfig(input);
        _logSummary(input);

        if (!input.confirmDeploy) {
            console2.log("Status:               DRY RUN ONLY (set CONFIRM_DEPLOY_POUR_PREDICT=yes to broadcast)");
            return (address(0), false);
        }

        if (input.deployerPk != 0) {
            vm.startBroadcast(input.deployerPk);
        } else {
            vm.startBroadcast(input.deployerCaller);
        }

        PourPredict predict = new PourPredict(
            input.governance,
            input.curator,
            input.treasury,
            input.kntq,
            input.launchHook,
            input.poolManager,
            input.assetRegistry,
            input.pourBuybackVault,
            input.minDepthKntq,
            input.globalPotCeilingKntq
        );

        vm.stopBroadcast();

        deployed = address(predict);
        require(deployed.code.length > 0, "DEPLOY_PREDICT:NO_CODE");
        require(predict.governance() == input.governance, "DEPLOY_PREDICT:GOV_MISMATCH");
        require(predict.curator() == input.curator, "DEPLOY_PREDICT:CURATOR_MISMATCH");
        require(predict.treasury() == input.treasury, "DEPLOY_PREDICT:TREASURY_MISMATCH");

        console2.log("PourPredict deployed: ", deployed);
        return (deployed, true);
    }

    function _loadInputFromEnv() internal view returns (DeployInput memory input) {
        uint256 pk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        string memory confirm = vm.envOr("CONFIRM_DEPLOY_POUR_PREDICT", string(""));

        input.deployerPk = pk;
        input.deployerCaller = pk != 0 ? vm.addr(pk) : msg.sender;
        input.governance = vm.envAddress("POUR_GOVERNANCE");
        input.curator = vm.envAddress("POUR_PREDICT_CURATOR");
        input.treasury = vm.envAddress("POUR_TREASURY");
        input.kntq = vm.envAddress("POUR_KNTQ");
        input.launchHook = vm.envAddress("POUR_LAUNCH_HOOK");
        input.poolManager = vm.envAddress("POUR_POOL_MANAGER");
        input.assetRegistry = vm.envAddress("POUR_ASSET_REGISTRY");
        input.pourBuybackVault = vm.envAddress("POUR_BUYBACK_VAULT");
        input.minDepthKntq = vm.envOr("POUR_PREDICT_MIN_DEPTH_KNTQ", DEFAULT_MIN_DEPTH_KNTQ);
        input.globalPotCeilingKntq = vm.envOr("POUR_PREDICT_GLOBAL_POT_CEILING_KNTQ", DEFAULT_GLOBAL_POT_CEILING_KNTQ);
        input.confirmDeploy = keccak256(bytes(confirm)) == CONFIRM_YES_HASH;
    }

    function _logSummary(DeployInput memory input) internal pure {
        console2.log("=== DeployPourPredict Summary ===");
        console2.log("Governance:           ", input.governance);
        console2.log("Curator:              ", input.curator);
        console2.log("Treasury:             ", input.treasury);
        console2.log("KNTQ:                 ", input.kntq);
        console2.log("LaunchHook:           ", input.launchHook);
        console2.log("PoolManager:          ", input.poolManager);
        console2.log("AssetRegistry:        ", input.assetRegistry);
        console2.log("PourBuybackVault:     ", input.pourBuybackVault);
        console2.log("MinDepthKntq (wei):   ", input.minDepthKntq);
        console2.log("PotCeiling (wei):     ", input.globalPotCeilingKntq);
    }
}
