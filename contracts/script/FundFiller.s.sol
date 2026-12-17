// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {HardAssetFiller} from "../src/HardAssetFiller.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";

/// @title FundFiller
/// @notice Stocks `HardAssetFiller` with first-wave main dividend assets from the POUR Treasury,
///         or prints Treasury Safe transfer calldata when Treasury is an external multisig.
contract FundFiller is Script {
    using SafeERC20 for IERC20;

    // Canonical Elysium Mainnet (99901) Uniswap V4 PoolManager and core assets.
    address public constant ELYSIUM_POOL_MANAGER = 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1;
    address public constant ELYSIUM_USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address public constant ELYSIUM_UBTC = 0xE9C29585EAe4B9a55b02a9605AEa892B40d972E8;
    address public constant ELYSIUM_XAUT0 = 0x0e1DD4b12DA3372D89fC69131c45916249bd17aa;
    address public constant ELYSIUM_EQTSLA = 0x7559191F12413d122493Fe43dE6d0B4544C6579F;
    address public constant ELYSIUM_EQSPCX = 0x8264c91CedFE6CC078116083d5a3e198c16B1898;
    address public constant ELYSIUM_WNVDAX = 0x11265018bF2d5a99fb71EFaE73aD670203C1dF44;
    address public constant ELYSIUM_WSPYX = 0x437c847644ff22Cbcf0eA56896aA25504Aad93b4;
    address public constant ELYSIUM_WQQQX = 0x9039Ebd84eE2a0e198EB265E692390762995872C;

    // Verified Elysium Uniswap V4 PoolManager pool IDs used for live spot valuation.
    bytes32 public constant V4_HYPE_USDC_POOL_ID = 0xb3032695ffb0a66e6342876dd2386835471466cb2bb70f341947d98a69e265cc;
    bytes32 public constant V4_UBTC_USDC_POOL_ID = 0xbad870841fd23f46b4bf4dd61104de6421a3361eb917a944b46799814c6eaf6c;
    bytes32 public constant V4_EQTSLA_USDC_POOL_ID = 0xef31eb055aa2690e926370e4c924fca526bc6659883f8758fa0a84057d3485cb;
    bytes32 public constant V4_EQSPCX_USDC_POOL_ID = 0x8933f608cfc472951e481dd4011e00e65506e51c627bfd119de0ac147b795eea;
    bytes32 public constant V4_WNVDAX_USDC_POOL_ID = 0x6547eea17cc285cac8310de7e87f41e0b172b8609c17e38fbfd81cd30c81f7bc;
    bytes32 public constant V4_WSPYX_USDC_POOL_ID = 0x2bd3c32637912a6fa1186cf3e15b205da139dbe3dda0f260a4fc0bfa50cb7d43;
    bytes32 public constant V4_WQQQX_USDC_POOL_ID = 0xa5b516e939c386139a3abca4ad8abf18b063d20d4339062825f0a4ec7fe0880b;

    /// @notice Specification for one first-wave main dividend asset.
    struct MainAssetSpec {
        string symbol;
        string envVar;
        address token;
        uint8 decimals;
        bytes32 v4UsdcPoolId;
    }

    /// @notice Injectable funding inputs allowing deterministic test execution without mutating process env vars.
    struct FundInput {
        address filler;
        address treasury;
        address poolManager;
        bool forceSafeOutput;
        uint256 senderPk;
        string[7] rawAmounts;
    }

    /// @notice Single funding transfer item resolved from environment configuration.
    struct FundingItem {
        string symbol;
        address token;
        uint8 decimals;
        string amountTokens;
        uint256 rawAmount;
        uint256 approxHypeWei;
        bytes transferCalldata;
    }

    /// @notice Canonical zero-hook `XAUt0/USDC` (`fee=3000`, `tickSpacing=60`) V4 pool ID on `PoolManager`.
    function v4Xaut0UsdcPoolId() public pure returns (bytes32) {
        return keccak256(abi.encode(ELYSIUM_XAUT0, ELYSIUM_USDC, uint24(3000), int24(60), address(0)));
    }

    /// @notice Returns the ordered list of the 7 first-wave main dividend assets.
    function mainAssetSpecs() public pure returns (MainAssetSpec[7] memory specs) {
        specs[0] = MainAssetSpec("UBTC", "FUND_UBTC", ELYSIUM_UBTC, 8, V4_UBTC_USDC_POOL_ID);
        specs[1] = MainAssetSpec("XAUt0", "FUND_XAUT0", ELYSIUM_XAUT0, 6, v4Xaut0UsdcPoolId());
        specs[2] = MainAssetSpec("EQTSLA", "FUND_EQTSLA", ELYSIUM_EQTSLA, 8, V4_EQTSLA_USDC_POOL_ID);
        specs[3] = MainAssetSpec("EQSPCX", "FUND_EQSPCX", ELYSIUM_EQSPCX, 8, V4_EQSPCX_USDC_POOL_ID);
        specs[4] = MainAssetSpec("wNVDAx", "FUND_WNVDAX", ELYSIUM_WNVDAX, 18, V4_WNVDAX_USDC_POOL_ID);
        specs[5] = MainAssetSpec("wSPYx", "FUND_WSPYX", ELYSIUM_WSPYX, 18, V4_WSPYX_USDC_POOL_ID);
        specs[6] = MainAssetSpec("wQQQx", "FUND_WQQQX", ELYSIUM_WQQQX, 18, V4_WQQQX_USDC_POOL_ID);
    }

    /// @notice Entry point: reads `POUR_HARD_ASSET_FILLER` and `FUND_*` amounts, then either executes direct transfers
    ///         (when the broadcaster is `HardAssetFiller.treasury()`) or prints Treasury Safe transactions.
    function run() external returns (FundingItem[] memory items) {
        address filler = vm.envAddress("POUR_HARD_ASSET_FILLER");
        if (filler == address(0) || filler.code.length == 0) revert PourErrors.ZeroAddress();

        address treasury = vm.envOr("POUR_TREASURY", HardAssetFiller(filler).treasury());
        address poolManager = vm.envOr("POUR_POOL_MANAGER", ELYSIUM_POOL_MANAGER);
        bool forceSafeOutput = vm.envOr("FUND_FILLER_PRINT_SAFE_TXS", false);

        uint256 senderPk = vm.envOr("TREASURY_PRIVATE_KEY", uint256(0));
        if (senderPk == 0) {
            senderPk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        }

        MainAssetSpec[7] memory specs = mainAssetSpecs();
        string[7] memory rawAmounts;
        for (uint256 i; i < specs.length; ++i) {
            rawAmounts[i] = vm.envOr(specs[i].envVar, string("0"));
        }

        return runWithInput(
            FundInput({
                filler: filler,
                treasury: treasury,
                poolManager: poolManager,
                forceSafeOutput: forceSafeOutput,
                senderPk: senderPk,
                rawAmounts: rawAmounts
            })
        );
    }

    /// @notice Executes filler funding from an explicit configuration struct with zero environment variable reads.
    function runWithInput(FundInput memory input) public returns (FundingItem[] memory items) {
        if (input.filler == address(0) || input.filler.code.length == 0) revert PourErrors.ZeroAddress();

        address treasury = input.treasury != address(0) ? input.treasury : HardAssetFiller(input.filler).treasury();
        if (treasury == address(0)) revert PourErrors.ZeroAddress();

        address sender = input.senderPk != 0 ? vm.addr(input.senderPk) : msg.sender;

        items = _collectFundingItems(input.filler, input.poolManager, input.rawAmounts);
        bool directMode = !input.forceSafeOutput && sender == treasury;

        console2.log("=== POUR HardAssetFiller Funding Plan ===");
        console2.log("HardAssetFiller:", input.filler);
        console2.log("Treasury:       ", treasury);
        console2.log("Mode:           ", directMode ? "DIRECT_TRANSFER" : "TREASURY_SAFE_TX_OUTPUT");

        if (items.length == 0) {
            console2.log("No non-zero FUND_* amounts configured; nothing to transfer.");
            return items;
        }

        if (directMode) {
            if (input.senderPk != 0) {
                vm.startBroadcast(input.senderPk);
            } else {
                vm.startBroadcast(sender);
            }
            for (uint256 i; i < items.length; ++i) {
                IERC20(items[i].token).safeTransfer(input.filler, items[i].rawAmount);
                _logFundingItem(i + 1, items[i], false);
            }
            vm.stopBroadcast();
        } else {
            console2.log("=== TREASURY SAFE TRANSACTIONS REQUIRED ===");
            console2.log("Treasury Safe:", treasury);
            for (uint256 i; i < items.length; ++i) {
                _logFundingItem(i + 1, items[i], true);
            }
        }
    }

    /// @notice Parses a human token amount string (whole or decimal, e.g. `"5"` or `"0.05"`) into raw base units.
    function parseTokenAmount(string memory raw, uint8 decimals) public pure returns (uint256) {
        bytes memory b = bytes(raw);
        if (b.length == 0) return 0;

        uint256 start;
        uint256 end = b.length;
        while (start < end && (b[start] == 0x20 || b[start] == 0x09)) {
            ++start;
        }
        while (end > start && (b[end - 1] == 0x20 || b[end - 1] == 0x09)) {
            --end;
        }
        if (start == end) return 0;

        bool seenDot;
        uint256 intPart;
        uint256 fracPart;
        uint256 fracDigits;
        bool seenDigit;

        for (uint256 i = start; i < end; ++i) {
            bytes1 ch = b[i];
            if (ch == 0x2E) {
                if (seenDot) revert PourErrors.InvalidImpactCap();
                seenDot = true;
                continue;
            }
            if (ch < 0x30 || ch > 0x39) revert PourErrors.InvalidImpactCap();
            seenDigit = true;
            uint256 digit = uint8(ch) - 48;
            if (!seenDot) {
                intPart = intPart * 10 + digit;
            } else {
                if (fracDigits >= decimals) revert PourErrors.InvalidImpactCap();
                fracPart = fracPart * 10 + digit;
                ++fracDigits;
            }
        }
        if (!seenDigit) revert PourErrors.InvalidImpactCap();

        uint256 scale = 10 ** uint256(decimals);
        uint256 fracScale = 10 ** (uint256(decimals) - fracDigits);
        return intPart * scale + fracPart * fracScale;
    }

    /// @notice Formats wei into a readable HYPE string with 4 decimal places (e.g. `"12.3456"`).
    function formatHype4(uint256 hypeWei) public pure returns (string memory) {
        uint256 whole = hypeWei / 1e18;
        uint256 frac4 = (hypeWei % 1e18) / 1e14;
        string memory pad = frac4 < 10 ? "000" : frac4 < 100 ? "00" : frac4 < 1000 ? "0" : "";
        return string.concat(vm.toString(whole), ".", pad, vm.toString(frac4));
    }

    /// @notice Computes the live approximate HYPE value (in wei) for `rawAmount` of `asset` from Uniswap V4 `PoolManager`,
    ///         falling back to `HardAssetFiller.rates(address(0), asset)` if the V4 pool is not initialized yet.
    function estimateHypeValueWei(
        address poolManager,
        address filler,
        address asset,
        bytes32 v4UsdcPoolId,
        uint256 rawAmount
    ) public view returns (uint256) {
        if (rawAmount == 0) return 0;

        uint256 spotHypeRateE18;
        if (poolManager != address(0) && poolManager.code.length > 0 && v4UsdcPoolId != bytes32(0)) {
            uint160 hypeSp = _readV4SqrtPriceX96(poolManager, V4_HYPE_USDC_POOL_ID);
            uint160 assetSp = _readV4SqrtPriceX96(poolManager, v4UsdcPoolId);
            if (hypeSp > 0 && assetSp > 0) {
                uint256 spSq = uint256(assetSp) * uint256(assetSp);
                uint256 hypeSpSq = uint256(hypeSp) * uint256(hypeSp);
                uint256 spotUsdcRateE18 = asset < ELYSIUM_USDC
                    ? FullMath.mulDiv(1e18, uint256(1) << 192, spSq)
                    : FullMath.mulDiv(1e18, spSq, uint256(1) << 192);
                spotHypeRateE18 = FullMath.mulDiv(spotUsdcRateE18, hypeSpSq, uint256(1) << 192);
            }
        }

        if (spotHypeRateE18 == 0 && filler != address(0) && filler.code.length > 0) {
            (uint256 storedRate,,,) = HardAssetFiller(filler).rates(address(0), asset);
            spotHypeRateE18 = storedRate;
        }

        if (spotHypeRateE18 == 0) return 0;
        return FullMath.mulDiv(rawAmount, 1e18, spotHypeRateE18);
    }

    function _collectFundingItems(address filler, address poolManager, string[7] memory rawAmounts)
        internal
        view
        returns (FundingItem[] memory items)
    {
        MainAssetSpec[7] memory specs = mainAssetSpecs();
        FundingItem[] memory temp = new FundingItem[](7);
        uint256 count;

        for (uint256 i; i < specs.length; ++i) {
            string memory rawStr = rawAmounts[i];
            uint256 rawAmount = parseTokenAmount(rawStr, specs[i].decimals);
            if (rawAmount == 0) continue;

            uint256 approxHypeWei =
                estimateHypeValueWei(poolManager, filler, specs[i].token, specs[i].v4UsdcPoolId, rawAmount);
            temp[count] = FundingItem({
                symbol: specs[i].symbol,
                token: specs[i].token,
                decimals: specs[i].decimals,
                amountTokens: rawStr,
                rawAmount: rawAmount,
                approxHypeWei: approxHypeWei,
                transferCalldata: abi.encodeCall(IERC20.transfer, (filler, rawAmount))
            });
            ++count;
        }

        items = new FundingItem[](count);
        for (uint256 i; i < count; ++i) {
            items[i] = temp[i];
        }
    }

    function _readV4SqrtPriceX96(address poolManager, bytes32 poolId) internal view returns (uint160 sqrtPriceX96) {
        (sqrtPriceX96,,,) = StateLibrary.getSlot0(IPoolManager(poolManager), PoolId.wrap(poolId));
    }

    function _logFundingItem(uint256 txIndex, FundingItem memory item, bool printSafeCalldata) internal pure {
        string memory hypeDisplay =
            item.approxHypeWei > 0 ? string.concat(formatHype4(item.approxHypeWei), " HYPE") : "unavailable";
        if (printSafeCalldata) {
            console2.log(
                string.concat(
                    "Tx ",
                    vm.toString(txIndex),
                    " -> ",
                    item.symbol,
                    " transfer(",
                    item.amountTokens,
                    " ",
                    item.symbol,
                    ", raw=",
                    vm.toString(item.rawAmount),
                    ", approx=",
                    hypeDisplay,
                    ") target:"
                ),
                item.token
            );
            console2.logBytes(item.transferCalldata);
        } else {
            console2.log(
                string.concat(
                    "Funded ",
                    item.symbol,
                    ": ",
                    item.amountTokens,
                    " ",
                    item.symbol,
                    " (raw=",
                    vm.toString(item.rawAmount),
                    ", approx=",
                    hypeDisplay,
                    ")"
                )
            );
        }
    }
}
