import { type Address, type Hex, getAddress } from 'viem';
import { type QuoteAssetClipConfig, applySlippageBps } from './dividendLoop.js';

export interface ReferralBucketTarget {
  readonly referrer: Address;
  readonly quoteAsset: Address;
}

export interface TokenBuybackCandidate {
  readonly token: Address;
  readonly quoteAsset: Address;
}

export interface HookLoopGateway {
  getPendingProtocolFees(quoteAsset: Address): Promise<{ readonly proto: bigint; readonly treasury: bigint }>;
  getPendingArenaPot(epoch: bigint): Promise<bigint>;
  getPendingPoolCreatorFees(poolId: Hex): Promise<bigint>;
  getPendingReferralFees(referrer: Address, quoteAsset: Address): Promise<bigint>;
  getTokenBuybackState(token: Address, quoteAsset: Address): Promise<{
    readonly pending: bigint;
    readonly lastBuybackAt: number;
  }>;
  getQuoteAssetConfig(quoteAsset: Address): Promise<QuoteAssetClipConfig | null>;
  quoteTokenBuybackOut(params: {
    readonly token: Address;
    readonly quoteAsset: Address;
    readonly clipAmount: bigint;
  }): Promise<bigint>;
  sendFlushProtocolFees(quoteAsset: Address): Promise<Hex>;
  sendFlushArenaPot(epoch: bigint): Promise<Hex>;
  sendFlushPoolCreatorFees(poolId: Hex): Promise<Hex>;
  sendFlushReferralFees(referrer: Address, quoteAsset: Address): Promise<Hex>;
  sendExecuteTokenBuybackBurn(params: {
    readonly token: Address;
    readonly clipAmount: bigint;
    readonly minTokenOut: bigint;
    readonly deadline: bigint;
  }): Promise<Hex>;
}

export interface HookLoopOptions {
  readonly gateway: HookLoopGateway;
  readonly quoteAssets: readonly Address[];
  readonly arenaEpochs: readonly bigint[];
  readonly poolIds: readonly Hex[];
  readonly referralTargets: readonly ReferralBucketTarget[];
  readonly buybackCandidates: readonly TokenBuybackCandidate[];
  readonly minFlushWei: bigint;
  readonly slippageBps: number;
  readonly txDeadlineSeconds: number;
  readonly dryRun: boolean;
  readonly now?: () => number;
}

export interface HookActionReport {
  readonly kind: 'flush_protocol' | 'flush_arena' | 'flush_creator' | 'flush_referral' | 'token_buyback';
  readonly target: string;
  readonly status: 'executed' | 'dry_run' | 'skipped' | 'failed';
  readonly amount?: bigint;
  readonly minOut?: bigint;
  readonly txHash?: Hex;
  readonly reason?: string;
}

/** Flushes all O(1) ERC-6909 fee buckets on `LaunchHook` and executes clipped Mode D / winner token buyback-burns. */
export async function runHookLoop(options: HookLoopOptions): Promise<readonly HookActionReport[]> {
  const nowSeconds = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const reports: HookActionReport[] = [];

  // 1. Protocol & treasury ERC-6909 buckets
  for (const rawAsset of options.quoteAssets) {
    const asset = getAddress(rawAsset);
    try {
      const { proto, treasury } = await options.gateway.getPendingProtocolFees(asset);
      const total = proto + treasury;
      if (total < options.minFlushWei || total <= 0n) {
        reports.push({ kind: 'flush_protocol', target: asset, status: 'skipped', amount: total, reason: 'below_threshold' });
        continue;
      }
      if (options.dryRun) {
        reports.push({ kind: 'flush_protocol', target: asset, status: 'dry_run', amount: total });
        continue;
      }
      const txHash = await options.gateway.sendFlushProtocolFees(asset);
      reports.push({ kind: 'flush_protocol', target: asset, status: 'executed', amount: total, txHash });
    } catch (error: unknown) {
      reports.push({
        kind: 'flush_protocol',
        target: asset,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 2. Daily Arena epoch pot ERC-6909 buckets
  for (const epoch of options.arenaEpochs) {
    const target = epoch.toString();
    try {
      const pending = await options.gateway.getPendingArenaPot(epoch);
      if (pending < options.minFlushWei || pending <= 0n) {
        reports.push({ kind: 'flush_arena', target, status: 'skipped', amount: pending, reason: 'below_threshold' });
        continue;
      }
      if (options.dryRun) {
        reports.push({ kind: 'flush_arena', target, status: 'dry_run', amount: pending });
        continue;
      }
      const txHash = await options.gateway.sendFlushArenaPot(epoch);
      reports.push({ kind: 'flush_arena', target, status: 'executed', amount: pending, txHash });
    } catch (error: unknown) {
      reports.push({
        kind: 'flush_arena',
        target,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 3. Per-pool creator fee ERC-6909 buckets
  for (const poolId of options.poolIds) {
    const target = poolId.toLowerCase() as Hex;
    try {
      const pending = await options.gateway.getPendingPoolCreatorFees(target);
      if (pending < options.minFlushWei || pending <= 0n) {
        reports.push({ kind: 'flush_creator', target, status: 'skipped', amount: pending, reason: 'below_threshold' });
        continue;
      }
      if (options.dryRun) {
        reports.push({ kind: 'flush_creator', target, status: 'dry_run', amount: pending });
        continue;
      }
      const txHash = await options.gateway.sendFlushPoolCreatorFees(target);
      reports.push({ kind: 'flush_creator', target, status: 'executed', amount: pending, txHash });
    } catch (error: unknown) {
      reports.push({
        kind: 'flush_creator',
        target,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 4. Per-(referrer, quoteAsset) ERC-6909 buckets
  for (const refTarget of options.referralTargets) {
    const referrer = getAddress(refTarget.referrer);
    const quoteAsset = getAddress(refTarget.quoteAsset);
    const target = `${referrer}:${quoteAsset}`;
    try {
      const pending = await options.gateway.getPendingReferralFees(referrer, quoteAsset);
      if (pending < options.minFlushWei || pending <= 0n) {
        reports.push({ kind: 'flush_referral', target, status: 'skipped', amount: pending, reason: 'below_threshold' });
        continue;
      }
      if (options.dryRun) {
        reports.push({ kind: 'flush_referral', target, status: 'dry_run', amount: pending });
        continue;
      }
      const txHash = await options.gateway.sendFlushReferralFees(referrer, quoteAsset);
      reports.push({ kind: 'flush_referral', target, status: 'executed', amount: pending, txHash });
    } catch (error: unknown) {
      reports.push({
        kind: 'flush_referral',
        target,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 5. Mode D & Daily Arena winner clipped token buyback-and-burn
  for (const candidate of options.buybackCandidates) {
    const token = getAddress(candidate.token);
    const quoteAsset = getAddress(candidate.quoteAsset);
    try {
      const [{ pending, lastBuybackAt }, quoteCfg] = await Promise.all([
        options.gateway.getTokenBuybackState(token, quoteAsset),
        options.gateway.getQuoteAssetConfig(quoteAsset),
      ]);

      if (!quoteCfg || quoteCfg.maxClipQuote <= 0n) {
        reports.push({ kind: 'token_buyback', target: token, status: 'skipped', reason: 'invalid_clip_config' });
        continue;
      }
      if (pending <= 0n || pending < quoteCfg.minConvertAmount) {
        reports.push({ kind: 'token_buyback', target: token, status: 'skipped', amount: pending, reason: 'below_min_convert' });
        continue;
      }
      if (
        lastBuybackAt !== 0 &&
        quoteCfg.cooldownSeconds > 0 &&
        nowSeconds < lastBuybackAt + quoteCfg.cooldownSeconds
      ) {
        reports.push({ kind: 'token_buyback', target: token, status: 'skipped', amount: pending, reason: 'cooldown_active' });
        continue;
      }

      const clipAmount = pending > quoteCfg.maxClipQuote ? quoteCfg.maxClipQuote : pending;
      const expectedOut = await options.gateway.quoteTokenBuybackOut({ token, quoteAsset, clipAmount });
      const minTokenOut = applySlippageBps(expectedOut, options.slippageBps);
      if (minTokenOut <= 0n) {
        reports.push({ kind: 'token_buyback', target: token, status: 'skipped', amount: clipAmount, reason: 'zero_min_out' });
        continue;
      }

      if (options.dryRun) {
        reports.push({ kind: 'token_buyback', target: token, status: 'dry_run', amount: clipAmount, minOut: minTokenOut });
        continue;
      }

      const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);
      const txHash = await options.gateway.sendExecuteTokenBuybackBurn({
        token,
        clipAmount,
        minTokenOut,
        deadline,
      });
      reports.push({
        kind: 'token_buyback',
        target: token,
        status: 'executed',
        amount: clipAmount,
        minOut: minTokenOut,
        txHash,
      });
    } catch (error: unknown) {
      reports.push({
        kind: 'token_buyback',
        target: token,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return reports;
}
