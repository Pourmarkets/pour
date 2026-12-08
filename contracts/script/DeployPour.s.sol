// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {MemeToken} from "../src/MemeToken.sol";
import {ProtoBuybackVault} from "../src/ProtoBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {ZapRouter} from "../src/ZapRouter.sol";
import {AssetConfig} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

/// @notice Minimal Safe v1.4.1 threshold interface enforced for mainnet governance and treasury wallets.
interface ISafeThreshold {
    function getThreshold() external view returns (uint256);
}

/// @title DeployPour
/// @notice Deterministic deployment and wiring script for the full POUR protocol suite on Elysium (`99901` / `99801`).
contract DeployPour is Script {
    uint256 public constant ELYSIUM_TESTNET_CHAIN_ID = 99_801;
    uint256 public constant ELYSIUM_MAINNET_CHAIN_ID = 99_901;
    uint256 public constant LOCAL_ANVIL_CHAIN_ID = 31_337;

    /// @notice Exact 14-bit Uniswap V4 hook permission bitmask (`0x20CC`) required by `LaunchHook`.
    uint160 public constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    /// @notice Canonical Arachnid deterministic `CREATE2` deployer verified live on Elysium (`99901`).
    address public constant ARACHNID_CREATE2 = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    // Canonical Elysium Mainnet (99901) infrastructure defaults.
    address public constant ELYSIUM_POOL_MANAGER = 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1;
    address public constant ELYSIUM_SWAP_ROUTER_02 = 0x2d01411773c8C24805306E89A41F7855C3c4Fe65;
    address public constant ELYSIUM_WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
    address public constant ELYSIUM_MONTRA_REGISTRY = 0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7;

    // Canonical Elysium Mainnet (99901) Tier 1 / Tier 2 / Tier 3 hard assets.
    address public constant ELYSIUM_USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address public constant ELYSIUM_KHYPE = 0x248888D396A546A69A188f3Deb476964e581E9d0;
    address public constant ELYSIUM_UBTC = 0xE9C29585EAe4B9a55b02a9605AEa892B40d972E8;
    address public constant ELYSIUM_WNVDAX = 0x11265018bF2d5a99fb71EFaE73aD670203C1dF44;
    address public constant ELYSIUM_EQSPCX = 0x8264c91CedFE6CC078116083d5a3e198c16B1898;
    address public constant ELYSIUM_WSPYX = 0x437c847644ff22Cbcf0eA56896aA25504Aad93b4;
    address public constant ELYSIUM_EQTSLA = 0x7559191F12413d122493Fe43dE6d0B4544C6579F;
    address public constant ELYSIUM_WQQQX = 0x9039Ebd84eE2a0e198EB265E692390762995872C;
    address public constant ELYSIUM_EQAAPL = 0x60F8bf68d4B85CB9079FE68742edAd328d35f004;
    address public constant ELYSIUM_EQAMZN = 0xA98485140Bc6d87C74B5fd59D11F086221Cef0bC;
    address public constant ELYSIUM_EQGOOG = 0x3ADb8e7a4EDa0A1581b59AA168Aa5dbCB2880f51;
    address public constant ELYSIUM_EQMETA = 0x6a62E27ea23a933990e3B444cC23809314E9991B;
    address public constant ELYSIUM_EQMSFT = 0x05a297057bC92CeA0259D87901a65284E2E32026;
    address public constant ELYSIUM_EQMU = 0x85854E22a602FFF395240d0739D42E51f542018a;

    uint128 public constant DEFAULT_PROTO_MAX_CLIP_HYPE = 50 ether;
    uint32 public constant DEFAULT_PROTO_COOLDOWN = 300;

    /// @notice Resolved external dependencies and protocol role addresses for a single deployment run.
    struct DeployConfig {
        address deployer;
        address governance;
        address treasury;
        address keeper;
        address oauthAttestor;
        address saltSigner;
        address poolManager;
        address swapRouter02;
        address whype;
        address montraRegistry;
        uint128 protoMaxClipHype;
        uint32 protoCooldownSeconds;
    }

    /// @notice Deployed POUR protocol contract addresses returned by `run()`.
    struct DeployedAddresses {
        address assetRegistry;
        address memeTokenImpl;
        address referralVault;
        address socialFeeVault;
        address hardAssetFiller;
        address hardAssetDividendVault;
        address dailyArena;
        address protoBuybackVault;
        address launchHook;
        address launchFactory;
        address zapRouter;
    }

    function run() external returns (DeployedAddresses memory deployed) {
        if (
            block.chainid != ELYSIUM_TESTNET_CHAIN_ID && block.chainid != ELYSIUM_MAINNET_CHAIN_ID
                && block.chainid != LOCAL_ANVIL_CHAIN_ID
        ) {
            revert PourErrors.Unauthorized();
        }
        if (ARACHNID_CREATE2.code.length == 0) revert PourErrors.ZeroAddress();

        uint256 deployerPk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        address deployer = deployerPk != 0 ? vm.addr(deployerPk) : msg.sender;

        if (deployerPk != 0) {
            vm.startBroadcast(deployerPk);
        } else {
            vm.startBroadcast(deployer);
        }

        DeployConfig memory cfg = _loadAndValidateConfig(deployer);

        // 1. Deploy independent core contracts and vaults.
        AssetRegistry registry = new AssetRegistry(cfg.governance);
        MemeToken memeImpl = new MemeToken();
        ReferralVault referralVault = new ReferralVault();
        SocialFeeVault socialFeeVault = new SocialFeeVault(cfg.governance, cfg.oauthAttestor);
        HardAssetFiller filler = new HardAssetFiller(cfg.governance, cfg.treasury, cfg.keeper);
        HardAssetDividendVault dividendVault = new HardAssetDividendVault(
            cfg.governance, cfg.keeper, address(registry), cfg.swapRouter02, cfg.whype, address(filler)
        );
        DailyArena dailyArena = new DailyArena();
        ProtoBuybackVault protoBuybackVault = new ProtoBuybackVault(
            cfg.governance,
            cfg.keeper,
            address(registry),
            cfg.swapRouter02,
            cfg.whype,
            cfg.protoMaxClipHype,
            cfg.protoCooldownSeconds
        );

        // 2. Mine exact 0x20CC CREATE2 salt and deploy LaunchHook via Arachnid Deterministic Deployer.
        LaunchHook hook = _deployLaunchHookDeterministic(
            cfg,
            address(registry),
            address(referralVault),
            address(socialFeeVault),
            address(dividendVault),
            address(dailyArena),
            address(protoBuybackVault)
        );

        // 3. Deploy ZapRouter and LaunchFactory.
        ZapRouter zapRouter = new ZapRouter(cfg.poolManager, address(hook), cfg.swapRouter02, cfg.whype);
        LaunchFactory factory = new LaunchFactory(
            cfg.poolManager,
            address(registry),
            address(hook),
            address(dividendVault),
            address(memeImpl),
            cfg.whype,
            cfg.montraRegistry,
            cfg.governance,
            cfg.saltSigner
        );

        // 4. Execute all immutable one-time cross-contract wiring calls.
        factory.setZapRouterOnce(address(zapRouter));
        hook.setLaunchFactoryOnce(address(factory));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));

        // 5. Post-deploy wiring assertions guaranteeing zero unwired dependencies.
        _verifyWiring(factory, hook, referralVault, socialFeeVault, dividendVault, dailyArena, filler, zapRouter);

        // 6. Seed canonical Elysium Tier 1/2/3 AssetRegistry configs (direct if deployer == governance, else Safe calldata).
        _seedOrLogGovernanceSetup(cfg, registry, protoBuybackVault, address(zapRouter));

        vm.stopBroadcast();

        deployed = DeployedAddresses({
            assetRegistry: address(registry),
            memeTokenImpl: address(memeImpl),
            referralVault: address(referralVault),
            socialFeeVault: address(socialFeeVault),
            hardAssetFiller: address(filler),
            hardAssetDividendVault: address(dividendVault),
            dailyArena: address(dailyArena),
            protoBuybackVault: address(protoBuybackVault),
            launchHook: address(hook),
            launchFactory: address(factory),
            zapRouter: address(zapRouter)
        });

        _logDeploymentSummary(deployed);
    }

    function _loadAndValidateConfig(address deployer) internal returns (DeployConfig memory cfg) {
        cfg.deployer = deployer;
        cfg.protoMaxClipHype = uint128(vm.envOr("POUR_PROTO_MAX_CLIP_HYPE", uint256(DEFAULT_PROTO_MAX_CLIP_HYPE)));
        cfg.protoCooldownSeconds = uint32(vm.envOr("POUR_PROTO_COOLDOWN", uint256(DEFAULT_PROTO_COOLDOWN)));
        cfg.saltSigner = vm.envOr("POUR_SALT_SIGNER", address(0));

        if (block.chainid == ELYSIUM_MAINNET_CHAIN_ID) {
            cfg.governance = vm.envAddress("POUR_GOVERNANCE");
            cfg.treasury = vm.envAddress("POUR_TREASURY");
            cfg.keeper = vm.envAddress("POUR_KEEPER");
            cfg.oauthAttestor = vm.envAddress("POUR_OAUTH_ATTESTOR");
            cfg.poolManager = vm.envOr("POUR_POOL_MANAGER", ELYSIUM_POOL_MANAGER);
            cfg.swapRouter02 = vm.envOr("POUR_SWAP_ROUTER_02", ELYSIUM_SWAP_ROUTER_02);
            cfg.whype = vm.envOr("POUR_WHYPE", ELYSIUM_WHYPE);
            // Note: raw Elysium 0xF1E2...2aa7 is Montra's Protocol Directory; override with an IMontraRegistry adapter
            // via POUR_MONTRA_REGISTRY before enabling mainnet Montra CTO launches.
            cfg.montraRegistry = vm.envOr("POUR_MONTRA_REGISTRY", ELYSIUM_MONTRA_REGISTRY);

            // Enforce >= 2-of-3 Safe multisig threshold on both Governance and Treasury on Elysium Mainnet (99901).
            _requireSafeThreshold(cfg.governance);
            _requireSafeThreshold(cfg.treasury);
        } else if (block.chainid == ELYSIUM_TESTNET_CHAIN_ID) {
            cfg.governance = vm.envOr("POUR_GOVERNANCE", deployer);
            cfg.treasury = vm.envOr("POUR_TREASURY", deployer);
            cfg.keeper = vm.envOr("POUR_KEEPER", deployer);
            cfg.oauthAttestor = vm.envOr("POUR_OAUTH_ATTESTOR", deployer);
            cfg.poolManager = vm.envAddress("POUR_POOL_MANAGER");
            cfg.swapRouter02 = vm.envAddress("POUR_SWAP_ROUTER_02");
            cfg.whype = vm.envAddress("POUR_WHYPE");
            cfg.montraRegistry = vm.envAddress("POUR_MONTRA_REGISTRY");
        } else {
            // Local simulation (chainId 31337): allow zero-env dry-run by deploying stubs for missing external deps.
            cfg.governance = vm.envOr("POUR_GOVERNANCE", deployer);
            cfg.treasury = vm.envOr("POUR_TREASURY", deployer);
            cfg.keeper = vm.envOr("POUR_KEEPER", deployer);
            cfg.oauthAttestor = vm.envOr("POUR_OAUTH_ATTESTOR", deployer);
            cfg.poolManager = _resolveOrDeployLocalStub("POUR_POOL_MANAGER");
            cfg.swapRouter02 = _resolveOrDeployLocalStub("POUR_SWAP_ROUTER_02");
            cfg.whype = _resolveOrDeployLocalStub("POUR_WHYPE");
            cfg.montraRegistry = _resolveOrDeployLocalStub("POUR_MONTRA_REGISTRY");
        }

        if (
            cfg.governance == address(0) || cfg.treasury == address(0) || cfg.keeper == address(0)
                || cfg.oauthAttestor == address(0) || cfg.poolManager.code.length == 0
                || cfg.swapRouter02.code.length == 0 || cfg.whype.code.length == 0
                || cfg.montraRegistry.code.length == 0
        ) {
            revert PourErrors.ZeroAddress();
        }
    }

    function _resolveOrDeployLocalStub(string memory envKey) internal returns (address addr) {
        addr = vm.envOr(envKey, address(0));
        if (addr == address(0) || addr.code.length == 0) {
            // Minimal 1-byte STOP contract deployed strictly for local chainId 31337 dry-run simulations.
            bytes memory stubInitCode = hex"6001600c60003960016000f300";
            assembly ("memory-safe") {
                addr := create(0, add(stubInitCode, 0x20), mload(stubInitCode))
            }
            require(addr != address(0) && addr.code.length > 0, "LOCAL_STUB_DEPLOY_FAILED");
        }
    }

    function _requireSafeThreshold(address safeAddr) internal view {
        if (safeAddr.code.length == 0) revert PourErrors.Unauthorized();
        (bool ok, bytes memory ret) = safeAddr.staticcall(abi.encodeCall(ISafeThreshold.getThreshold, ()));
        if (!ok || ret.length < 32) revert PourErrors.Unauthorized();
        uint256 threshold = abi.decode(ret, (uint256));
        if (threshold < 2) revert PourErrors.Unauthorized();
    }

    function _deployLaunchHookDeterministic(
        DeployConfig memory cfg,
        address registry,
        address referralVault,
        address socialFeeVault,
        address dividendVault,
        address dailyArena,
        address protoBuybackVault
    ) internal returns (LaunchHook hook) {
        bytes memory creationCode = abi.encodePacked(
            type(LaunchHook).creationCode,
            abi.encode(
                cfg.poolManager,
                registry,
                referralVault,
                socialFeeVault,
                dividendVault,
                dailyArena,
                protoBuybackVault,
                cfg.treasury,
                cfg.governance,
                cfg.keeper,
                cfg.deployer
            )
        );
        bytes32 initCodeHash = keccak256(creationCode);
        (bytes32 salt, address predicted) = _mineHookSalt(initCodeHash);

        if (predicted.code.length == 0) {
            (bool ok, bytes memory ret) = ARACHNID_CREATE2.call(abi.encodePacked(salt, creationCode));
            require(ok && ret.length == 20 && address(bytes20(ret)) == predicted, "ARACHNID_CREATE2_FAILED");
        }
        require(predicted.code.length > 0, "HOOK_NO_CODE");
        require((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS, "HOOK_FLAGS_MISMATCH");

        console2.log("LaunchHook CREATE2 salt:", uint256(salt));
        hook = LaunchHook(payable(predicted));
    }

    function _mineHookSalt(bytes32 initCodeHash) internal pure returns (bytes32 salt, address predicted) {
        for (uint256 i; i < 200_000; ++i) {
            salt = bytes32(i);
            predicted = address(
                uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), ARACHNID_CREATE2, salt, initCodeHash))))
            );
            if ((uint160(predicted) & Hooks.ALL_HOOK_MASK) == HOOK_FLAGS) {
                return (salt, predicted);
            }
        }
        revert("HOOK_SALT_NOT_FOUND");
    }

    function _verifyWiring(
        LaunchFactory factory,
        LaunchHook hook,
        ReferralVault referralVault,
        SocialFeeVault socialFeeVault,
        HardAssetDividendVault dividendVault,
        DailyArena dailyArena,
        HardAssetFiller filler,
        ZapRouter zapRouter
    ) internal view {
        require(factory.zapRouter() == address(zapRouter) && address(zapRouter) != address(0), "ZAP_ROUTER_UNWIRED");
        require(hook.launchFactory() == address(factory) && address(factory) != address(0), "HOOK_FACTORY_UNWIRED");
        require(referralVault.launchHook() == address(hook) && address(hook) != address(0), "REFERRAL_HOOK_UNWIRED");
        require(socialFeeVault.launchHook() == address(hook), "SOCIAL_HOOK_UNWIRED");
        require(
            dividendVault.launchFactory() == address(factory) && dividendVault.launchHook() == address(hook),
            "DIVIDEND_VAULT_UNWIRED"
        );
        require(dailyArena.launchHook() == address(hook), "ARENA_HOOK_UNWIRED");
        require(filler.dividendVault() == address(dividendVault), "FILLER_VAULT_UNWIRED");
    }

    function _seedOrLogGovernanceSetup(
        DeployConfig memory cfg,
        AssetRegistry registry,
        ProtoBuybackVault protoBuybackVault,
        address zapRouter
    ) internal {
        (address[] memory assets, AssetConfig[] memory configs) = _canonicalElysiumAssetConfigs(cfg.whype);

        if (cfg.deployer == cfg.governance) {
            registry.setAssetConfigsBatch(assets, configs);
            protoBuybackVault.setBuybackRouter(zapRouter);
            require(registry.configuredAssets().length == assets.length, "ASSET_SEED_MISMATCH");
            require(protoBuybackVault.buybackRouter() == zapRouter, "BUYBACK_ROUTER_UNWIRED");
            console2.log("Seeded AssetRegistry entries directly:", assets.length);
        } else {
            bytes memory seedCalldata = abi.encodeCall(AssetRegistry.setAssetConfigsBatch, (assets, configs));
            bytes memory routerCalldata = abi.encodeCall(ProtoBuybackVault.setBuybackRouter, (zapRouter));
            console2.log("Governance is external Safe; submit these 2 transactions from Governance Safe:");
            console2.log("  Tx 1 target (AssetRegistry):", address(registry));
            console2.logBytes(seedCalldata);
            console2.log("  Tx 2 target (ProtoBuybackVault):", address(protoBuybackVault));
            console2.logBytes(routerCalldata);
        }
    }

    function _canonicalElysiumAssetConfigs(address whypeAddr)
        internal
        pure
        returns (address[] memory assets, AssetConfig[] memory configs)
    {
        assets = new address[](16);
        configs = new AssetConfig[](16);

        // Tier 1: Core liquid quote & dividend assets.
        assets[0] = address(0); // Native HYPE (canonical)
        configs[0] = _quoteAndRewardCfg(60_000, 60_000, 0.1 ether, 10 ether, 3000);

        assets[1] = whypeAddr; // WHYPE
        configs[1] = _quoteAndRewardCfg(60_000, 60_000, 0.1 ether, 10 ether, 3000);

        assets[2] = ELYSIUM_USDC; // USDC (6 decimals)
        configs[2] = _quoteAndRewardCfg(276_200, 60_000, 5e6, 2500e6, 500);

        assets[3] = ELYSIUM_KHYPE; // kHYPE (18 decimals)
        configs[3] = _quoteAndRewardCfg(60_000, 60_000, 0.1 ether, 10 ether, 500);

        assets[4] = ELYSIUM_UBTC; // UBTC (8 decimals)
        configs[4] = _quoteAndRewardCfg(368_400, 60_000, 1e4, 0.05e8, 3000);

        // Tier 2: Liquid tokenized equities & pre-IPO assets (quote + dividend enabled).
        assets[5] = ELYSIUM_WNVDAX; // wNVDAx (18 decimals)
        configs[5] = _quoteAndRewardCfg(60_000, 60_000, 0.05 ether, 25 ether, 3000);

        assets[6] = ELYSIUM_EQSPCX; // EQSPCX (8 decimals)
        configs[6] = _quoteAndRewardCfg(368_400, 60_000, 1e6, 100e8, 3000);

        assets[7] = ELYSIUM_WSPYX; // wSPYx (18 decimals)
        configs[7] = _quoteAndRewardCfg(60_000, 60_000, 0.05 ether, 10 ether, 3000);

        assets[8] = ELYSIUM_EQTSLA; // EQTSLA (8 decimals)
        configs[8] = _quoteAndRewardCfg(368_400, 60_000, 1e6, 100e8, 3000);

        assets[9] = ELYSIUM_WQQQX; // wQQQx (18 decimals)
        configs[9] = _quoteAndRewardCfg(60_000, 60_000, 0.05 ether, 10 ether, 3000);

        // Tier 3: Extended tokenized equities (dividend-reward enabled; direct quote gated on pool depth).
        assets[10] = ELYSIUM_EQAAPL;
        configs[10] = _rewardOnlyCfg(1e6, 100e8, 3000);

        assets[11] = ELYSIUM_EQAMZN;
        configs[11] = _rewardOnlyCfg(1e6, 100e8, 3000);

        assets[12] = ELYSIUM_EQGOOG;
        configs[12] = _rewardOnlyCfg(1e6, 100e8, 3000);

        assets[13] = ELYSIUM_EQMETA;
        configs[13] = _rewardOnlyCfg(1e6, 100e8, 3000);

        assets[14] = ELYSIUM_EQMSFT;
        configs[14] = _rewardOnlyCfg(1e6, 100e8, 3000);

        assets[15] = ELYSIUM_EQMU;
        configs[15] = _rewardOnlyCfg(1e6, 100e8, 3000);
    }

    function _quoteAndRewardCfg(
        int24 startTick,
        int24 lpRangeTicks,
        uint128 minConvertAmount,
        uint128 maxClipQuote,
        uint24 v3FeeTier
    ) internal pure returns (AssetConfig memory) {
        return AssetConfig({
            directQuoteEnabled: true,
            dividendRewardEnabled: true,
            startTick: startTick,
            lpRangeTicks: lpRangeTicks,
            maxImpactBps: 300,
            cooldownSeconds: 300,
            minConvertAmount: minConvertAmount,
            maxClipQuote: maxClipQuote,
            twapPool: address(0),
            v3FeeTier: v3FeeTier
        });
    }

    function _rewardOnlyCfg(uint128 minConvertAmount, uint128 maxClipQuote, uint24 v3FeeTier)
        internal
        pure
        returns (AssetConfig memory)
    {
        return AssetConfig({
            directQuoteEnabled: false,
            dividendRewardEnabled: true,
            startTick: 0,
            lpRangeTicks: 0,
            maxImpactBps: 300,
            cooldownSeconds: 300,
            minConvertAmount: minConvertAmount,
            maxClipQuote: maxClipQuote,
            twapPool: address(0),
            v3FeeTier: v3FeeTier
        });
    }

    function _logDeploymentSummary(DeployedAddresses memory d) internal pure {
        console2.log("=== POUR Protocol Deployment Summary ===");
        console2.log("AssetRegistry:          ", d.assetRegistry);
        console2.log("MemeTokenImpl:          ", d.memeTokenImpl);
        console2.log("ReferralVault:          ", d.referralVault);
        console2.log("SocialFeeVault:         ", d.socialFeeVault);
        console2.log("HardAssetFiller:        ", d.hardAssetFiller);
        console2.log("HardAssetDividendVault: ", d.hardAssetDividendVault);
        console2.log("DailyArena:             ", d.dailyArena);
        console2.log("ProtoBuybackVault:      ", d.protoBuybackVault);
        console2.log("LaunchHook:             ", d.launchHook);
        console2.log("LaunchFactory:          ", d.launchFactory);
        console2.log("ZapRouter:              ", d.zapRouter);
    }
}
