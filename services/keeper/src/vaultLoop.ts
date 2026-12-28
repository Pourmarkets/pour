import { computeHwmFeePreview } from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { formatKeeperError } from './errors.js';

export const DEFAULT_VAULT_HARVEST_MIN_KNTQ_WEI = 1n * 10n ** 18n;
export const DEFAULT_VAULT_SETTLE_MIN_PROFIT_KNTQ_WEI = 5n * 10n ** 18n;

const DISCOVERY_CHUNK_SIZE = 50;

export interface VaultOnChainSnapshot {
  readonly vault: Address;
  readonly openPositions: readonly Address[];
  readonly canSettleEpoch: boolean;
  readonly totalShares: bigint;
  readonly tradingKntq: bigint;
  readonly highWaterMarkNavPerShare: bigint;
  readonly totalPendingDepositsKntq: bigint;
  readonly pendingDepositQueueLength: bigint;
  readonly pendingRedeemQueueLength: bigint;
  readonly navPerShare: bigint;
}

export interface VaultDividendPair {
  readonly vault: Address;
  readonly token: Address;
}

export interface VaultLoopGateway {
  getVaultCount(): Promise<number>;
  getVaultsAt(indices: readonly number[]): Promise<readonly Address[]>;
  getVaultSnapshots(vaults: readonly Address[]): Promise<ReadonlyMap<Address, VaultOnChainSnapshot>>;
  getPendingDividends(pairs: readonly VaultDividendPair[]): Promise<ReadonlyMap<string, bigint>>;
  sendHarvestDividends(vault: Address, token: Address): Promise<Hex>;
  sendSettleEpoch(vault: Address): Promise<Hex>;
}

export interface VaultLoopState {
  readonly cachedVaults: Address[];
  readonly lastSettledStateByVault: Map<string, string>;
}

export function createVaultLoopState(): VaultLoopState {
  return {
    cachedVaults: [],
    lastSettledStateByVault: new Map<string, string>(),
  };
}

export function vaultDividendPairKey(vault: Address, token: Address): string {
  return `${vault.toLowerCase()}:${token.toLowerCase()}`;
}

export type VaultActionKind =
  | 'harvested'
  | 'dry_run_harvest'
  | 'failed_harvest'
  | 'settled_epoch'
  | 'dry_run_settle'
  | 'failed_settle'
  | 'skipped_positions_open'
  | 'skipped_idle'
  | 'skipped_already_settled';

export interface VaultActionReport {
  readonly vault: Address;
  readonly token?: Address;
  readonly amountWei?: bigint;
  readonly action: VaultActionKind;
  readonly txHash?: Hex;
  readonly error?: string;
}

export interface VaultCycleResult {
  readonly status: 'disabled' | 'ok';
  readonly vaultCount: number;
  readonly actions: readonly VaultActionReport[];
}

export interface VaultCycleContext {
  readonly pourAlphaVaultFactory: Address | null | undefined;
  readonly gateway: VaultLoopGateway | null | undefined;
  readonly state?: VaultLoopState;
  readonly vaultHarvestMinKntqWei?: bigint;
  readonly vaultSettleMinProfitKntqWei?: bigint;
  readonly dryRun: boolean;
  readonly logger?: { info(message: string): void; warn(message: string): void };
}

function buildSettlementStateKey(snapshot: VaultOnChainSnapshot): string {
  return [
    snapshot.totalPendingDepositsKntq.toString(),
    snapshot.pendingDepositQueueLength.toString(),
    snapshot.pendingRedeemQueueLength.toString(),
    snapshot.tradingKntq.toString(),
    snapshot.totalShares.toString(),
    snapshot.highWaterMarkNavPerShare.toString(),
  ].join(':');
}

/**
 * Discovers `PourAlphaVault` clones incrementally, harvests KNTQ dividends above threshold,
 * and settles flat epochs with pending queues or crystallizable HWM fees without spamming idle vaults.
 */
export async function runVaultCycle(ctx: VaultCycleContext): Promise<VaultCycleResult> {
  if (
    !ctx.pourAlphaVaultFactory ||
    getAddress(ctx.pourAlphaVaultFactory) === zeroAddress ||
    !ctx.gateway
  ) {
    return { status: 'disabled', vaultCount: 0, actions: [] };
  }

  const gateway = ctx.gateway;
  const state = ctx.state ?? createVaultLoopState();
  const harvestMinWei = ctx.vaultHarvestMinKntqWei ?? DEFAULT_VAULT_HARVEST_MIN_KNTQ_WEI;
  const settleMinProfitWei =
    ctx.vaultSettleMinProfitKntqWei ?? DEFAULT_VAULT_SETTLE_MIN_PROFIT_KNTQ_WEI;
  const logger = ctx.logger ?? console;
  const actions: VaultActionReport[] = [];

  // Step 1: Discover newly created vaults incrementally via vaultCount() + cached vaultAt(i)
  const totalCount = await gateway.getVaultCount();
  if (totalCount < state.cachedVaults.length) {
    state.cachedVaults.length = totalCount;
  }
  if (totalCount > state.cachedVaults.length) {
    for (let start = state.cachedVaults.length; start < totalCount; start += DISCOVERY_CHUNK_SIZE) {
      const end = Math.min(start + DISCOVERY_CHUNK_SIZE, totalCount);
      const indices: number[] = [];
      for (let i = start; i < end; i += 1) {
        indices.push(i);
      }
      const discovered = await gateway.getVaultsAt(indices);
      for (const addr of discovered) {
        state.cachedVaults.push(getAddress(addr));
      }
    }
  }

  if (state.cachedVaults.length === 0) {
    return { status: 'ok', vaultCount: 0, actions };
  }

  // Step 2: Chunked Multicall3 snapshot for all known vaults
  const snapshots = await gateway.getVaultSnapshots(state.cachedVaults);

  // Step 3: Auto-harvest KNTQ dividends for vaults with active shares and open positions
  const dividendPairs: VaultDividendPair[] = [];
  for (const vault of state.cachedVaults) {
    const snap = snapshots.get(vault);
    if (!snap || snap.totalShares <= 0n || snap.openPositions.length === 0) continue;
    for (const token of snap.openPositions) {
      dividendPairs.push({ vault, token: getAddress(token) });
    }
  }

  if (dividendPairs.length > 0) {
    const claimableMap = await gateway.getPendingDividends(dividendPairs);
    for (const pair of dividendPairs) {
      const claimable = claimableMap.get(vaultDividendPairKey(pair.vault, pair.token)) ?? 0n;
      if (claimable < harvestMinWei) continue;

      if (ctx.dryRun) {
        actions.push({
          vault: pair.vault,
          token: pair.token,
          amountWei: claimable,
          action: 'dry_run_harvest',
        });
        continue;
      }

      try {
        const txHash = await gateway.sendHarvestDividends(pair.vault, pair.token);
        logger.info(
          `[vaults] harvested vault=${pair.vault} token=${pair.token} claimableWei=${claimable.toString()} tx=${txHash}`,
        );
        actions.push({
          vault: pair.vault,
          token: pair.token,
          amountWei: claimable,
          action: 'harvested',
          txHash,
        });
      } catch (error: unknown) {
        actions.push({
          vault: pair.vault,
          token: pair.token,
          amountWei: claimable,
          action: 'failed_harvest',
          error: formatKeeperError(error),
        });
      }
    }
  }

  // Step 4: Auto-settle flat epochs with anti-spam guard for idle / unchanged-tombstone vaults
  for (const vault of state.cachedVaults) {
    const snap = snapshots.get(vault);
    if (!snap) continue;
    const vaultKey = vault.toLowerCase();

    if (!snap.canSettleEpoch || snap.openPositions.length > 0) {
      state.lastSettledStateByVault.delete(vaultKey);
      actions.push({ vault, action: 'skipped_positions_open' });
      continue;
    }

    const hwmFee = computeHwmFeePreview(
      snap.tradingKntq,
      snap.totalShares,
      snap.highWaterMarkNavPerShare,
    );
    const hasPendingDeposits = snap.totalPendingDepositsKntq > 0n;
    const hasPendingRedeems = snap.pendingRedeemQueueLength > 0n;
    const hasSettleableFee = hwmFee.totalFeeKntq >= settleMinProfitWei;

    if (!hasPendingDeposits && !hasPendingRedeems && !hasSettleableFee) {
      state.lastSettledStateByVault.delete(vaultKey);
      actions.push({ vault, action: 'skipped_idle' });
      continue;
    }

    const stateKey = buildSettlementStateKey(snap);
    if (state.lastSettledStateByVault.get(vaultKey) === stateKey) {
      actions.push({ vault, action: 'skipped_already_settled' });
      continue;
    }

    if (ctx.dryRun) {
      actions.push({ vault, action: 'dry_run_settle' });
      continue;
    }

    try {
      const txHash = await gateway.sendSettleEpoch(vault);
      state.lastSettledStateByVault.set(vaultKey, stateKey);
      logger.info(
        `[vaults] settled epoch vault=${vault} pendingDeposits=${snap.totalPendingDepositsKntq.toString()} pendingRedeems=${snap.pendingRedeemQueueLength.toString()} hwmFee=${hwmFee.totalFeeKntq.toString()} tx=${txHash}`,
      );
      actions.push({ vault, action: 'settled_epoch', txHash });
    } catch (error: unknown) {
      actions.push({
        vault,
        action: 'failed_settle',
        error: formatKeeperError(error),
      });
    }
  }

  return { status: 'ok', vaultCount: state.cachedVaults.length, actions };
}
