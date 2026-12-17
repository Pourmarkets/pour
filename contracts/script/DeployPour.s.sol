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
import {AssetConfig, IMontraRegistry, PairRoute, RouteVenue} from "../src/interfaces/IPourInterfaces.sol";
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

    // Governance safety collars for HardAssetFiller conversions of Bitcoin (UBTC), core V4-liquid crypto (KNTQ, kHYPE),
    // and all Tier-2/Tier-3 tokenized equities whose live Elysium liquidity sits on Uniswap V4 PoolManager (`0xE2e1...23F1`)
    // rather than canonical Uniswap V3 (`0x1707...a9f`).
    // Reference spot rates derived on Elysium 99901 block 25,618,135 using live V4 HYPE/USDC (`0xb303...65cc`, HYPE = $62.29)
    // and each asset's live active Uniswap V4 pool on PoolManager.
    //
    // UBTC (8 dec): $44,811.85 via V4 UBTC/USDC (`0xbad8...af6c`, cross-checked V4 UBTC/HYPE `0xf842...bd75` = $44,823.62).
    // HYPE -> UBTC spot ~= 138,993 (0.00139 BTC/HYPE); collar 10,000 (0.0001) to 2,000,000 (0.02 BTC/HYPE).
    // USDC -> UBTC spot ~= 2.2316e15; collar 4e14 ($250k/BTC) to 1e16 ($10k/BTC).
    uint256 public constant UBTC_HYPE_MIN_RATE_E18 = 10_000;
    uint256 public constant UBTC_HYPE_MAX_RATE_E18 = 2_000_000;
    uint256 public constant UBTC_USDC_MIN_RATE_E18 = 4e14;
    uint256 public constant UBTC_USDC_MAX_RATE_E18 = 1e16;
    // KNTQ (18 dec): $0.1659 via V4 KNTQ/USDC (`0xc22f...fd59`, cross-checked V4 KNTQ/HYPE `0xf9b8...6c8a` = $0.1663).
    // HYPE -> KNTQ spot ~= 375.45 KNTQ/HYPE; collar 20 to 5,000 KNTQ/HYPE.
    // USDC -> KNTQ spot ~= 6.028e30; collar 5e29 ($2.00) to 5e31 ($0.02).
    uint256 public constant KNTQ_HYPE_MIN_RATE_E18 = 20 ether;
    uint256 public constant KNTQ_HYPE_MAX_RATE_E18 = 5000 ether;
    uint256 public constant KNTQ_USDC_MIN_RATE_E18 = 5e29;
    uint256 public constant KNTQ_USDC_MAX_RATE_E18 = 5e31;
    // kHYPE (18 dec): $64.06 via V4 kHYPE/WHYPE (`0x890f...740c`, 0.9724 kHYPE/HYPE).
    // HYPE -> kHYPE spot ~= 0.9724 kHYPE/HYPE; collar 0.5 to 1.5 kHYPE/HYPE.
    // USDC -> kHYPE spot ~= 1.561e28; collar 2e27 ($500) to 1e29 ($10).
    uint256 public constant KHYPE_HYPE_MIN_RATE_E18 = 0.5 ether;
    uint256 public constant KHYPE_HYPE_MAX_RATE_E18 = 1.5 ether;
    uint256 public constant KHYPE_USDC_MIN_RATE_E18 = 2e27;
    uint256 public constant KHYPE_USDC_MAX_RATE_E18 = 1e29;
    // wNVDAx (18 dec): $118.74 via V4 wNVDAx/USDC (`0x6547...f7bc`).
    // HYPE -> wNVDAx spot ~= 0.5246; collar 0.02 to 5.0. USDC -> wNVDAx spot ~= 8.422e27; collar 3e27 ($333) to 3.2e28 ($31.25).
    uint256 public constant WNVDAX_HYPE_MIN_RATE_E18 = 0.02 ether;
    uint256 public constant WNVDAX_HYPE_MAX_RATE_E18 = 5 ether;
    uint256 public constant WNVDAX_USDC_MIN_RATE_E18 = 3e27;
    uint256 public constant WNVDAX_USDC_MAX_RATE_E18 = 32e27;
    // EQSPCX (8 dec): $148.35 via V4 EQSPCX/USDC (`0x8933...5eea`).
    // HYPE -> EQSPCX spot ~= 41,985,429; collar 0.02 to 5.0. USDC -> EQSPCX spot ~= 6.741e17; collar 2.5e17 ($400) to 2.8e18 ($35.71).
    uint256 public constant EQSPCX_HYPE_MIN_RATE_E18 = 2_000_000;
    uint256 public constant EQSPCX_HYPE_MAX_RATE_E18 = 500_000_000;
    uint256 public constant EQSPCX_USDC_MIN_RATE_E18 = 25e16;
    uint256 public constant EQSPCX_USDC_MAX_RATE_E18 = 28e17;
    // wSPYx (18 dec): $690.38 via V4 wSPYx/USDC (`0x2bd3...7d43`).
    // HYPE -> wSPYx spot ~= 0.0902; collar 0.005 to 1.0. USDC -> wSPYx spot ~= 1.448e27; collar 5.5e26 ($1,818) to 5.7e27 ($175).
    uint256 public constant WSPYX_HYPE_MIN_RATE_E18 = 0.005 ether;
    uint256 public constant WSPYX_HYPE_MAX_RATE_E18 = 1 ether;
    uint256 public constant WSPYX_USDC_MIN_RATE_E18 = 55e25;
    uint256 public constant WSPYX_USDC_MAX_RATE_E18 = 57e26;
    // EQTSLA (8 dec): $365.31 via V4 EQTSLA/USDC (`0xef31...85cb`).
    // HYPE -> EQTSLA spot ~= 17,050,133; collar 0.01 to 2.0. USDC -> EQTSLA spot ~= 2.737e17; collar 1e17 ($1,000) to 1.1e18 ($90.91).
    uint256 public constant EQTSLA_HYPE_MIN_RATE_E18 = 1_000_000;
    uint256 public constant EQTSLA_HYPE_MAX_RATE_E18 = 200_000_000;
    uint256 public constant EQTSLA_USDC_MIN_RATE_E18 = 1e17;
    uint256 public constant EQTSLA_USDC_MAX_RATE_E18 = 11e17;
    // wQQQx (18 dec): $628.78 via V4 wQQQx/USDC (`0xa5b5...880b`).
    // HYPE -> wQQQx spot ~= 0.0991; collar 0.005 to 1.0. USDC -> wQQQx spot ~= 1.590e27; collar 6e26 ($1,667) to 6.3e27 ($159).
    uint256 public constant WQQQX_HYPE_MIN_RATE_E18 = 0.005 ether;
    uint256 public constant WQQQX_HYPE_MAX_RATE_E18 = 1 ether;
    uint256 public constant WQQQX_USDC_MIN_RATE_E18 = 6e26;
    uint256 public constant WQQQX_USDC_MAX_RATE_E18 = 63e26;
    // EQAAPL (8 dec): $330.52 via V4 EQAAPL/USDC (`0x4fba...8a99`).
    // HYPE -> EQAAPL spot ~= 18,844,494; collar 0.01 to 2.0. USDC -> EQAAPL spot ~= 3.025e17; collar 1.1e17 ($909) to 1.2e18 ($83.33).
    uint256 public constant EQAAPL_HYPE_MIN_RATE_E18 = 1_000_000;
    uint256 public constant EQAAPL_HYPE_MAX_RATE_E18 = 200_000_000;
    uint256 public constant EQAAPL_USDC_MIN_RATE_E18 = 11e16;
    uint256 public constant EQAAPL_USDC_MAX_RATE_E18 = 12e17;
    // EQAMZN (8 dec): $252.78 via V4 EQAMZN/USDC (`0x14b3...2b5d`).
    // HYPE -> EQAMZN spot ~= 24,640,647; collar 0.01 to 3.0. USDC -> EQAMZN spot ~= 3.956e17; collar 1.5e17 ($667) to 1.6e18 ($62.50).
    uint256 public constant EQAMZN_HYPE_MIN_RATE_E18 = 1_000_000;
    uint256 public constant EQAMZN_HYPE_MAX_RATE_E18 = 300_000_000;
    uint256 public constant EQAMZN_USDC_MIN_RATE_E18 = 15e16;
    uint256 public constant EQAMZN_USDC_MAX_RATE_E18 = 16e17;
    // EQGOOG (8 dec): $264.58 via V4 EQGOOG/USDC (`0xc006...7d49`).
    // HYPE -> EQGOOG spot ~= 23,541,113; collar 0.01 to 3.0. USDC -> EQGOOG spot ~= 3.780e17; collar 1.4e17 ($714) to 1.5e18 ($66.67).
    uint256 public constant EQGOOG_HYPE_MIN_RATE_E18 = 1_000_000;
    uint256 public constant EQGOOG_HYPE_MAX_RATE_E18 = 300_000_000;
    uint256 public constant EQGOOG_USDC_MIN_RATE_E18 = 14e16;
    uint256 public constant EQGOOG_USDC_MAX_RATE_E18 = 15e17;
    // EQMETA (8 dec): $659.92 via V4 EQMETA/USDC (`0x2b9e...3f0d`).
    // HYPE -> EQMETA spot ~= 9,438,359; collar 0.005 to 1.0. USDC -> EQMETA spot ~= 1.515e17; collar 5.5e16 ($1,818) to 6e17 ($167).
    uint256 public constant EQMETA_HYPE_MIN_RATE_E18 = 500_000;
    uint256 public constant EQMETA_HYPE_MAX_RATE_E18 = 100_000_000;
    uint256 public constant EQMETA_USDC_MIN_RATE_E18 = 55e15;
    uint256 public constant EQMETA_USDC_MAX_RATE_E18 = 6e17;
    // EQMSFT (8 dec): $425.75 via V4 EQMSFT/USDC (`0x6c51...9938`).
    // HYPE -> EQMSFT spot ~= 14,629,487; collar 0.008 to 2.0. USDC -> EQMSFT spot ~= 2.349e17; collar 9e16 ($1,111) to 9.5e17 ($105).
    uint256 public constant EQMSFT_HYPE_MIN_RATE_E18 = 800_000;
    uint256 public constant EQMSFT_HYPE_MAX_RATE_E18 = 200_000_000;
    uint256 public constant EQMSFT_USDC_MIN_RATE_E18 = 9e16;
    uint256 public constant EQMSFT_USDC_MAX_RATE_E18 = 95e16;
    // EQMU (8 dec): $754.65 via V4 EQMU/USDC (`0xf695...e9e5`).
    // HYPE -> EQMU spot ~= 8,253,554; collar 0.004 to 1.0. USDC -> EQMU spot ~= 1.325e17; collar 5e16 ($2,000) to 5.5e17 ($182).
    uint256 public constant EQMU_HYPE_MIN_RATE_E18 = 400_000;
    uint256 public constant EQMU_HYPE_MAX_RATE_E18 = 100_000_000;
    uint256 public constant EQMU_USDC_MIN_RATE_E18 = 5e16;
    uint256 public constant EQMU_USDC_MAX_RATE_E18 = 55e16;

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
        address whype;
        address montraRegistry;
        address montraDirectory;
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
        AssetRegistry registry = new AssetRegistry(cfg.governance, cfg.poolManager);
        MemeToken memeImpl = new MemeToken();
        ReferralVault referralVault = new ReferralVault();
        SocialFeeVault socialFeeVault = new SocialFeeVault(cfg.governance, cfg.oauthAttestor);
        HardAssetFiller filler = new HardAssetFiller(cfg.governance, cfg.treasury, cfg.keeper);
        HardAssetDividendVault dividendVault = new HardAssetDividendVault(
            cfg.governance, cfg.keeper, address(registry), cfg.poolManager, cfg.swapRouter02, cfg.whype, address(filler)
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
        hook.setZapRouterOnce(address(zapRouter));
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
        } else if (block.chainid == ELYSIUM_TESTNET_CHAIN_ID) {
            input.governance = vm.envOr("POUR_GOVERNANCE", deployer);
            input.treasury = vm.envOr("POUR_TREASURY", deployer);
            input.keeper = vm.envOr("POUR_KEEPER", deployer);
            input.oauthAttestor = vm.envOr("POUR_OAUTH_ATTESTOR", deployer);
            input.poolManager = vm.envAddress("POUR_POOL_MANAGER");
            input.swapRouter02 = vm.envAddress("POUR_SWAP_ROUTER_02");
            input.whype = vm.envAddress("POUR_WHYPE");
            input.montraRegistry = vm.envAddress("POUR_MONTRA_REGISTRY");
        } else {
            input.governance = vm.envOr("POUR_GOVERNANCE", deployer);
            input.treasury = vm.envOr("POUR_TREASURY", deployer);
            input.keeper = vm.envOr("POUR_KEEPER", deployer);
            input.oauthAttestor = vm.envOr("POUR_OAUTH_ATTESTOR", deployer);
            input.poolManager = vm.envOr("POUR_POOL_MANAGER", address(0));
            input.swapRouter02 = vm.envOr("POUR_SWAP_ROUTER_02", address(0));
            input.whype = vm.envOr("POUR_WHYPE", address(0));
            input.montraRegistry = vm.envOr("POUR_MONTRA_REGISTRY", address(0));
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
            cfg.whype = input.whype != address(0) ? input.whype : ELYSIUM_WHYPE;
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
            cfg.whype = input.whype;
            cfg.montraRegistry = input.montraRegistry;
        } else {
            // Local simulation (chainId 31337): allow zero-env dry-run by deploying stubs for missing external deps.
            cfg.governance = input.governance != address(0) ? input.governance : deployer;
            cfg.treasury = input.treasury != address(0) ? input.treasury : deployer;
            cfg.keeper = input.keeper != address(0) ? input.keeper : deployer;
            cfg.oauthAttestor = input.oauthAttestor != address(0) ? input.oauthAttestor : deployer;
            cfg.poolManager = _resolveOrDeployLocalStub(input.poolManager);
            cfg.swapRouter02 = _resolveOrDeployLocalStub(input.swapRouter02);
            cfg.whype = _resolveOrDeployLocalStub(input.whype);
            cfg.montraRegistry = _resolveOrDeployLocalStub(input.montraRegistry);
        }

        if (
            cfg.governance == address(0) || cfg.treasury == address(0) || cfg.keeper == address(0)
                || cfg.oauthAttestor == address(0) || cfg.poolManager.code.length == 0
                || cfg.swapRouter02.code.length == 0 || cfg.whype.code.length == 0
                || cfg.montraRegistry.code.length == 0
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
            pourBuybackVault.proposeBuybackRouter(zapRouter);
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
                _applyExtendedMainnetRoutes(registry, filler);
            }
            require(registry.configuredAssets().length == assets.length, "ASSET_SEED_MISMATCH");
            require(pourBuybackVault.pendingBuybackRouter() == zapRouter, "BUYBACK_ROUTER_PROPOSAL_UNWIRED");
            console2.log("Seeded AssetRegistry entries directly:", assets.length);
            console2.log("=== Post-Deploy Checklist (Direct Governance Setup Complete) ===");
            console2.log(
                "  1. AssetRegistry configs, 18 Uniswap V4 routes, HardAssetFiller bounds, and PourBuybackVault router proposal were executed during deploy on",
                address(registry)
            );
            console2.log(
                "  2. After 48 hours, call executeBuybackRouter() (optional reference) and, once $POUR launches, call proposePourPool(pourToken, poolId) then executePourPool() after 48 hours on",
                address(pourBuybackVault)
            );
            console2.log(
                "  3. Fund HardAssetFiller from the treasury wallet via FundFiller.s.sol and start the keeper on",
                address(filler)
            );
        } else {
            bytes memory seedCalldata = abi.encodeCall(AssetRegistry.setAssetConfigsBatch, (assets, configs));
            bytes memory routerCalldata = abi.encodeCall(PourBuybackVault.proposeBuybackRouter, (zapRouter));
            console2.log("Governance is external; submit these transactions from POUR_GOVERNANCE:");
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
                _logExtendedMainnetRouteTxs(address(registry), address(filler));
            }
            console2.log("=== Post-Deploy Governance Queue Checklist ===");
            console2.log(
                "  1. Execute Tx 1 through Tx 60 above from POUR_GOVERNANCE to seed AssetRegistry configs, 18 Uniswap V4 dividend routes, and HardAssetFiller bounds on",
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

    function _v4TwoHopFromUsdcRoute(address token, uint24 fee, int24 tickSpacing, uint128 maxClipQuote)
        internal
        pure
        returns (PairRoute memory r)
    {
        r.venue = RouteVenue.V4;
        r.hop1 = _v4HypePoolKey(ELYSIUM_USDC, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING);
        r.hasHop2 = true;
        r.hop2 = _v4HypePoolKey(token, fee, tickSpacing);
        r.maxClipQuote = maxClipQuote;
    }

    function _extendedMainnetV4Routes() internal pure returns (MainnetV4RouteEntry[18] memory routes) {
        // 1-hop HYPE -> asset V4 routes (9 live pools verified on Elysium 99901 PoolManager).
        // V4 HYPE/USDC (fee 3000, ts 60) beats V3 WHYPE/USDC (fee 500) at clip sizes >= 5 HYPE and >= 100 USDC.
        routes[0] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_USDC,
            _v4OneHopRoute(ELYSIUM_USDC, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_USDC),
            "  Tx 15 target (AssetRegistry HYPE->USDC V4 route):"
        );
        routes[1] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            address(0),
            _v4OneHopRoute(ELYSIUM_USDC, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_HYPE),
            "  Tx 16 target (AssetRegistry USDC->HYPE V4 route):"
        );
        routes[2] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_KHYPE,
            _v4OneHopRoute(ELYSIUM_KHYPE, ELYSIUM_V4_KHYPE_FEE, ELYSIUM_V4_KHYPE_TICK_SPACING, MAX_CLIP_HYPE_KHYPE),
            "  Tx 17 target (AssetRegistry HYPE->kHYPE V4 route):"
        );
        routes[3] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_KNTQ,
            _v4OneHopRoute(ELYSIUM_KNTQ, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_KNTQ),
            "  Tx 18 target (AssetRegistry HYPE->KNTQ V4 route):"
        );
        routes[4] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_WSPYX,
            _v4OneHopRoute(ELYSIUM_WSPYX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_WSPYX),
            "  Tx 19 target (AssetRegistry HYPE->wSPYx V4 route):"
        );
        routes[5] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_WNVDAX,
            _v4OneHopRoute(ELYSIUM_WNVDAX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_WNVDAX),
            "  Tx 20 target (AssetRegistry HYPE->wNVDAx V4 route):"
        );
        routes[6] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_WQQQX,
            _v4OneHopRoute(ELYSIUM_WQQQX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_WQQQX),
            "  Tx 21 target (AssetRegistry HYPE->wQQQx V4 route):"
        );
        routes[7] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_EQSPCX,
            _v4OneHopRoute(ELYSIUM_EQSPCX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_EQSPCX),
            "  Tx 22 target (AssetRegistry HYPE->EQSPCX V4 route):"
        );
        routes[8] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_EQTSLA,
            _v4OneHopRoute(ELYSIUM_EQTSLA, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_EQTSLA),
            "  Tx 23 target (AssetRegistry HYPE->EQTSLA V4 route):"
        );
        routes[9] = MainnetV4RouteEntry(
            address(0),
            ELYSIUM_UBTC,
            _v4OneHopRoute(ELYSIUM_UBTC, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_HYPE_UBTC),
            "  Tx 24 target (AssetRegistry HYPE->UBTC V4 route):"
        );

        // 2-hop USDC -> HYPE -> asset V4 routes (8 routes via V4 HYPE/USDC + V4 HYPE/asset).
        routes[10] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_KHYPE,
            _v4TwoHopFromUsdcRoute(
                ELYSIUM_KHYPE, ELYSIUM_V4_KHYPE_FEE, ELYSIUM_V4_KHYPE_TICK_SPACING, MAX_CLIP_USDC_KHYPE
            ),
            "  Tx 25 target (AssetRegistry USDC->HYPE->kHYPE V4 route):"
        );
        routes[11] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_KNTQ,
            _v4TwoHopFromUsdcRoute(ELYSIUM_KNTQ, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_KNTQ),
            "  Tx 26 target (AssetRegistry USDC->HYPE->KNTQ V4 route):"
        );
        routes[12] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_WSPYX,
            _v4TwoHopFromUsdcRoute(ELYSIUM_WSPYX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_WSPYX),
            "  Tx 27 target (AssetRegistry USDC->HYPE->wSPYx V4 route):"
        );
        routes[13] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_WNVDAX,
            _v4TwoHopFromUsdcRoute(
                ELYSIUM_WNVDAX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_WNVDAX
            ),
            "  Tx 28 target (AssetRegistry USDC->HYPE->wNVDAx V4 route):"
        );
        routes[14] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_WQQQX,
            _v4TwoHopFromUsdcRoute(ELYSIUM_WQQQX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_WQQQX),
            "  Tx 29 target (AssetRegistry USDC->HYPE->wQQQx V4 route):"
        );
        routes[15] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_EQSPCX,
            _v4TwoHopFromUsdcRoute(
                ELYSIUM_EQSPCX, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_EQSPCX
            ),
            "  Tx 30 target (AssetRegistry USDC->HYPE->EQSPCX V4 route):"
        );
        routes[16] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_EQTSLA,
            _v4TwoHopFromUsdcRoute(
                ELYSIUM_EQTSLA, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_EQTSLA
            ),
            "  Tx 31 target (AssetRegistry USDC->HYPE->EQTSLA V4 route):"
        );
        routes[17] = MainnetV4RouteEntry(
            ELYSIUM_USDC,
            ELYSIUM_UBTC,
            _v4TwoHopFromUsdcRoute(ELYSIUM_UBTC, ELYSIUM_V4_STD_FEE, ELYSIUM_V4_STD_TICK_SPACING, MAX_CLIP_USDC_UBTC),
            "  Tx 32 target (AssetRegistry USDC->HYPE->UBTC V4 route):"
        );
    }

    /// @notice Returns all 18 canonical Elysium Mainnet (99901) Uniswap V4 dividend pair routes.
    function canonicalMainnetV4Routes() public pure returns (MainnetV4RouteEntry[18] memory) {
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
            MainnetV4RouteEntry[18] memory routes = _extendedMainnetV4Routes();
            for (uint256 i; i < routes.length; ++i) {
                registry.setPairRoute(routes[i].quote, routes[i].reward, routes[i].route);
            }
        }
        {
            ExtendedRateBound[28] memory bounds = _extendedMainnetRateBounds();
            for (uint256 i; i < bounds.length; ++i) {
                filler.setRateBounds(bounds[i].quote, bounds[i].reward, bounds[i].minRateE18, bounds[i].maxRateE18);
            }
        }
    }

    function _logExtendedMainnetRouteTxs(address registryAddr, address fillerAddr) internal pure {
        {
            MainnetV4RouteEntry[18] memory routes = _extendedMainnetV4Routes();
            for (uint256 i; i < routes.length; ++i) {
                _logPairRouteTx(registryAddr, routes[i].label, routes[i].quote, routes[i].reward, routes[i].route);
            }
        }
        {
            ExtendedRateBound[28] memory bounds = _extendedMainnetRateBounds();
            for (uint256 i; i < bounds.length; ++i) {
                _logRateBoundsTx(
                    fillerAddr,
                    bounds[i].label,
                    bounds[i].quote,
                    bounds[i].reward,
                    bounds[i].minRateE18,
                    bounds[i].maxRateE18
                );
            }
        }
    }

    function _logPairRouteTx(
        address registryAddr,
        string memory label,
        address quoteAsset,
        address rewardAsset,
        PairRoute memory route
    ) internal pure {
        bytes memory data = abi.encodeCall(AssetRegistry.setPairRoute, (quoteAsset, rewardAsset, route));
        console2.log(label, registryAddr);
        console2.logBytes(data);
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

    /// @notice Exposes the canonical Elysium 22-asset registry configuration for fork route verification.
    function canonicalElysiumAssetConfigs()
        external
        pure
        returns (address[] memory assets, AssetConfig[] memory configs)
    {
        return _canonicalElysiumAssetConfigs();
    }

    function _canonicalElysiumAssetConfigs()
        internal
        pure
        returns (address[] memory assets, AssetConfig[] memory configs)
    {
        assets = new address[](22);
        configs = new AssetConfig[](22);

        // Live direct-quote pair assets: only native HYPE and USDC have executable Elysium liquidity routes.
        // Opening FDV formula for 1e27 (1B 18-dec) supply: FDV_quote = 10^(27 - decimals) * 1.0001^(-startTick).
        assets[0] = address(0); // Native HYPE (18 dec): startTick 169_800 ~= 42.3 HYPE (~$2.6K FDV); thin routes cap via route.maxClipQuote
        configs[0] = _quoteAndRewardCfg(169_800, 49_600, 0.1 ether, 50 ether, 0);

        assets[1] = ELYSIUM_KNTQ; // KNTQ (18 dec): V4-routed dividend reward (fee 3000, ts 60)
        configs[1] = _rewardOnlyCfg(30 ether, 3500 ether, 0);

        assets[2] = ELYSIUM_USDC; // USDC (6 dec): startTick 403_400 ~= $3,030 FDV; V4 dividend route + V3 fee=500 fallback for buyback/zap
        configs[2] = _quoteAndRewardCfg(403_400, 49_600, 5e6, 2500e6, 500);

        assets[3] = ELYSIUM_KHYPE; // kHYPE (18 dec): V4-routed dividend reward (fee 100, ts 1)
        configs[3] = _rewardOnlyCfg(0.1 ether, 10 ether, 0);

        assets[4] = ELYSIUM_UBTC; // UBTC (8 dec): V4-routed dividend reward (fee 3000, ts 60)
        configs[4] = _rewardOnlyCfg(1e4, 0.05e8, 0);

        // Tokenized equities & pre-IPO assets with live hookless V4 HYPE pools: dividend-reward enabled; direct quote disabled.
        assets[5] = ELYSIUM_WNVDAX; // wNVDAx (18 dec): V4-routed
        configs[5] = _rewardOnlyCfg(0.05 ether, 25 ether, 0);

        assets[6] = ELYSIUM_EQSPCX; // EQSPCX (8 dec): V4-routed
        configs[6] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[7] = ELYSIUM_WSPYX; // wSPYx (18 dec): V4-routed
        configs[7] = _rewardOnlyCfg(0.05 ether, 10 ether, 0);

        assets[8] = ELYSIUM_EQTSLA; // EQTSLA (8 dec): V4-routed
        configs[8] = _rewardOnlyCfg(1e6, 100e8, 0);

        assets[9] = ELYSIUM_WQQQX; // wQQQx (18 dec): V4-routed
        configs[9] = _rewardOnlyCfg(0.05 ether, 10 ether, 0);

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
