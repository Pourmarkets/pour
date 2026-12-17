// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {LaunchHook} from "./LaunchHook.sol";
import {IPourBuybackRouter, ISwapRouter02, IWHYPE} from "./interfaces/IPourInterfaces.sol";
import {PourErrors} from "./libraries/PourErrors.sol";

/// @title ZapRouter
/// @notice Stateless 1-click native `HYPE` swap router for authorized POUR Uniswap V4 pools.
/// @dev Strictly non-custodial: omits any administrative, owner, withdraw, or sweep functions.
contract ZapRouter is IUnlockCallback, IPourBuybackRouter, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using PoolIdLibrary for PoolKey;
    using CurrencyLibrary for Currency;

    /// @notice Canonical burn address receiving all protocol token buyback-and-burn output.
    address public constant DEAD_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @notice Canonical Uniswap V4 `PoolManager`.
    IPoolManager public immutable poolManager;

    /// @notice Canonical POUR Uniswap V4 hook governing pool authorization and quote-only fees.
    LaunchHook public immutable launchHook;

    /// @notice Uniswap V3 `SwapRouter02` used for multi-hop hard-asset quote conversions.
    ISwapRouter02 public immutable swapRouter;

    /// @notice Wrapped native `HYPE` (`WHYPE`) token contract.
    IWHYPE public immutable whype;

    /// @dev Transient guard authenticating `unlockCallback` strictly during an in-flight `poolManager.unlock`.
    bool private transient _unlockInFlight;

    /// @notice Emitted whenever a trader buys meme tokens using native `HYPE` through this router.
    event ZapBuy(
        PoolId indexed poolId,
        address indexed buyer,
        address indexed token,
        address quoteAsset,
        uint256 hypeIn,
        uint256 memeOut,
        address referrer
    );

    /// @notice Emitted whenever a trader sells meme tokens into native `HYPE` or the pool's quote asset.
    event ZapSell(
        PoolId indexed poolId,
        address indexed seller,
        address indexed token,
        address quoteAsset,
        uint256 memeIn,
        uint256 amountOut,
        bool keepQuote,
        address referrer
    );

    /// @notice Emitted whenever a protocol token buyback-and-burn delivers verified output to `DEAD_ADDRESS`.
    event PourBuybackExecuted(PoolId indexed poolId, address indexed pourToken, uint256 hypeIn, uint256 pourOut);

    /// @notice Deploys the stateless `ZapRouter` with verified contract dependencies.
    /// @param poolManager_ Deployed Uniswap V4 `PoolManager` contract.
    /// @param launchHook_ Deployed canonical `LaunchHook` contract.
    /// @param swapRouter_ Deployed Uniswap V3 `SwapRouter02` contract.
    /// @param whype_ Deployed `WHYPE` contract.
    constructor(address poolManager_, address launchHook_, address swapRouter_, address whype_) {
        _requireContract(poolManager_);
        _requireContract(launchHook_);
        _requireContract(swapRouter_);
        _requireContract(whype_);

        poolManager = IPoolManager(poolManager_);
        launchHook = LaunchHook(payable(launchHook_));
        swapRouter = ISwapRouter02(swapRouter_);
        whype = IWHYPE(whype_);
    }

    /// @notice Accepts native `HYPE` strictly from `whype` unwraps or `poolManager` swap settlements.
    receive() external payable {
        if (msg.sender != address(whype) && msg.sender != address(poolManager)) {
            revert PourErrors.Unauthorized();
        }
    }

    /// @notice Buys meme tokens using exact native `HYPE` input on an authorized POUR pool.
    /// @param key Canonical Uniswap V4 `PoolKey` for the target pool.
    /// @param minMemeOut Minimum acceptable meme token output (strictly non-zero).
    /// @param referrer Optional referrer address forwarded in `hookData` (`address(0)` for none).
    /// @param v3FeeTier Uniswap V3 fee tier used when routing via a non-`WHYPE` ERC-20 quote asset.
    /// @param deadline Unix timestamp after which the swap reverts.
    /// @return memeOut Exact meme token amount delivered to `msg.sender`.
    function buyExactHype(
        PoolKey calldata key,
        uint256 minMemeOut,
        address referrer,
        uint24 v3FeeTier,
        uint256 deadline
    ) external payable nonReentrant returns (uint256 memeOut) {
        // User-supplied swap deadline tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (msg.value == 0) revert PourErrors.ZeroAmount();
        if (minMemeOut == 0) revert PourErrors.SlippageExceeded();

        PoolId poolId = key.toId();
        if (address(key.hooks) != address(launchHook) || !launchHook.poolAuthorized(poolId)) {
            revert PourErrors.PoolNotAuthorized();
        }

        // Only token, quoteAsset, and currency ordering are required for zap routing.
        // forge-lint: disable-next-line(unused-return)
        (address token, address quoteAsset,,,,,,, bool tokenIsCurrency0,,,) = launchHook.poolConfigs(poolId);
        address effectiveReferrer = _normalizeReferrer(referrer);
        bytes memory hookData = effectiveReferrer == address(0) ? bytes("") : abi.encode(effectiveReferrer);

        if (quoteAsset == address(0)) {
            memeOut = _executeV4Swap(key, !tokenIsCurrency0, msg.value, address(0), token, msg.sender, hookData);
        } else {
            uint256 quoteIn = _swapNativeToQuote(quoteAsset, msg.value, v3FeeTier);
            memeOut = _executeV4Swap(key, !tokenIsCurrency0, quoteIn, quoteAsset, token, msg.sender, hookData);
        }

        if (memeOut < minMemeOut) revert PourErrors.SlippageExceeded();

        // Emitted under `nonReentrant` once swap delivers exact `memeOut`.
        // forge-lint: disable-next-line(reentrancy-events)
        emit ZapBuy(poolId, msg.sender, token, quoteAsset, msg.value, memeOut, effectiveReferrer);
    }

    /// @notice Sells exact meme token input on an authorized POUR pool for native `HYPE` or the pool quote asset.
    /// @param key Canonical Uniswap V4 `PoolKey` for the target pool.
    /// @param memeIn Exact meme token amount pulled from `msg.sender`.
    /// @param minOut Minimum acceptable output in native `HYPE` (or `quoteAsset` when `keepQuote` is true).
    /// @param referrer Optional referrer address forwarded in `hookData` (`address(0)` for none).
    /// @param keepQuote If true on an ERC-20-quoted pool, delivers the quote asset directly instead of unwrapping to `HYPE`.
    /// @param v3FeeTier Uniswap V3 fee tier used when converting a non-`WHYPE` quote asset back to `WHYPE`.
    /// @param deadline Unix timestamp after which the swap reverts.
    /// @return amountOut Exact output amount delivered to `msg.sender`.
    function sellExactMeme(
        PoolKey calldata key,
        uint256 memeIn,
        uint256 minOut,
        address referrer,
        bool keepQuote,
        uint24 v3FeeTier,
        uint256 deadline
    ) external nonReentrant returns (uint256 amountOut) {
        // User-supplied swap deadline tolerates minor validator timestamp drift.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert PourErrors.SignatureExpired();
        if (memeIn == 0) revert PourErrors.ZeroAmount();
        if (minOut == 0) revert PourErrors.SlippageExceeded();

        PoolId poolId = key.toId();
        if (address(key.hooks) != address(launchHook) || !launchHook.poolAuthorized(poolId)) {
            revert PourErrors.PoolNotAuthorized();
        }

        // Only token, quoteAsset, and currency ordering are required for zap routing.
        // forge-lint: disable-next-line(unused-return)
        (address token, address quoteAsset,,,,,,, bool tokenIsCurrency0,,,) = launchHook.poolConfigs(poolId);

        uint256 memeBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), memeIn);
        // Exact balance delta check intentionally rejects fee-on-transfer tokens.
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (IERC20(token).balanceOf(address(this)) - memeBefore != memeIn) {
            revert PourErrors.ZeroAmount();
        }

        address effectiveReferrer = _normalizeReferrer(referrer);
        bytes memory hookData = effectiveReferrer == address(0) ? bytes("") : abi.encode(effectiveReferrer);

        if (quoteAsset == address(0)) {
            uint256 nativeBefore = address(this).balance;
            _executeV4Swap(key, tokenIsCurrency0, memeIn, token, address(0), address(this), hookData);
            amountOut = address(this).balance - nativeBefore;
            if (amountOut < minOut) revert PourErrors.SlippageExceeded();

            // Emitted under `nonReentrant` before final native transfer (CEI).
            // forge-lint: disable-next-line(reentrancy-events)
            emit ZapSell(poolId, msg.sender, token, quoteAsset, memeIn, amountOut, keepQuote, effectiveReferrer);
            _sendNative(msg.sender, amountOut);
            return amountOut;
        }

        uint256 quoteBefore = IERC20(quoteAsset).balanceOf(address(this));
        _executeV4Swap(key, tokenIsCurrency0, memeIn, token, quoteAsset, address(this), hookData);
        uint256 quoteOut = IERC20(quoteAsset).balanceOf(address(this)) - quoteBefore;

        if (keepQuote) {
            if (quoteOut < minOut) revert PourErrors.SlippageExceeded();
            amountOut = quoteOut;
            // Emitted under `nonReentrant` before final ERC-20 transfer (CEI).
            // forge-lint: disable-next-line(reentrancy-events)
            emit ZapSell(poolId, msg.sender, token, quoteAsset, memeIn, amountOut, keepQuote, effectiveReferrer);
            IERC20(quoteAsset).safeTransfer(msg.sender, amountOut);
            return amountOut;
        }

        amountOut = _swapQuoteToNative(quoteAsset, quoteOut, v3FeeTier);
        if (amountOut < minOut) revert PourErrors.SlippageExceeded();

        // Emitted under `nonReentrant` before final native transfer (CEI).
        // forge-lint: disable-next-line(reentrancy-events)
        emit ZapSell(poolId, msg.sender, token, quoteAsset, memeIn, amountOut, keepQuote, effectiveReferrer);
        _sendNative(msg.sender, amountOut);
    }

    /// @inheritdoc IPourBuybackRouter
    function buyExactHypeToDead(bytes32 poolId, address pourToken, uint256 minPourOut)
        external
        payable
        override
        nonReentrant
        returns (uint256 pourOut)
    {
        if (msg.value == 0) revert PourErrors.ZeroAmount();
        if (minPourOut == 0) revert PourErrors.SlippageExceeded();

        PoolId id = PoolId.wrap(poolId);
        if (!launchHook.poolAuthorized(id)) revert PourErrors.PoolNotAuthorized();

        // Only token, quoteAsset, and currency ordering are required for buyback validation.
        // forge-lint: disable-next-line(unused-return)
        (address token, address quoteAsset,,,,,,, bool tokenIsCurrency0,,,) = launchHook.poolConfigs(id);
        if (token != pourToken || quoteAsset != address(0)) revert PourErrors.PoolNotAuthorized();

        (Currency currency0, Currency currency1, uint24 fee, int24 tickSpacing, IHooks hooks) = launchHook.poolKeys(id);
        PoolKey memory key =
            PoolKey({currency0: currency0, currency1: currency1, fee: fee, tickSpacing: tickSpacing, hooks: hooks});

        uint256 deadBefore = IERC20(pourToken).balanceOf(DEAD_ADDRESS);
        _executeV4Swap(key, !tokenIsCurrency0, msg.value, address(0), pourToken, DEAD_ADDRESS, "");
        pourOut = IERC20(pourToken).balanceOf(DEAD_ADDRESS) - deadBefore;
        if (pourOut < minPourOut) revert PourErrors.SlippageExceeded();

        // Emitted under `nonReentrant` once exact `DEAD_ADDRESS` balance delta is measured.
        // forge-lint: disable-next-line(reentrancy-events)
        emit PourBuybackExecuted(id, pourToken, msg.value, pourOut);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(poolManager) || !_unlockInFlight) revert PourErrors.Unauthorized();
        // Transient single-transaction callback flag; emitting an event per swap would waste gas.
        // forge-lint: disable-next-line(missing-events-access-control)
        _unlockInFlight = false;

        (
            PoolKey memory key,
            bool zeroForOne,
            uint256 amountIn,
            address inAsset,
            address outAsset,
            address recipient,
            bytes memory hookData
        ) = abi.decode(data, (PoolKey, bool, uint256, address, address, address, bytes));

        // Pre-settle exact input so `PoolManager` holds physical balance for immediate `LaunchHook` fee routing.
        if (inAsset == address(0)) {
            poolManager.sync(CurrencyLibrary.ADDRESS_ZERO);
            poolManager.settle{value: amountIn}();
        } else {
            Currency inCurrency = Currency.wrap(inAsset);
            poolManager.sync(inCurrency);
            IERC20(inAsset).safeTransfer(address(poolManager), amountIn);
            if (poolManager.settle() != amountIn) revert PourErrors.InsufficientLiquidity();
        }

        BalanceDelta swapDelta = poolManager.swap(
            key,
            IPoolManager.SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -SafeCast.toInt256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            hookData
        );

        int128 inputDelta = zeroForOne ? swapDelta.amount0() : swapDelta.amount1();
        int128 outputDelta = zeroForOne ? swapDelta.amount1() : swapDelta.amount0();
        if (inputDelta >= 0 || outputDelta <= 0) revert PourErrors.InsufficientLiquidity();

        // Sign checks above guarantee `-int256(inputDelta) > 0` and `int256(outputDelta) > 0`.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 inputSpent = uint256(-int256(inputDelta));
        if (inputSpent != amountIn) revert PourErrors.InsufficientLiquidity();

        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 amountOut = uint256(int256(outputDelta));
        poolManager.take(Currency.wrap(outAsset), recipient, amountOut);

        return abi.encode(amountOut);
    }

    /// @dev Executes an exact-input swap through `poolManager.unlock` guarded by the transient `_unlockInFlight` flag.
    function _executeV4Swap(
        PoolKey memory key,
        bool zeroForOne,
        uint256 amountIn,
        address inAsset,
        address outAsset,
        address recipient,
        bytes memory hookData
    ) internal returns (uint256 amountOut) {
        _unlockInFlight = true;
        bytes memory res =
        // Protected by caller `nonReentrant`; post-swap balance deltas are measured immediately after unlock.
        // forge-lint: disable-next-line(reentrancy-balance)
        poolManager.unlock(abi.encode(key, zeroForOne, amountIn, inAsset, outAsset, recipient, hookData));
        _unlockInFlight = false;
        amountOut = abi.decode(res, (uint256));
    }

    /// @dev Maps standard Uniswap V4 fee tiers to canonical hookless pool tick spacing.
    function _v4TickSpacing(uint24 fee) internal pure returns (int24) {
        if (fee == 100) return 1;
        if (fee == 500) return 10;
        if (fee == 3000) return 60;
        if (fee == 10_000) return 200;
        return 0;
    }

    /// @dev Resolves a canonical hookless native-`HYPE / quoteAsset` Uniswap V4 pool when it holds active liquidity.
    function _resolveLiveV4QuotePool(address quoteAsset, uint24 fee)
        internal
        view
        returns (bool available, PoolKey memory quoteKey)
    {
        int24 ts = _v4TickSpacing(fee);
        if (ts == 0 || quoteAsset == address(0) || quoteAsset == address(whype)) {
            return (false, quoteKey);
        }

        quoteKey = PoolKey({
            currency0: CurrencyLibrary.ADDRESS_ZERO,
            currency1: Currency.wrap(quoteAsset),
            fee: fee,
            tickSpacing: ts,
            hooks: IHooks(address(0))
        });

        PoolId quoteId = quoteKey.toId();
        (uint160 sqrtPriceX96,,,) = StateLibrary.getSlot0(poolManager, quoteId);
        if (sqrtPriceX96 == 0) {
            return (false, quoteKey);
        }

        uint128 liq = StateLibrary.getLiquidity(poolManager, quoteId);
        return (liq > 0, quoteKey);
    }

    /// @dev Swaps native `HYPE` into `quoteAsset` via a live hookless V4 pool when available, else `WHYPE` + `SwapRouter02`.
    function _swapNativeToQuote(address quoteAsset, uint256 hypeIn, uint24 v3FeeTier)
        internal
        returns (uint256 quoteIn)
    {
        if (quoteAsset == address(whype)) {
            whype.deposit{value: hypeIn}();
            return hypeIn;
        }
        if (v3FeeTier == 0) revert PourErrors.InsufficientLiquidity();

        (bool hasV4Pool, PoolKey memory v4QuoteKey) = _resolveLiveV4QuotePool(quoteAsset, v3FeeTier);
        if (hasV4Pool) {
            uint256 v4QuoteBefore = IERC20(quoteAsset).balanceOf(address(this));
            _executeV4Swap(v4QuoteKey, true, hypeIn, address(0), quoteAsset, address(this), "");
            quoteIn = IERC20(quoteAsset).balanceOf(address(this)) - v4QuoteBefore;
            if (quoteIn == 0) revert PourErrors.InsufficientLiquidity();
            return quoteIn;
        }

        uint256 whypeBefore = IERC20(address(whype)).balanceOf(address(this));
        whype.deposit{value: hypeIn}();

        uint256 quoteBefore = IERC20(quoteAsset).balanceOf(address(this));
        IERC20(address(whype)).forceApprove(address(swapRouter), hypeIn);
        // Exact received quote is verified via balance delta below to defend against partial V3 fills.
        // forge-lint: disable-start(unused-return)
        swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: address(whype),
                tokenOut: quoteAsset,
                fee: v3FeeTier,
                recipient: address(this),
                amountIn: hypeIn,
                amountOutMinimum: 1,
                sqrtPriceLimitX96: 0
            })
        );
        // forge-lint: disable-end(unused-return)
        IERC20(address(whype)).forceApprove(address(swapRouter), 0);

        // Strict equality intentionally guards against V3 partial fills stranding WHYPE in the router.
        // forge-lint: disable-next-line(incorrect-strict-equality)
        if (IERC20(address(whype)).balanceOf(address(this)) != whypeBefore) {
            revert PourErrors.InsufficientLiquidity();
        }
        quoteIn = IERC20(quoteAsset).balanceOf(address(this)) - quoteBefore;
        if (quoteIn == 0) revert PourErrors.InsufficientLiquidity();
    }

    /// @dev Converts `quoteOut` of `quoteAsset` into native `HYPE` via live hookless V4 pool when available, else `SwapRouter02` + `WHYPE.withdraw`.
    function _swapQuoteToNative(address quoteAsset, uint256 quoteOut, uint24 v3FeeTier)
        internal
        returns (uint256 nativeOut)
    {
        if (quoteAsset != address(whype)) {
            if (v3FeeTier == 0) revert PourErrors.InsufficientLiquidity();

            (bool hasV4Pool, PoolKey memory v4QuoteKey) = _resolveLiveV4QuotePool(quoteAsset, v3FeeTier);
            if (hasV4Pool) {
                uint256 v4NativeBefore = address(this).balance;
                _executeV4Swap(v4QuoteKey, false, quoteOut, quoteAsset, address(0), address(this), "");
                nativeOut = address(this).balance - v4NativeBefore;
                if (nativeOut == 0) revert PourErrors.InsufficientLiquidity();
                return nativeOut;
            }
        }

        uint256 whypeOut;
        if (quoteAsset == address(whype)) {
            whypeOut = quoteOut;
        } else {
            uint256 quoteBefore = IERC20(quoteAsset).balanceOf(address(this));
            uint256 whypeBefore = IERC20(address(whype)).balanceOf(address(this));
            IERC20(quoteAsset).forceApprove(address(swapRouter), quoteOut);
            // Exact received WHYPE is verified via balance delta below to defend against partial V3 fills.
            // forge-lint: disable-start(unused-return)
            swapRouter.exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: quoteAsset,
                    tokenOut: address(whype),
                    fee: v3FeeTier,
                    recipient: address(this),
                    amountIn: quoteOut,
                    amountOutMinimum: 1,
                    sqrtPriceLimitX96: 0
                })
            );
            // forge-lint: disable-end(unused-return)
            IERC20(quoteAsset).forceApprove(address(swapRouter), 0);

            // Strict equality intentionally guards against V3 partial fills stranding quote tokens.
            // forge-lint: disable-next-line(incorrect-strict-equality)
            if (quoteBefore - IERC20(quoteAsset).balanceOf(address(this)) != quoteOut) {
                revert PourErrors.InsufficientLiquidity();
            }
            whypeOut = IERC20(address(whype)).balanceOf(address(this)) - whypeBefore;
            if (whypeOut == 0) revert PourErrors.InsufficientLiquidity();
        }

        uint256 nativeBefore = address(this).balance;
        // Protected by caller `nonReentrant`; balance delta measures exact unwrapped native HYPE.
        // forge-lint: disable-next-line(reentrancy-balance)
        whype.withdraw(whypeOut);
        nativeOut = address(this).balance - nativeBefore;
    }

    /// @dev Strips self-referrals from EOAs, smart-contract wallets, or this router before hook forwarding and logging.
    function _normalizeReferrer(address referrer) internal view returns (address) {
        // Temporary EOA self-referral check superseded by router-encoded payer address in the next contract pass.
        // forge-lint: disable-next-line(tx-origin)
        if (referrer == msg.sender || referrer == tx.origin || referrer == address(this)) {
            return address(0);
        }
        return referrer;
    }

    /// @dev Forwards native `HYPE` to `recipient`, reverting `NativeTransferFailed` on failure.
    function _sendNative(address recipient, uint256 amount) internal {
        // Always forwards swap proceeds strictly to `msg.sender` under `nonReentrant`.
        // forge-lint: disable-next-line(arbitrary-send-eth)
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert PourErrors.NativeTransferFailed();
    }

    /// @dev Ensures a required protocol dependency address is non-zero and holds deployed bytecode.
    function _requireContract(address target) internal view {
        if (target == address(0) || target.code.length == 0) revert PourErrors.ZeroAddress();
    }
}
