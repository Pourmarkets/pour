// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {PourBuybackVault} from "../src/PourBuybackVault.sol";
import {AssetConfig, SplitRecipient, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "../src/libraries/LaunchHookMath.sol";
import {PourErrors} from "../src/libraries/PourErrors.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

/// @title VerifyPourLaunch
/// @notice Post-launch read-only verifier checking every on-chain invariant of the `$POUR` pool (`VaultMode.POUR_SPLIT`).
contract VerifyPourLaunch is Script {
    using StateLibrary for IPoolManager;

    /// @notice Exact 14-bit permission bitmask (`0x20CC`) enforced on `LaunchHook`.
    uint160 private constant EXPECTED_HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG
        | Hooks.AFTER_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    /// @notice Default `PourBuybackVault` cooldown enforced post-launch (`15` seconds).
    uint32 public constant DEFAULT_EXPECTED_BUYBACK_COOLDOWN = 15;

    /// @notice Injectable verification inputs allowing deterministic testing without mutating process env vars.
    struct VerifyPourLaunchInput {
        address factory;
        address token;
        address marketingWallet;
        address treasuryWallet;
        uint16 expectedFeeBps;
        bool expectedFeeLocked;
        address pourBuybackVault;
        uint32 expectedBuybackCooldown;
    }

    /// @notice Loads verification targets from environment variables and reverts loudly if any check fails.
    function run() external view {
        uint256 feeBpsRaw = vm.envOr("POUR_LAUNCH_FEE_BPS", uint256(100));
        require(feeBpsRaw <= type(uint16).max, "POUR_VERIFY:INVALID_FEE_BPS");
        uint256 cooldownRaw = vm.envOr("POUR_BUYBACK_COOLDOWN", uint256(DEFAULT_EXPECTED_BUYBACK_COOLDOWN));
        require(cooldownRaw > 0 && cooldownRaw <= type(uint32).max, "POUR_VERIFY:INVALID_COOLDOWN");

        address buybackVault = vm.envOr("POUR_BUYBACK_VAULT", address(0));
        if (buybackVault == address(0)) {
            buybackVault = vm.envOr("POUR_POUR_BUYBACK_VAULT", address(0));
        }

        VerifyPourLaunchInput memory input = VerifyPourLaunchInput({
            factory: vm.envAddress("POUR_LAUNCH_FACTORY"),
            token: vm.envAddress("POUR_TOKEN_ADDRESS"),
            marketingWallet: vm.envAddress("POUR_MARKETING_WALLET"),
            treasuryWallet: vm.envAddress("POUR_TREASURY_WALLET"),
            // Bounded by `feeBpsRaw <= type(uint16).max` above.
            // forge-lint: disable-next-line(unsafe-typecast)
            expectedFeeBps: uint16(feeBpsRaw),
            expectedFeeLocked: vm.envOr("POUR_EXPECT_FEE_LOCKED", true),
            pourBuybackVault: buybackVault,
            // Bounded by `cooldownRaw <= type(uint32).max` above.
            // forge-lint: disable-next-line(unsafe-typecast)
            expectedBuybackCooldown: uint32(cooldownRaw)
        });
        verifyWithInput(input);
    }

    /// @notice Verifies every `$POUR` post-launch invariant on-chain, printing `PASSED` or `FAILED` per check.
    function verifyWithInput(VerifyPourLaunchInput memory input) public view {
        require(input.factory != address(0) && input.factory.code.length > 0, "POUR_VERIFY:ZERO_FACTORY");

        LaunchFactory factory = LaunchFactory(payable(input.factory));
        LaunchHook hook = LaunchHook(payable(address(factory.launchHook())));
        IPoolManager pm = factory.poolManager();
        PoolId poolId = hook.tokenToPoolId(input.token);

        bool allPassed = true;
        console2.log("=== POUR Post-Launch Verification ===");
        console2.log("Factory: ", input.factory);
        console2.log("Hook:    ", address(hook));
        console2.log("Token:   ", input.token);
        console2.log("PoolId:  ", vm.toString(PoolId.unwrap(poolId)));
        address expectedQuote = factory.pourQuoteAsset();
        console2.log("Quote:   ", expectedQuote);

        allPassed = _report(
            "Token bytecode deployed & ends in 901d",
            input.token != address(0) && input.token.code.length > 0
                && VanityCloneLib.hasSuffix(
                    input.token, VanityCloneLib.DEFAULT_VANITY_SUFFIX, VanityCloneLib.DEFAULT_VANITY_MASK
                )
        ) && allPassed;

        allPassed = _report(
            "Pool registered & authorized on LaunchHook",
            PoolId.unwrap(poolId) != bytes32(0) && hook.poolAuthorized(poolId)
        ) && allPassed;

        (
            address cfgToken,
            address quoteAsset,,,
            uint16 totalFeeBps,
            bool feeLocked,,,
            bool tokenIsCurrency0,
            VaultMode vaultMode,
            address dividendRewardAsset,
        ) = hook.poolConfigs(poolId);

        allPassed = _report(
            "VaultMode == POUR_SPLIT (5)", cfgToken == input.token && uint8(vaultMode) == uint8(VaultMode.POUR_SPLIT)
        ) && allPassed;

        allPassed = _report(
            "quoteAsset == KNTQ & dividendRewardAsset == KNTQ",
            expectedQuote != address(0) && quoteAsset == expectedQuote && dividendRewardAsset == expectedQuote
        ) && allPassed;

        SplitRecipient[] memory splits = hook.getTeamSplits(poolId);
        bool splitsOk = splits.length == 2 && splits[0].account == input.marketingWallet
            && splits[0].bps == LaunchHookMath.POUR_SPLIT_MARKETING_BPS && splits[1].account == input.treasuryWallet
            && splits[1].bps == LaunchHookMath.POUR_SPLIT_TREASURY_BPS;
        allPassed = _report("teamSplits == [(marketing, 1500), (treasury, 1500)]", splitsOk) && allPassed;

        allPassed = _report(
            "LP lock active (hook position liquidity > 0 & removal blocked)",
            _isLpLockActive(pm, factory, hook, poolId, quoteAsset, tokenIsCurrency0)
        ) && allPassed;

        allPassed = _report(
            "totalFeeBps == expectedFeeBps & feeLocked == expectedFeeLocked",
            totalFeeBps == input.expectedFeeBps && feeLocked == input.expectedFeeLocked
        ) && allPassed;

        address hookBuybackVault = address(hook.pourBuybackVault());
        address buybackVaultAddr = input.pourBuybackVault != address(0) ? input.pourBuybackVault : hookBuybackVault;
        uint32 expectedCooldown =
            input.expectedBuybackCooldown != 0 ? input.expectedBuybackCooldown : DEFAULT_EXPECTED_BUYBACK_COOLDOWN;
        PourBuybackVault buybackVault = PourBuybackVault(payable(buybackVaultAddr));

        console2.log("Buyback: ", buybackVaultAddr);
        allPassed = _report(
            "PourBuybackVault matches LaunchHook.pourBuybackVault",
            buybackVaultAddr != address(0) && buybackVaultAddr == hookBuybackVault
        ) && allPassed;

        allPassed = _report(
            "PourBuybackVault.configLocked == true & locked to expected $POUR pool",
            buybackVault.configLocked() && buybackVault.pourToken() == input.token
                && buybackVault.pourPoolId() == PoolId.unwrap(poolId) && buybackVault.pourQuoteAsset() == expectedQuote
        ) && allPassed;

        allPassed = _report(
            "PourBuybackVault.cooldownSeconds == expectedCooldown", buybackVault.cooldownSeconds() == expectedCooldown
        ) && allPassed;

        require(allPassed, "POUR_VERIFY:FAILED");
    }

    /// @dev `LaunchHook` uses `0x20CC` (`beforeRemoveLiquidity: false`), permanently owns the LP with zero removal
    ///      functions, and explicitly reverts `PourErrors.Unauthorized()` if `beforeRemoveLiquidity` is called directly.
    ///      Inspects the hook-owned LP position directly because `StateLibrary.getLiquidity` is 0 on a freshly
    ///      launched single-sided pool whose `slot0.tick` sits on the upper boundary before the first buy.
    function _isLpLockActive(
        IPoolManager pm,
        LaunchFactory factory,
        LaunchHook hook,
        PoolId poolId,
        address quoteAsset,
        bool tokenIsCurrency0
    ) internal view returns (bool) {
        if (PoolId.unwrap(poolId) == bytes32(0)) {
            return false;
        }
        if ((uint160(address(hook)) & Hooks.ALL_HOOK_MASK) != EXPECTED_HOOK_FLAGS) {
            return false;
        }

        (Currency c0, Currency c1, uint24 fee, int24 tickSpacing, IHooks hooks_) = hook.poolKeys(poolId);
        if (address(hooks_) != address(hook)) {
            return false;
        }

        AssetConfig memory qCfg = factory.assetRegistry().getAssetConfig(quoteAsset);
        int24 tickLower = tokenIsCurrency0 ? -qCfg.startTick : qCfg.startTick - qCfg.lpRangeTicks;
        int24 tickUpper = tokenIsCurrency0 ? tickLower + qCfg.lpRangeTicks : qCfg.startTick;
        (uint128 posLiquidity,,) = pm.getPositionInfo(poolId, address(hook), tickLower, tickUpper, bytes32(0));
        if (posLiquidity == 0) {
            return false;
        }

        PoolKey memory key = PoolKey({currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: hooks_});
        (bool removeOk, bytes memory removeRet) = address(hook)
            .staticcall(
                abi.encodeCall(
                    IHooks.beforeRemoveLiquidity,
                    (
                        address(0),
                        key,
                        IPoolManager.ModifyLiquidityParams({
                            tickLower: 0, tickUpper: 0, liquidityDelta: -1, salt: bytes32(0)
                        }),
                        ""
                    )
                )
            );
        return !removeOk && removeRet.length >= 4 && bytes4(removeRet) == PourErrors.Unauthorized.selector;
    }

    function _report(string memory label, bool passed) internal pure returns (bool) {
        console2.log(passed ? "PASSED:" : "FAILED:", label);
        return passed;
    }
}
