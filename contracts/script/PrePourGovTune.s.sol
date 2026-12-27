// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {AssetRegistry} from "../src/AssetRegistry.sol";
import {DailyArena} from "../src/DailyArena.sol";
import {ArenaAssetConfig, AssetConfig} from "../src/interfaces/IPourInterfaces.sol";

/// @title PrePourGovTune
/// @notice Governance-only dry-run-by-default script preparing live v5 parameters before `$POUR` launch
///         with zero contract redeploy:
///         (a) widens KNTQ `lpRangeTicks` while preserving every other `AssetConfig` field,
///         (b) optionally re-centers HYPE->KNTQ and USDC->KNTQ collars within the 20%/24h no-widening guard,
///         (c) tunes `DailyArena` KNTQ `maxImpactBps` while preserving batching thresholds.
contract PrePourGovTune is Script {
    int24 public constant POOL_TICK_SPACING = 200;
    int24 public constant MIN_KNTQ_LP_RANGE_TICKS = 49_600;
    int24 public constant DEFAULT_KNTQ_LP_RANGE_TICKS = 200_000;
    uint16 public constant DEFAULT_ARENA_KNTQ_MAX_IMPACT_BPS = 200;
    uint256 private constant BPS_DENOMINATOR = 10_000;
    bytes32 private constant CONFIRM_YES_HASH = keccak256("yes");

    /// @notice Injectable governance tuning inputs allowing deterministic unit tests without mutating env vars.
    struct PrePourGovTuneInput {
        uint256 governancePk;
        address governanceCaller;
        address assetRegistry;
        address dailyArena;
        address kntq;
        address usdc;
        int24 targetKntqLpRangeTicks;
        uint256 hypeKntqMinRateE18;
        uint256 hypeKntqMaxRateE18;
        uint256 usdcKntqMinRateE18;
        uint256 usdcKntqMaxRateE18;
        uint16 targetArenaKntqMaxImpactBps;
        bool confirmTune;
    }

    /// @notice Snapshot of current on-chain state and validated proposed updates.
    struct ValidatedTunePlan {
        address governanceCaller;
        address assetRegistry;
        address dailyArena;
        address kntq;
        address usdc;
        AssetConfig currentKntqConfig;
        AssetConfig nextKntqConfig;
        bool applyKntqRange;
        uint256 oldHypeKntqMin;
        uint256 oldHypeKntqMax;
        uint256 newHypeKntqMin;
        uint256 newHypeKntqMax;
        bool applyHypeKntqCollar;
        uint256 oldUsdcKntqMin;
        uint256 oldUsdcKntqMax;
        uint256 newUsdcKntqMin;
        uint256 newUsdcKntqMax;
        bool applyUsdcKntqCollar;
        ArenaAssetConfig currentArenaKntqConfig;
        ArenaAssetConfig nextArenaKntqConfig;
        bool applyArenaImpact;
        bool confirmTune;
    }

    /// @notice Loads configuration from environment variables and runs dry-run or confirmed governance tuning.
    function run() external returns (bool executed) {
        PrePourGovTuneInput memory input = _loadInputFromEnv();
        return executeGovTune(input);
    }

    /// @notice Validates governance authority, bounds, and on-chain safety invariants before execution.
    function validatePlan(PrePourGovTuneInput memory input) public view returns (ValidatedTunePlan memory plan) {
        require(input.assetRegistry != address(0) && input.assetRegistry.code.length > 0, "PRE_POUR_TUNE:ZERO_REGISTRY");
        require(input.dailyArena != address(0) && input.dailyArena.code.length > 0, "PRE_POUR_TUNE:ZERO_ARENA");
        require(input.kntq != address(0), "PRE_POUR_TUNE:ZERO_KNTQ");
        require(input.usdc != address(0), "PRE_POUR_TUNE:ZERO_USDC");

        AssetRegistry registry = AssetRegistry(input.assetRegistry);
        DailyArena arena = DailyArena(payable(input.dailyArena));

        address caller = input.governancePk != 0 ? vm.addr(input.governancePk) : input.governanceCaller;
        require(caller != address(0), "PRE_POUR_TUNE:ZERO_CALLER");
        require(caller == registry.governance(), "PRE_POUR_TUNE:CALLER_NOT_REGISTRY_GOV");
        require(caller == arena.governance(), "PRE_POUR_TUNE:CALLER_NOT_ARENA_GOV");

        // (a) Validate KNTQ LP range widening while preserving every other AssetConfig field.
        AssetConfig memory currentKntq = registry.getAssetConfig(input.kntq);
        require(currentKntq.directQuoteEnabled, "PRE_POUR_TUNE:KNTQ_NOT_DIRECT_QUOTE");
        require(
            input.targetKntqLpRangeTicks >= MIN_KNTQ_LP_RANGE_TICKS
                && input.targetKntqLpRangeTicks % POOL_TICK_SPACING == 0,
            "PRE_POUR_TUNE:INVALID_LP_RANGE_TICKS"
        );
        int256 start = int256(currentKntq.startTick);
        int256 targetRange = int256(input.targetKntqLpRangeTicks);
        require(
            start - targetRange >= TickMath.MIN_TICK && -start + targetRange <= TickMath.MAX_TICK,
            "PRE_POUR_TUNE:LP_RANGE_OUT_OF_TICK_BOUNDS"
        );

        AssetConfig memory nextKntq = AssetConfig({
            directQuoteEnabled: currentKntq.directQuoteEnabled,
            dividendRewardEnabled: currentKntq.dividendRewardEnabled,
            startTick: currentKntq.startTick,
            lpRangeTicks: input.targetKntqLpRangeTicks,
            maxImpactBps: currentKntq.maxImpactBps,
            cooldownSeconds: currentKntq.cooldownSeconds,
            minConvertAmount: currentKntq.minConvertAmount,
            maxClipQuote: currentKntq.maxClipQuote,
            twapPool: currentKntq.twapPool,
            v3FeeTier: currentKntq.v3FeeTier
        });

        // (b) Validate optional KNTQ collar re-centers against AssetRegistry's 20%/24h no-widening guards.
        (uint256 oldHypeMin, uint256 oldHypeMax, uint40 hypeLastAt) = registry.getCollarBounds(address(0), input.kntq);
        bool applyHypeCollar = _validateCollarUpdate(
            registry, oldHypeMin, oldHypeMax, hypeLastAt, input.hypeKntqMinRateE18, input.hypeKntqMaxRateE18
        );

        (uint256 oldUsdcMin, uint256 oldUsdcMax, uint40 usdcLastAt) = registry.getCollarBounds(input.usdc, input.kntq);
        bool applyUsdcCollar = _validateCollarUpdate(
            registry, oldUsdcMin, oldUsdcMax, usdcLastAt, input.usdcKntqMinRateE18, input.usdcKntqMaxRateE18
        );

        // (c) Validate DailyArena KNTQ maxImpactBps update within protocol bounds.
        require(
            input.targetArenaKntqMaxImpactBps >= arena.MIN_ALLOWED_IMPACT_BPS()
                && input.targetArenaKntqMaxImpactBps <= arena.HARD_MAX_IMPACT_BPS(),
            "PRE_POUR_TUNE:INVALID_ARENA_IMPACT_BPS"
        );
        ArenaAssetConfig memory currentArena = arena.getArenaAssetConfig(input.kntq);
        ArenaAssetConfig memory nextArena = ArenaAssetConfig({
            minBatchHype: currentArena.minBatchHype,
            maxGasShareBps: currentArena.maxGasShareBps,
            maxImpactBps: input.targetArenaKntqMaxImpactBps
        });

        plan.governanceCaller = caller;
        plan.assetRegistry = input.assetRegistry;
        plan.dailyArena = input.dailyArena;
        plan.kntq = input.kntq;
        plan.usdc = input.usdc;
        plan.currentKntqConfig = currentKntq;
        plan.nextKntqConfig = nextKntq;
        plan.applyKntqRange = currentKntq.lpRangeTicks != nextKntq.lpRangeTicks;
        plan.oldHypeKntqMin = oldHypeMin;
        plan.oldHypeKntqMax = oldHypeMax;
        plan.newHypeKntqMin = input.hypeKntqMinRateE18;
        plan.newHypeKntqMax = input.hypeKntqMaxRateE18;
        plan.applyHypeKntqCollar = applyHypeCollar;
        plan.oldUsdcKntqMin = oldUsdcMin;
        plan.oldUsdcKntqMax = oldUsdcMax;
        plan.newUsdcKntqMin = input.usdcKntqMinRateE18;
        plan.newUsdcKntqMax = input.usdcKntqMaxRateE18;
        plan.applyUsdcKntqCollar = applyUsdcCollar;
        plan.currentArenaKntqConfig = currentArena;
        plan.nextArenaKntqConfig = nextArena;
        plan.applyArenaImpact = currentArena.maxImpactBps != nextArena.maxImpactBps;
        plan.confirmTune = input.confirmTune;
    }

    /// @notice Prints current vs proposed values and broadcasts only when `input.confirmTune == true`.
    function executeGovTune(PrePourGovTuneInput memory input) public returns (bool executed) {
        ValidatedTunePlan memory plan = validatePlan(input);
        _logPlan(plan);

        if (!plan.confirmTune) {
            console2.log("Status: DRY RUN ONLY (set CONFIRM_PRE_POUR_GOV_TUNE=yes to broadcast)");
            return false;
        }

        if (!plan.applyKntqRange && !plan.applyHypeKntqCollar && !plan.applyUsdcKntqCollar && !plan.applyArenaImpact) {
            console2.log("Status: NO-OP (all target parameters already match on-chain state)");
            return false;
        }

        if (input.governancePk != 0) {
            vm.startBroadcast(input.governancePk);
        } else {
            vm.startBroadcast(plan.governanceCaller);
        }

        AssetRegistry registry = AssetRegistry(plan.assetRegistry);
        DailyArena arena = DailyArena(payable(plan.dailyArena));

        if (plan.applyKntqRange) {
            registry.setAssetConfig(plan.kntq, plan.nextKntqConfig);
        }
        if (plan.applyHypeKntqCollar) {
            registry.recenterCollarBounds(address(0), plan.kntq, plan.newHypeKntqMin, plan.newHypeKntqMax);
        }
        if (plan.applyUsdcKntqCollar) {
            registry.recenterCollarBounds(plan.usdc, plan.kntq, plan.newUsdcKntqMin, plan.newUsdcKntqMax);
        }
        if (plan.applyArenaImpact) {
            arena.setArenaAssetConfig(
                plan.kntq,
                plan.nextArenaKntqConfig.minBatchHype,
                plan.nextArenaKntqConfig.maxGasShareBps,
                plan.nextArenaKntqConfig.maxImpactBps
            );
        }

        vm.stopBroadcast();

        require(
            registry.getAssetConfig(plan.kntq).lpRangeTicks == plan.nextKntqConfig.lpRangeTicks,
            "PRE_POUR_TUNE:LP_RANGE_NOT_UPDATED"
        );
        require(
            arena.getArenaAssetConfig(plan.kntq).maxImpactBps == plan.nextArenaKntqConfig.maxImpactBps,
            "PRE_POUR_TUNE:ARENA_IMPACT_NOT_UPDATED"
        );

        console2.log("Status: EXECUTED");
        return true;
    }

    function _validateCollarUpdate(
        AssetRegistry registry,
        uint256 oldMin,
        uint256 oldMax,
        uint40 lastRecenteredAt,
        uint256 newMin,
        uint256 newMax
    ) internal view returns (bool shouldApply) {
        if (newMin == 0 && newMax == 0) {
            return false;
        }
        require(newMin > 0 && newMax > newMin, "PRE_POUR_TUNE:INVALID_COLLAR_BOUNDS");
        require(oldMin > 0 && oldMax >= oldMin, "PRE_POUR_TUNE:COLLAR_UNINITIALIZED");
        if (oldMin == newMin && oldMax == newMax) {
            return false;
        }

        // 24-hour governance collar cooldown is unaffected by minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        require(
            lastRecenteredAt == 0 || block.timestamp >= uint256(lastRecenteredAt) + registry.COLLAR_RECENTER_COOLDOWN(),
            "PRE_POUR_TUNE:COLLAR_COOLDOWN_ACTIVE"
        );

        uint256 oldCenter = Math.average(oldMin, oldMax);
        uint256 newCenter = Math.average(newMin, newMax);
        uint256 centerDelta = newCenter > oldCenter ? newCenter - oldCenter : oldCenter - newCenter;
        uint256 maxCenterMove = FullMath.mulDiv(oldCenter, registry.MAX_COLLAR_RECENTER_MOVE_BPS(), BPS_DENOMINATOR);
        require(centerDelta <= maxCenterMove, "PRE_POUR_TUNE:COLLAR_MOVE_EXCEEDS_20PCT");
        require(FullMath.mulDivRoundingUp(newMax, oldMin, newMin) <= oldMax, "PRE_POUR_TUNE:COLLAR_WIDENING_FORBIDDEN");

        return true;
    }

    function _loadInputFromEnv() internal view returns (PrePourGovTuneInput memory input) {
        uint256 govPk = vm.envOr("POUR_GOVERNANCE_PRIVATE_KEY", uint256(0));
        if (govPk == 0) {
            govPk = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        }

        uint256 lpRangeRaw = vm.envOr("PRE_POUR_KNTQ_LP_RANGE_TICKS", uint256(uint24(DEFAULT_KNTQ_LP_RANGE_TICKS)));
        require(lpRangeRaw <= uint256(uint24(type(int24).max)), "PRE_POUR_TUNE:INVALID_LP_RANGE_TICKS");

        uint256 impactRaw = vm.envOr("PRE_POUR_ARENA_KNTQ_MAX_IMPACT_BPS", uint256(DEFAULT_ARENA_KNTQ_MAX_IMPACT_BPS));
        require(impactRaw <= type(uint16).max, "PRE_POUR_TUNE:INVALID_ARENA_IMPACT_BPS");

        string memory confirm = vm.envOr("CONFIRM_PRE_POUR_GOV_TUNE", string(""));

        input.governancePk = govPk;
        input.governanceCaller = govPk != 0 ? vm.addr(govPk) : vm.envOr("PRE_POUR_GOVERNANCE_CALLER", msg.sender);
        input.assetRegistry = vm.envAddress("ASSET_REGISTRY_ADDRESS");
        input.dailyArena = vm.envAddress("DAILY_ARENA_ADDRESS");
        input.kntq = vm.envAddress("KNTQ_ADDRESS");
        input.usdc = vm.envAddress("USDC_ADDRESS");
        // Bounded to `<= type(int24).max` immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        input.targetKntqLpRangeTicks = int24(int256(lpRangeRaw));
        input.hypeKntqMinRateE18 = vm.envOr("PRE_POUR_HYPE_KNTQ_MIN_E18", uint256(0));
        input.hypeKntqMaxRateE18 = vm.envOr("PRE_POUR_HYPE_KNTQ_MAX_E18", uint256(0));
        input.usdcKntqMinRateE18 = vm.envOr("PRE_POUR_USDC_KNTQ_MIN_E18", uint256(0));
        input.usdcKntqMaxRateE18 = vm.envOr("PRE_POUR_USDC_KNTQ_MAX_E18", uint256(0));
        // Bounded to `<= type(uint16).max` immediately above.
        // forge-lint: disable-next-line(unsafe-typecast)
        input.targetArenaKntqMaxImpactBps = uint16(impactRaw);
        input.confirmTune = keccak256(bytes(confirm)) == CONFIRM_YES_HASH;
    }

    function _logPlan(ValidatedTunePlan memory plan) internal pure {
        console2.log("=== PrePourGovTune Summary ===");
        console2.log("Governance caller:          ", plan.governanceCaller);
        console2.log("AssetRegistry:              ", plan.assetRegistry);
        console2.log("DailyArena:                 ", plan.dailyArena);
        console2.log("KNTQ:                       ", plan.kntq);
        console2.log("USDC:                       ", plan.usdc);

        console2.log("[1] AssetRegistry.setAssetConfig(KNTQ) - lpRangeTicks:");
        console2.log("    Action:                 ", plan.applyKntqRange ? "APPLY" : "SKIP (already equal)");
        console2.log("    Current lpRangeTicks:   ", int256(plan.currentKntqConfig.lpRangeTicks));
        console2.log("    Proposed lpRangeTicks:  ", int256(plan.nextKntqConfig.lpRangeTicks));
        console2.log("    Preserved startTick:    ", int256(plan.currentKntqConfig.startTick));
        console2.log("    Preserved maxImpactBps: ", uint256(plan.currentKntqConfig.maxImpactBps));
        console2.log("    Preserved minConvert:   ", uint256(plan.currentKntqConfig.minConvertAmount));
        console2.log("    Preserved maxClipQuote: ", uint256(plan.currentKntqConfig.maxClipQuote));

        console2.log("[2a] AssetRegistry.recenterCollarBounds(HYPE -> KNTQ):");
        console2.log(
            "    Action:                 ",
            plan.applyHypeKntqCollar
                ? "APPLY"
                : (plan.newHypeKntqMin == 0 ? "SKIP (env unset)" : "SKIP (already equal)")
        );
        console2.log("    Current minRateE18:     ", plan.oldHypeKntqMin);
        console2.log("    Current maxRateE18:     ", plan.oldHypeKntqMax);
        if (plan.newHypeKntqMin > 0) {
            console2.log("    Proposed minRateE18:    ", plan.newHypeKntqMin);
            console2.log("    Proposed maxRateE18:    ", plan.newHypeKntqMax);
        }

        console2.log("[2b] AssetRegistry.recenterCollarBounds(USDC -> KNTQ):");
        console2.log(
            "    Action:                 ",
            plan.applyUsdcKntqCollar
                ? "APPLY"
                : (plan.newUsdcKntqMin == 0 ? "SKIP (env unset)" : "SKIP (already equal)")
        );
        console2.log("    Current minRateE18:     ", plan.oldUsdcKntqMin);
        console2.log("    Current maxRateE18:     ", plan.oldUsdcKntqMax);
        if (plan.newUsdcKntqMin > 0) {
            console2.log("    Proposed minRateE18:    ", plan.newUsdcKntqMin);
            console2.log("    Proposed maxRateE18:    ", plan.newUsdcKntqMax);
        }

        console2.log("[3] DailyArena.setArenaAssetConfig(KNTQ) - maxImpactBps:");
        console2.log("    Action:                 ", plan.applyArenaImpact ? "APPLY" : "SKIP (already equal)");
        console2.log("    Current maxImpactBps:   ", uint256(plan.currentArenaKntqConfig.maxImpactBps));
        console2.log("    Proposed maxImpactBps:  ", uint256(plan.nextArenaKntqConfig.maxImpactBps));
        console2.log("    Preserved minBatchHype: ", uint256(plan.currentArenaKntqConfig.minBatchHype));
        console2.log("    Preserved maxGasShare:  ", uint256(plan.currentArenaKntqConfig.maxGasShareBps));
    }
}
