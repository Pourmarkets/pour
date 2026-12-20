// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {
    ArenaAssetConfig,
    AssetConfig,
    IAssetRegistry,
    IHardAssetFiller,
    PairRoute,
    RouteVenue
} from "../interfaces/IPourInterfaces.sol";
import {PourErrors} from "./PourErrors.sol";

/// @notice Minimal Uniswap V3 pool interface required for 30-minute TWAP floor observations.
interface IUniswapV3PoolTwapMinimal {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
}

/// @title DailyArenaLib
/// @notice External delegatecall library handling flash-loan-resistant V4/TWAP/collar price floors and V4 swap settlement.
library DailyArenaLib {
    using SafeERC20 for IERC20;
    using CurrencyLibrary for Currency;
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 private constant BPS_DENOMINATOR = 10_000;
    uint256 private constant RATE_PRECISION = 1e18;
    uint16 internal constant MAX_IMPACT_BPS = 300;
    uint32 internal constant TWAP_WINDOW = 1800;

    /// @notice Computes the flash-loan-resistant minimum `HYPE` output and live V4 spot output for an `asset -> HYPE` clip.
    function quoteSafeAssetToHypeMinOut(
        IAssetRegistry assetRegistry,
        IPoolManager poolManager,
        IHardAssetFiller filler,
        address asset,
        uint256 clipAmount,
        ArenaAssetConfig memory cfg
    ) external view returns (uint256 safeMinHypeOut, uint256 spotHypeOut) {
        if (asset == address(0)) revert PourErrors.ZeroAddress();
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (cfg.maxImpactBps == 0 || cfg.maxImpactBps > MAX_IMPACT_BPS) revert PourErrors.InvalidImpactCap();

        PairRoute memory route = assetRegistry.getPairRoute(asset, address(0));
        if (route.venue != RouteVenue.V4) revert PourErrors.InvalidRoute();

        spotHypeOut = _quoteV4Spot(poolManager, asset, address(0), route, clipAmount);

        uint256 impactFactor = BPS_DENOMINATOR - uint256(cfg.maxImpactBps);

        uint256 collarMin = 0;
        // Only the upper asset-per-HYPE bound (`maxRateE18`) is needed for the conservative HYPE output floor.
        // forge-lint: disable-next-line(unused-return)
        (, uint256 maxAssetPerHypeE18) = _getCollarBounds(assetRegistry, filler, address(0), asset);
        if (maxAssetPerHypeE18 > 0) {
            uint256 collarHype = FullMath.mulDiv(clipAmount, RATE_PRECISION, maxAssetPerHypeE18);
            collarMin = FullMath.mulDiv(collarHype, impactFactor, BPS_DENOMINATOR);
        }

        uint256 twapMin = 0;
        address twapPool = route.twapPool != address(0) ? route.twapPool : assetRegistry.getAssetConfig(asset).twapPool;
        if (twapPool != address(0)) {
            uint256 twapHype = _quoteTwap(assetRegistry, twapPool, asset, address(0), clipAmount);
            twapMin = FullMath.mulDiv(twapHype, impactFactor, BPS_DENOMINATOR);
        }

        if (collarMin == 0 && twapMin == 0) revert PourErrors.EmergencyFallbackUnavailable();

        uint256 spotMin = FullMath.mulDiv(spotHypeOut, impactFactor, BPS_DENOMINATOR);
        safeMinHypeOut = Math.max(Math.max(collarMin, twapMin), spotMin);
        if (safeMinHypeOut == 0) revert PourErrors.EmergencyFallbackUnavailable();
    }

    /// @notice Computes the flash-loan-resistant minimum `asset` output and live V4 spot output for a `HYPE -> asset` clip.
    function quoteSafeHypeToAssetMinOut(
        IAssetRegistry assetRegistry,
        IPoolManager poolManager,
        IHardAssetFiller filler,
        address asset,
        uint256 clipAmount,
        uint16 maxImpactBps
    ) external view returns (uint256 safeMinAssetOut, uint256 spotAssetOut) {
        if (asset == address(0)) revert PourErrors.ZeroAddress();
        if (clipAmount == 0) revert PourErrors.ZeroAmount();
        if (maxImpactBps == 0 || maxImpactBps > MAX_IMPACT_BPS) revert PourErrors.InvalidImpactCap();

        PairRoute memory route = assetRegistry.getPairRoute(address(0), asset);
        if (route.venue != RouteVenue.V4) revert PourErrors.InvalidRoute();

        spotAssetOut = _quoteV4Spot(poolManager, address(0), asset, route, clipAmount);

        uint256 impactFactor = BPS_DENOMINATOR - uint256(maxImpactBps);

        uint256 collarMin = 0;
        // Only the lower asset-per-HYPE bound (`minRateE18`) is needed for the conservative asset output floor.
        // forge-lint: disable-next-line(unused-return)
        (uint256 minAssetPerHypeE18,) = _getCollarBounds(assetRegistry, filler, address(0), asset);
        if (minAssetPerHypeE18 > 0) {
            uint256 collarAsset = FullMath.mulDiv(clipAmount, minAssetPerHypeE18, RATE_PRECISION);
            collarMin = FullMath.mulDiv(collarAsset, impactFactor, BPS_DENOMINATOR);
        }

        uint256 twapMin = 0;
        address twapPool = route.twapPool != address(0) ? route.twapPool : assetRegistry.getAssetConfig(asset).twapPool;
        if (twapPool != address(0)) {
            uint256 twapAsset = _quoteTwap(assetRegistry, twapPool, address(0), asset, clipAmount);
            twapMin = FullMath.mulDiv(twapAsset, impactFactor, BPS_DENOMINATOR);
        }

        if (collarMin == 0 && twapMin == 0) revert PourErrors.EmergencyFallbackUnavailable();

        uint256 spotMin = FullMath.mulDiv(spotAssetOut, impactFactor, BPS_DENOMINATOR);
        safeMinAssetOut = Math.max(Math.max(collarMin, twapMin), spotMin);
        if (safeMinAssetOut == 0) revert PourErrors.EmergencyFallbackUnavailable();
    }

    /// @notice Computes the flash-loan-resistant V4 output floor for any `(quoteAsset, rewardAsset)` dividend swap.
    function quoteSafePairMinOut(
        IAssetRegistry assetRegistry,
        IPoolManager poolManager,
        IHardAssetFiller filler,
        address quoteAsset,
        address rewardAsset,
        AssetConfig memory quoteCfg,
        AssetConfig memory rewardCfg,
        PairRoute memory route,
        uint256 clipAmount
    ) external view returns (uint256 minRewardOut) {
        if (rewardCfg.maxImpactBps == 0 || rewardCfg.maxImpactBps > MAX_IMPACT_BPS) {
            revert PourErrors.InvalidImpactCap();
        }
        uint256 impactFactor = BPS_DENOMINATOR - uint256(rewardCfg.maxImpactBps);

        uint256 refFloor = 0;
        if (quoteAsset == address(0)) {
            // HYPE -> rewardAsset
            // forge-lint: disable-next-line(unused-return)
            (uint256 minRateE18,) = _getCollarBounds(assetRegistry, filler, address(0), rewardAsset);
            if (minRateE18 > 0) {
                refFloor = FullMath.mulDiv(clipAmount, minRateE18, RATE_PRECISION);
            }
            address twapPool = route.twapPool != address(0) ? route.twapPool : rewardCfg.twapPool;
            if (twapPool != address(0)) {
                uint256 twapOut = _quoteTwap(assetRegistry, twapPool, address(0), rewardAsset, clipAmount);
                refFloor = Math.max(refFloor, FullMath.mulDiv(twapOut, impactFactor, BPS_DENOMINATOR));
            }
        } else if (rewardAsset == address(0)) {
            // quoteAsset -> HYPE
            // forge-lint: disable-next-line(unused-return)
            (, uint256 maxRateE18) = _getCollarBounds(assetRegistry, filler, address(0), quoteAsset);
            if (maxRateE18 > 0) {
                refFloor = FullMath.mulDiv(clipAmount, RATE_PRECISION, maxRateE18);
            }
            address twapPool = route.twapPool != address(0) ? route.twapPool : quoteCfg.twapPool;
            if (twapPool != address(0)) {
                uint256 twapOut = _quoteTwap(assetRegistry, twapPool, quoteAsset, address(0), clipAmount);
                refFloor = Math.max(refFloor, FullMath.mulDiv(twapOut, impactFactor, BPS_DENOMINATOR));
            }
        } else {
            // Cross-asset quoteAsset -> rewardAsset: prefer direct collar/TWAP, else compose via HYPE legs.
            // forge-lint: disable-next-line(unused-return)
            (uint256 directMinRateE18,) = _getCollarBounds(assetRegistry, filler, quoteAsset, rewardAsset);
            if (directMinRateE18 > 0) {
                refFloor = FullMath.mulDiv(clipAmount, directMinRateE18, RATE_PRECISION);
            }
            if (route.twapPool != address(0)) {
                uint256 twapOut = _quoteTwap(assetRegistry, route.twapPool, quoteAsset, rewardAsset, clipAmount);
                refFloor = Math.max(refFloor, FullMath.mulDiv(twapOut, impactFactor, BPS_DENOMINATOR));
            }
            if (refFloor == 0) {
                uint256 leg1Hype = 0;
                // forge-lint: disable-next-line(unused-return)
                (, uint256 maxQuotePerHypeE18) = _getCollarBounds(assetRegistry, filler, address(0), quoteAsset);
                if (maxQuotePerHypeE18 > 0) {
                    leg1Hype = FullMath.mulDiv(clipAmount, RATE_PRECISION, maxQuotePerHypeE18);
                }
                if (quoteCfg.twapPool != address(0)) {
                    uint256 twapHype = _quoteTwap(assetRegistry, quoteCfg.twapPool, quoteAsset, address(0), clipAmount);
                    leg1Hype = Math.max(leg1Hype, FullMath.mulDiv(twapHype, impactFactor, BPS_DENOMINATOR));
                }
                if (leg1Hype > 0) {
                    // forge-lint: disable-next-line(unused-return)
                    (uint256 minRewardPerHypeE18,) = _getCollarBounds(assetRegistry, filler, address(0), rewardAsset);
                    if (minRewardPerHypeE18 > 0) {
                        refFloor = FullMath.mulDiv(leg1Hype, minRewardPerHypeE18, RATE_PRECISION);
                    }
                    if (rewardCfg.twapPool != address(0)) {
                        uint256 twapRew =
                            _quoteTwap(assetRegistry, rewardCfg.twapPool, address(0), rewardAsset, leg1Hype);
                        refFloor = Math.max(refFloor, FullMath.mulDiv(twapRew, impactFactor, BPS_DENOMINATOR));
                    }
                }
            }
        }

        if (refFloor == 0) revert PourErrors.EmergencyFallbackUnavailable();

        if (route.venue == RouteVenue.V4) {
            uint256 spotOut = _quoteV4Spot(poolManager, quoteAsset, rewardAsset, route, clipAmount);
            uint256 spotMinOut = FullMath.mulDiv(spotOut, impactFactor, BPS_DENOMINATOR);
            minRewardOut = Math.max(refFloor, spotMinOut);
        } else {
            minRewardOut = refFloor;
        }
        if (minRewardOut == 0) revert PourErrors.EmergencyFallbackUnavailable();
    }

    /// @notice Computes the 30-minute Uniswap V3 TWAP minimum output discounted by `maxImpactBps`.
    function quoteTwapMinOut(
        IAssetRegistry assetRegistry,
        address twapPool,
        address quoteAsset,
        address rewardAsset,
        uint256 clipAmount,
        uint16 maxImpactBps
    ) external view returns (uint256 minRewardOut) {
        if (twapPool == address(0)) revert PourErrors.EmergencyFallbackUnavailable();
        if (maxImpactBps == 0 || maxImpactBps > MAX_IMPACT_BPS) revert PourErrors.InvalidImpactCap();
        uint256 expectedOut = _quoteTwap(assetRegistry, twapPool, quoteAsset, rewardAsset, clipAmount);
        minRewardOut = FullMath.mulDiv(expectedOut, BPS_DENOMINATOR - uint256(maxImpactBps), BPS_DENOMINATOR);
        if (minRewardOut == 0) revert PourErrors.SlippageExceeded();
    }

    /// @notice Conservatively estimates native `HYPE` value of `amount` of `asset` without reverting.
    function estimateHypeValue(
        IAssetRegistry assetRegistry,
        IPoolManager poolManager,
        IHardAssetFiller filler,
        address asset,
        uint256 amount
    ) external view returns (uint256) {
        if (asset == address(0) || amount == 0) return 0;

        uint256 spotHype = _tryQuoteV4SpotToHype(assetRegistry, poolManager, asset, amount);
        // Only the upper asset-per-HYPE bound (`maxRateE18`) is needed for conservative buyer valuation.
        // forge-lint: disable-next-line(unused-return)
        (, uint256 maxAssetPerHypeE18) = _getCollarBounds(assetRegistry, filler, address(0), asset);
        if (maxAssetPerHypeE18 > 0) {
            uint256 collarHype = FullMath.mulDiv(amount, RATE_PRECISION, maxAssetPerHypeE18);
            if (spotHype == 0) return collarHype;
            return Math.min(spotHype, collarHype);
        }
        return spotHype;
    }

    /// @notice Non-reverting V4 spot estimator returning `0` when no initialized V4 route exists for `asset -> HYPE`.
    function tryQuoteV4SpotToHype(
        IAssetRegistry assetRegistry,
        IPoolManager poolManager,
        address asset,
        uint256 amountIn
    ) external view returns (uint256) {
        if (asset == address(0) || amountIn == 0) return 0;
        return _tryQuoteV4SpotToHype(assetRegistry, poolManager, asset, amountIn);
    }

    /// @notice Executes 1-hop or 2-hop V4 swap settlement inside a caller's `unlockCallback` context.
    function executeV4UnlockCallback(IPoolManager poolManager, bytes calldata data) external returns (bytes memory) {
        (address tokenIn, address tokenOut, PairRoute memory route, uint256 amountIn) =
            abi.decode(data, (address, address, PairRoute, uint256));

        (address outAsset, uint256 amountOut) = _swapSingleV4Hop(poolManager, route.hop1, tokenIn, amountIn);
        if (route.hasHop2) {
            (outAsset, amountOut) = _swapSingleV4Hop(poolManager, route.hop2, outAsset, amountOut);
        }
        if (outAsset != tokenOut) revert PourErrors.InvalidRoute();

        if (tokenIn == address(0)) {
            poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
            if (poolManager.settle{value: amountIn}() != amountIn) revert PourErrors.InsufficientLiquidity();
        } else {
            Currency inCurrency = Currency.wrap(tokenIn);
            poolManager.sync(inCurrency);
            IERC20(tokenIn).safeTransfer(address(poolManager), amountIn);
            if (poolManager.settle() != amountIn) revert PourErrors.InsufficientLiquidity();
        }

        poolManager.take(Currency.wrap(tokenOut), address(this), amountOut);
        return abi.encode(amountOut);
    }

    /// @dev Resolves collar bounds preferring canonical `AssetRegistry`, falling back to `HardAssetFiller` when unset.
    function _getCollarBounds(
        IAssetRegistry assetRegistry,
        IHardAssetFiller filler,
        address quoteAsset,
        address rewardAsset
    ) internal view returns (uint256 minRateE18, uint256 maxRateE18) {
        // `lastRecenteredAt` is unused when computing price floors.
        // forge-lint: disable-next-line(unused-return)
        (minRateE18, maxRateE18,) = assetRegistry.getCollarBounds(quoteAsset, rewardAsset);
        if (minRateE18 == 0 && address(filler) != address(0)) {
            (minRateE18, maxRateE18) = filler.rateBounds(quoteAsset, rewardAsset);
        }
    }

    function _tryQuoteV4SpotToHype(
        IAssetRegistry assetRegistry,
        IPoolManager poolManager,
        address asset,
        uint256 amountIn
    ) internal view returns (uint256) {
        PairRoute memory route = assetRegistry.getPairRoute(asset, address(0));
        if (route.venue != RouteVenue.V4) return 0;

        (bool ok1, address out1, uint256 amt1) = _tryQuoteV4HopSpot(poolManager, route.hop1, asset, amountIn);
        if (!ok1) return 0;
        if (route.hasHop2) {
            (bool ok2, address out2, uint256 amt2) = _tryQuoteV4HopSpot(poolManager, route.hop2, out1, amt1);
            if (!ok2 || out2 != address(0)) return 0;
            return amt2;
        }
        return out1 == address(0) ? amt1 : 0;
    }

    function _quoteV4Spot(
        IPoolManager poolManager,
        address tokenIn,
        address tokenOut,
        PairRoute memory route,
        uint256 amountIn
    ) internal view returns (uint256) {
        (bool ok1, address out1, uint256 amt1) = _tryQuoteV4HopSpot(poolManager, route.hop1, tokenIn, amountIn);
        if (!ok1) revert PourErrors.InsufficientLiquidity();
        if (route.hasHop2) {
            (bool ok2, address out2, uint256 amt2) = _tryQuoteV4HopSpot(poolManager, route.hop2, out1, amt1);
            if (!ok2 || out2 != tokenOut) revert PourErrors.InvalidRoute();
            return amt2;
        }
        if (out1 != tokenOut) revert PourErrors.InvalidRoute();
        return amt1;
    }

    function _tryQuoteV4HopSpot(IPoolManager poolManager, PoolKey memory key, address tokenIn, uint256 amountIn)
        internal
        view
        returns (bool ok, address tokenOut, uint256 amountOut)
    {
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        bool zeroForOne;
        if (tokenIn == c0) {
            zeroForOne = true;
            tokenOut = c1;
        } else if (tokenIn == c1) {
            zeroForOne = false;
            tokenOut = c0;
        } else {
            return (false, address(0), 0);
        }

        // Only `sqrtPriceX96` is needed for spot conversion bounds.
        // forge-lint: disable-next-line(unused-return)
        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(key.toId());
        if (sqrtPriceX96 == 0) return (false, address(0), 0);
        return (true, tokenOut, _quoteFromSqrtPriceX96(sqrtPriceX96, zeroForOne, amountIn));
    }

    function _quoteTwap(
        IAssetRegistry assetRegistry,
        address twapPool,
        address quoteAsset,
        address rewardAsset,
        uint256 clipAmount
    ) internal view returns (uint256) {
        address whypeAddr = assetRegistry.whype();
        address tokenIn = quoteAsset == address(0) ? whypeAddr : quoteAsset;
        address tokenOut = rewardAsset == address(0) ? whypeAddr : rewardAsset;

        address poolToken0 = IUniswapV3PoolTwapMinimal(twapPool).token0();
        address poolToken1 = IUniswapV3PoolTwapMinimal(twapPool).token1();

        bool zeroForOne;
        if (tokenIn == poolToken0 && tokenOut == poolToken1) {
            zeroForOne = true;
        } else if (tokenIn == poolToken1 && tokenOut == poolToken0) {
            zeroForOne = false;
        } else {
            revert PourErrors.InsufficientLiquidity();
        }

        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = TWAP_WINDOW;
        secondsAgos[1] = 0;

        // Second tuple return (`secondsPerLiquidityCumulativeX128s`) is unused for arithmetic TWAP.
        // forge-lint: disable-next-line(unused-return)
        (int56[] memory tickCumulatives,) = IUniswapV3PoolTwapMinimal(twapPool).observe(secondsAgos);
        int56 tickCumulativesDelta = tickCumulatives[1] - tickCumulatives[0];
        int56 window = int56(uint56(TWAP_WINDOW));
        int56 arithmeticMeanTick = tickCumulativesDelta / window;
        if (tickCumulativesDelta < 0 && (tickCumulativesDelta % window != 0)) {
            arithmeticMeanTick--;
        }
        if (arithmeticMeanTick < int56(TickMath.MIN_TICK) || arithmeticMeanTick > int56(TickMath.MAX_TICK)) {
            revert PourErrors.InsufficientLiquidity();
        }

        // `arithmeticMeanTick` was explicitly bounded by `[TickMath.MIN_TICK, TickMath.MAX_TICK]` above.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(int24(arithmeticMeanTick));
        return _quoteFromSqrtPriceX96(sqrtPriceX96, zeroForOne, clipAmount);
    }

    function _quoteFromSqrtPriceX96(uint160 sqrtPriceX96, bool zeroForOne, uint256 amountIn)
        internal
        pure
        returns (uint256 expectedOut)
    {
        if (sqrtPriceX96 <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtPriceX96) * uint256(sqrtPriceX96);
            expectedOut = zeroForOne
                ? FullMath.mulDiv(amountIn, ratioX192, uint256(1) << 192)
                : FullMath.mulDiv(amountIn, uint256(1) << 192, ratioX192);
        } else {
            uint256 ratioX128 = FullMath.mulDiv(sqrtPriceX96, sqrtPriceX96, uint256(1) << 64);
            expectedOut = zeroForOne
                ? FullMath.mulDiv(amountIn, ratioX128, uint256(1) << 128)
                : FullMath.mulDiv(amountIn, uint256(1) << 128, ratioX128);
        }
    }

    function _swapSingleV4Hop(IPoolManager poolManager, PoolKey memory key, address tokenIn, uint256 amountIn)
        internal
        returns (address tokenOut, uint256 amountOut)
    {
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        bool zeroForOne;
        if (tokenIn == c0) {
            zeroForOne = true;
            tokenOut = c1;
        } else if (tokenIn == c1) {
            zeroForOne = false;
            tokenOut = c0;
        } else {
            revert PourErrors.InvalidRoute();
        }

        BalanceDelta delta = poolManager.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );

        int128 inputDelta = zeroForOne ? delta.amount0() : delta.amount1();
        int128 outputDelta = zeroForOne ? delta.amount1() : delta.amount0();
        if (inputDelta >= 0 || outputDelta <= 0) revert PourErrors.InsufficientLiquidity();
        // Sign checks above guarantee `-int256(inputDelta) > 0` and `int256(outputDelta) > 0`.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (uint256(-int256(inputDelta)) != amountIn) revert PourErrors.InsufficientLiquidity();
        // forge-lint: disable-next-line(unsafe-typecast)
        amountOut = uint256(int256(outputDelta));
    }
}
