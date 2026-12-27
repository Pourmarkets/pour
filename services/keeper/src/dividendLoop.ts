import { BPS_DENOMINATOR } from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { formatKeeperError } from './errors.js';

export const EMERGENCY_STALL_WINDOW_SECONDS = 86_400; // 24h matching HardAssetDividendVault.EMERGENCY_STALL_WINDOW
const RATE_PRECISION = 10n ** 18n;
const READ_CHUNK_SIZE = 25;

export interface DividendTokenOnChainState {
  readonly token: Address;
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly eligibleSupply: bigint;
  readonly pendingQuote: bigint;
  readonly lastConvertAt: number;
  readonly firstPendingSince: number;
  readonly registered: boolean;
}

export interface QuoteAssetClipConfig {
  readonly minConvertAmount: bigint;
  readonly maxClipQuote: bigint;
  readonly cooldownSeconds: number;
  readonly maxImpactBps: number;
}

export interface FillerPairQuoteState {
  readonly rewardPerQuoteE18: bigint;
  readonly updatedAt: number;
  readonly maxAge: number;
  readonly spreadBps: number;
  readonly minRateE18: bigint;
  readonly maxRateE18: bigint;
  readonly inventoryBalance: bigint;
}

export interface PairRouteInfo {
  readonly venue: number;
  readonly maxClipQuote: bigint;
}

export interface DividendLoopGateway {
  getTokenState(token: Address): Promise<DividendTokenOnChainState | null>;
  getQuoteAssetConfig(quoteAsset: Address): Promise<QuoteAssetClipConfig | null>;
  getPairRoute?(quoteAsset: Address, rewardAsset: Address): Promise<PairRouteInfo | null>;
  getFillerQuoteState(quoteAsset: Address, rewardAsset: Address): Promise<FillerPairQuoteState | null>;
  quoteDexSwap(params: {
    readonly quoteAsset: Address;
    readonly rewardAsset: Address;
    readonly clipAmount: bigint;
  }): Promise<bigint>;
  sendConvertAndDistribute(params: {
    readonly token: Address;
    readonly clipAmount: bigint;
    readonly minRewardOut: bigint;
    readonly deadline: bigint;
  }): Promise<Hex>;
  sendEmergencyConvertWithTwap(token: Address): Promise<Hex>;
}

export interface DividendLoopOptions {
  readonly gateway: DividendLoopGateway;
  readonly candidateTokens: readonly Address[];
  readonly slippageBps: number;
  readonly txDeadlineSeconds: number;
  readonly dryRun: boolean;
  readonly enableEmergencyFallback?: boolean;
  readonly now?: () => number;
}

export interface DividendActionReport {
  readonly token: Address;
  readonly action:
    | 'converted'
    | 'dry_run_convert'
    | 'emergency_converted'
    | 'dry_run_emergency'
    | 'skipped_unregistered'
    | 'skipped_zero_eligible_supply'
    | 'skipped_below_min_convert'
    | 'skipped_cooldown'
    | 'skipped_invalid_clip_config'
    | 'skipped_zero_min_out'
    | 'failed';
  readonly clipAmount?: bigint;
  readonly minRewardOut?: bigint;
  readonly txHash?: Hex;
  readonly error?: string;
}

/** Computes exact expected reward output matching `HardAssetFiller.fillQuoteToAsset`. */
export function computeFillerRewardOut(
  quoteIn: bigint,
  filler: FillerPairQuoteState,
  nowSeconds: number,
): bigint {
  if (quoteIn <= 0n || filler.rewardPerQuoteE18 <= 0n) return 0n;
  if (nowSeconds > filler.updatedAt + filler.maxAge) return 0n;
  if (
    filler.minRateE18 !== 0n &&
    (filler.rewardPerQuoteE18 < filler.minRateE18 || filler.rewardPerQuoteE18 > filler.maxRateE18)
  ) {
    return 0n;
  }
  if (filler.spreadBps < 0 || BigInt(filler.spreadBps) >= BPS_DENOMINATOR) return 0n;

  const netFactor = BPS_DENOMINATOR - BigInt(filler.spreadBps);
  const rewardOut = (quoteIn * filler.rewardPerQuoteE18 * netFactor) / (RATE_PRECISION * BPS_DENOMINATOR);
  if (rewardOut <= 0n || filler.inventoryBalance < rewardOut) {
    return 0n;
  }
  return rewardOut;
}

/** Applies slippage haircut (`slippageBps`) while never rounding a positive quote down without rejecting `0n`. */
export function applySlippageBps(expectedOut: bigint, slippageBps: number): bigint {
  if (expectedOut <= 0n) return 0n;
  if (slippageBps <= 0 || slippageBps >= Number(BPS_DENOMINATOR)) {
    throw new RangeError('slippageBps must be strictly between 0 and 10000');
  }
  return (expectedOut * (BPS_DENOMINATOR - BigInt(slippageBps))) / BPS_DENOMINATOR;
}

/** Executes clipped hard-asset dividend conversions across candidate tokens with DEX vs Filler best-execution. */
export async function runDividendLoop(options: DividendLoopOptions): Promise<readonly DividendActionReport[]> {
  const nowSeconds = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const reports: DividendActionReport[] = [];

  for (let i = 0; i < options.candidateTokens.length; i += READ_CHUNK_SIZE) {
    const chunk = options.candidateTokens.slice(i, i + READ_CHUNK_SIZE).map((raw) => getAddress(raw));
    const stateResults = await Promise.allSettled(chunk.map((token) => options.gateway.getTokenState(token)));

    // Batch config/route reads across all eligible tokens in the chunk so Viem collapses them via Multicall3
    const configPromises = stateResults.map((res) => {
      if (res.status !== 'fulfilled' || !res.value || !res.value.registered || res.value.eligibleSupply <= 0n) {
        return Promise.resolve(null);
      }
      const state = res.value;
      const sameAsset = getAddress(state.rewardAsset) === getAddress(state.quoteAsset);
      return Promise.all([
        options.gateway.getQuoteAssetConfig(state.quoteAsset),
        sameAsset ? Promise.resolve(null) : options.gateway.getQuoteAssetConfig(state.rewardAsset),
        sameAsset || !options.gateway.getPairRoute
          ? Promise.resolve(null)
          : options.gateway.getPairRoute(state.quoteAsset, state.rewardAsset).catch(() => null),
      ]);
    });
    const configResults = await Promise.allSettled(configPromises);

    for (let j = 0; j < chunk.length; j += 1) {
      const token = chunk[j]!;
      const stateRes = stateResults[j]!;
      if (stateRes.status === 'rejected') {
        reports.push({
          token,
          action: 'failed',
          error: formatKeeperError(stateRes.reason),
        });
        continue;
      }

      let pendingClipAmount: bigint | undefined;
      try {
        const state = stateRes.value;
        if (!state || !state.registered) {
          reports.push({ token, action: 'skipped_unregistered' });
          continue;
        }

        if (state.eligibleSupply <= 0n) {
          reports.push({ token, action: 'skipped_zero_eligible_supply' });
          continue;
        }

        const cfgRes = configResults[j]!;
        if (cfgRes.status === 'rejected') {
          throw cfgRes.reason;
        }
        const [quoteCfg, rewardCfg, pairRoute] = cfgRes.value!;
        const sameAsset = getAddress(state.rewardAsset) === getAddress(state.quoteAsset);
        const effectiveRewardCfg = rewardCfg ?? quoteCfg;
        const effectiveMaxClip =
          quoteCfg && pairRoute && pairRoute.maxClipQuote > 0n && pairRoute.maxClipQuote < quoteCfg.maxClipQuote
            ? pairRoute.maxClipQuote
            : (quoteCfg?.maxClipQuote ?? 0n);

        // Matches HardAssetDividendVault._validateClip (min(quoteCfg.maxClipQuote, route.maxClipQuote)) + rewardAsset cooldown
        if (
          !quoteCfg ||
          quoteCfg.minConvertAmount <= 0n ||
          effectiveMaxClip <= 0n ||
          effectiveMaxClip < quoteCfg.minConvertAmount
        ) {
          reports.push({ token, action: 'skipped_invalid_clip_config' });
          continue;
        }

        if (state.pendingQuote <= 0n || state.pendingQuote < quoteCfg.minConvertAmount) {
          reports.push({ token, action: 'skipped_below_min_convert' });
          continue;
        }

        const cooldownSeconds = effectiveRewardCfg?.cooldownSeconds ?? 0;
        if (
          state.lastConvertAt !== 0 &&
          cooldownSeconds > 0 &&
          nowSeconds < state.lastConvertAt + cooldownSeconds
        ) {
          reports.push({ token, action: 'skipped_cooldown' });
          continue;
        }

        const clipAmount = state.pendingQuote > effectiveMaxClip ? effectiveMaxClip : state.pendingQuote;
        pendingClipAmount = clipAmount;
        const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);

        let minRewardOut = 0n;

        if (sameAsset) {
          // Direct pass-through: quote asset IS the dividend reward asset (no swap needed)
          minRewardOut = clipAmount;
        } else if (pairRoute !== null) {
          // Follow the on-chain AssetRegistry route venue strictly (no manual filler selection or silent fallback).
          if (pairRoute.venue === 2 || pairRoute.venue === 1) {
            const dexOut = await options.gateway
              .quoteDexSwap({
                quoteAsset: state.quoteAsset,
                rewardAsset: state.rewardAsset,
                clipAmount,
              })
              .catch(() => 0n);
            minRewardOut = applySlippageBps(dexOut, options.slippageBps);
          } else {
            const fillerState =
              state.rewardAsset !== zeroAddress
                ? await options.gateway.getFillerQuoteState(state.quoteAsset, state.rewardAsset).catch(() => null)
                : null;
            const fillerOut = fillerState ? computeFillerRewardOut(clipAmount, fillerState, nowSeconds) : 0n;
            minRewardOut = applySlippageBps(fillerOut, options.slippageBps);
          }
        } else {
          // Fallback when gateway does not expose getPairRoute: quote DEX first, else filler.
          const dexOut = await options.gateway
            .quoteDexSwap({
              quoteAsset: state.quoteAsset,
              rewardAsset: state.rewardAsset,
              clipAmount,
            })
            .catch(() => 0n);
          const dexMinOut = applySlippageBps(dexOut, options.slippageBps);
          if (dexMinOut > 0n) {
            minRewardOut = dexMinOut;
          } else if (state.rewardAsset !== zeroAddress) {
            const fillerState = await options.gateway
              .getFillerQuoteState(state.quoteAsset, state.rewardAsset)
              .catch(() => null);
            const fillerOut = fillerState ? computeFillerRewardOut(clipAmount, fillerState, nowSeconds) : 0n;
            minRewardOut = applySlippageBps(fillerOut, options.slippageBps);
          }
        }

        if (minRewardOut <= 0n) {
          const stallReady =
            options.enableEmergencyFallback === true &&
            state.firstPendingSince > 0 &&
            nowSeconds >= state.firstPendingSince + EMERGENCY_STALL_WINDOW_SECONDS;

          if (stallReady) {
            if (options.dryRun) {
              reports.push({ token, action: 'dry_run_emergency', clipAmount });
            } else {
              const txHash = await options.gateway.sendEmergencyConvertWithTwap(token);
              reports.push({ token, action: 'emergency_converted', clipAmount, txHash });
            }
            continue;
          }

          reports.push({ token, action: 'skipped_zero_min_out', clipAmount });
          continue;
        }

        if (options.dryRun) {
          reports.push({
            token,
            action: 'dry_run_convert',
            clipAmount,
            minRewardOut,
          });
          continue;
        }

        const txHash = await options.gateway.sendConvertAndDistribute({
          token,
          clipAmount,
          minRewardOut,
          deadline,
        });

        reports.push({
          token,
          action: 'converted',
          clipAmount,
          minRewardOut,
          txHash,
        });
      } catch (error: unknown) {
        reports.push({
          token,
          action: 'failed',
          ...(pendingClipAmount !== undefined ? { clipAmount: pendingClipAmount } : {}),
          error: formatKeeperError(error),
        });
      }
    }
  }

  return reports;
}
