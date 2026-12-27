import { ELYSIUM_ADDRESSES, HARD_ASSET_CATALOG } from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { type QuoteAssetClipConfig, applySlippageBps } from './dividendLoop.js';
import { formatKeeperError } from './errors.js';

export const DEFAULT_MIN_PUSH_HYPE_WEI = 50_000_000_000_000_000n; // 0.05 HYPE
export const DEFAULT_PUSH_MAX_GAS_SHARE_BPS = 500; // 5%
export const DEFAULT_ESTIMATED_PUSH_TEAM_FEES_GAS = 90_000n;
const BPS_DENOMINATOR = 10_000n;
const READ_CHUNK_SIZE = 25;

const ASSET_DECIMALS_BY_ADDRESS: ReadonlyMap<Address, number> = new Map(
  HARD_ASSET_CATALOG.map((asset) => [getAddress(asset.address), asset.decimals]),
);

/** Scales an 18-decimal flush threshold down to `assetAddress`'s native decimals (clamped to >= 1n). */
export function scaleMinFlushForAsset(minFlushWei18: bigint, assetAddress: Address): bigint {
  if (minFlushWei18 <= 0n) return 0n;
  const decimals = ASSET_DECIMALS_BY_ADDRESS.get(getAddress(assetAddress)) ?? 18;
  if (decimals >= 18) return minFlushWei18;
  const scaled = minFlushWei18 / 10n ** BigInt(18 - decimals);
  return scaled > 0n ? scaled : 1n;
}

export type PoolCreatorTarget = Hex | { readonly poolId: Hex; readonly quoteAsset: Address };

export interface ReferralBucketTarget {
  readonly referrer: Address;
  readonly quoteAsset: Address;
}

export interface TokenBuybackCandidate {
  readonly token: Address;
  readonly quoteAsset: Address;
}

export interface SplitPoolTarget {
  readonly poolId: Hex;
  readonly quoteAsset: Address;
}

export interface TeamFeePushTarget {
  readonly account: Address;
  readonly asset: Address;
}

export interface HookLoopGateway {
  getPendingProtocolFees(quoteAsset: Address): Promise<{ readonly pour: bigint; readonly treasury: bigint }>;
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
  getTeamFeePushTargets?(
    splitPools: readonly SplitPoolTarget[],
    quoteAssets: readonly Address[],
  ): Promise<readonly TeamFeePushTarget[]>;
  getTeamClaimable?(account: Address, asset: Address): Promise<bigint>;
  quoteSafeAssetValueHype?(asset: Address, amount: bigint): Promise<bigint>;
  getGasPrice?(): Promise<bigint>;
  estimatePushTeamFeesGas?(account: Address, asset: Address): Promise<bigint>;
  sendPushTeamFees?(account: Address, asset: Address): Promise<Hex>;
}

export interface HookLoopOptions {
  readonly gateway: HookLoopGateway;
  readonly quoteAssets: readonly Address[];
  readonly arenaEpochs: readonly bigint[];
  readonly poolIds: readonly PoolCreatorTarget[];
  readonly referralTargets: readonly ReferralBucketTarget[];
  readonly buybackCandidates: readonly TokenBuybackCandidate[];
  readonly splitPools?: readonly SplitPoolTarget[];
  readonly teamFeePushTargets?: readonly TeamFeePushTarget[];
  readonly supportsAutoPushTeamFees?: boolean;
  readonly minPushHypeWei?: bigint;
  readonly minFlushWei: bigint;
  readonly slippageBps: number;
  readonly txDeadlineSeconds: number;
  readonly dryRun: boolean;
  readonly now?: () => number;
}

export interface HookActionReport {
  readonly kind:
    | 'flush_protocol'
    | 'flush_arena'
    | 'flush_creator'
    | 'flush_referral'
    | 'token_buyback'
    | 'push_team_fees';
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
  for (let i = 0; i < options.quoteAssets.length; i += READ_CHUNK_SIZE) {
    const chunk = options.quoteAssets.slice(i, i + READ_CHUNK_SIZE).map((raw) => getAddress(raw));
    const settled = await Promise.allSettled(
      chunk.map((asset) => options.gateway.getPendingProtocolFees(asset)),
    );
    for (let j = 0; j < chunk.length; j += 1) {
      const asset = chunk[j]!;
      const readRes = settled[j]!;
      if (readRes.status === 'rejected') {
        reports.push({
          kind: 'flush_protocol',
          target: asset,
          status: 'failed',
          reason: formatKeeperError(readRes.reason),
        });
        continue;
      }
      try {
        const { pour, treasury } = readRes.value;
        const total = pour + treasury;
        const minFlush = scaleMinFlushForAsset(options.minFlushWei, asset);
        if (total < minFlush || total <= 0n) {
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
          reason: formatKeeperError(error),
        });
      }
    }
  }

  // 2. Daily Arena epoch pot ERC-6909 buckets
  for (let i = 0; i < options.arenaEpochs.length; i += READ_CHUNK_SIZE) {
    const chunk = options.arenaEpochs.slice(i, i + READ_CHUNK_SIZE);
    const settled = await Promise.allSettled(
      chunk.map((epoch) => options.gateway.getPendingArenaPot(epoch)),
    );
    for (let j = 0; j < chunk.length; j += 1) {
      const epoch = chunk[j]!;
      const target = epoch.toString();
      const readRes = settled[j]!;
      if (readRes.status === 'rejected') {
        reports.push({
          kind: 'flush_arena',
          target,
          status: 'failed',
          reason: formatKeeperError(readRes.reason),
        });
        continue;
      }
      try {
        const pending = readRes.value;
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
          reason: formatKeeperError(error),
        });
      }
    }
  }

  // 3. Per-pool creator fee ERC-6909 buckets
  for (let i = 0; i < options.poolIds.length; i += READ_CHUNK_SIZE) {
    const chunk = options.poolIds.slice(i, i + READ_CHUNK_SIZE).map((poolEntry) => {
      const target = (typeof poolEntry === 'string' ? poolEntry : poolEntry.poolId).toLowerCase() as Hex;
      const quoteAsset = typeof poolEntry === 'string' ? zeroAddress : getAddress(poolEntry.quoteAsset);
      return { target, minFlush: scaleMinFlushForAsset(options.minFlushWei, quoteAsset) };
    });
    const settled = await Promise.allSettled(
      chunk.map(({ target }) => options.gateway.getPendingPoolCreatorFees(target)),
    );
    for (let j = 0; j < chunk.length; j += 1) {
      const { target, minFlush } = chunk[j]!;
      const readRes = settled[j]!;
      if (readRes.status === 'rejected') {
        reports.push({
          kind: 'flush_creator',
          target,
          status: 'failed',
          reason: formatKeeperError(readRes.reason),
        });
        continue;
      }
      try {
        const pending = readRes.value;
        if (pending < minFlush || pending <= 0n) {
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
          reason: formatKeeperError(error),
        });
      }
    }
  }

  // 4. Per-(referrer, quoteAsset) ERC-6909 buckets
  for (let i = 0; i < options.referralTargets.length; i += READ_CHUNK_SIZE) {
    const chunk = options.referralTargets.slice(i, i + READ_CHUNK_SIZE).map((refTarget) => {
      const referrer = getAddress(refTarget.referrer);
      const quoteAsset = getAddress(refTarget.quoteAsset);
      return { referrer, quoteAsset, target: `${referrer}:${quoteAsset}` };
    });
    const settled = await Promise.allSettled(
      chunk.map(({ referrer, quoteAsset }) => options.gateway.getPendingReferralFees(referrer, quoteAsset)),
    );
    for (let j = 0; j < chunk.length; j += 1) {
      const { referrer, quoteAsset, target } = chunk[j]!;
      const readRes = settled[j]!;
      if (readRes.status === 'rejected') {
        reports.push({
          kind: 'flush_referral',
          target,
          status: 'failed',
          reason: formatKeeperError(readRes.reason),
        });
        continue;
      }
      try {
        const pending = readRes.value;
        const minFlush = scaleMinFlushForAsset(options.minFlushWei, quoteAsset);
        if (pending < minFlush || pending <= 0n) {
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
          reason: formatKeeperError(error),
        });
      }
    }
  }

  // 5. Mode D & Daily Arena winner clipped token buyback-and-burn
  for (let i = 0; i < options.buybackCandidates.length; i += READ_CHUNK_SIZE) {
    const chunk = options.buybackCandidates.slice(i, i + READ_CHUNK_SIZE).map((candidate) => ({
      token: getAddress(candidate.token),
      quoteAsset: getAddress(candidate.quoteAsset),
    }));
    const settled = await Promise.allSettled(
      chunk.map(({ token, quoteAsset }) =>
        Promise.all([
          options.gateway.getTokenBuybackState(token, quoteAsset),
          options.gateway.getQuoteAssetConfig(quoteAsset),
        ]),
      ),
    );
    for (let j = 0; j < chunk.length; j += 1) {
      const { token, quoteAsset } = chunk[j]!;
      const readRes = settled[j]!;
      if (readRes.status === 'rejected') {
        reports.push({
          kind: 'token_buyback',
          target: token,
          status: 'failed',
          reason: formatKeeperError(readRes.reason),
        });
        continue;
      }
      try {
        const [{ pending, lastBuybackAt }, quoteCfg] = readRes.value;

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
          reason: formatKeeperError(error),
        });
      }
    }
  }

  // 6. Auto-push accrued team & protocol treasury fees (v5+ only; older deployments keep manual Portfolio claim)
  if (
    options.supportsAutoPushTeamFees === true &&
    options.gateway.getTeamClaimable &&
    options.gateway.sendPushTeamFees
  ) {
    const minPushHypeWei = options.minPushHypeWei ?? DEFAULT_MIN_PUSH_HYPE_WEI;
    const whypeAddr = getAddress(ELYSIUM_ADDRESSES.WHYPE);
    const dedupedTargets = new Map<string, TeamFeePushTarget>();

    const addTarget = (entry: TeamFeePushTarget): void => {
      const account = getAddress(entry.account);
      if (account === zeroAddress) return;
      const asset = getAddress(entry.asset);
      const key = `${account}:${asset}`;
      if (!dedupedTargets.has(key)) {
        dedupedTargets.set(key, { account, asset });
      }
    };

    for (const entry of options.teamFeePushTargets ?? []) {
      addTarget(entry);
    }

    if (options.gateway.getTeamFeePushTargets) {
      try {
        const discovered = await options.gateway.getTeamFeePushTargets(
          options.splitPools ?? [],
          options.quoteAssets,
        );
        for (const entry of discovered) {
          addTarget(entry);
        }
      } catch (error: unknown) {
        reports.push({
          kind: 'push_team_fees',
          target: 'discover',
          status: 'failed',
          reason: formatKeeperError(error),
        });
      }
    }

    let cachedGasPrice: bigint | null = null;
    const targetEntries = [...dedupedTargets.entries()];
    const getTeamClaimable = options.gateway.getTeamClaimable;
    for (let i = 0; i < targetEntries.length; i += READ_CHUNK_SIZE) {
      const chunk = targetEntries.slice(i, i + READ_CHUNK_SIZE);
      const settled = await Promise.allSettled(
        chunk.map(([, { account, asset }]) => getTeamClaimable(account, asset)),
      );
      for (let j = 0; j < chunk.length; j += 1) {
        const [targetKey, { account, asset }] = chunk[j]!;
        const readRes = settled[j]!;
        if (readRes.status === 'rejected') {
          reports.push({
            kind: 'push_team_fees',
            target: targetKey,
            status: 'failed',
            reason: formatKeeperError(readRes.reason),
          });
          continue;
        }
        try {
          const pending = readRes.value;
          if (pending <= 0n) {
            reports.push({
              kind: 'push_team_fees',
              target: targetKey,
              status: 'skipped',
              amount: 0n,
              reason: 'zero_balance',
            });
            continue;
          }

          let hypeValue: bigint;
          if (asset === zeroAddress || asset === whypeAddr) {
            hypeValue = pending;
          } else if (options.gateway.quoteSafeAssetValueHype) {
            hypeValue = await options.gateway.quoteSafeAssetValueHype(asset, pending);
          } else {
            hypeValue = 0n;
          }

          if (hypeValue <= 0n) {
            reports.push({
              kind: 'push_team_fees',
              target: targetKey,
              status: 'skipped',
              amount: pending,
              reason: 'no_safe_price',
            });
            continue;
          }

          if (hypeValue < minPushHypeWei) {
            reports.push({
              kind: 'push_team_fees',
              target: targetKey,
              status: 'skipped',
              amount: pending,
              reason: 'below_threshold',
            });
            continue;
          }

          if (cachedGasPrice === null) {
            cachedGasPrice = options.gateway.getGasPrice ? await options.gateway.getGasPrice() : 0n;
          }
          const estimatedGas = options.gateway.estimatePushTeamFeesGas
            ? await options.gateway.estimatePushTeamFeesGas(account, asset)
            : DEFAULT_ESTIMATED_PUSH_TEAM_FEES_GAS;
          const estimatedGasCostWei = cachedGasPrice * estimatedGas;
          if (
            estimatedGasCostWei > 0n &&
            estimatedGasCostWei * BPS_DENOMINATOR > hypeValue * BigInt(DEFAULT_PUSH_MAX_GAS_SHARE_BPS)
          ) {
            reports.push({
              kind: 'push_team_fees',
              target: targetKey,
              status: 'skipped',
              amount: pending,
              reason: 'gas_too_high',
            });
            continue;
          }

          if (options.dryRun) {
            reports.push({
              kind: 'push_team_fees',
              target: targetKey,
              status: 'dry_run',
              amount: pending,
            });
            continue;
          }

          const txHash = await options.gateway.sendPushTeamFees(account, asset);
          reports.push({
            kind: 'push_team_fees',
            target: targetKey,
            status: 'executed',
            amount: pending,
            txHash,
          });
        } catch (error: unknown) {
          reports.push({
            kind: 'push_team_fees',
            target: targetKey,
            status: 'failed',
            reason: formatKeeperError(error),
          });
        }
      }
    }
  }

  return reports;
}
