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
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {ReferralVault} from "../src/ReferralVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {ZapRouter} from "../src/ZapRouter.sol";
import {MontraRegistryAdapter} from "../src/adapters/MontraRegistryAdapter.sol";
import {AssetConfig, IMontraRegistry} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {PourLens} from "../src/periphery/PourLens.sol";

/// @notice Minimal Safe v1.4.1 multisig interface enforced for mainnet governance and treasury wallets.
interface ISafeMultisig {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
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
    address public constant ELYSIUM_MONTRA_DIRECTORY = 0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7;

    // Canonical Elysium Mainnet (99901) Tier 1 / Tier 2 / Tier 3 hard assets.
    address public constant ELYSIUM_KNTQ = 0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0;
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
    address public constant ELYSIUM_XAUT0 = 0x0e1DD4b12DA3372D89fC69131c45916249bd17aa;
    address public constant ELYSIUM_UETH = 0x7A66A75fe41Bc26867C17fe1bc7D1C076EBd4eCd;
    address public constant ELYSIUM_EQNVDA = 0x5CeFf5C7316067b81B537a9aE011d6882f0A558A;
    address public constant ELYSIUM_EQANT = 0x529F5B123D6782f0A09f59587Bc87D86aDC65652;
    address public constant ELYSIUM_EQSPY = 0xacC8303c19a7D686339304405E0519fC14f90b87;
    address public constant ELYSIUM_EQQQQ = 0x6c4a8a4712c8dEB7d14b97A35c6e96d2e83aE1b7;

    // Governance safety collars for HardAssetFiller Gold (XAUt0, 6 dec) conversions.
    // HYPE (18 dec) -> XAUt0 (6 dec): 0.0005 to 0.5 oz per HYPE.
    uint256 public constant XAUT0_HYPE_MIN_RATE_E18 = 500;
    uint256 public constant XAUT0_HYPE_MAX_RATE_E18 = 500_000;
    // USDC (6 dec) -> XAUt0 (6 dec): $10,000/oz down to $1,000/oz.
    uint256 public constant XAUT0_USDC_MIN_RATE_E18 = 1e14;
    uint256 public constant XAUT0_USDC_MAX_RATE_E18 = 1e15;

    // Governance safety collars for HardAssetFiller HYPE -> Tier-3 reward conversions.
    // Reference spot rates derived on Elysium 99901 block 22,694,147 using live Uniswap V4 HYPE/USDC
    // (`0xb303...65cc`, HYPE = $58.85) and each asset's live Uniswap V4 ASSET/USDC pool on PoolManager.
    // UETH (18 dec): $1,438.22 via V4 UETH/USDC (`0xb265...e576`, cross-checked Ramses UETH/WHYPE = 0.04094 UETH/HYPE).
    // Spot ~= 0.04092 UETH/HYPE (4.09e16); collar 0.002 to 0.5 UETH per HYPE.
    uint256 public constant UETH_HYPE_MIN_RATE_E18 = 0.002 ether;
    uint256 public constant UETH_HYPE_MAX_RATE_E18 = 0.5 ether;
    // EQNVDA (8 dec): $126.86 via V4 EQNVDA/USDC (`0xf07e...b082`).
    // Spot ~= 0.4639 EQNVDA/HYPE (46,387,255); collar 0.02 to 5.0 EQNVDA per HYPE.
    uint256 public constant EQNVDA_HYPE_MIN_RATE_E18 = 2_000_000;
    uint256 public constant EQNVDA_HYPE_MAX_RATE_E18 = 500_000_000;
    // EQANT (8 dec): $119.42 via V4 EQANT/USDC (`0xca64...0228`).
    // Spot ~= 0.4928 EQANT/HYPE (49,277,060); collar 0.02 to 5.0 EQANT per HYPE.
    uint256 public constant EQANT_HYPE_MIN_RATE_E18 = 2_000_000;
    uint256 public constant EQANT_HYPE_MAX_RATE_E18 = 500_000_000;
    // EQSPY (8 dec): $705.41 via V4 EQSPY/USDC (`0x2757...0517`).
    // Spot ~= 0.0834 EQSPY/HYPE (8,342,070); collar 0.005 to 1.0 EQSPY per HYPE.
    uint256 public constant EQSPY_HYPE_MIN_RATE_E18 = 500_000;
    uint256 public constant EQSPY_HYPE_MAX_RATE_E18 = 100_000_000;
    // EQQQQ (8 dec): $637.83 via V4 EQQQQ/USDC (`0x4231...c150`).
    // Spot ~= 0.0923 EQQQQ/HYPE (9,225,963); collar 0.005 to 1.0 EQQQQ per HYPE.
    uint256 public constant EQQQQ_HYPE_MIN_RATE_E18 = 500_000;
    uint256 public constant EQQQQ_HYPE_MAX_RATE_E18 = 100_000_000;

    // Governance safety collars for HardAssetFiller USDC (6 dec) -> Tier-3 reward conversions.
    // Reference spot rates derived on Elysium 99901 block 22,712,017 from each asset's live Uniswap V4 ASSET/USDC pool.
    // UETH (18 dec): $1,440.61 via V4 UETH/USDC (`0xb265...e576`).
    // Spot ~= 6.9415e26 wei UETH per 1e18 raw USDC; collar 2.5e26 ($4,000/UETH) to 3e27 ($333/UETH).
    uint256 public constant UETH_USDC_MIN_RATE_E18 = 25e25;
    uint256 public constant UETH_USDC_MAX_RATE_E18 = 3e27;
    // EQNVDA (8 dec): $126.86 via V4 EQNVDA/USDC (`0xf07e...b082`).
    // Spot ~= 7.8829e17 raw EQNVDA per 1e18 raw USDC; collar 3e17 ($333/share) to 3.2e18 ($31.25/share).
    uint256 public constant EQNVDA_USDC_MIN_RATE_E18 = 3e17;
    uint256 public constant EQNVDA_USDC_MAX_RATE_E18 = 32e17;
    // EQANT (8 dec): $119.42 via V4 EQANT/USDC (`0xca64...0228`).
    // Spot ~= 8.3739e17 raw EQANT per 1e18 raw USDC; collar 3.3e17 ($303/share) to 3.4e18 ($29.41/share).
    uint256 public constant EQANT_USDC_MIN_RATE_E18 = 33e16;
    uint256 public constant EQANT_USDC_MAX_RATE_E18 = 34e17;
    // EQSPY (8 dec): $705.41 via V4 EQSPY/USDC (`0x2757...0517`).
    // Spot ~= 1.4176e17 raw EQSPY per 1e18 raw USDC; collar 5.5e16 ($1,818/share) to 5.7e17 ($175/share).
    uint256 public constant EQSPY_USDC_MIN_RATE_E18 = 55e15;
    uint256 public constant EQSPY_USDC_MAX_RATE_E18 = 57e16;
    // EQQQQ (8 dec): $637.83 via V4 EQQQQ/USDC (`0x4231...c150`).
    // Spot ~= 1.5678e17 raw EQQQQ per 1e18 raw USDC; collar 6e16 ($1,667/share) to 6.3e17 ($159/share).
    uint256 public constant EQQQQ_USDC_MIN_RATE_E18 = 6e16;
    uint256 public constant EQQQQ_USDC_MAX_RATE_E18 = 63e16;

    uint128 public constant DEFAULT_POUR_BUYBACK_MAX_CLIP_HYPE = 50 ether;
    uint32 public constant DEFAULT_POUR_BUYBACK_COOLDOWN = 300;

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
        uint128 pourBuybackMaxClipHype;
        uint32 pourBuybackCooldownSeconds;
    }

    /// @notice Deployed POUR protocol contract addresses returned by `run()`.
    struct DeployedAddresses {
        address montraRegistryAdapter;
        address assetRegistry;
        address memeTokenImpl;
        address referralVault;
        address socialFeeVault;
        address hardAssetFiller;
        address hardAssetDividendVault;
        address dailyArena;
        address pourBuybackVault;
        address launchHook;
        address launchFactory;
        address zapRouter;
        address pourLens;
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
        PourBuybackVault pourBuybackVault = new PourBuybackVault(
            cfg.governance,
            cfg.keeper,
            address(registry),
            cfg.swapRouter02,
            cfg.whype,
            cfg.pourBuybackMaxClipHype,
            cfg.pourBuybackCooldownSeconds
        );

        // 2. Mine exact 0x20CC CREATE2 salt and deploy LaunchHook via Arachnid Deterministic Deployer.
        LaunchHook hook = _deployLaunchHookDeterministic(
            cfg,
            address(registry),
            address(referralVault),
            address(socialFeeVault),
            address(dividendVault),
            address(dailyArena),
            address(pourBuybackVault)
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
        pourBuybackVault.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));

        // 5. Post-deploy wiring assertions guaranteeing zero unwired dependencies.
        _verifyWiring(
            factory, hook, referralVault, socialFeeVault, dividendVault, dailyArena, pourBuybackVault, filler, zapRouter
        );

        // 6. Deploy stateless read-only PourLens view aggregator bound to all canonical core contracts.
        PourLens pourLens = new PourLens(
            cfg.poolManager,
            address(registry),
            address(factory),
            address(hook),
            address(dividendVault),
            address(socialFeeVault),
            address(referralVault),
            address(dailyArena),
            address(pourBuybackVault)
        );

        // 7. Seed AssetRegistry configs (mainnet/local canonical presets; native HYPE only on testnet 99801).
        _seedOrLogGovernanceSetup(cfg, registry, filler, pourBuybackVault, address(zapRouter));

        vm.stopBroadcast();

        deployed = DeployedAddresses({
            montraRegistryAdapter: cfg.montraRegistry,
            assetRegistry: address(registry),
            memeTokenImpl: address(memeImpl),
            referralVault: address(referralVault),
            socialFeeVault: address(socialFeeVault),
            hardAssetFiller: address(filler),
            hardAssetDividendVault: address(dividendVault),
            dailyArena: address(dailyArena),
            pourBuybackVault: address(pourBuybackVault),
            launchHook: address(hook),
            launchFactory: address(factory),
            zapRouter: address(zapRouter),
            pourLens: address(pourLens)
        });

        _logDeploymentSummary(deployed);
    }

    function _loadAndValidateConfig(address deployer) internal returns (DeployConfig memory cfg) {
        cfg.deployer = deployer;
        cfg.pourBuybackMaxClipHype =
            uint128(vm.envOr("POUR_BUYBACK_MAX_CLIP_HYPE", uint256(DEFAULT_POUR_BUYBACK_MAX_CLIP_HYPE)));
        cfg.pourBuybackCooldownSeconds =
            uint32(vm.envOr("POUR_BUYBACK_COOLDOWN", uint256(DEFAULT_POUR_BUYBACK_COOLDOWN)));
        cfg.saltSigner = vm.envOr("POUR_SALT_SIGNER", address(0));

        if (block.chainid == ELYSIUM_MAINNET_CHAIN_ID) {
            cfg.governance = vm.envAddress("POUR_GOVERNANCE");
            cfg.treasury = vm.envAddress("POUR_TREASURY");
            cfg.keeper = vm.envAddress("POUR_KEEPER");
            cfg.oauthAttestor = vm.envAddress("POUR_OAUTH_ATTESTOR");
            cfg.poolManager = vm.envOr("POUR_POOL_MANAGER", ELYSIUM_POOL_MANAGER);
            cfg.swapRouter02 = vm.envOr("POUR_SWAP_ROUTER_02", ELYSIUM_SWAP_ROUTER_02);
            cfg.whype = vm.envOr("POUR_WHYPE", ELYSIUM_WHYPE);
            // Auto-deploy canonical MontraRegistryAdapter against Elysium's Montra Protocol Directory when unset.
            address configuredMontra = vm.envOr("POUR_MONTRA_REGISTRY", address(0));
            if (configuredMontra != address(0)) {
                cfg.montraRegistry = configuredMontra;
            } else {
                address montraDir = vm.envOr("POUR_MONTRA_DIRECTORY", ELYSIUM_MONTRA_DIRECTORY);
                MontraRegistryAdapter adapter = new MontraRegistryAdapter(montraDir);
                address liveLens = adapter.resolveLens();
                if (liveLens == address(0) || liveLens.code.length == 0) {
                    revert PourErrors.InvalidMontraOrigin();
                }
                cfg.montraRegistry = address(adapter);
            }

            // Enforce >= 2-of-3 Safe multisig threshold and owner count on both Governance and Treasury on Mainnet (99901).
            _requireSafeThreshold(cfg.governance);
            _requireSafeThreshold(cfg.treasury);
            _requireMontraRegistryInterface(cfg.montraRegistry);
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
        (bool ok, bytes memory ret) = safeAddr.staticcall(abi.encodeCall(ISafeMultisig.getThreshold, ()));
        if (!ok || ret.length != 32) revert PourErrors.Unauthorized();
        uint256 threshold = abi.decode(ret, (uint256));
        if (threshold < 2) revert PourErrors.Unauthorized();

        (bool ownersOk, bytes memory ownersRet) = safeAddr.staticcall(abi.encodeCall(ISafeMultisig.getOwners, ()));
        if (!ownersOk || ownersRet.length < 160) revert PourErrors.Unauthorized();
        address[] memory owners = abi.decode(ownersRet, (address[]));
        if (owners.length < 3 || threshold > owners.length) revert PourErrors.Unauthorized();
    }

    function _requireMontraRegistryInterface(address montraRegistryAddr) internal view {
        if (montraRegistryAddr.code.length == 0) revert PourErrors.InvalidMontraOrigin();
        (bool ok, bytes memory ret) =
            montraRegistryAddr.staticcall(abi.encodeCall(IMontraRegistry.isRegistered, (address(1))));
        if (!ok || ret.length != 32) revert PourErrors.InvalidMontraOrigin();
    }

    function _deployLaunchHookDeterministic(
        DeployConfig memory cfg,
        address registry,
        address referralVault,
        address socialFeeVault,
        address dividendVault,
        address dailyArena,
        address pourBuybackVault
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
                pourBuybackVault,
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
        PourBuybackVault pourBuybackVault,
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
        require(pourBuybackVault.launchHook() == address(hook), "POUR_BUYBACK_HOOK_UNWIRED");
        require(filler.dividendVault() == address(dividendVault), "FILLER_VAULT_UNWIRED");
    }

    function _seedOrLogGovernanceSetup(
        DeployConfig memory cfg,
        AssetRegistry registry,
        HardAssetFiller filler,
        PourBuybackVault pourBuybackVault,
        address zapRouter
    ) internal {
        bool seedMainnetAssets =
            block.chainid == ELYSIUM_MAINNET_CHAIN_ID || block.chainid == LOCAL_ANVIL_CHAIN_ID;
        (address[] memory assets, AssetConfig[] memory configs) =
            seedMainnetAssets ? _canonicalElysiumAssetConfigs() : _testnetAssetConfigs();

        if (cfg.deployer == cfg.governance) {
            registry.setAssetConfigsBatch(assets, configs);
            pourBuybackVault.setBuybackRouter(zapRouter);
            if (seedMainnetAssets) {
                filler.setRateBounds(address(0), ELYSIUM_XAUT0, XAUT0_HYPE_MIN_RATE_E18, XAUT0_HYPE_MAX_RATE_E18);
                filler.setRateBounds(ELYSIUM_USDC, ELYSIUM_XAUT0, XAUT0_USDC_MIN_RATE_E18, XAUT0_USDC_MAX_RATE_E18);
                filler.setRateBounds(address(0), ELYSIUM_UETH, UETH_HYPE_MIN_RATE_E18, UETH_HYPE_MAX_RATE_E18);
                filler.setRateBounds(address(0), ELYSIUM_EQNVDA, EQNVDA_HYPE_MIN_RATE_E18, EQNVDA_HYPE_MAX_RATE_E18);
                filler.setRateBounds(address(0), ELYSIUM_EQANT, EQANT_HYPE_MIN_RATE_E18, EQANT_HYPE_MAX_RATE_E18);
                filler.setRateBounds(address(0), ELYSIUM_EQSPY, EQSPY_HYPE_MIN_RATE_E18, EQSPY_HYPE_MAX_RATE_E18);
                filler.setRateBounds(address(0), ELYSIUM_EQQQQ, EQQQQ_HYPE_MIN_RATE_E18, EQQQQ_HYPE_MAX_RATE_E18);
                filler.setRateBounds(ELYSIUM_USDC, ELYSIUM_UETH, UETH_USDC_MIN_RATE_E18, UETH_USDC_MAX_RATE_E18);
                filler.setRateBounds(ELYSIUM_USDC, ELYSIUM_EQNVDA, EQNVDA_USDC_MIN_RATE_E18, EQNVDA_USDC_MAX_RATE_E18);
                filler.setRateBounds(ELYSIUM_USDC, ELYSIUM_EQANT, EQANT_USDC_MIN_RATE_E18, EQANT_USDC_MAX_RATE_E18);
                filler.setRateBounds(ELYSIUM_USDC, ELYSIUM_EQSPY, EQSPY_USDC_MIN_RATE_E18, EQSPY_USDC_MAX_RATE_E18);
                filler.setRateBounds(ELYSIUM_USDC, ELYSIUM_EQQQQ, EQQQQ_USDC_MIN_RATE_E18, EQQQQ_USDC_MAX_RATE_E18);
            }
            require(registry.configuredAssets().length == assets.length, "ASSET_SEED_MISMATCH");
            require(pourBuybackVault.buybackRouter() == zapRouter, "BUYBACK_ROUTER_UNWIRED");
            console2.log("Seeded AssetRegistry entries directly:", assets.length);
        } else {
            bytes memory seedCalldata = abi.encodeCall(AssetRegistry.setAssetConfigsBatch, (assets, configs));
            bytes memory routerCalldata = abi.encodeCall(PourBuybackVault.setBuybackRouter, (zapRouter));
            console2.log("Governance is external Safe; submit these transactions from Governance Safe:");
            console2.log("  Tx 1 target (AssetRegistry):", address(registry));
            console2.logBytes(seedCalldata);
            console2.log("  Tx 2 target (PourBuybackVault):", address(pourBuybackVault));
            console2.logBytes(routerCalldata);
            if (seedMainnetAssets) {
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 3 target (HardAssetFiller HYPE->XAUt0 bounds):",
                    address(0),
                    ELYSIUM_XAUT0,
                    XAUT0_HYPE_MIN_RATE_E18,
                    XAUT0_HYPE_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 4 target (HardAssetFiller USDC->XAUt0 bounds):",
                    ELYSIUM_USDC,
                    ELYSIUM_XAUT0,
                    XAUT0_USDC_MIN_RATE_E18,
                    XAUT0_USDC_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 5 target (HardAssetFiller HYPE->UETH bounds):",
                    address(0),
                    ELYSIUM_UETH,
                    UETH_HYPE_MIN_RATE_E18,
                    UETH_HYPE_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 6 target (HardAssetFiller HYPE->EQNVDA bounds):",
                    address(0),
                    ELYSIUM_EQNVDA,
                    EQNVDA_HYPE_MIN_RATE_E18,
                    EQNVDA_HYPE_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 7 target (HardAssetFiller HYPE->EQANT bounds):",
                    address(0),
                    ELYSIUM_EQANT,
                    EQANT_HYPE_MIN_RATE_E18,
                    EQANT_HYPE_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 8 target (HardAssetFiller HYPE->EQSPY bounds):",
                    address(0),
                    ELYSIUM_EQSPY,
                    EQSPY_HYPE_MIN_RATE_E18,
                    EQSPY_HYPE_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 9 target (HardAssetFiller HYPE->EQQQQ bounds):",
                    address(0),
                    ELYSIUM_EQQQQ,
                    EQQQQ_HYPE_MIN_RATE_E18,
                    EQQQQ_HYPE_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 10 target (HardAssetFiller USDC->UETH bounds):",
                    ELYSIUM_USDC,
                    ELYSIUM_UETH,
                    UETH_USDC_MIN_RATE_E18,
                    UETH_USDC_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 11 target (HardAssetFiller USDC->EQNVDA bounds):",
                    ELYSIUM_USDC,
                    ELYSIUM_EQNVDA,
                    EQNVDA_USDC_MIN_RATE_E18,
                    EQNVDA_USDC_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 12 target (HardAssetFiller USDC->EQANT bounds):",
                    ELYSIUM_USDC,
                    ELYSIUM_EQANT,
                    EQANT_USDC_MIN_RATE_E18,
                    EQANT_USDC_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 13 target (HardAssetFiller USDC->EQSPY bounds):",
                    ELYSIUM_USDC,
                    ELYSIUM_EQSPY,
                    EQSPY_USDC_MIN_RATE_E18,
                    EQSPY_USDC_MAX_RATE_E18
                );
                _logRateBoundsTx(
                    address(filler),
                    "  Tx 14 target (HardAssetFiller USDC->EQQQQ bounds):",
                    ELYSIUM_USDC,
                    ELYSIUM_EQQQQ,
                    EQQQQ_USDC_MIN_RATE_E18,
                    EQQQQ_USDC_MAX_RATE_E18
                );
            }
        }

        if (block.chainid == ELYSIUM_TESTNET_CHAIN_ID) {
            console2.log("Testnet 99801: omitted mainnet ERC-20 presets; register testnet tokens via AssetRegistry.");
        }

        console2.log("=== Post-Deploy Governance Safe Checklist ===");
        console2.log(
            "  1. Call AssetRegistry.setPairRoute(quote, reward, twapPool, v3FeeTier) on",
            address(registry),
            "for each active Uniswap V3 TWAP pool."
        );
        console2.log(
            "  2. Fund HardAssetFiller with inventory for XAUt0, UETH, EQNVDA, EQANT, EQSPY, and EQQQQ and publish keeper setRate() on",
            address(filler),
            "(Silver SLVon 0xa201...F9d2 stays gated until its first HyperEVM bridge deploys L2 bytecode)."
        );
    }

    function _logRateBoundsTx(
        address fillerAddr,
        string memory label,
        address quoteAsset,
        address rewardAsset,
        uint256 minRateE18,
        uint256 maxRateE18
    ) internal pure {
        bytes memory data = abi.encodeCall(
            HardAssetFiller.setRateBounds, (quoteAsset, rewardAsset, minRateE18, maxRateE18)
        );
        console2.log(label, fillerAddr);
        console2.logBytes(data);
    }

    function _testnetAssetConfigs() internal pure returns (address[] memory assets, AssetConfig[] memory configs) {
        assets = new address[](1);
        configs = new AssetConfig[](1);

        // Native HYPE (`address(0)`) only; mainnet ERC-20 addresses must never be seeded on testnet 99801.
        assets[0] = address(0);
        configs[0] = _quoteAndRewardCfg(169_800, 49_600, 0.1 ether, 10 ether, 3000);
    }

    function _canonicalElysiumAssetConfigs()
        internal
        pure
        returns (address[] memory assets, AssetConfig[] memory configs)
    {
        assets = new address[](22);
        configs = new AssetConfig[](22);

        // Tier 1: Core liquid quote & dividend assets (WHYPE is internal wrap only; native HYPE address(0) is canonical).
        // Opening FDV formula for 1e27 (1B 18-dec) supply: FDV_quote = 10^(27 - decimals) * 1.0001^(-startTick).
        assets[0] = address(0); // Native HYPE (18 dec): startTick 169_800 ~= 42.3 HYPE (~$2.6K FDV)
        configs[0] = _quoteAndRewardCfg(169_800, 49_600, 0.1 ether, 10 ether, 3000);

        assets[1] = ELYSIUM_KNTQ; // KNTQ (18 dec): startTick 111_200 ~= 14,821 KNTQ (~$2.5K FDV); V4 HYPE/KNTQ fee=3000
        configs[1] = _quoteAndRewardCfg(111_200, 49_600, 30 ether, 3500 ether, 3000);

        assets[2] = ELYSIUM_USDC; // USDC (6 dec): startTick 403_400 ~= $3,030 FDV
        configs[2] = _quoteAndRewardCfg(403_400, 49_600, 5e6, 2500e6, 500);

        assets[3] = ELYSIUM_KHYPE; // kHYPE (18 dec): startTick 169_800 ~= 42.3 kHYPE (~$2.6K FDV)
        configs[3] = _quoteAndRewardCfg(169_800, 49_600, 0.1 ether, 10 ether, 500);

        assets[4] = ELYSIUM_UBTC; // UBTC (8 dec): startTick 460_000 ~= 0.105 BTC (~$9.5K FDV)
        configs[4] = _quoteAndRewardCfg(460_000, 49_600, 1e4, 0.05e8, 3000);

        // Tier 2: Liquid tokenized equities & pre-IPO assets (quote + dividend enabled, ~$3.5K opening FDV).
        assets[5] = ELYSIUM_WNVDAX; // wNVDAx (18 dec): startTick 175_000 ~= 25.1 shares
        configs[5] = _quoteAndRewardCfg(175_000, 49_600, 0.05 ether, 25 ether, 3000);

        assets[6] = ELYSIUM_EQSPCX; // EQSPCX (8 dec): startTick 408_800 ~= 17.7 shares
        configs[6] = _quoteAndRewardCfg(408_800, 49_600, 1e6, 100e8, 3000);

        assets[7] = ELYSIUM_WSPYX; // wSPYx (18 dec): startTick 189_200 ~= 6.08 shares
        configs[7] = _quoteAndRewardCfg(189_200, 49_600, 0.05 ether, 10 ether, 3000);

        assets[8] = ELYSIUM_EQTSLA; // EQTSLA (8 dec): startTick 413_000 ~= 11.6 shares
        configs[8] = _quoteAndRewardCfg(413_000, 49_600, 1e6, 100e8, 3000);

        assets[9] = ELYSIUM_WQQQX; // wQQQx (18 dec): startTick 187_800 ~= 6.99 shares
        configs[9] = _quoteAndRewardCfg(187_800, 49_600, 0.05 ether, 10 ether, 3000);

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

        // Hard-asset precious metals settled via Treasury-funded HardAssetFiller (`v3FeeTier = 0`).
        assets[16] = ELYSIUM_XAUT0; // XAUt0 (6 dec Tether Gold)
        configs[16] = _rewardOnlyCfg(1e3, 2e6, 0);

        // Extended Tier-3 dividend rewards whose live Elysium liquidity sits on Uniswap V4 dynamic-fee hooked pools / Ramses V3.
        // `v3FeeTier = 0` routes conversions through `HardAssetFiller` until V3 liquidity or V4 vault routing is configured.
        assets[17] = ELYSIUM_UETH; // UETH (18 dec Unit Ethereum)
        configs[17] = _rewardOnlyCfg(0.01 ether, 10 ether, 0);

        assets[18] = ELYSIUM_EQNVDA; // EQNVDA (8 dec EQX Tokenized NVIDIA)
        configs[18] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[19] = ELYSIUM_EQANT; // EQANT (8 dec EQX Tokenized ANT)
        configs[19] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[20] = ELYSIUM_EQSPY; // EQSPY (8 dec EQX Tokenized S&P 500 ETF)
        configs[20] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[21] = ELYSIUM_EQQQQ; // EQQQQ (8 dec EQX Tokenized Nasdaq-100 ETF)
        configs[21] = _rewardOnlyCfg(1e6, 100e8, 0);
    }

    function _quoteAndRewardCfg(
        int24 startTick,
        int24 lpRangeTicks,
        uint128 minConvertAmount,
        uint128 maxClipQuote,
        uint24 v3FeeTier
    ) internal pure returns (AssetConfig memory) {
        require(
            startTick > 0 && startTick <= 500_000 && startTick % 200 == 0 && lpRangeTicks > 0
                && lpRangeTicks % 200 == 0,
            "INVALID_TICK_PRESET"
        );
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
        console2.log("MontraRegistryAdapter:  ", d.montraRegistryAdapter);
        console2.log("AssetRegistry:          ", d.assetRegistry);
        console2.log("MemeTokenImpl:          ", d.memeTokenImpl);
        console2.log("ReferralVault:          ", d.referralVault);
        console2.log("SocialFeeVault:         ", d.socialFeeVault);
        console2.log("HardAssetFiller:        ", d.hardAssetFiller);
        console2.log("HardAssetDividendVault: ", d.hardAssetDividendVault);
        console2.log("DailyArena:             ", d.dailyArena);
        console2.log("PourBuybackVault:       ", d.pourBuybackVault);
        console2.log("LaunchHook:             ", d.launchHook);
        console2.log("LaunchFactory:          ", d.launchFactory);
        console2.log("ZapRouter:              ", d.zapRouter);
        console2.log("PourLens:               ", d.pourLens);
    }
}
