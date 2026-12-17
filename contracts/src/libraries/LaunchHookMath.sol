// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @title LaunchHookMath
/// @notice Pure fee-curve, split-accounting, and referrer-decoding helpers shared by `LaunchHook`.
library LaunchHookMath {
    /// @dev Basis points denominator (`100%`).
    uint16 internal constant BPS_DENOMINATOR = 10_000;

    /// @dev Flat protocol fee charged on every swap in basis points (`0.40%`).
    uint16 internal constant PROTOCOL_FEE_BPS = 40;

    /// @dev Portion of `PROTOCOL_FEE_BPS` routed to instant on-chain referral kickbacks (`25%` of protocol fee).
    uint16 internal constant REFERRAL_BPS = 10;

    /// @dev Portion of `PROTOCOL_FEE_BPS` routed to the daily native `HYPE` arena (`15%` of protocol fee).
    uint16 internal constant ARENA_BPS = 6;

    /// @dev Portion of `PROTOCOL_FEE_BPS` routed to the protocol treasury (`25%` of protocol fee).
    uint16 internal constant TREASURY_BPS = 10;

    /// @dev Initial anti-sniper buy fee in basis points at `t = 0` (`99%`).
    uint16 internal constant SNIPER_START_FEE_BPS = 9900;

    /// @dev Linear anti-sniper decay window in seconds (15 minutes).
    uint256 internal constant SNIPER_DECAY_DURATION = 900;

    /// @dev Fixed `POUR_SPLIT` creator-fee shares in basis points (sum == `BPS_DENOMINATOR`).
    uint16 internal constant POUR_SPLIT_BURN_BPS = 5000;
    uint16 internal constant POUR_SPLIT_DIVIDEND_BPS = 2000;
    uint16 internal constant POUR_SPLIT_MARKETING_BPS = 1500;
    uint16 internal constant POUR_SPLIT_TREASURY_BPS = 1500;

    /// @dev Computed exact wei split of a swap fee across every protocol, sniper, and creator destination.
    struct FeeSplits {
        uint256 protocolFee;
        uint256 sniperExcess;
        uint256 creatorFee;
        uint256 treasuryCut;
        uint256 actualRefCut;
        uint256 arenaTotal;
        uint256 pourCut;
    }

    /// @dev Computes the effective swap fee in basis points, applying linear anti-sniper decay on early buys.
    function effectiveFeeBps(
        uint16 baseFee,
        bool isBuyingMeme,
        bool antiSniperEnabled,
        bool bypassActive,
        uint40 launchedAt,
        uint256 currentTimestamp
    ) internal pure returns (uint16) {
        if (!isBuyingMeme || !antiSniperEnabled || bypassActive) {
            return baseFee;
        }

        uint256 decayEnd = uint256(launchedAt) + SNIPER_DECAY_DURATION;
        if (currentTimestamp >= decayEnd) {
            return baseFee;
        }

        uint256 remaining = decayEnd - currentTimestamp;
        uint256 excessBps = ((uint256(SNIPER_START_FEE_BPS - baseFee)) * remaining) / SNIPER_DECAY_DURATION;
        // `excessBps <= SNIPER_START_FEE_BPS - baseFee <= 9900`, so `uint16` cannot truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        return baseFee + uint16(excessBps);
    }

    /// @dev Computes `totalFee` and `grossQuoteVolume` from the absolute quote amount and swap direction.
    function computeSwapFee(uint256 absQuote, uint16 feeBps, bool isExactIn)
        internal
        pure
        returns (uint256 totalFee, uint256 grossQuoteVolume)
    {
        totalFee = isExactIn
            ? FullMath.mulDivRoundingUp(absQuote, feeBps, BPS_DENOMINATOR)
            : FullMath.mulDivRoundingUp(absQuote, feeBps, BPS_DENOMINATOR - feeBps);
        grossQuoteVolume = isExactIn ? absQuote : absQuote + totalFee;
    }

    /// @dev Computes exact wei-conserving fee splits across protocol, sniper excess, and creator destinations.
    function computeSplits(uint256 totalFee, uint16 effFeeBps, uint16 baseFeeBps, bool isNativeHype, address referrer)
        internal
        pure
        returns (FeeSplits memory s)
    {
        uint256 baseFee = effFeeBps > baseFeeBps ? FullMath.mulDiv(totalFee, baseFeeBps, effFeeBps) : totalFee;
        s.sniperExcess = totalFee - baseFee;
        s.protocolFee = FullMath.mulDiv(baseFee, PROTOCOL_FEE_BPS, baseFeeBps);
        s.creatorFee = baseFee - s.protocolFee;

        s.treasuryCut = (s.protocolFee * TREASURY_BPS) / PROTOCOL_FEE_BPS;
        uint256 refShare = (s.protocolFee * REFERRAL_BPS) / PROTOCOL_FEE_BPS;
        uint256 arenaShare = (s.protocolFee * ARENA_BPS) / PROTOCOL_FEE_BPS;
        s.pourCut = s.protocolFee - s.treasuryCut - refShare - arenaShare;

        if (referrer != address(0)) {
            s.actualRefCut = refShare;
        } else if (isNativeHype) {
            uint256 unrefArena = refShare / 2;
            s.arenaTotal += unrefArena;
            s.pourCut += refShare - unrefArena;
        } else {
            s.pourCut += refShare;
        }

        if (isNativeHype) {
            s.arenaTotal += arenaShare;
        } else {
            s.pourCut += arenaShare;
        }

        if (s.sniperExcess > 0) {
            if (isNativeHype) {
                uint256 sniperArena = s.sniperExcess / 2;
                s.arenaTotal += sniperArena;
                s.pourCut += s.sniperExcess - sniperArena;
            } else {
                s.pourCut += s.sniperExcess;
            }
        }
    }

    /// @dev Safely decodes `(referrer, payer)` from `hookData` using only authenticated sender/calldata context.
    ///      When `sender == authorizedRouter` and `hookData.length == 64`, reads `(referrer, payer)` encoded by
    ///      `ZapRouter` so smart wallets and ERC-4337 accounts earn Daily Arena credit; otherwise uses `sender` as
    ///      `payer` and accepts an optional 32-byte `referrer`. Always strips self-referrals against both `payer` and `sender`.
    function decodeSwapParties(bytes calldata hookData, address sender, address authorizedRouter)
        internal
        pure
        returns (address referrer, address payer)
    {
        if (authorizedRouter != address(0) && sender == authorizedRouter && hookData.length == 64) {
            uint256 w0;
            uint256 w1;
            assembly ("memory-safe") {
                w0 := calldataload(hookData.offset)
                w1 := calldataload(add(hookData.offset, 32))
            }
            if ((w0 >> 160) == 0) {
                // Upper 96 bits were verified zero on the line above, so `uint160` cast is lossless.
                // forge-lint: disable-next-line(unsafe-typecast)
                referrer = address(uint160(w0));
            }
            if ((w1 >> 160) == 0) {
                // Upper 96 bits were verified zero on the line above, so `uint160` cast is lossless.
                // forge-lint: disable-next-line(unsafe-typecast)
                payer = address(uint160(w1));
            }
            if (payer == address(0)) {
                payer = sender;
            }
        } else {
            payer = sender;
            if (hookData.length == 32) {
                uint256 word;
                assembly ("memory-safe") {
                    word := calldataload(hookData.offset)
                }
                if ((word >> 160) == 0) {
                    // Upper 96 bits were verified zero on the line above, so `uint160` cast is lossless.
                    // forge-lint: disable-next-line(unsafe-typecast)
                    referrer = address(uint160(word));
                }
            }
        }

        if (referrer == payer || referrer == sender) {
            referrer = address(0);
        }
    }
}
