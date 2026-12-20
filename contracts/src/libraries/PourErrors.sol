// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title PourErrors
/// @notice Canonical custom errors shared across the POUR protocol contracts.
library PourErrors {
    /*//////////////////////////////////////////////////////////////
                         ACCESS & LIFECYCLE
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when the caller is not authorized to perform the action.
    error Unauthorized();

    /// @notice Thrown when a required address argument is the zero address.
    error ZeroAddress();

    /// @notice Thrown when a required numeric amount is zero.
    error ZeroAmount();

    /// @notice Thrown when a requested clip or debit exceeds the accrued pending balance.
    error ExceedsPending();

    /// @notice Thrown when `msg.value` does not match the required native `HYPE` payment (or is non-zero for ERC-20).
    error ValueMismatch();

    /// @notice Thrown when a one-time initializer or wiring setter has already been executed.
    error AlreadyInitialized();

    /// @notice Thrown when attempting to mutate a permanently locked configuration.
    error ConfigLocked();

    /*//////////////////////////////////////////////////////////////
                      FEE & REGISTRY VALIDATION
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when a pool fee tier is outside the allowed set (100, 200, 300, or 500 bps).
    error InvalidFeeTier();

    /// @notice Thrown when attempting to increase a pool's fee tier after launch.
    error CannotRaiseFee();

    /// @notice Thrown when attempting to change a pool's fee after it has been permanently locked.
    error FeeLocked();

    /// @notice Thrown when an asset price impact cap exceeds the protocol maximum (300 bps).
    error InvalidImpactCap();

    /// @notice Thrown when clip sizing bounds (`minConvertAmount` / `maxClipQuote`) are invalid.
    error InvalidClipConfig();

    /// @notice Thrown when an asset is not enabled as a direct launch quote currency.
    error AssetNotQuoteEnabled();

    /// @notice Thrown when an asset is not enabled as a hard-asset dividend reward currency.
    error AssetNotRewardEnabled();

    /// @notice Thrown when a pair route is malformed, targets a hooked/uninitialized/empty V4 pool, or has disconnected hops.
    error InvalidRoute();

    /// @notice Thrown when a Uniswap V3 TWAP pool has insufficient oracle observation cardinality.
    error InsufficientTwapCardinality();

    /*//////////////////////////////////////////////////////////////
                      VANITY MINING & SIGNATURES
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when a predicted clone address does not end with the required vanity suffix.
    error InvalidVanitySuffix();

    /// @notice Thrown when a vanity deployment salt has already been consumed.
    error SaltAlreadyUsed();

    /// @notice Thrown when an EIP-712 signature fails verification or recovers the wrong signer.
    error InvalidSignature();

    /// @notice Thrown when a signed authorization has passed its deadline.
    error SignatureExpired();

    /// @notice Thrown when a signature deadline exceeds the allowed lookahead window.
    error DeadlineTooFar();

    /*//////////////////////////////////////////////////////////////
                      SOCIAL HANDLE ESCROW
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when an X handle hash is already permanently bound to a wallet.
    error HandleAlreadyBound();

    /// @notice Thrown when claiming fees for an X handle hash that has not been bound yet.
    error HandleNotBound();

    /// @notice Thrown when attempting to burn unclaimed social fees before the 60-day expiry.
    error ExpiryNotReached();

    /// @notice Thrown when a claim or distribution has zero claimable balance.
    error NothingToClaim();

    /*//////////////////////////////////////////////////////////////
                   FILLER, DIVIDENDS & EXECUTION
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when a conversion clip exceeds the configured `maxClipQuote` limit.
    error ExceedsMaxClip();

    /// @notice Thrown when a conversion or execution is attempted before its cooldown elapses.
    error CooldownActive();

    /// @notice Thrown when dividend distribution has no eligible non-excluded token supply.
    error ZeroEligibleSupply();

    /// @notice Thrown when swap or conversion output falls below the caller's minimum bound.
    error SlippageExceeded();

    /// @notice Thrown when an atomic developer buy exceeds the 10% supply cap.
    error DevBuyExceedsCap();

    /// @notice Thrown when a CTO launch references an unverified Montra origin token.
    error InvalidMontraOrigin();

    /// @notice Thrown when a Montra origin token has already been claimed for a CTO launch.
    error CtoAlreadyClaimed();

    /// @notice Thrown when team/CTO split recipients are empty, exceed 5 entries, or do not sum to 10,000 bps.
    error InvalidSplitBps();

    /// @notice Thrown when a CTO split list contains duplicates, non-empty entries on modes 0-3, or targets the current creator.
    error InvalidTeamSplit();

    /// @notice Thrown when a pool references an unsupported vault routing mode.
    error InvalidVaultMode();

    /// @notice Thrown when proposing a native CTO takeover before the 7-day minimum token age elapses.
    error CtoTooEarly();

    /// @notice Thrown when proposing a native CTO takeover during the 14-day post-veto cooldown window.
    error CtoVetoCooldownActive();

    /// @notice Thrown when proposing a native CTO takeover on a pool that already has an active proposal.
    error CtoAlreadyPending();

    /// @notice Thrown when vetoing, cancelling, or executing a native CTO takeover with no active proposal.
    error NoPendingCto();

    /// @notice Thrown when the global cap of active native CTO proposals has been reached.
    error CtoProposalLimitReached();

    /// @notice Thrown when attempting to execute a timelocked action before its execution timestamp.
    error TimelockNotElapsed();

    /*//////////////////////////////////////////////////////////////
                           DAILY ARENA
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when attempting to propose or finalize an epoch that has not ended yet.
    error EpochNotEnded();

    /// @notice Thrown when submitting a challenge after the 15-minute challenge window closed.
    error ChallengeWindowClosed();

    /// @notice Thrown when finalizing an epoch while the 15-minute challenge window is still active.
    error ChallengeWindowActive();

    /// @notice Thrown when acting on an arena epoch that has already been finalized.
    error EpochAlreadyFinalized();

    /// @notice Thrown when a challenger's candidate score does not strictly beat the current leader.
    error ScoreNotHigher();

    /// @notice Thrown when an arena candidate fails on-chain eligibility requirements.
    error IneligibleCandidate();

    /// @notice Thrown when an arena asset conversion clip is below the configured minimum HYPE batch threshold.
    error BatchBelowMinimum();

    /// @notice Thrown when estimated conversion gas exceeds the configured maximum share of converted HYPE value.
    error GasCostTooHigh();

    /*//////////////////////////////////////////////////////////////
                       HOOK, POOL & TRANSFERS
    //////////////////////////////////////////////////////////////*/

    /// @notice Thrown when a swap or callback targets a pool not registered through `LaunchFactory`.
    error PoolNotAuthorized();

    /// @notice Thrown when attempting to initialize a pool directly on `PoolManager` bypassing `LaunchFactory`.
    error DirectPoolInitForbidden();

    /// @notice Thrown when an emergency TWAP fallback is invoked before the 24-hour threshold.
    error EmergencyNotReady();

    /// @notice Thrown when a V4-routed dividend asset lacks stocked, fresh filler liquidity for emergency conversion.
    error EmergencyFallbackUnavailable();

    /// @notice Thrown when pool or swap liquidity is insufficient to satisfy the operation.
    error InsufficientLiquidity();

    /// @notice Thrown when a low-level native `HYPE` transfer fails.
    error NativeTransferFailed();
}
