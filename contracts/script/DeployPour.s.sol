// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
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
import {
    AssetConfig,
    IMontraRegistry,
    ISwapRouter02,
    PairRoute,
    RouteVenue
} from "../src/interfaces/IPourInterfaces.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {PourLens} from "../src/periphery/PourLens.sol";

/// @notice Minimal Safe v1.4.1 multisig interface enforced for mainnet governance and treasury wallets when `POUR_REQUIRE_SAFE=true`.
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
    // Canonical liquid Uniswap V3 WHYPE/USDC (fee=500) pool on SwapRouter02's factory (0x1707...a9f).
    // Verified live on Elysium 99901 block 25,616,821 (liquidity = 17,099,945,022,683,186).
    address public constant ELYSIUM_V3_WHYPE_USDC_500 = 0xDa1D723b149736fD1D33373D5596612070c9eFBc;
    uint24 public constant ELYSIUM_V3_WHYPE_USDC_FEE = 500;
    uint24 public constant ELYSIUM_V4_KHYPE_FEE = 100;
    int24 public constant ELYSIUM_V4_KHYPE_TICK_SPACING = 1;
    uint24 public constant ELYSIUM_V4_STD_FEE = 3000;
    int24 public constant ELYSIUM_V4_STD_TICK_SPACING = 60;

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
    // XAUt0 has no usable live on-chain pool on Elysium 99901 at block 28,086,546; its filler rate stays unpublished
    // (0) rather than guessed, while the static fallback reference collar remains unchanged.
    uint256 public constant XAUT0_HYPE_MIN_RATE_E18 = 7500;
    uint256 public constant XAUT0_HYPE_MAX_RATE_E18 = 13_000;
    uint256 public constant XAUT0_USDC_MIN_RATE_E18 = 14e13;
    uint256 public constant XAUT0_USDC_MAX_RATE_E18 = 24e13;

    // Governance safety collars for HardAssetFiller HYPE -> Tier-3 reward conversions.
    // Recomputed to ~+/-28% around live Elysium 99901 block 28,086,546 V4 spot rates (HYPE ~= $66.74).
    // UETH (18 dec): spot ~= 42.75e15 wei/HYPE; collar [-28.0%, +27.9%].
    uint256 public constant UETH_HYPE_MIN_RATE_E18 = 308e14;
    uint256 public constant UETH_HYPE_MAX_RATE_E18 = 547e14;
    // EQNVDA (8 dec): spot ~= 47,589,175 raw/HYPE; collar [-27.9%, +28.0%].
    uint256 public constant EQNVDA_HYPE_MIN_RATE_E18 = 34_300_000;
    uint256 public constant EQNVDA_HYPE_MAX_RATE_E18 = 60_900_000;
    // EQANT (8 dec): spot ~= 43,708,569 raw/HYPE; collar [-27.9%, +27.9%].
    uint256 public constant EQANT_HYPE_MIN_RATE_E18 = 31_500_000;
    uint256 public constant EQANT_HYPE_MAX_RATE_E18 = 55_900_000;
    // EQSPY (8 dec): spot ~= 9,420,537 raw/HYPE; collar [-28.0%, +28.4%].
    uint256 public constant EQSPY_HYPE_MIN_RATE_E18 = 6_780_000;
    uint256 public constant EQSPY_HYPE_MAX_RATE_E18 = 12_100_000;
    // EQQQQ (8 dec): spot ~= 9,958,515 raw/HYPE; collar [-28.0%, +27.5%].
    uint256 public constant EQQQQ_HYPE_MIN_RATE_E18 = 7_170_000;
    uint256 public constant EQQQQ_HYPE_MAX_RATE_E18 = 12_700_000;

    // Governance safety collars for HardAssetFiller USDC (6 dec) -> Tier-3 reward conversions.
    // Recomputed to ~+/-28% around live Elysium 99901 block 28,086,546 V4 spot rates.
    // UETH (18 dec): spot ~= 6.406e26; collar [-28.0%, +28.0%].
    uint256 public constant UETH_USDC_MIN_RATE_E18 = 461e24;
    uint256 public constant UETH_USDC_MAX_RATE_E18 = 820e24;
    // EQNVDA (8 dec): spot ~= 7.131e17; collar [-28.1%, +28.0%].
    uint256 public constant EQNVDA_USDC_MIN_RATE_E18 = 513e15;
    uint256 public constant EQNVDA_USDC_MAX_RATE_E18 = 913e15;
    // EQANT (8 dec): spot ~= 6.550e17; collar [-27.9%, +27.9%].
    uint256 public constant EQANT_USDC_MIN_RATE_E18 = 472e15;
    uint256 public constant EQANT_USDC_MAX_RATE_E18 = 838e15;
    // EQSPY (8 dec): spot ~= 1.412e17; collar [-27.7%, +28.2%].
    uint256 public constant EQSPY_USDC_MIN_RATE_E18 = 102e15;
    uint256 public constant EQSPY_USDC_MAX_RATE_E18 = 181e15;
    // EQQQQ (8 dec): spot ~= 1.492e17; collar [-28.3%, +28.0%].
    uint256 public constant EQQQQ_USDC_MIN_RATE_E18 = 107e15;
    uint256 public constant EQQQQ_USDC_MAX_RATE_E18 = 191e15;

    // Governance safety collars for HardAssetFiller conversions of Bitcoin (UBTC), core V4-liquid crypto (KNTQ, kHYPE),
    // and Tier-2/Tier-3 tokenized equities, recomputed to ~+/-28% around live Elysium 99901 block 28,086,546 V4 spots.
    //
    // UBTC (8 dec): HYPE spot ~= 142,217 [-28.3%, +28.0%]; USDC spot ~= 2.131e15 [-28.2%, +28.1%].
    uint256 public constant UBTC_HYPE_MIN_RATE_E18 = 102_000;
    uint256 public constant UBTC_HYPE_MAX_RATE_E18 = 182_000;
    uint256 public constant UBTC_USDC_MIN_RATE_E18 = 153e13;
    uint256 public constant UBTC_USDC_MAX_RATE_E18 = 273e13;
    // KNTQ (18 dec): HYPE spot ~= 305.72 ether [-28.0%, +27.9%]; USDC spot ~= 4.581e30 [-28.0%, +27.9%].
    uint256 public constant KNTQ_HYPE_MIN_RATE_E18 = 220 ether;
    uint256 public constant KNTQ_HYPE_MAX_RATE_E18 = 391 ether;
    uint256 public constant KNTQ_USDC_MIN_RATE_E18 = 33e29;
    uint256 public constant KNTQ_USDC_MAX_RATE_E18 = 586e28;
    // kHYPE (18 dec): HYPE spot ~= 0.9723 ether [-28.0%, +27.5%]; USDC spot ~= 1.457e28 [-27.9%, +27.7%].
    uint256 public constant KHYPE_HYPE_MIN_RATE_E18 = 0.7 ether;
    uint256 public constant KHYPE_HYPE_MAX_RATE_E18 = 1.24 ether;
    uint256 public constant KHYPE_USDC_MIN_RATE_E18 = 105e26;
    uint256 public constant KHYPE_USDC_MAX_RATE_E18 = 186e26;
    // wNVDAx (18 dec): HYPE spot ~= 0.4749 ether [-28.0%, +28.0%]; USDC spot ~= 7.115e27 [-28.0%, +28.0%].
    uint256 public constant WNVDAX_HYPE_MIN_RATE_E18 = 0.342 ether;
    uint256 public constant WNVDAX_HYPE_MAX_RATE_E18 = 0.608 ether;
    uint256 public constant WNVDAX_USDC_MIN_RATE_E18 = 512e25;
    uint256 public constant WNVDAX_USDC_MAX_RATE_E18 = 911e25;
    // EQSPCX (8 dec): HYPE spot ~= 42,696,496 [-28.1%, +28.1%]; USDC spot ~= 6.398e17 [-27.9%, +28.0%].
    uint256 public constant EQSPCX_HYPE_MIN_RATE_E18 = 30_700_000;
    uint256 public constant EQSPCX_HYPE_MAX_RATE_E18 = 54_700_000;
    uint256 public constant EQSPCX_USDC_MIN_RATE_E18 = 461e15;
    uint256 public constant EQSPCX_USDC_MAX_RATE_E18 = 819e15;
    // wSPYx (18 dec): HYPE spot ~= 0.09104 ether [-28.1%, +28.5%]; USDC spot ~= 1.364e27 [-28.0%, +28.3%].
    uint256 public constant WSPYX_HYPE_MIN_RATE_E18 = 0.0655 ether;
    uint256 public constant WSPYX_HYPE_MAX_RATE_E18 = 0.117 ether;
    uint256 public constant WSPYX_USDC_MIN_RATE_E18 = 982e24;
    uint256 public constant WSPYX_USDC_MAX_RATE_E18 = 175e25;
    // EQTSLA (8 dec): HYPE spot ~= 16,961,980 [-28.1%, +27.9%]; USDC spot ~= 2.542e17 [-28.0%, +27.9%].
    uint256 public constant EQTSLA_HYPE_MIN_RATE_E18 = 12_200_000;
    uint256 public constant EQTSLA_HYPE_MAX_RATE_E18 = 21_700_000;
    uint256 public constant EQTSLA_USDC_MIN_RATE_E18 = 183e15;
    uint256 public constant EQTSLA_USDC_MAX_RATE_E18 = 325e15;
    // wQQQx (18 dec): HYPE spot ~= 0.09836 ether [-28.0%, +28.1%]; USDC spot ~= 1.474e27 [-28.1%, +28.2%].
    uint256 public constant WQQQX_HYPE_MIN_RATE_E18 = 0.0708 ether;
    uint256 public constant WQQQX_HYPE_MAX_RATE_E18 = 0.126 ether;
    uint256 public constant WQQQX_USDC_MIN_RATE_E18 = 106e25;
    uint256 public constant WQQQX_USDC_MAX_RATE_E18 = 189e25;
    // EQAAPL (8 dec): HYPE spot ~= 20,036,820 [-28.1%, +27.8%]; USDC spot ~= 3.002e17 [-28.1%, +27.9%].
    uint256 public constant EQAAPL_HYPE_MIN_RATE_E18 = 14_400_000;
    uint256 public constant EQAAPL_HYPE_MAX_RATE_E18 = 25_600_000;
    uint256 public constant EQAAPL_USDC_MIN_RATE_E18 = 216e15;
    uint256 public constant EQAAPL_USDC_MAX_RATE_E18 = 384e15;
    // EQAMZN (8 dec): HYPE spot ~= 25,568,252 [-28.0%, +27.9%]; USDC spot ~= 3.831e17 [-28.0%, +27.9%].
    uint256 public constant EQAMZN_HYPE_MIN_RATE_E18 = 18_400_000;
    uint256 public constant EQAMZN_HYPE_MAX_RATE_E18 = 32_700_000;
    uint256 public constant EQAMZN_USDC_MIN_RATE_E18 = 276e15;
    uint256 public constant EQAMZN_USDC_MAX_RATE_E18 = 490e15;
    // EQGOOG (8 dec): HYPE spot ~= 23,866,370 [-27.9%, +27.8%]; USDC spot ~= 3.576e17 [-28.1%, +28.1%].
    uint256 public constant EQGOOG_HYPE_MIN_RATE_E18 = 17_200_000;
    uint256 public constant EQGOOG_HYPE_MAX_RATE_E18 = 30_500_000;
    uint256 public constant EQGOOG_USDC_MIN_RATE_E18 = 257e15;
    uint256 public constant EQGOOG_USDC_MAX_RATE_E18 = 458e15;
    // EQMETA (8 dec): HYPE spot ~= 9,436,692 [-28.0%, +28.2%]; USDC spot ~= 1.414e17 [-27.9%, +28.0%].
    uint256 public constant EQMETA_HYPE_MIN_RATE_E18 = 6_790_000;
    uint256 public constant EQMETA_HYPE_MAX_RATE_E18 = 12_100_000;
    uint256 public constant EQMETA_USDC_MIN_RATE_E18 = 102e15;
    uint256 public constant EQMETA_USDC_MAX_RATE_E18 = 181e15;
    // EQMSFT (8 dec): HYPE spot ~= 15,025,149 [-28.1%, +27.8%]; USDC spot ~= 2.251e17 [-28.0%, +27.9%].
    uint256 public constant EQMSFT_HYPE_MIN_RATE_E18 = 10_800_000;
    uint256 public constant EQMSFT_HYPE_MAX_RATE_E18 = 19_200_000;
    uint256 public constant EQMSFT_USDC_MIN_RATE_E18 = 162e15;
    uint256 public constant EQMSFT_USDC_MAX_RATE_E18 = 288e15;
    // EQMU (8 dec): HYPE spot ~= 8,346,274 [-28.0%, +28.2%]; USDC spot ~= 1.251e17 [-28.0%, +27.9%].
    uint256 public constant EQMU_HYPE_MIN_RATE_E18 = 6_010_000;
    uint256 public constant EQMU_HYPE_MAX_RATE_E18 = 10_700_000;
    uint256 public constant EQMU_USDC_MIN_RATE_E18 = 90e15;
    uint256 public constant EQMU_USDC_MAX_RATE_E18 = 160e15;

    uint128 public constant DEFAULT_POUR_BUYBACK_MAX_CLIP_HYPE = 50 ether;
    uint32 public constant DEFAULT_POUR_BUYBACK_COOLDOWN = 300;

    // Per-route maxClipQuote caps keeping single-clip price impact under 1% on Elysium 99901 (block 26,010,736).
    // HYPE -> asset (1-hop V4):
    uint128 public constant MAX_CLIP_HYPE_KHYPE = 50 ether; // 0.0013% impact
    uint128 public constant MAX_CLIP_HYPE_KNTQ = 50 ether; // 0.1474% impact
    uint128 public constant MAX_CLIP_HYPE_USDC = 50 ether; // 0.2886% impact
    uint128 public constant MAX_CLIP_HYPE_WSPYX = 50 ether; // 0.7996% impact
    uint128 public constant MAX_CLIP_HYPE_WNVDAX = 35 ether; // 0.7723% impact (50 HYPE = 1.10%)
    uint128 public constant MAX_CLIP_HYPE_WQQQX = 35 ether; // 0.8567% impact (50 HYPE = 1.16%)
    uint128 public constant MAX_CLIP_HYPE_EQSPCX = 35 ether; // 0.6891% impact (50 HYPE = 1.06%)
    uint128 public constant MAX_CLIP_HYPE_EQTSLA = 20 ether; // 0.7773% impact (25 HYPE = 0.97%)
    uint128 public constant MAX_CLIP_HYPE_UBTC = 8 ether; // 0.8279% impact (10 HYPE = 1.03%)
    // USDC -> HYPE (1-hop V4) and USDC -> HYPE -> asset (2-hop V4):
    uint128 public constant MAX_CLIP_USDC_HYPE = 2500e6; // ~0.20% impact (2k = 0.16%, 3k = 0.24%)
    uint128 public constant MAX_CLIP_USDC_KHYPE = 2500e6; // ~0.17% impact (2k = 0.13%, 3k = 0.20%)
    uint128 public constant MAX_CLIP_USDC_KNTQ = 2500e6; // ~0.32% impact (2k = 0.25%, 3k = 0.38%)
    uint128 public constant MAX_CLIP_USDC_WSPYX = 2000e6; // 0.7265% impact (3k = 1.01%)
    uint128 public constant MAX_CLIP_USDC_WNVDAX = 2000e6; // 0.8664% impact (3k = 1.28%)
    uint128 public constant MAX_CLIP_USDC_WQQQX = 2000e6; // 0.9583% impact (3k = 1.35%)
    uint128 public constant MAX_CLIP_USDC_EQSPCX = 2000e6; // 0.7692% impact (3k = 1.26%)
    uint128 public constant MAX_CLIP_USDC_EQTSLA = 1000e6; // 0.6943% impact (1.5k = 1.05%)
    uint128 public constant MAX_CLIP_USDC_UBTC = 500e6; // 0.8514% impact (1k = 1.71%)

    /// @notice Injectable deployment inputs allowing deterministic test execution without mutating process env vars.
    struct DeployInput {
        uint256 deployerPk;
        address governance;
        address treasury;
        address keeper;
        address oauthAttestor;
        address saltSigner;
        address poolManager;
        address swapRouter02;
        address v3Factory;
        address whype;
        address montraRegistry;
        address montraDirectory;
        address pourQuoteAsset;
        uint128 pourBuybackMaxClipHype;
        uint32 pourBuybackCooldownSeconds;
        bool requireSafe;
    }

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
        address v3Factory;
        address whype;
        address montraRegistry;
        address pourQuoteAsset;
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
        DeployInput memory input = _loadInputFromEnv();
        return runWithInput(input);
    }

    function runWithInput(DeployInput memory input) public returns (DeployedAddresses memory deployed) {
        if (
            block.chainid != ELYSIUM_TESTNET_CHAIN_ID && block.chainid != ELYSIUM_MAINNET_CHAIN_ID
                && block.chainid != LOCAL_ANVIL_CHAIN_ID
        ) {
            revert PourErrors.Unauthorized();
        }
        if (ARACHNID_CREATE2.code.length == 0) revert PourErrors.ZeroAddress();

        address deployer = input.deployerPk != 0 ? vm.addr(input.deployerPk) : msg.sender;

        if (input.deployerPk != 0) {
            vm.startBroadcast(input.deployerPk);
        } else {
            vm.startBroadcast(deployer);
        }

        DeployConfig memory cfg = _resolveAndValidateConfig(deployer, input);
        deployed = _deployAndConfigure(cfg);

        vm.stopBroadcast();
        _logDeploymentSummary(deployed);
    }

    function _deployAndConfigure(DeployConfig memory cfg) internal returns (DeployedAddresses memory deployed) {
        // 1. Deploy independent core contracts and vaults.
        AssetRegistry registry = new AssetRegistry(cfg.governance, cfg.poolManager, cfg.v3Factory, cfg.whype);
        MemeToken memeImpl = new MemeToken();
        ReferralVault referralVault = new ReferralVault();
        SocialFeeVault socialFeeVault = new SocialFeeVault(cfg.governance, cfg.oauthAttestor);
        HardAssetFiller filler = new HardAssetFiller(cfg.governance, cfg.treasury, cfg.keeper);
        HardAssetDividendVault dividendVault = new HardAssetDividendVault(
            cfg.governance, cfg.keeper, address(registry), cfg.poolManager, cfg.swapRouter02, cfg.whype, address(filler)
        );
        DailyArena dailyArena =
            new DailyArena(cfg.governance, cfg.keeper, address(registry), cfg.poolManager, address(filler));
        PourBuybackVault pourBuybackVault = new PourBuybackVault(
            cfg.governance,
            cfg.keeper,
            address(registry),
            cfg.poolManager,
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
            cfg.saltSigner,
            cfg.pourQuoteAsset
        );

        // 4. Execute all immutable one-time cross-contract wiring calls.
        factory.setZapRouterOnce(address(zapRouter));
        hook.setLaunchFactoryOnce(address(factory));
        hook.setZapRouterOnce(address(zapRouter));
        referralVault.setHookOnce(address(hook));
        socialFeeVault.setHookOnce(address(hook));
        dividendVault.setFactoryAndHookOnce(address(factory), address(hook));
        dailyArena.setHookOnce(address(hook));
        pourBuybackVault.setHookOnce(address(hook));
        filler.setDividendVaultOnce(address(dividendVault));
        filler.setAssetRegistryOnce(address(registry));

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
        _seedOrLogGovernanceSetup(cfg, registry, filler, pourBuybackVault);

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
    }

    function _loadInputFromEnv() internal view returns (DeployInput memory input) {
        input.deployerPk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        address deployer = input.deployerPk != 0 ? vm.addr(input.deployerPk) : msg.sender;
        input.pourBuybackMaxClipHype =
            uint128(vm.envOr("POUR_BUYBACK_MAX_CLIP_HYPE", uint256(DEFAULT_POUR_BUYBACK_MAX_CLIP_HYPE)));
        input.pourBuybackCooldownSeconds =
            uint32(vm.envOr("POUR_BUYBACK_COOLDOWN", uint256(DEFAULT_POUR_BUYBACK_COOLDOWN)));
        input.saltSigner = vm.envOr("POUR_SALT_SIGNER", address(0));
        input.v3Factory = vm.envOr("POUR_V3_FACTORY", address(0));
        input.requireSafe = vm.envOr("POUR_REQUIRE_SAFE", false);

        if (block.chainid == ELYSIUM_MAINNET_CHAIN_ID) {
            input.governance = vm.envAddress("POUR_GOVERNANCE");
            input.treasury = vm.envAddress("POUR_TREASURY");
            input.keeper = vm.envAddress("POUR_KEEPER");
            input.oauthAttestor = vm.envAddress("POUR_OAUTH_ATTESTOR");
            input.poolManager = vm.envOr("POUR_POOL_MANAGER", ELYSIUM_POOL_MANAGER);
            input.swapRouter02 = vm.envOr("POUR_SWAP_ROUTER_02", ELYSIUM_SWAP_ROUTER_02);
            input.whype = vm.envOr("POUR_WHYPE", ELYSIUM_WHYPE);
            input.montraRegistry = vm.envOr("POUR_MONTRA_REGISTRY", address(0));
            input.montraDirectory = vm.envOr("POUR_MONTRA_DIRECTORY", ELYSIUM_MONTRA_DIRECTORY);
            input.pourQuoteAsset = vm.envOr("POUR_KNTQ_ADDRESS", ELYSIUM_KNTQ);
        } else if (block.chainid == ELYSIUM_TESTNET_CHAIN_ID) {
            input.governance = vm.envOr("POUR_GOVERNANCE", deployer);
            input.treasury = vm.envOr("POUR_TREASURY", deployer);
            input.keeper = vm.envOr("POUR_KEEPER", deployer);
            input.oauthAttestor = vm.envOr("POUR_OAUTH_ATTESTOR", deployer);
            input.poolManager = vm.envAddress("POUR_POOL_MANAGER");
            input.swapRouter02 = vm.envAddress("POUR_SWAP_ROUTER_02");
            input.whype = vm.envAddress("POUR_WHYPE");
            input.montraRegistry = vm.envAddress("POUR_MONTRA_REGISTRY");
            input.pourQuoteAsset = vm.envOr("POUR_KNTQ_ADDRESS", ELYSIUM_KNTQ);
        } else {
            input.governance = vm.envOr("POUR_GOVERNANCE", deployer);
            input.treasury = vm.envOr("POUR_TREASURY", deployer);
            input.keeper = vm.envOr("POUR_KEEPER", deployer);
            input.oauthAttestor = vm.envOr("POUR_OAUTH_ATTESTOR", deployer);
            input.poolManager = vm.envOr("POUR_POOL_MANAGER", address(0));
            input.swapRouter02 = vm.envOr("POUR_SWAP_ROUTER_02", address(0));
            input.whype = vm.envOr("POUR_WHYPE", address(0));
            input.montraRegistry = vm.envOr("POUR_MONTRA_REGISTRY", address(0));
            input.pourQuoteAsset = vm.envOr("POUR_KNTQ_ADDRESS", address(0));
        }
    }

    function _resolveAndValidateConfig(address deployer, DeployInput memory input)
        internal
        returns (DeployConfig memory cfg)
    {
        cfg.deployer = deployer;
        cfg.pourBuybackMaxClipHype =
            input.pourBuybackMaxClipHype != 0 ? input.pourBuybackMaxClipHype : DEFAULT_POUR_BUYBACK_MAX_CLIP_HYPE;
        cfg.pourBuybackCooldownSeconds =
            input.pourBuybackCooldownSeconds != 0 ? input.pourBuybackCooldownSeconds : DEFAULT_POUR_BUYBACK_COOLDOWN;
        cfg.saltSigner = input.saltSigner;

        if (block.chainid == ELYSIUM_MAINNET_CHAIN_ID) {
            cfg.governance = input.governance;
            cfg.treasury = input.treasury;
            cfg.keeper = input.keeper;
            cfg.oauthAttestor = input.oauthAttestor;
            cfg.poolManager = input.poolManager != address(0) ? input.poolManager : ELYSIUM_POOL_MANAGER;
            cfg.swapRouter02 = input.swapRouter02 != address(0) ? input.swapRouter02 : ELYSIUM_SWAP_ROUTER_02;
            cfg.v3Factory = input.v3Factory != address(0) ? input.v3Factory : ISwapRouter02(cfg.swapRouter02).factory();
            cfg.whype = input.whype != address(0) ? input.whype : ELYSIUM_WHYPE;
            cfg.pourQuoteAsset = input.pourQuoteAsset != address(0) ? input.pourQuoteAsset : ELYSIUM_KNTQ;
            // Auto-deploy canonical MontraRegistryAdapter against Elysium's Montra Protocol Directory when unset.
            if (input.montraRegistry != address(0)) {
                cfg.montraRegistry = input.montraRegistry;
            } else {
                address montraDir =
                    input.montraDirectory != address(0) ? input.montraDirectory : ELYSIUM_MONTRA_DIRECTORY;
                MontraRegistryAdapter adapter = new MontraRegistryAdapter(montraDir);
                address liveLens = adapter.resolveLens();
                if (liveLens == address(0) || liveLens.code.length == 0) {
                    revert PourErrors.InvalidMontraOrigin();
                }
                cfg.montraRegistry = address(adapter);
            }

            if (input.requireSafe) {
                // Enforce >= 2-of-3 Safe multisig threshold and owner count on both Governance and Treasury when opted in.
                _requireSafeThreshold(cfg.governance);
                _requireSafeThreshold(cfg.treasury);
            }
            _requireMontraRegistryInterface(cfg.montraRegistry);
        } else if (block.chainid == ELYSIUM_TESTNET_CHAIN_ID) {
            cfg.governance = input.governance != address(0) ? input.governance : deployer;
            cfg.treasury = input.treasury != address(0) ? input.treasury : deployer;
            cfg.keeper = input.keeper != address(0) ? input.keeper : deployer;
            cfg.oauthAttestor = input.oauthAttestor != address(0) ? input.oauthAttestor : deployer;
            cfg.poolManager = input.poolManager;
            cfg.swapRouter02 = input.swapRouter02;
            cfg.v3Factory = input.v3Factory != address(0)
                ? input.v3Factory
                : (cfg.swapRouter02.code.length > 0 ? ISwapRouter02(cfg.swapRouter02).factory() : address(0));
            cfg.whype = input.whype;
            cfg.montraRegistry = input.montraRegistry;
            cfg.pourQuoteAsset = input.pourQuoteAsset != address(0) ? input.pourQuoteAsset : ELYSIUM_KNTQ;
        } else {
            // Local simulation (chainId 31337): allow zero-env dry-run by deploying stubs for missing external deps.
            cfg.governance = input.governance != address(0) ? input.governance : deployer;
            cfg.treasury = input.treasury != address(0) ? input.treasury : deployer;
            cfg.keeper = input.keeper != address(0) ? input.keeper : deployer;
            cfg.oauthAttestor = input.oauthAttestor != address(0) ? input.oauthAttestor : deployer;
            cfg.poolManager = _resolveOrDeployLocalStub(input.poolManager);
            cfg.swapRouter02 = _resolveOrDeployLocalStub(input.swapRouter02);
            cfg.v3Factory = _resolveOrDeployLocalStub(input.v3Factory);
            cfg.whype = _resolveOrDeployLocalStub(input.whype);
            cfg.montraRegistry = _resolveOrDeployLocalStub(input.montraRegistry);
            cfg.pourQuoteAsset = input.pourQuoteAsset != address(0) ? input.pourQuoteAsset : ELYSIUM_KNTQ;
        }

        if (
            cfg.governance == address(0) || cfg.treasury == address(0) || cfg.keeper == address(0)
                || cfg.oauthAttestor == address(0) || cfg.pourQuoteAsset == address(0)
                || cfg.poolManager.code.length == 0 || cfg.swapRouter02.code.length == 0
                || cfg.v3Factory.code.length == 0 || cfg.whype.code.length == 0 || cfg.montraRegistry.code.length == 0
        ) {
            revert PourErrors.ZeroAddress();
        }

        _logResolvedRoles(cfg);
    }

    function _logResolvedRoles(DeployConfig memory cfg) internal view {
        console2.log("=== Resolved Protocol Roles ===");
        console2.log("Deployer:      ", cfg.deployer, cfg.deployer.code.length > 0 ? "(contract)" : "(EOA)");
        console2.log("Governance:    ", cfg.governance, cfg.governance.code.length > 0 ? "(contract)" : "(EOA)");
        console2.log("Treasury:      ", cfg.treasury, cfg.treasury.code.length > 0 ? "(contract)" : "(EOA)");
        console2.log("Keeper:        ", cfg.keeper, cfg.keeper.code.length > 0 ? "(contract)" : "(EOA)");
        console2.log("OAuthAttestor: ", cfg.oauthAttestor, cfg.oauthAttestor.code.length > 0 ? "(contract)" : "(EOA)");
        console2.log("SaltSigner:    ", cfg.saltSigner, cfg.saltSigner.code.length > 0 ? "(contract)" : "(EOA)");
    }

    function _resolveOrDeployLocalStub(address configured) internal returns (address addr) {
        addr = configured;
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
        require(factory.pourQuoteAsset() != address(0), "POUR_QUOTE_ASSET_UNSET");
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
        PourBuybackVault pourBuybackVault
    ) internal {
        bool seedMainnetAssets =
            block.chainid == ELYSIUM_MAINNET_CHAIN_ID || block.chainid == LOCAL_ANVIL_CHAIN_ID;
        (address[] memory assets, AssetConfig[] memory configs) =
            seedMainnetAssets ? _canonicalElysiumAssetConfigs() : _testnetAssetConfigs();

        if (cfg.deployer == cfg.governance) {
            registry.setAssetConfigsBatch(assets, configs);
            if (seedMainnetAssets) {
                ExtendedRateBound[12] memory coreBounds = canonicalMainnetCoreRateBounds();
                address[] memory coreQuotes = new address[](coreBounds.length);
                address[] memory coreRewards = new address[](coreBounds.length);
                uint256[] memory coreMins = new uint256[](coreBounds.length);
                uint256[] memory coreMaxs = new uint256[](coreBounds.length);
                for (uint256 i = 0; i < coreBounds.length; ++i) {
                    coreQuotes[i] = coreBounds[i].quote;
                    coreRewards[i] = coreBounds[i].reward;
                    coreMins[i] = coreBounds[i].minRateE18;
                    coreMaxs[i] = coreBounds[i].maxRateE18;
                }
                registry.setInitialCollarBoundsBatch(coreQuotes, coreRewards, coreMins, coreMaxs);
                _applyExtendedMainnetRoutes(registry, filler);
            }
            require(registry.configuredAssets().length == assets.length, "ASSET_SEED_MISMATCH");
            console2.log("Seeded AssetRegistry entries directly:", assets.length);
            console2.log("=== Post-Deploy Checklist (Direct Governance Setup Complete) ===");
            console2.log(
                "  1. AssetRegistry configs, 90 Uniswap V4 routes, and 40 bounded collar bounds were executed during deploy on",
                address(registry)
            );
            console2.log(
                "  2. Once $POUR launches, call proposePourPool(pourToken, poolId) and then executePourPool() after 48 hours on",
                address(pourBuybackVault)
            );
            console2.log(
                "  3. Fund HardAssetFiller from the treasury wallet via FundFiller.s.sol and start the keeper on",
                address(filler)
            );
        } else {
            bytes memory seedCalldata = abi.encodeCall(AssetRegistry.setAssetConfigsBatch, (assets, configs));
            console2.log("Governance is external; submit these transactions from POUR_GOVERNANCE:");
            console2.log("  Tx 1 target (AssetRegistry):", address(registry));
            console2.logBytes(seedCalldata);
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
                _logExtendedMainnetRouteTxs(address(registry), address(filler));
            }
            console2.log("=== Post-Deploy Governance Queue Checklist ===");
            console2.log(
                "  1. Execute the queued AssetRegistry, 90 V4 route batch, and HardAssetFiller bound transactions from POUR_GOVERNANCE on",
                address(registry)
            );
            console2.log(
                "  2. Fund HardAssetFiller with inventory via FundFiller.s.sol and publish keeper setRate() on",
                address(filler)
            );
        }

        if (block.chainid == ELYSIUM_TESTNET_CHAIN_ID) {
            console2.log("Testnet 99801: omitted mainnet ERC-20 presets; register testnet tokens via AssetRegistry.");
        }
    }

    struct ExtendedRateBound {
        address quote;
        address reward;
        uint256 minRateE18;
        uint256 maxRateE18;
        string label;
    }

    function _extendedMainnetRateBounds() internal pure returns (ExtendedRateBound[28] memory bounds) {
        bounds[0] = ExtendedRateBound(
            address(0),
            ELYSIUM_UBTC,
            UBTC_HYPE_MIN_RATE_E18,
            UBTC_HYPE_MAX_RATE_E18,
            "  Tx 33 target (HardAssetFiller HYPE->UBTC bounds):"
        );
        bounds[1] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_UBTC,
            UBTC_USDC_MIN_RATE_E18,
            UBTC_USDC_MAX_RATE_E18,
            "  Tx 34 target (HardAssetFiller USDC->UBTC bounds):"
        );
        bounds[2] = ExtendedRateBound(
            address(0),
            ELYSIUM_KNTQ,
            KNTQ_HYPE_MIN_RATE_E18,
            KNTQ_HYPE_MAX_RATE_E18,
            "  Tx 35 target (HardAssetFiller HYPE->KNTQ bounds):"
        );
        bounds[3] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_KNTQ,
            KNTQ_USDC_MIN_RATE_E18,
            KNTQ_USDC_MAX_RATE_E18,
            "  Tx 36 target (HardAssetFiller USDC->KNTQ bounds):"
        );
        bounds[4] = ExtendedRateBound(
            address(0),
            ELYSIUM_KHYPE,
            KHYPE_HYPE_MIN_RATE_E18,
            KHYPE_HYPE_MAX_RATE_E18,
            "  Tx 37 target (HardAssetFiller HYPE->kHYPE bounds):"
        );
        bounds[5] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_KHYPE,
            KHYPE_USDC_MIN_RATE_E18,
            KHYPE_USDC_MAX_RATE_E18,
            "  Tx 38 target (HardAssetFiller USDC->kHYPE bounds):"
        );
        bounds[6] = ExtendedRateBound(
            address(0),
            ELYSIUM_WNVDAX,
            WNVDAX_HYPE_MIN_RATE_E18,
            WNVDAX_HYPE_MAX_RATE_E18,
            "  Tx 39 target (HardAssetFiller HYPE->wNVDAx bounds):"
        );
        bounds[7] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_WNVDAX,
            WNVDAX_USDC_MIN_RATE_E18,
            WNVDAX_USDC_MAX_RATE_E18,
            "  Tx 40 target (HardAssetFiller USDC->wNVDAx bounds):"
        );
        bounds[8] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQSPCX,
            EQSPCX_HYPE_MIN_RATE_E18,
            EQSPCX_HYPE_MAX_RATE_E18,
            "  Tx 41 target (HardAssetFiller HYPE->EQSPCX bounds):"
        );
        bounds[9] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQSPCX,
            EQSPCX_USDC_MIN_RATE_E18,
            EQSPCX_USDC_MAX_RATE_E18,
            "  Tx 42 target (HardAssetFiller USDC->EQSPCX bounds):"
        );
        bounds[10] = ExtendedRateBound(
            address(0),
            ELYSIUM_WSPYX,
            WSPYX_HYPE_MIN_RATE_E18,
            WSPYX_HYPE_MAX_RATE_E18,
            "  Tx 43 target (HardAssetFiller HYPE->wSPYx bounds):"
        );
        bounds[11] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_WSPYX,
            WSPYX_USDC_MIN_RATE_E18,
            WSPYX_USDC_MAX_RATE_E18,
            "  Tx 44 target (HardAssetFiller USDC->wSPYx bounds):"
        );
        bounds[12] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQTSLA,
            EQTSLA_HYPE_MIN_RATE_E18,
            EQTSLA_HYPE_MAX_RATE_E18,
            "  Tx 45 target (HardAssetFiller HYPE->EQTSLA bounds):"
        );
        bounds[13] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQTSLA,
            EQTSLA_USDC_MIN_RATE_E18,
            EQTSLA_USDC_MAX_RATE_E18,
            "  Tx 46 target (HardAssetFiller USDC->EQTSLA bounds):"
        );
        bounds[14] = ExtendedRateBound(
            address(0),
            ELYSIUM_WQQQX,
            WQQQX_HYPE_MIN_RATE_E18,
            WQQQX_HYPE_MAX_RATE_E18,
            "  Tx 47 target (HardAssetFiller HYPE->wQQQx bounds):"
        );
        bounds[15] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_WQQQX,
            WQQQX_USDC_MIN_RATE_E18,
            WQQQX_USDC_MAX_RATE_E18,
            "  Tx 48 target (HardAssetFiller USDC->wQQQx bounds):"
        );
        bounds[16] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQAAPL,
            EQAAPL_HYPE_MIN_RATE_E18,
            EQAAPL_HYPE_MAX_RATE_E18,
            "  Tx 49 target (HardAssetFiller HYPE->EQAAPL bounds):"
        );
        bounds[17] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQAAPL,
            EQAAPL_USDC_MIN_RATE_E18,
            EQAAPL_USDC_MAX_RATE_E18,
            "  Tx 50 target (HardAssetFiller USDC->EQAAPL bounds):"
        );
        bounds[18] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQAMZN,
            EQAMZN_HYPE_MIN_RATE_E18,
            EQAMZN_HYPE_MAX_RATE_E18,
            "  Tx 51 target (HardAssetFiller HYPE->EQAMZN bounds):"
        );
        bounds[19] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQAMZN,
            EQAMZN_USDC_MIN_RATE_E18,
            EQAMZN_USDC_MAX_RATE_E18,
            "  Tx 52 target (HardAssetFiller USDC->EQAMZN bounds):"
        );
        bounds[20] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQGOOG,
            EQGOOG_HYPE_MIN_RATE_E18,
            EQGOOG_HYPE_MAX_RATE_E18,
            "  Tx 53 target (HardAssetFiller HYPE->EQGOOG bounds):"
        );
        bounds[21] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQGOOG,
            EQGOOG_USDC_MIN_RATE_E18,
            EQGOOG_USDC_MAX_RATE_E18,
            "  Tx 54 target (HardAssetFiller USDC->EQGOOG bounds):"
        );
        bounds[22] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQMETA,
            EQMETA_HYPE_MIN_RATE_E18,
            EQMETA_HYPE_MAX_RATE_E18,
            "  Tx 55 target (HardAssetFiller HYPE->EQMETA bounds):"
        );
        bounds[23] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQMETA,
            EQMETA_USDC_MIN_RATE_E18,
            EQMETA_USDC_MAX_RATE_E18,
            "  Tx 56 target (HardAssetFiller USDC->EQMETA bounds):"
        );
        bounds[24] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQMSFT,
            EQMSFT_HYPE_MIN_RATE_E18,
            EQMSFT_HYPE_MAX_RATE_E18,
            "  Tx 57 target (HardAssetFiller HYPE->EQMSFT bounds):"
        );
        bounds[25] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQMSFT,
            EQMSFT_USDC_MIN_RATE_E18,
            EQMSFT_USDC_MAX_RATE_E18,
            "  Tx 58 target (HardAssetFiller USDC->EQMSFT bounds):"
        );
        bounds[26] = ExtendedRateBound(
            address(0),
            ELYSIUM_EQMU,
            EQMU_HYPE_MIN_RATE_E18,
            EQMU_HYPE_MAX_RATE_E18,
            "  Tx 59 target (HardAssetFiller HYPE->EQMU bounds):"
        );
        bounds[27] = ExtendedRateBound(
            ELYSIUM_USDC,
            ELYSIUM_EQMU,
            EQMU_USDC_MIN_RATE_E18,
            EQMU_USDC_MAX_RATE_E18,
            "  Tx 60 target (HardAssetFiller USDC->EQMU bounds):"
        );
    }

    struct MainnetV4RouteEntry {
        address quote;
        address reward;
        PairRoute route;
        string label;
    }

    function _v4HypePoolKey(address token, uint24 fee, int24 tickSpacing) internal pure returns (PoolKey memory) {
        return PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(token),
            fee: fee,
            tickSpacing: tickSpacing,
            hooks: IHooks(address(0))
        });
    }

    function _v4OneHopRoute(address token, uint24 fee, int24 tickSpacing, uint128 maxClipQuote)
        internal
        pure
        returns (PairRoute memory r)
    {
        r.venue = RouteVenue.V4;
        r.hop1 = _v4HypePoolKey(token, fee, tickSpacing);
        r.maxClipQuote = maxClipQuote;
    }

    struct V4AssetSpec {
        address token;
        uint24 fee;
        int24 tickSpacing;
        uint128 maxClipFromHype;
        uint128 maxClipFromUsdc;
        uint128 maxClipSelf;
    }

    function _v4LiveAssets() internal pure returns (V4AssetSpec[9] memory specs) {
        specs[0] = V4AssetSpec(
            ELYSIUM_USDC, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_USDC, 0, MAX_CLIP_USDC_HYPE
        );
        specs[1] = V4AssetSpec(
            ELYSIUM_KHYPE,
            ELYSIUM_V4_KHYPE_FEE,
            ELYSIUM_V4_KHYPE_TICK_SPACING,
            MAX_CLIP_HYPE_KHYPE,
            MAX_CLIP_USDC_KHYPE,
            50 ether
        );
        specs[2] = V4AssetSpec(
            ELYSIUM_KNTQ,
            ELYSIUM_V4_STD_FEE,
            ELYSIUM_V4_STD_TICK_SPACING,
            MAX_CLIP_HYPE_KNTQ,
            MAX_CLIP_USDC_KNTQ,
            10_000 ether
        );
        specs[3] = V4AssetSpec(
            ELYSIUM_WSPYX,
            ELYSIUM_V4_STD_FEE,
            ELYSIUM_V4_STD_TICK_SPACING,
            MAX_CLIP_HYPE_WSPYX,
            MAX_CLIP_USDC_WSPYX,
            4 ether
        );
        specs[4] = V4AssetSpec(
            ELYSIUM_WNVDAX,
            ELYSIUM_V4_STD_FEE,
            ELYSIUM_V4_STD_TICK_SPACING,
            MAX_CLIP_HYPE_WNVDAX,
            MAX_CLIP_USDC_WNVDAX,
            20 ether
        );
        specs[5] = V4AssetSpec(
            ELYSIUM_WQQQX,
            ELYSIUM_V4_STD_FEE,
            ELYSIUM_V4_STD_TICK_SPACING,
            MAX_CLIP_HYPE_WQQQX,
            MAX_CLIP_USDC_WQQQX,
            4 ether
        );
        specs[6] = V4AssetSpec(
            ELYSIUM_EQSPCX,
            ELYSIUM_V4_STD_FEE,
            ELYSIUM_V4_STD_TICK_SPACING,
            MAX_CLIP_HYPE_EQSPCX,
            MAX_CLIP_USDC_EQSPCX,
            18e8
        );
        specs[7] = V4AssetSpec(
            ELYSIUM_EQTSLA,
            ELYSIUM_V4_STD_FEE,
            ELYSIUM_V4_STD_TICK_SPACING,
            MAX_CLIP_HYPE_EQTSLA,
            MAX_CLIP_USDC_EQTSLA,
            4e8
        );
        specs[8] = V4AssetSpec(
            ELYSIUM_UBTC,
            ELYSIUM_V4_STD_FEE,
            ELYSIUM_V4_STD_TICK_SPACING,
            MAX_CLIP_HYPE_UBTC,
            MAX_CLIP_USDC_UBTC,
            0.015e8
        );
    }

    function _v4TwoHopRoute(
        address quoteToken,
        uint24 quoteFee,
        int24 quoteTs,
        address rewardToken,
        uint24 rewardFee,
        int24 rewardTs,
        uint128 maxClipQuote
    ) internal pure returns (PairRoute memory r) {
        r.venue = RouteVenue.V4;
        r.hop1 = _v4HypePoolKey(quoteToken, quoteFee, quoteTs);
        r.hasHop2 = true;
        r.hop2 = _v4HypePoolKey(rewardToken, rewardFee, rewardTs);
        r.maxClipQuote = maxClipQuote;
    }

    function _extendedMainnetV4Routes() internal pure returns (MainnetV4RouteEntry[] memory routes) {
        V4AssetSpec[9] memory specs = _v4LiveAssets();
        // 9 (HYPE -> asset) + 9 (asset -> HYPE) + 72 (asset_i -> HYPE -> asset_j, i != j) = 90 routes.
        routes = new MainnetV4RouteEntry[](90);
        uint256 idx;

        // 1. 1-hop HYPE -> asset V4 routes (9 live hookless pools on Elysium 99901 PoolManager).
        for (uint256 i; i < specs.length; ++i) {
            routes[idx++] = MainnetV4RouteEntry(
                address(0),
                specs[i].token,
                _v4OneHopRoute(specs[i].token, specs[i].fee, specs[i].tickSpacing, specs[i].maxClipFromHype),
                "HYPE->V4"
            );
        }

        // 2. 1-hop asset -> HYPE V4 routes (9 reverse routes for PourBuybackVault and HYPE dividends).
        for (uint256 i; i < specs.length; ++i) {
            routes[idx++] = MainnetV4RouteEntry(
                specs[i].token,
                address(0),
                _v4OneHopRoute(specs[i].token, specs[i].fee, specs[i].tickSpacing, specs[i].maxClipSelf),
                "V4->HYPE"
            );
        }

        // 3. 2-hop asset_i -> HYPE -> asset_j V4 routes (72 cross-asset dividend routes).
        for (uint256 i; i < specs.length; ++i) {
            for (uint256 j; j < specs.length; ++j) {
                if (i == j) continue;
                uint128 clip;
                if (specs[i].token == ELYSIUM_USDC && specs[j].maxClipFromUsdc != 0) {
                    clip = specs[j].maxClipFromUsdc;
                } else {
                    // Scale down quote clip proportionally when targeting thinner pools (EQTSLA, UBTC).
                    // `specs[i].maxClipSelf * specs[j].maxClipFromHype / 50 ether` fits well within uint128.
                    // forge-lint: disable-next-line(unsafe-typecast)
                    clip = uint128((uint256(specs[i].maxClipSelf) * uint256(specs[j].maxClipFromHype)) / 50 ether);
                    if (clip == 0) clip = 1;
                }
                routes[idx++] = MainnetV4RouteEntry(
                    specs[i].token,
                    specs[j].token,
                    _v4TwoHopRoute(
                        specs[i].token,
                        specs[i].fee,
                        specs[i].tickSpacing,
                        specs[j].token,
                        specs[j].fee,
                        specs[j].tickSpacing,
                        clip
                    ),
                    "V4->HYPE->V4"
                );
            }
        }
    }

    /// @notice Returns all 90 canonical Elysium Mainnet (99901) Uniswap V4 pair routes across the 10 live quote assets.
    function canonicalMainnetV4Routes() public pure returns (MainnetV4RouteEntry[] memory) {
        return _extendedMainnetV4Routes();
    }

    /// @notice Returns the 12 core Elysium Mainnet (99901) HardAssetFiller rate bounds (XAUt0 and 5 Tier-3 assets).
    function canonicalMainnetCoreRateBounds() public pure returns (ExtendedRateBound[12] memory bounds) {
        bounds[0] = ExtendedRateBound(
            address(0), ELYSIUM_XAUT0, XAUT0_HYPE_MIN_RATE_E18, XAUT0_HYPE_MAX_RATE_E18, "HYPE->XAUt0"
        );
        bounds[1] = ExtendedRateBound(
            ELYSIUM_USDC, ELYSIUM_XAUT0, XAUT0_USDC_MIN_RATE_E18, XAUT0_USDC_MAX_RATE_E18, "USDC->XAUt0"
        );
        bounds[2] =
            ExtendedRateBound(address(0), ELYSIUM_UETH, UETH_HYPE_MIN_RATE_E18, UETH_HYPE_MAX_RATE_E18, "HYPE->UETH");
        bounds[3] = ExtendedRateBound(
            address(0), ELYSIUM_EQNVDA, EQNVDA_HYPE_MIN_RATE_E18, EQNVDA_HYPE_MAX_RATE_E18, "HYPE->EQNVDA"
        );
        bounds[4] = ExtendedRateBound(
            address(0), ELYSIUM_EQANT, EQANT_HYPE_MIN_RATE_E18, EQANT_HYPE_MAX_RATE_E18, "HYPE->EQANT"
        );
        bounds[5] = ExtendedRateBound(
            address(0), ELYSIUM_EQSPY, EQSPY_HYPE_MIN_RATE_E18, EQSPY_HYPE_MAX_RATE_E18, "HYPE->EQSPY"
        );
        bounds[6] = ExtendedRateBound(
            address(0), ELYSIUM_EQQQQ, EQQQQ_HYPE_MIN_RATE_E18, EQQQQ_HYPE_MAX_RATE_E18, "HYPE->EQQQQ"
        );
        bounds[7] =
            ExtendedRateBound(ELYSIUM_USDC, ELYSIUM_UETH, UETH_USDC_MIN_RATE_E18, UETH_USDC_MAX_RATE_E18, "USDC->UETH");
        bounds[8] = ExtendedRateBound(
            ELYSIUM_USDC, ELYSIUM_EQNVDA, EQNVDA_USDC_MIN_RATE_E18, EQNVDA_USDC_MAX_RATE_E18, "USDC->EQNVDA"
        );
        bounds[9] = ExtendedRateBound(
            ELYSIUM_USDC, ELYSIUM_EQANT, EQANT_USDC_MIN_RATE_E18, EQANT_USDC_MAX_RATE_E18, "USDC->EQANT"
        );
        bounds[10] = ExtendedRateBound(
            ELYSIUM_USDC, ELYSIUM_EQSPY, EQSPY_USDC_MIN_RATE_E18, EQSPY_USDC_MAX_RATE_E18, "USDC->EQSPY"
        );
        bounds[11] = ExtendedRateBound(
            ELYSIUM_USDC, ELYSIUM_EQQQQ, EQQQQ_USDC_MIN_RATE_E18, EQQQQ_USDC_MAX_RATE_E18, "USDC->EQQQQ"
        );
    }

    /// @notice Returns the 28 extended Elysium Mainnet (99901) HardAssetFiller rate bounds.
    function canonicalMainnetExtendedRateBounds() public pure returns (ExtendedRateBound[28] memory) {
        return _extendedMainnetRateBounds();
    }

    function _applyExtendedMainnetRoutes(AssetRegistry registry, HardAssetFiller filler) internal {
        {
            MainnetV4RouteEntry[] memory routes = _extendedMainnetV4Routes();
            uint256 batchSize = 18;
            for (uint256 offset; offset < routes.length; offset += batchSize) {
                uint256 end = offset + batchSize;
                if (end > routes.length) end = routes.length;
                uint256 count = end - offset;

                address[] memory quotes = new address[](count);
                address[] memory rewards = new address[](count);
                PairRoute[] memory batch = new PairRoute[](count);
                for (uint256 k; k < count; ++k) {
                    quotes[k] = routes[offset + k].quote;
                    rewards[k] = routes[offset + k].reward;
                    batch[k] = routes[offset + k].route;
                }
                registry.setPairRoutesBatch(quotes, rewards, batch);
            }
        }
        {
            ExtendedRateBound[28] memory bounds = _extendedMainnetRateBounds();
            address[] memory extQuotes = new address[](bounds.length);
            address[] memory extRewards = new address[](bounds.length);
            uint256[] memory extMins = new uint256[](bounds.length);
            uint256[] memory extMaxs = new uint256[](bounds.length);
            for (uint256 i; i < bounds.length; ++i) {
                extQuotes[i] = bounds[i].quote;
                extRewards[i] = bounds[i].reward;
                extMins[i] = bounds[i].minRateE18;
                extMaxs[i] = bounds[i].maxRateE18;
            }
            registry.setInitialCollarBoundsBatch(extQuotes, extRewards, extMins, extMaxs);
            // Keep `filler` parameter referenced for external-governance parity without changing helper signature.
            require(address(filler.assetRegistry()) == address(registry), "FILLER_REGISTRY_UNWIRED");
        }
    }

    function _logExtendedMainnetRouteTxs(address registryAddr, address fillerAddr) internal pure {
        {
            MainnetV4RouteEntry[] memory routes = _extendedMainnetV4Routes();
            uint256 batchSize = 18;
            uint256 batchIndex;
            for (uint256 offset; offset < routes.length; offset += batchSize) {
                uint256 end = offset + batchSize;
                if (end > routes.length) end = routes.length;
                uint256 count = end - offset;

                address[] memory quotes = new address[](count);
                address[] memory rewards = new address[](count);
                PairRoute[] memory batch = new PairRoute[](count);
                for (uint256 k; k < count; ++k) {
                    quotes[k] = routes[offset + k].quote;
                    rewards[k] = routes[offset + k].reward;
                    batch[k] = routes[offset + k].route;
                }
                bytes memory data = abi.encodeCall(AssetRegistry.setPairRoutesBatch, (quotes, rewards, batch));
                console2.log("  V4 route batch index:", batchIndex, "target (AssetRegistry):", registryAddr);
                console2.logBytes(data);
                ++batchIndex;
            }
        }
        {
            ExtendedRateBound[28] memory bounds = _extendedMainnetRateBounds();
            for (uint256 i; i < bounds.length; ++i) {
                _logRateBoundsTx(
                    registryAddr,
                    bounds[i].label,
                    bounds[i].quote,
                    bounds[i].reward,
                    bounds[i].minRateE18,
                    bounds[i].maxRateE18
                );
            }
            // Keep `fillerAddr` parameter referenced without changing helper signature.
            require(fillerAddr != address(0), "ZERO_FILLER");
        }
    }

    function _logRateBoundsTx(
        address registryAddr,
        string memory label,
        address quoteAsset,
        address rewardAsset,
        uint256 minRateE18,
        uint256 maxRateE18
    ) internal pure {
        bytes memory data = abi.encodeCall(
            AssetRegistry.setInitialCollarBounds, (quoteAsset, rewardAsset, minRateE18, maxRateE18)
        );
        console2.log(label, registryAddr);
        console2.logBytes(data);
    }

    function _testnetAssetConfigs() internal pure returns (address[] memory assets, AssetConfig[] memory configs) {
        assets = new address[](1);
        configs = new AssetConfig[](1);

        // Native HYPE (`address(0)`) only; mainnet ERC-20 addresses must never be seeded on testnet 99801.
        assets[0] = address(0);
        configs[0] = _quoteAndRewardCfg(169_800, 49_600, 0.1 ether, 10 ether, 3000);
    }

    /// @notice Exposes the canonical Elysium 22-asset registry configuration for fork route verification.
    function canonicalElysiumAssetConfigs()
        external
        view
        returns (address[] memory assets, AssetConfig[] memory configs)
    {
        return _canonicalElysiumAssetConfigs();
    }

    function _canonicalElysiumAssetConfigs()
        internal
        view
        returns (address[] memory assets, AssetConfig[] memory configs)
    {
        assets = new address[](22);
        configs = new AssetConfig[](22);

        // Live direct-quote pair assets: all 10 assets with live hookless Uniswap V4 HYPE pools on Elysium 99901.
        // Opening FDV formula for 1e27 (1B 18-dec) supply: FDV_quote = 10^(27 - decimals) * 1.0001^(-startTick).
        // Start ticks calibrated from live Elysium Mainnet block 27,733,528 (HYPE/USD = $66.32) targeting ~$2.8K FDV.
        assets[0] = address(0); // Native HYPE (18 dec): startTick 169_800 ~= 42.27 HYPE (~$2,803 FDV)
        configs[0] = _quoteAndRewardCfg(169_800, 49_600, 0.1 ether, 50 ether, 0);

        assets[1] = ELYSIUM_KNTQ; // KNTQ (18 dec): startTick 112_200 ~= 13,410 KNTQ (~$2,801 FDV); V4 fee 3000, ts 60
        configs[1] = _quoteAndRewardCfg(112_200, 49_600, 30 ether, 10_000 ether, 3000);

        assets[2] = ELYSIUM_USDC; // USDC (6 dec): startTick 403_400 ~= $3,030 FDV; V4 fee 3000 + V3 fee 500 TWAP
        configs[2] = _quoteAndRewardCfg(403_400, 49_600, 5e6, 2500e6, 500);
        if (ELYSIUM_V3_WHYPE_USDC_500.code.length > 0) {
            configs[2].twapPool = ELYSIUM_V3_WHYPE_USDC_500;
        }

        assets[3] = ELYSIUM_KHYPE; // kHYPE (18 dec): startTick 170_000 ~= 41.43 kHYPE (~$2,826 FDV); V4 fee 100, ts 1
        configs[3] = _quoteAndRewardCfg(170_000, 49_600, 0.1 ether, 50 ether, 100);

        assets[4] = ELYSIUM_UBTC; // UBTC (8 dec): startTick 465_800 ~= 0.0591 UBTC (~$2,783 FDV); V4 fee 3000, ts 60
        configs[4] = _quoteAndRewardCfg(465_800, 49_600, 1e4, 0.015e8, 3000);

        // Tokenized equities & pre-IPO assets with live hookless V4 HYPE pools: both direct quote & V4 dividend enabled.
        assets[5] = ELYSIUM_WNVDAX; // wNVDAx (18 dec): startTick 177_400 ~= 19.77 wNVDAx (~$2,790 FDV); V4 fee 3000
        configs[5] = _quoteAndRewardCfg(177_400, 49_600, 0.05 ether, 20 ether, 3000);

        assets[6] = ELYSIUM_EQSPCX; // EQSPCX (8 dec): startTick 408_600 ~= 18.01 EQSPCX (~$2,795 FDV); V4 fee 3000
        configs[6] = _quoteAndRewardCfg(408_600, 49_600, 5e6, 18e8, 3000);

        assets[7] = ELYSIUM_WSPYX; // wSPYx (18 dec): startTick 193_800 ~= 3.835 wSPYx (~$2,819 FDV); V4 fee 3000
        configs[7] = _quoteAndRewardCfg(193_800, 49_600, 0.01 ether, 4 ether, 3000);

        assets[8] = ELYSIUM_EQTSLA; // EQTSLA (8 dec): startTick 417_800 ~= 7.179 EQTSLA (~$2,820 FDV); V4 fee 3000
        configs[8] = _quoteAndRewardCfg(417_800, 49_600, 2e6, 4e8, 3000);

        assets[9] = ELYSIUM_WQQQX; // wQQQx (18 dec): startTick 193_000 ~= 4.155 wQQQx (~$2,822 FDV); V4 fee 3000
        configs[9] = _quoteAndRewardCfg(193_000, 49_600, 0.01 ether, 4 ether, 3000);

        // Tier 3: Extended tokenized equities (filler-only until hookless V4 HYPE pools exist; `v3FeeTier = 0`).
        assets[10] = ELYSIUM_EQAAPL;
        configs[10] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[11] = ELYSIUM_EQAMZN;
        configs[11] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[12] = ELYSIUM_EQGOOG;
        configs[12] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[13] = ELYSIUM_EQMETA;
        configs[13] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[14] = ELYSIUM_EQMSFT;
        configs[14] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[15] = ELYSIUM_EQMU;
        configs[15] = _rewardOnlyCfg(1e6, 100e8, 0);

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
