// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {VaultMode} from "../src/interfaces/IPourInterfaces.sol";

/// @title SetPourPool
/// @notice Governance-only script that validates and permanently locks the `$POUR` pool on `PourBuybackVault`
///         via `setPourPoolOnce(pourToken, poolId)` with dry-run-by-default safety.
contract SetPourPool is Script {
    bytes32 private constant CONFIRM_YES_HASH = keccak256("yes");

    /// @notice Injectable inputs allowing deterministic unit and fork testing without mutating process env vars.
    struct SetPourPoolInput {
        uint256 governancePk;
        address governanceCaller;
        address pourBuybackVault;
        address launchHook;
        address launchFactory;
        address assetRegistry;
        address pourToken;
        bytes32 expectedPoolId;
        bool confirmSet;
    }

    /// @notice Validated on-chain state resolved prior to dry-run reporting or broadcast execution.
    struct ValidatedSetConfig {
        address governanceCaller;
        address pourBuybackVault;
        address launchHook;
        address launchFactory;
        address assetRegistry;
        address pourToken;
        bytes32 poolId;
        address quoteAsset;
        uint32 cooldownSeconds;
        uint128 maxClipHype;
        uint256 pendingHype;
        uint256 pendingQuote;
        bool confirmSet;
    }

    /// @notice Loads configuration from environment variables and executes dry-run or confirmed `setPourPoolOnce`.
    function run() external returns (bytes32 poolId, bool executed) {
        SetPourPoolInput memory input = _loadInputFromEnv();
        return executeSetPourPool(input);
    }

    /// @notice Validates governance authority, unlocked vault state, and all `_validatePourPool`-equivalent checks.
    function validateConfig(SetPourPoolInput memory input) public view returns (ValidatedSetConfig memory cfg) {
        address vaultAddr = input.pourBuybackVault;
        address resolvedHook = input.launchHook;
        if (resolvedHook == address(0) && input.launchFactory != address(0) && input.launchFactory.code.length > 0) {
            resolvedHook = address(LaunchFactory(payable(input.launchFactory)).launchHook());
        }
        if (vaultAddr == address(0) && resolvedHook != address(0) && resolvedHook.code.length > 0) {
            vaultAddr = address(LaunchHook(payable(resolvedHook)).pourBuybackVault());
        }
        require(vaultAddr != address(0) && vaultAddr.code.length > 0, "SET_POUR_POOL:ZERO_VAULT");

        PourBuybackVault vault = PourBuybackVault(payable(vaultAddr));
        address caller = input.governancePk != 0 ? vm.addr(input.governancePk) : input.governanceCaller;
        require(caller != address(0), "SET_POUR_POOL:ZERO_CALLER");
        require(caller == vault.governance(), "SET_POUR_POOL:CALLER_NOT_GOVERNANCE");
        require(!vault.configLocked(), "SET_POUR_POOL:ALREADY_LOCKED");

        address vaultHook = vault.launchHook();
        require(vaultHook != address(0) && vaultHook.code.length > 0, "SET_POUR_POOL:HOOK_UNSET");
        address hookAddr = input.launchHook != address(0) ? input.launchHook : vaultHook;
        require(hookAddr == vaultHook, "SET_POUR_POOL:HOOK_MISMATCH");

        LaunchHook hook = LaunchHook(payable(hookAddr));
        address hookFactory = hook.launchFactory();
        require(hookFactory != address(0) && hookFactory.code.length > 0, "SET_POUR_POOL:FACTORY_UNSET");
        address factoryAddr = input.launchFactory != address(0) ? input.launchFactory : hookFactory;
        require(factoryAddr == hookFactory, "SET_POUR_POOL:FACTORY_MISMATCH");

        address vaultRegistry = address(vault.assetRegistry());
        require(vaultRegistry != address(0) && vaultRegistry.code.length > 0, "SET_POUR_POOL:REGISTRY_UNSET");
        address registryAddr = input.assetRegistry != address(0) ? input.assetRegistry : vaultRegistry;
        require(
            registryAddr == vaultRegistry && registryAddr == address(hook.assetRegistry()),
            "SET_POUR_POOL:REGISTRY_MISMATCH"
        );

        require(input.pourToken != address(0) && input.pourToken.code.length > 0, "SET_POUR_POOL:ZERO_POUR_TOKEN");

        PoolId resolvedId = hook.tokenToPoolId(input.pourToken);
        bytes32 rawPoolId = PoolId.unwrap(resolvedId);
        require(rawPoolId != bytes32(0), "SET_POUR_POOL:POOL_NOT_FOUND");
        if (input.expectedPoolId != bytes32(0)) {
            require(rawPoolId == input.expectedPoolId, "SET_POUR_POOL:POOL_ID_MISMATCH");
        }
        require(hook.poolAuthorized(resolvedId), "SET_POUR_POOL:POOL_NOT_AUTHORIZED");

        // Remaining PoolConfig tuple fields are not required for pool lock validation.
        // forge-lint: disable-next-line(unused-return)
        (address cfgToken, address quoteAsset,,,,,,,, VaultMode vaultMode,,) = hook.poolConfigs(resolvedId);
        require(cfgToken == input.pourToken, "SET_POUR_POOL:CFG_TOKEN_MISMATCH");
        require(vaultMode == VaultMode.POUR_SPLIT, "SET_POUR_POOL:NOT_POUR_SPLIT");

        address expectedQuote = LaunchFactory(payable(factoryAddr)).pourQuoteAsset();
        require(expectedQuote != address(0) && quoteAsset == expectedQuote, "SET_POUR_POOL:QUOTE_MUST_BE_KNTQ");
        require(AssetRegistry(registryAddr).isDirectQuoteEnabled(quoteAsset), "SET_POUR_POOL:QUOTE_NOT_ENABLED");

        cfg.governanceCaller = caller;
        cfg.pourBuybackVault = vaultAddr;
        cfg.launchHook = hookAddr;
        cfg.launchFactory = factoryAddr;
        cfg.assetRegistry = registryAddr;
        cfg.pourToken = input.pourToken;
        cfg.poolId = rawPoolId;
        cfg.quoteAsset = quoteAsset;
        cfg.cooldownSeconds = vault.cooldownSeconds();
        cfg.maxClipHype = vault.maxClipHype();
        cfg.pendingHype = vault.pendingHype();
        cfg.pendingQuote = vault.pendingErc20(quoteAsset);
        cfg.confirmSet = input.confirmSet;
    }

    /// @notice Prints the validated buyback vault lock summary and broadcasts only when `input.confirmSet == true`.
    function executeSetPourPool(SetPourPoolInput memory input) public returns (bytes32 poolId, bool executed) {
        ValidatedSetConfig memory cfg = validateConfig(input);
        _logSummary(cfg);

        if (!cfg.confirmSet) {
            console2.log("Status:               DRY RUN ONLY (set CONFIRM_SET_POUR_POOL=yes to broadcast)");
            return (cfg.poolId, false);
        }

        if (input.governancePk != 0) {
            vm.startBroadcast(input.governancePk);
        } else {
            vm.startBroadcast(cfg.governanceCaller);
        }

        PourBuybackVault vault = PourBuybackVault(payable(cfg.pourBuybackVault));
        vault.setPourPoolOnce(cfg.pourToken, cfg.poolId);

        vm.stopBroadcast();

        require(vault.configLocked(), "SET_POUR_POOL:NOT_LOCKED");
        require(vault.pourToken() == cfg.pourToken, "SET_POUR_POOL:TOKEN_NOT_SET");
        require(vault.pourPoolId() == cfg.poolId, "SET_POUR_POOL:POOL_ID_NOT_SET");

        console2.log("Status:               LOCKED PERMANENTLY");
        return (cfg.poolId, true);
    }

    function _loadInputFromEnv() internal view returns (SetPourPoolInput memory input) {
        uint256 govPk = vm.envOr("POUR_GOVERNANCE_PRIVATE_KEY", uint256(0));
        if (govPk == 0) {
            govPk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        }

        address vaultAddr = vm.envOr("POUR_BUYBACK_VAULT", address(0));
        if (vaultAddr == address(0)) {
            vaultAddr = vm.envOr("POUR_POUR_BUYBACK_VAULT", address(0));
        }

        string memory confirm = vm.envOr("CONFIRM_SET_POUR_POOL", string(""));

        input.governancePk = govPk;
        input.governanceCaller = govPk != 0 ? vm.addr(govPk) : msg.sender;
        input.pourBuybackVault = vaultAddr;
        input.launchHook = vm.envOr("POUR_LAUNCH_HOOK", address(0));
        input.launchFactory = vm.envOr("POUR_LAUNCH_FACTORY", address(0));
        input.assetRegistry = vm.envOr("POUR_ASSET_REGISTRY", address(0));
        input.pourToken = vm.envAddress("POUR_TOKEN_ADDRESS");
        input.expectedPoolId = vm.envOr("POUR_POOL_ID", bytes32(0));
        input.confirmSet = keccak256(bytes(confirm)) == CONFIRM_YES_HASH;
    }

    function _logSummary(ValidatedSetConfig memory cfg) internal pure {
        console2.log("=== SetPourPool Summary ===");
        console2.log("PourBuybackVault:    ", cfg.pourBuybackVault);
        console2.log("Governance caller:   ", cfg.governanceCaller);
        console2.log("LaunchHook:          ", cfg.launchHook);
        console2.log("LaunchFactory:       ", cfg.launchFactory);
        console2.log("AssetRegistry:       ", cfg.assetRegistry);
        console2.log("PourToken:           ", cfg.pourToken);
        console2.log("PoolId:              ", vm.toString(cfg.poolId));
        console2.log("QuoteAsset (KNTQ):   ", cfg.quoteAsset);
        console2.log("Cooldown (seconds):  ", uint256(cfg.cooldownSeconds));
        console2.log("MaxClipHype (wei):   ", uint256(cfg.maxClipHype));
        console2.log("Pending HYPE (wei):  ", cfg.pendingHype);
        console2.log("Pending KNTQ (wei):  ", cfg.pendingQuote);
    }
}
