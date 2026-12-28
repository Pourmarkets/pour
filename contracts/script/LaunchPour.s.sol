// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {FixedPoint96} from "@uniswap/v4-core/src/libraries/FixedPoint96.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {LaunchFactory} from "../src/LaunchFactory.sol";
import {LaunchHook} from "../src/LaunchHook.sol";
import {HardAssetDividendVault} from "../src/HardAssetDividendVault.sol";
import {ZapRouter} from "../src/ZapRouter.sol";
import {AssetConfig, LaunchParams, SplitRecipient, VaultMode} from "../src/interfaces/IPourInterfaces.sol";
import {LaunchHookMath} from "../src/libraries/LaunchHookMath.sol";
import {VanityCloneLib} from "../src/libraries/VanityCloneLib.sol";

/// @title LaunchPour
/// @notice Safe, dry-run-by-default launch script for the `$POUR` pool (`VaultMode.POUR_SPLIT`, Mode 5, KNTQ quote).
contract LaunchPour is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 private constant BPS_DENOMINATOR = LaunchHookMath.BPS_DENOMINATOR;
    uint16 public constant DEFAULT_DEV_BUY_SLIPPAGE_BPS = 200;
    uint24 private constant HYPE_KNTQ_V4_FEE = 3000;
    int24 private constant HYPE_KNTQ_V4_TICK_SPACING = 60;
    int24 private constant POUR_POOL_TICK_SPACING = 200;
    uint256 private constant V4_FEE_DENOMINATOR = 1_000_000;
    uint256 private constant MAX_SALT_NONCES = 500_000;
    bytes32 private constant CONFIRM_YES_HASH = keccak256("yes");

    /// @notice Injectable launch inputs allowing deterministic testing without mutating process env vars.
    struct LaunchPourInput {
        address factory;
        uint256 launcherPk;
        address launcher;
        string marketingWalletRaw;
        address marketingWallet;
        string treasuryWalletRaw;
        address treasuryWallet;
        string name;
        string symbol;
        address quoteAsset;
        uint16 totalFeeBps;
        uint16 burnBps;
        uint16 dividendBps;
        uint16 marketingBps;
        uint16 treasuryBps;
        bool antiSniperEnabled;
        uint256 devBuyQuote;
        uint256 minDevTokensOut;
        uint256 devBuyHype;
        uint16 devBuySlippageBps;
        bytes32 userSalt;
        bool lockFee;
        bool confirmLaunch;
    }

    /// @notice Validated configuration resolved from on-chain state and operator inputs.
    struct ValidatedConfig {
        address factory;
        address hook;
        address memeTokenImpl;
        address governance;
        address keeper;
        address launcher;
        address marketingWallet;
        address treasuryWallet;
        string name;
        string symbol;
        address quoteAsset;
        uint16 totalFeeBps;
        bool antiSniperEnabled;
        uint256 devBuyQuote;
        uint256 minDevTokensOut;
        uint256 devBuyHype;
        uint16 devBuySlippageBps;
        bool lockFee;
        bool confirmLaunch;
    }

    /// @notice Dry-run and broadcast slippage quote for an atomic HYPE-funded `$POUR` dev buy.
    struct DevBuyEstimate {
        uint256 expectedKntq;
        uint256 minKntqOut;
        uint256 expectedPour;
        uint256 minPourOut;
    }

    /// @notice Loads launch inputs from environment variables and executes dry-run or confirmed launch.
    function run() external returns (address token, bytes32 poolId, bool launched) {
        LaunchPourInput memory input = _loadInputFromEnv();
        return executeLaunch(input);
    }

    /// @notice Validates all safety invariants, wallet checksums, role separations, and fixed `$POUR` split bps.
    function validateConfig(LaunchPourInput memory input) public view returns (ValidatedConfig memory cfg) {
        require(input.factory != address(0) && input.factory.code.length > 0, "POUR_LAUNCH:ZERO_FACTORY");

        address launcher = input.launcherPk != 0 ? vm.addr(input.launcherPk) : input.launcher;
        require(launcher != address(0), "POUR_LAUNCH:ZERO_LAUNCHER");

        LaunchFactory factory = LaunchFactory(payable(input.factory));
        address governance = factory.governance();
        address hookAddr = address(factory.launchHook());
        address memeTokenImpl = factory.memeTokenImpl();
        address keeper =
            HardAssetDividendVault(payable(address(LaunchHook(payable(hookAddr)).dividendVault()))).keeper();

        require(launcher != governance, "POUR_LAUNCH:LAUNCHER_IS_GOVERNANCE");

        address marketing = _resolveWallet(
            input.marketingWalletRaw,
            input.marketingWallet,
            "POUR_LAUNCH:ZERO_MARKETING_WALLET",
            "POUR_LAUNCH:MARKETING_NOT_CHECKSUMMED"
        );
        address treasury = _resolveWallet(
            input.treasuryWalletRaw,
            input.treasuryWallet,
            "POUR_LAUNCH:ZERO_TREASURY_WALLET",
            "POUR_LAUNCH:TREASURY_NOT_CHECKSUMMED"
        );

        require(marketing != treasury, "POUR_LAUNCH:IDENTICAL_SPLIT_WALLETS");
        require(marketing != governance, "POUR_LAUNCH:MARKETING_IS_GOVERNANCE");
        require(treasury != governance, "POUR_LAUNCH:TREASURY_IS_GOVERNANCE");
        require(marketing != keeper, "POUR_LAUNCH:MARKETING_IS_KEEPER");
        require(treasury != keeper, "POUR_LAUNCH:TREASURY_IS_KEEPER");

        address expectedQuote = factory.pourQuoteAsset();
        require(expectedQuote != address(0) && input.quoteAsset == expectedQuote, "POUR_LAUNCH:QUOTE_MUST_BE_KNTQ");
        require(
            input.totalFeeBps == 100 || input.totalFeeBps == 200 || input.totalFeeBps == 300
                || input.totalFeeBps == 500,
            "POUR_LAUNCH:INVALID_FEE_TIER"
        );
        require(
            input.burnBps == LaunchHookMath.POUR_SPLIT_BURN_BPS
                && input.dividendBps == LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS
                && input.marketingBps == LaunchHookMath.POUR_SPLIT_MARKETING_BPS
                && input.treasuryBps == LaunchHookMath.POUR_SPLIT_TREASURY_BPS
                && uint256(input.burnBps) + input.dividendBps + input.marketingBps + input.treasuryBps
                    == BPS_DENOMINATOR,
            "POUR_LAUNCH:INVALID_POUR_SPLIT_BPS"
        );

        require(input.devBuyHype == 0 || input.devBuyQuote == 0, "POUR_LAUNCH:CONFLICTING_DEV_BUY_ENVS");

        uint16 slippageBps = input.devBuySlippageBps == 0 ? DEFAULT_DEV_BUY_SLIPPAGE_BPS : input.devBuySlippageBps;
        require(slippageBps < BPS_DENOMINATOR, "POUR_LAUNCH:INVALID_SLIPPAGE_BPS");

        cfg.factory = input.factory;
        cfg.hook = hookAddr;
        cfg.memeTokenImpl = memeTokenImpl;
        cfg.governance = governance;
        cfg.keeper = keeper;
        cfg.launcher = launcher;
        cfg.marketingWallet = marketing;
        cfg.treasuryWallet = treasury;
        cfg.name = input.name;
        cfg.symbol = input.symbol;
        cfg.quoteAsset = input.quoteAsset;
        cfg.totalFeeBps = input.totalFeeBps;
        cfg.antiSniperEnabled = input.antiSniperEnabled;
        cfg.devBuyQuote = input.devBuyQuote;
        cfg.minDevTokensOut = input.minDevTokensOut;
        cfg.devBuyHype = input.devBuyHype;
        cfg.devBuySlippageBps = slippageBps;
        cfg.lockFee = input.lockFee;
        cfg.confirmLaunch = input.confirmLaunch;
    }

    /// @notice Verifies a caller-supplied `userSalt` or deterministically mines one predicting `0x...901d`.
    /// @dev Matches `LaunchFactory._resolveEffectiveSalt` when `saltSig` is empty (`abi.encodePacked`).
    function mineOrVerifySalt(address factoryAddr, address launcher, bytes32 requestedUserSalt)
        public
        view
        returns (bytes32 userSalt, address predictedToken)
    {
        require(factoryAddr != address(0) && factoryAddr.code.length > 0, "POUR_LAUNCH:ZERO_FACTORY");
        require(launcher != address(0), "POUR_LAUNCH:ZERO_LAUNCHER");

        LaunchFactory factory = LaunchFactory(payable(factoryAddr));
        address memeTokenImpl = factory.memeTokenImpl();
        uint256 suffix = factory.vanitySuffix();
        uint256 mask = factory.vanityMask();
        if (requestedUserSalt != bytes32(0)) {
            bytes32 effectiveSalt = _hashCreatorSalt(launcher, requestedUserSalt);
            require(!factory.usedSalts(effectiveSalt), "POUR_LAUNCH:SALT_ALREADY_USED");
            predictedToken = VanityCloneLib.predictClone(memeTokenImpl, effectiveSalt, factoryAddr);
            require(VanityCloneLib.hasSuffix(predictedToken, suffix, mask), "POUR_LAUNCH:INVALID_VANITY_SALT");
            return (requestedUserSalt, predictedToken);
        }

        for (uint256 i = 1; i <= MAX_SALT_NONCES; ++i) {
            userSalt = bytes32(i);
            bytes32 effectiveSalt = _hashCreatorSalt(launcher, userSalt);
            predictedToken = VanityCloneLib.predictClone(memeTokenImpl, effectiveSalt, factoryAddr);
            if (VanityCloneLib.hasSuffix(predictedToken, suffix, mask)) {
                // Only query `usedSalts` on rare vanity suffix matches (~1 in 65,536 iterations).
                // forge-lint: disable-next-line(calls-loop)
                if (!factory.usedSalts(effectiveSalt)) {
                    return (userSalt, predictedToken);
                }
            }
        }
        revert("POUR_LAUNCH:VANITY_SALT_NOT_FOUND");
    }

    /// @notice Estimates Step (a) `HYPE -> KNTQ` and Step (b) atomic `launch()` `$POUR` dev buy bounds.
    function estimateDevBuy(ValidatedConfig memory cfg, address predictedToken)
        public
        view
        returns (DevBuyEstimate memory est)
    {
        if (cfg.devBuyHype == 0 && cfg.devBuyQuote == 0) {
            return est;
        }

        LaunchFactory factory = LaunchFactory(payable(cfg.factory));
        AssetConfig memory qCfg = factory.assetRegistry().getAssetConfig(cfg.quoteAsset);

        if (cfg.devBuyHype == 0) {
            est.expectedKntq = cfg.devBuyQuote;
            est.minKntqOut = cfg.devBuyQuote;
            uint256 netDirect =
                FullMath.mulDiv(cfg.devBuyQuote, BPS_DENOMINATOR - uint256(cfg.totalFeeBps), BPS_DENOMINATOR);
            est.expectedPour =
                _estimateSingleSidedBuyOut(qCfg, factory.FIXED_SUPPLY(), predictedToken < cfg.quoteAsset, netDirect);
            require(est.expectedPour > 0, "POUR_LAUNCH:ZERO_EXPECTED_POUR");
            require(est.expectedPour <= factory.MAX_DEV_BUY_TOKENS(), "POUR_LAUNCH:DEV_BUY_EXCEEDS_CAP");
            uint256 directMin =
                FullMath.mulDiv(est.expectedPour, BPS_DENOMINATOR - uint256(cfg.devBuySlippageBps), BPS_DENOMINATOR);
            est.minPourOut = cfg.minDevTokensOut > 0 ? cfg.minDevTokensOut : directMin;
            require(est.minPourOut > 0, "POUR_LAUNCH:ZERO_MIN_POUR_OUT");
            return est;
        }

        IPoolManager pm = factory.poolManager();
        PoolKey memory hypeKntqKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(cfg.quoteAsset),
            fee: HYPE_KNTQ_V4_FEE,
            tickSpacing: HYPE_KNTQ_V4_TICK_SPACING,
            hooks: IHooks(address(0))
        });

        // Only `sqrtPriceX96` is needed for the dry-run KNTQ estimate.
        // forge-lint: disable-next-line(unused-return)
        (uint160 sqrtPriceX96,,,) = pm.getSlot0(hypeKntqKey.toId());
        require(sqrtPriceX96 > 0, "POUR_LAUNCH:HYPE_KNTQ_POOL_UNINITIALIZED");

        uint256 hypeAfterFee =
            FullMath.mulDiv(cfg.devBuyHype, V4_FEE_DENOMINATOR - HYPE_KNTQ_V4_FEE, V4_FEE_DENOMINATOR);
        if (sqrtPriceX96 <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
            est.expectedKntq = FullMath.mulDiv(hypeAfterFee, ratioX192, uint256(1) << 192);
        } else {
            uint256 ratioX128 = FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, uint256(1) << 64);
            est.expectedKntq = FullMath.mulDiv(hypeAfterFee, ratioX128, uint256(1) << 128);
        }
        require(est.expectedKntq > 0, "POUR_LAUNCH:ZERO_EXPECTED_KNTQ");

        est.minKntqOut =
            FullMath.mulDiv(est.expectedKntq, BPS_DENOMINATOR - uint256(cfg.devBuySlippageBps), BPS_DENOMINATOR);
        require(est.minKntqOut > 0, "POUR_LAUNCH:ZERO_MIN_KNTQ_OUT");

        // `devEst.minKntqOut` is the guaranteed KNTQ amount passed into `launch()` so Tx 3 cannot revert on 1-wei drift.
        uint256 netMinKntq =
            FullMath.mulDiv(est.minKntqOut, BPS_DENOMINATOR - uint256(cfg.totalFeeBps), BPS_DENOMINATOR);
        est.expectedPour =
            _estimateSingleSidedBuyOut(qCfg, factory.FIXED_SUPPLY(), predictedToken < cfg.quoteAsset, netMinKntq);
        require(est.expectedPour > 0, "POUR_LAUNCH:ZERO_EXPECTED_POUR");
        require(est.expectedPour <= factory.MAX_DEV_BUY_TOKENS(), "POUR_LAUNCH:DEV_BUY_EXCEEDS_CAP");

        uint256 computedMin = FullMath.mulDiv(est.expectedPour, BPS_DENOMINATOR - 10, BPS_DENOMINATOR);
        est.minPourOut = cfg.minDevTokensOut > 0 ? cfg.minDevTokensOut : computedMin;
        require(est.minPourOut > 0, "POUR_LAUNCH:ZERO_MIN_POUR_OUT");
    }

    /// @notice Validates inputs, mines or verifies the vanity salt, and constructs `LaunchParams`.
    function prepareLaunch(LaunchPourInput memory input)
        public
        view
        returns (ValidatedConfig memory cfg, LaunchParams memory params, bytes32 userSalt, address predictedToken)
    {
        cfg = validateConfig(input);
        (userSalt, predictedToken) = mineOrVerifySalt(cfg.factory, cfg.launcher, input.userSalt);

        SplitRecipient[] memory teamSplits = new SplitRecipient[](2);
        teamSplits[0] = SplitRecipient({account: cfg.marketingWallet, bps: LaunchHookMath.POUR_SPLIT_MARKETING_BPS});
        teamSplits[1] = SplitRecipient({account: cfg.treasuryWallet, bps: LaunchHookMath.POUR_SPLIT_TREASURY_BPS});

        params = LaunchParams({
            name: cfg.name,
            symbol: cfg.symbol,
            quoteAsset: cfg.quoteAsset,
            totalFeeBps: cfg.totalFeeBps,
            antiSniperEnabled: cfg.antiSniperEnabled,
            vaultMode: VaultMode.POUR_SPLIT,
            dividendRewardAsset: cfg.quoteAsset,
            xHandleHash: bytes32(0),
            teamSplits: teamSplits,
            ctoOriginAddress: address(0),
            userSalt: userSalt,
            saltSig: "",
            saltDeadline: 0,
            devBuyQuote: 0,
            minDevTokensOut: 0
        });
    }

    /// @notice Prints the full launch summary and executes only when `input.confirmLaunch == true`.
    function executeLaunch(LaunchPourInput memory input) public returns (address token, bytes32 poolId, bool launched) {
        (ValidatedConfig memory cfg, LaunchParams memory params, bytes32 userSalt, address predictedToken) =
            prepareLaunch(input);
        bytes32 predictedPoolId = _predictPoolId(cfg.hook, cfg.quoteAsset, predictedToken);
        DevBuyEstimate memory devEst = estimateDevBuy(cfg, predictedToken);
        _logSummary(cfg, devEst, userSalt, predictedToken, predictedPoolId);

        if (!cfg.confirmLaunch) {
            console2.log("Status: DRY RUN ONLY (set CONFIRM_POUR_LAUNCH=yes to broadcast)");
            return (predictedToken, bytes32(0), false);
        }

        if (cfg.devBuyHype > 0) {
            require(cfg.launcher.balance >= cfg.devBuyHype, "POUR_LAUNCH:INSUFFICIENT_LAUNCHER_HYPE");
        }

        if (input.launcherPk != 0) {
            vm.startBroadcast(input.launcherPk);
        } else {
            vm.startBroadcast(cfg.launcher);
        }

        // Step (a): Pre-launch HYPE -> KNTQ swap before `$POUR` exists so nothing can be sniped.
        uint256 swappedKntq = 0;
        if (cfg.devBuyHype > 0) {
            address zapRouterAddr = LaunchHook(payable(cfg.hook)).zapRouter();
            // Broadcast deadline window tolerates minor validator timestamp drift.
            // forge-lint: disable-next-line(block-timestamp)
            swappedKntq = ZapRouter(payable(zapRouterAddr)).swapExactHypeToQuote{value: cfg.devBuyHype}(
                cfg.quoteAsset, devEst.minKntqOut, HYPE_KNTQ_V4_FEE, block.timestamp + 300
            );
        }

        // Step (b): Approve guaranteed `minKntqOut` (never locally simulated swap output) so Tx 3 cannot revert on drift.
        uint256 atomicDevBuyKntq = cfg.devBuyHype > 0 ? devEst.minKntqOut : cfg.devBuyQuote;
        if (atomicDevBuyKntq > 0) {
            IERC20(cfg.quoteAsset).approve(cfg.factory, atomicDevBuyKntq);
            params.devBuyQuote = atomicDevBuyKntq;
            params.minDevTokensOut = devEst.minPourOut;
        }

        LaunchFactory factory = LaunchFactory(payable(cfg.factory));
        (token, poolId) = factory.launch(params);
        require(token == predictedToken, "POUR_LAUNCH:PREDICTED_TOKEN_MISMATCH");
        require(poolId == predictedPoolId, "POUR_LAUNCH:PREDICTED_POOL_ID_MISMATCH");
        require(
            VanityCloneLib.hasSuffix(token, factory.vanitySuffix(), factory.vanityMask()),
            "POUR_LAUNCH:INVALID_VANITY_SALT"
        );

        uint256 devPourReceived = atomicDevBuyKntq > 0 ? IERC20(token).balanceOf(cfg.launcher) : 0;

        if (cfg.lockFee) {
            LaunchHook(payable(cfg.hook)).lockFeePermanently(poolId);
        }

        vm.stopBroadcast();

        console2.log("Status:   LAUNCHED");
        console2.log("Token:   ", token);
        console2.log("PoolId:  ", vm.toString(poolId));
        if (swappedKntq > 0) {
            console2.log("Step (a) KNTQ acquired:   ", swappedKntq);
        }
        if (atomicDevBuyKntq > 0) {
            console2.log("Step (b) KNTQ to launch():", atomicDevBuyKntq);
            console2.log("Step (b) Atomic dev $POUR:", devPourReceived);
        }
        address buybackVault = address(LaunchHook(payable(cfg.hook)).pourBuybackVault());
        _logSetPourPoolNextStep(buybackVault, token, poolId);
        return (token, poolId, true);
    }

    function _loadInputFromEnv() internal view returns (LaunchPourInput memory input) {
        uint256 feeBpsRaw = vm.envOr("POUR_LAUNCH_FEE_BPS", uint256(100));
        require(
            feeBpsRaw == 100 || feeBpsRaw == 200 || feeBpsRaw == 300 || feeBpsRaw == 500, "POUR_LAUNCH:INVALID_FEE_TIER"
        );

        uint256 slippageRaw = vm.envOr("POUR_DEV_BUY_SLIPPAGE_BPS", uint256(DEFAULT_DEV_BUY_SLIPPAGE_BPS));
        require(slippageRaw > 0 && slippageRaw < BPS_DENOMINATOR, "POUR_LAUNCH:INVALID_SLIPPAGE_BPS");

        address factoryAddr = vm.envOr("POUR_LAUNCH_FACTORY", address(0));
        string memory quoteRaw = vm.envOr("POUR_QUOTE_ASSET", string(""));
        address quoteAsset;
        if (bytes(quoteRaw).length > 0) {
            quoteAsset = vm.parseAddress(quoteRaw);
        } else if (factoryAddr != address(0) && factoryAddr.code.length > 0) {
            quoteAsset = LaunchFactory(payable(factoryAddr)).pourQuoteAsset();
        }

        string memory confirm = vm.envOr("CONFIRM_POUR_LAUNCH", string(""));
        uint256 launcherPk = vm.envOr("POUR_LAUNCHER_PRIVATE_KEY", uint256(0));

        input.factory = factoryAddr;
        input.launcherPk = launcherPk;
        input.launcher = launcherPk != 0 ? vm.addr(launcherPk) : address(0);
        input.marketingWalletRaw = vm.envOr("POUR_MARKETING_WALLET", string(""));
        input.treasuryWalletRaw = vm.envOr("POUR_TREASURY_WALLET", string(""));
        input.name = vm.envOr("POUR_LAUNCH_NAME", string("POUR"));
        input.symbol = vm.envOr("POUR_LAUNCH_SYMBOL", string("POUR"));
        input.quoteAsset = quoteAsset;
        // Validated above to be one of `{100, 200, 300, 500}`.
        // forge-lint: disable-next-line(unsafe-typecast)
        input.totalFeeBps = uint16(feeBpsRaw);
        input.burnBps = LaunchHookMath.POUR_SPLIT_BURN_BPS;
        input.dividendBps = LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS;
        input.marketingBps = LaunchHookMath.POUR_SPLIT_MARKETING_BPS;
        input.treasuryBps = LaunchHookMath.POUR_SPLIT_TREASURY_BPS;
        input.antiSniperEnabled = vm.envOr("POUR_LAUNCH_ANTI_SNIPER", false);
        input.devBuyQuote = vm.envOr("POUR_LAUNCH_DEV_BUY_WEI", uint256(0));
        input.minDevTokensOut = vm.envOr("POUR_LAUNCH_MIN_DEV_OUT", uint256(0));
        input.devBuyHype = vm.envOr("POUR_DEV_BUY_HYPE", uint256(0));
        // Validated above to be in `(0, BPS_DENOMINATOR)`.
        // forge-lint: disable-next-line(unsafe-typecast)
        input.devBuySlippageBps = uint16(slippageRaw);
        input.userSalt = vm.envOr("POUR_LAUNCH_USER_SALT", bytes32(0));
        input.lockFee = vm.envOr("POUR_LAUNCH_LOCK_FEE", true);
        input.confirmLaunch = keccak256(bytes(confirm)) == CONFIRM_YES_HASH;
    }

    function _estimateSingleSidedBuyOut(
        AssetConfig memory qCfg,
        uint256 fixedSupply,
        bool tokenIsCurrency0,
        uint256 netQuoteIn
    ) internal pure returns (uint256 expectedPour) {
        int24 tickLower = tokenIsCurrency0 ? -qCfg.startTick : qCfg.startTick - qCfg.lpRangeTicks;
        int24 tickUpper = tokenIsCurrency0 ? tickLower + qCfg.lpRangeTicks : qCfg.startTick;
        uint160 sqrtLower = TickMath.getSqrtPriceAtTick(tickLower);
        uint160 sqrtUpper = TickMath.getSqrtPriceAtTick(tickUpper);

        if (!tokenIsCurrency0) {
            uint256 liq256 = FullMath.mulDiv(fixedSupply, FixedPoint96.Q96, uint256(sqrtUpper) - uint256(sqrtLower));
            require(liq256 > 0 && liq256 <= type(uint128).max, "POUR_LAUNCH:INVALID_POOL_LIQUIDITY");
            // Bounded by `<= type(uint128).max` immediately above.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint128 liq = uint128(liq256);
            uint160 sqrtNext = SqrtPriceMath.getNextSqrtPriceFromAmount0RoundingUp(sqrtUpper, liq, netQuoteIn, true);
            if (sqrtNext < sqrtLower) sqrtNext = sqrtLower;
            expectedPour = SqrtPriceMath.getAmount1Delta(sqrtNext, sqrtUpper, liq, false);
        } else {
            uint256 intermediate = FullMath.mulDiv(sqrtLower, sqrtUpper, FixedPoint96.Q96);
            uint256 liq256 = FullMath.mulDiv(fixedSupply, intermediate, uint256(sqrtUpper) - uint256(sqrtLower));
            require(liq256 > 0 && liq256 <= type(uint128).max, "POUR_LAUNCH:INVALID_POOL_LIQUIDITY");
            // Bounded by `<= type(uint128).max` immediately above.
            // forge-lint: disable-next-line(unsafe-typecast)
            uint128 liq = uint128(liq256);
            uint160 sqrtNext = SqrtPriceMath.getNextSqrtPriceFromAmount1RoundingDown(sqrtLower, liq, netQuoteIn, true);
            if (sqrtNext > sqrtUpper) sqrtNext = sqrtUpper;
            expectedPour = SqrtPriceMath.getAmount0Delta(sqrtLower, sqrtNext, liq, false);
        }
    }

    /// @dev Constant-memory equivalent of `keccak256(abi.encodePacked(who, userSalt))` to avoid loop MemoryOOG.
    function _hashCreatorSalt(address who, bytes32 userSalt) internal pure returns (bytes32 effectiveSalt) {
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, shl(96, who))
            mstore(add(ptr, 20), userSalt)
            effectiveSalt := keccak256(ptr, 52)
        }
    }

    function _resolveWallet(string memory raw, address fallbackAddr, string memory zeroErr, string memory checksumErr)
        internal
        pure
        returns (address parsed)
    {
        if (bytes(raw).length > 0) {
            parsed = vm.parseAddress(raw);
            require(parsed != address(0), zeroErr);
            require(keccak256(bytes(raw)) == keccak256(bytes(vm.toString(parsed))), checksumErr);
            return parsed;
        }
        require(fallbackAddr != address(0), zeroErr);
        return fallbackAddr;
    }

    function _predictPoolId(address hook, address quoteAsset, address token) internal pure returns (bytes32) {
        bool tokenIsCurrency0 = token < quoteAsset;
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(tokenIsCurrency0 ? token : quoteAsset),
            currency1: Currency.wrap(tokenIsCurrency0 ? quoteAsset : token),
            fee: 0,
            tickSpacing: POUR_POOL_TICK_SPACING,
            hooks: IHooks(hook)
        });
        return PoolId.unwrap(key.toId());
    }

    function _logSetPourPoolNextStep(address buybackVault, address pourToken, bytes32 poolId) internal pure {
        console2.log("=== Next Step (Governance/Deployer Wallet): Lock $POUR Pool Immediately ===");
        if (buybackVault != address(0)) {
            console2.log("PourBuybackVault:     ", buybackVault);
        }
        console2.log("Call:                  PourBuybackVault.setPourPoolOnce(pourToken, poolId)");
        console2.log("  pourToken:          ", pourToken);
        console2.log("  poolId:             ", vm.toString(poolId));
        string memory vaultPrefix =
            buybackVault != address(0) ? string.concat("POUR_BUYBACK_VAULT=", vm.toString(buybackVault), " ") : "";
        console2.log(
            string.concat(
                "Command:               ",
                vaultPrefix,
                "POUR_TOKEN_ADDRESS=",
                vm.toString(pourToken),
                " POUR_POOL_ID=",
                vm.toString(poolId),
                " CONFIRM_SET_POUR_POOL=yes forge script script/SetPourPool.s.sol:SetPourPool --rpc-url $ELYSIUM_RPC_URL --broadcast"
            )
        );
    }

    function _logSummary(
        ValidatedConfig memory cfg,
        DevBuyEstimate memory devEst,
        bytes32 userSalt,
        address predictedToken,
        bytes32 predictedPoolId
    ) internal view {
        console2.log("=== POUR_SPLIT Launch Summary ===");
        console2.log("Factory:              ", cfg.factory);
        console2.log("LaunchHook:           ", cfg.hook);
        console2.log("Launcher:             ", cfg.launcher);
        console2.log("Name:                 ", cfg.name);
        console2.log("Symbol:               ", cfg.symbol);
        console2.log("Fee tier (bps):       ", uint256(cfg.totalFeeBps));
        console2.log("Quote asset (KNTQ):   ", cfg.quoteAsset);
        console2.log("Dividend asset (KNTQ):", cfg.quoteAsset);
        console2.log("Anti-sniper:          ", cfg.antiSniperEnabled);
        console2.log("Step (a) HYPE -> KNTQ:");
        console2.log("  POUR_DEV_BUY_HYPE:      ", cfg.devBuyHype);
        console2.log("  Expected KNTQ out:      ", devEst.expectedKntq);
        console2.log("  Min KNTQ out (to launch):", devEst.minKntqOut);
        console2.log("Step (b) Atomic launch() devBuyQuote:");
        console2.log("  devBuyQuote (minKntqOut):", cfg.devBuyHype > 0 ? devEst.minKntqOut : cfg.devBuyQuote);
        console2.log("  Expected $POUR out:     ", devEst.expectedPour);
        console2.log("  Min $POUR out:          ", devEst.minPourOut);
        console2.log("Dev buy slippage bps: ", uint256(cfg.devBuySlippageBps));
        console2.log("Marketing wallet:     ", cfg.marketingWallet, "(1500 bps)");
        console2.log("Treasury wallet:      ", cfg.treasuryWallet, "(1500 bps)");
        console2.log("Burn share (bps):     ", uint256(LaunchHookMath.POUR_SPLIT_BURN_BPS));
        console2.log("Dividend KNTQ (bps):  ", uint256(LaunchHookMath.POUR_SPLIT_DIVIDEND_BPS));
        console2.log("Lock fee permanently: ", cfg.lockFee);
        console2.log("User salt:            ", vm.toString(userSalt));
        console2.log("Predicted token:      ", predictedToken);
        console2.log("Predicted poolId:     ", vm.toString(predictedPoolId));
        address buybackVault = address(LaunchHook(payable(cfg.hook)).pourBuybackVault());
        _logSetPourPoolNextStep(buybackVault, predictedToken, predictedPoolId);
    }
}
