import { z } from 'zod';
import { AddressSchema, Bytes32Schema, UintStringSchema } from './schemas.js';

export const ALPHA_VAULT_VIRTUAL_SHARES = 1_000n;
export const ALPHA_VAULT_VIRTUAL_ASSETS = 1_000n;
export const ALPHA_VAULT_NAV_PRECISION = 10n ** 18n;
export const ALPHA_VAULT_TOTAL_PERF_FEE_BPS = 2_000n;
export const ALPHA_VAULT_MANAGER_FEE_BPS = 1_500n;
export const ALPHA_VAULT_BURN_FEE_BPS = 500n;
export const ALPHA_VAULT_MAX_EXTERNAL_MULTIPLIER = 10n;
export const ALPHA_VAULT_MIN_MANAGER_SEED_KNTQ = 100n * 10n ** 18n;
export const ALPHA_VAULT_MIN_DEPOSIT_KNTQ = 10n * 10n ** 18n;
export const ALPHA_VAULT_LOCKUP_SECONDS = 86_400;
export const ALPHA_VAULT_EMERGENCY_EXIT_SECONDS = 172_800;
export const ALPHA_VAULT_MAX_OPEN_POSITIONS = 8;
export const ALPHA_VAULT_KPI_MIN_TVL_KNTQ = 5_000n * 10n ** 18n;
export const ALPHA_VAULT_KPI_MIN_TRADES = 10;

const BPS_DENOM = 10_000n;

export interface VaultCapacityRemainingResult {
  readonly managerEquityKntq: bigint;
  readonly maxTvlKntq: bigint;
  readonly remainingCapacityKntq: bigint;
  readonly fillBps: number;
}

export interface HwmFeePreviewResult {
  readonly navPerShare: bigint;
  readonly grossProfitKntq: bigint;
  readonly totalFeeKntq: bigint;
  readonly managerFeeKntq: bigint;
  readonly burnFeeKntq: bigint;
  readonly postFeeNavPerShare: bigint;
}

/** Computes exact floor-division NAV per share matching `PourAlphaVault._currentNavPerShare`. */
export function computeVaultNavPerShare(tradingKntq: bigint, totalShares: bigint): bigint {
  if (tradingKntq < 0n || totalShares < 0n) {
    throw new RangeError('tradingKntq and totalShares must be non-negative bigints');
  }
  return ((tradingKntq + ALPHA_VAULT_VIRTUAL_ASSETS) * ALPHA_VAULT_NAV_PRECISION) / (totalShares + ALPHA_VAULT_VIRTUAL_SHARES);
}

/**
 * Computes remaining external deposit capacity from `managerActiveShares` (`sharesOf[manager]` only),
 * matching `PourAlphaVault._processDepositQueue` 10x cap enforcement.
 */
export function computeVaultCapacityRemaining(
  tradingKntq: bigint,
  totalShares: bigint,
  managerActiveShares: bigint,
): VaultCapacityRemainingResult {
  if (tradingKntq < 0n || totalShares < 0n || managerActiveShares < 0n) {
    throw new RangeError('tradingKntq, totalShares, and managerActiveShares must be non-negative bigints');
  }

  const managerEquityKntq =
    (managerActiveShares * (tradingKntq + ALPHA_VAULT_VIRTUAL_ASSETS)) / (totalShares + ALPHA_VAULT_VIRTUAL_SHARES);
  const maxTvlKntq = managerEquityKntq * ALPHA_VAULT_MAX_EXTERNAL_MULTIPLIER;
  const remainingCapacityKntq = maxTvlKntq > tradingKntq ? maxTvlKntq - tradingKntq : 0n;

  let fillBps: number;
  if (maxTvlKntq === 0n) {
    fillBps = tradingKntq > 0n ? 10_000 : 0;
  } else {
    const rawFill = (tradingKntq * BPS_DENOM) / maxTvlKntq;
    fillBps = rawFill >= BPS_DENOM ? 10_000 : Number(rawFill);
  }

  return {
    managerEquityKntq,
    maxTvlKntq,
    remainingCapacityKntq,
    fillBps,
  };
}

/** Computes flat-state HWM performance fee preview matching `PourAlphaVault._crystallizePerformanceFee`. */
export function computeHwmFeePreview(
  tradingKntq: bigint,
  totalShares: bigint,
  highWaterMarkNavPerShare: bigint,
): HwmFeePreviewResult {
  if (tradingKntq < 0n || totalShares < 0n || highWaterMarkNavPerShare < 0n) {
    throw new RangeError('tradingKntq, totalShares, and highWaterMarkNavPerShare must be non-negative bigints');
  }

  const navPerShare = computeVaultNavPerShare(tradingKntq, totalShares);
  if (totalShares === 0n || navPerShare <= highWaterMarkNavPerShare) {
    return {
      navPerShare,
      grossProfitKntq: 0n,
      totalFeeKntq: 0n,
      managerFeeKntq: 0n,
      burnFeeKntq: 0n,
      postFeeNavPerShare: navPerShare,
    };
  }

  const gainPerShare = navPerShare - highWaterMarkNavPerShare;
  const grossProfitKntq = (gainPerShare * totalShares) / ALPHA_VAULT_NAV_PRECISION;
  const rawTotalFee = (grossProfitKntq * ALPHA_VAULT_TOTAL_PERF_FEE_BPS) / BPS_DENOM;
  const totalFeeKntq = rawTotalFee > tradingKntq ? tradingKntq : rawTotalFee;
  const burnFeeKntq = totalFeeKntq / 4n;
  const managerFeeKntq = totalFeeKntq - burnFeeKntq;
  const postFeeNavPerShare = computeVaultNavPerShare(tradingKntq - totalFeeKntq, totalShares);

  return {
    navPerShare,
    grossProfitKntq,
    totalFeeKntq,
    managerFeeKntq,
    burnFeeKntq,
    postFeeNavPerShare,
  };
}

export const alphaVaultSummarySchema = z.object({
  deployment: z.string().min(1).max(32),
  address: AddressSchema,
  name: z.string().min(1).max(48),
  manager: AddressSchema,
  operator: AddressSchema,
  isAiAgent: z.boolean(),
  managerSeedKntq: UintStringSchema,
  maxTokenWeightBps: z.number().int().min(0).max(10_000),
  dailyDrawdownLimitBps: z.number().int().min(0).max(10_000),
  minTokenAgeSec: z.number().int().nonnegative(),
  tradingKntq: UintStringSchema,
  totalOpenCostBasisKntq: UintStringSchema,
  tvlKntq: UintStringSchema,
  totalShares: UintStringSchema,
  managerShares: UintStringSchema,
  navPerShare: UintStringSchema,
  highWaterMarkNavPerShare: UintStringSchema,
  epochId: z.number().int().nonnegative(),
  tradeCount: z.number().int().nonnegative(),
  openPositionsCount: z.number().int().min(0).max(ALPHA_VAULT_MAX_OPEN_POSITIONS),
  operatorPaused: z.boolean(),
  roiBps: z.number().int(),
  roi7dBps: z.number().int(),
  maxDrawdownBps: z.number().int().nonnegative(),
  capacityFillBps: z.number().int().min(0).max(10_000),
  sparkline: z.array(z.number().finite()),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

const alphaVaultCohortKpiSchema = z.object({
  qualifiedCount: z.number().int().nonnegative(),
  avgRoi7dBps: z.number().int(),
  totalTvlKntq: UintStringSchema,
  totalTrades: z.number().int().nonnegative(),
});

export const alphaVaultHumansVsAiKpiSchema = z.object({
  minTvlKntq: UintStringSchema,
  minTrades: z.number().int().nonnegative(),
  ai: alphaVaultCohortKpiSchema,
  human: alphaVaultCohortKpiSchema,
});

export const alphaVaultListResponseSchema = z.object({
  vaults: z.array(alphaVaultSummarySchema),
  kpi: alphaVaultHumansVsAiKpiSchema,
  total: z.number().int().nonnegative(),
});

export const alphaVaultPositionSchema = z.object({
  token: AddressSchema,
  symbol: z.string().min(1).max(32),
  name: z.string().min(1).max(64),
  tokenBalance: UintStringSchema,
  costBasisKntq: UintStringSchema,
  weightBps: z.number().int().min(0).max(10_000),
  updatedAt: z.number().int().nonnegative(),
});

export const alphaVaultTradeSchema = z.object({
  id: z.string().min(1),
  vaultAddress: AddressSchema,
  caller: AddressSchema,
  token: AddressSchema,
  symbol: z.string().min(1).max(32),
  isBuy: z.boolean(),
  amountIn: UintStringSchema,
  amountOut: UintStringSchema,
  tradingKntqAfter: UintStringSchema,
  openPositionsCount: z.number().int().min(0).max(ALPHA_VAULT_MAX_OPEN_POSITIONS),
  txHash: Bytes32Schema,
  blockNumber: z.number().int().nonnegative(),
  timestamp: z.number().int().nonnegative(),
});

export const alphaVaultSnapshotSchema = z.object({
  timestamp: z.number().int().nonnegative(),
  blockNumber: z.number().int().nonnegative(),
  epochId: z.number().int().nonnegative(),
  navPerShare: UintStringSchema,
  tradingKntq: UintStringSchema,
  totalOpenCostBasisKntq: UintStringSchema,
  tvlKntq: UintStringSchema,
});

export const alphaVaultDetailResponseSchema = z.object({
  vault: alphaVaultSummarySchema,
  positions: z.array(alphaVaultPositionSchema),
  trades: z.array(alphaVaultTradeSchema),
  snapshots: z.array(alphaVaultSnapshotSchema),
  pendingDepositsKntq: UintStringSchema,
  pendingRedeemShares: UintStringSchema,
});

export const alphaVaultUserPositionSchema = z.object({
  vaultAddress: AddressSchema,
  vaultName: z.string().min(1).max(48),
  isAiAgent: z.boolean(),
  deployment: z.string().min(1).max(32),
  shares: UintStringSchema,
  estimatedKntqValue: UintStringSchema,
  shareUnlockAt: z.number().int().nonnegative(),
  pendingDepositKntq: UintStringSchema,
  pendingRedeemShares: UintStringSchema,
  redeemRequestedAt: z.number().int().nonnegative(),
  claimableRedeemKntq: UintStringSchema,
  managerFeeClaimable: UintStringSchema,
  emergencyExitReady: z.boolean(),
  emergencyExitAt: z.number().int().nonnegative(),
});

export const alphaVaultUserResponseSchema = z.object({
  account: AddressSchema,
  positions: z.array(alphaVaultUserPositionSchema),
  totalClaimableKntq: UintStringSchema,
  totalEstimatedKntq: UintStringSchema,
});

export const alphaVaultWsEventSchema = z.object({
  type: z.enum(['vault_trade', 'vault_settled', 'vault_paused']),
  deployment: z.string().min(1).max(32),
  vaultAddress: AddressSchema,
  blockNumber: z.number().int().nonnegative(),
  timestamp: z.number().int().nonnegative(),
  payload: z.record(z.string(), z.unknown()),
});

export type AlphaVaultSummary = z.infer<typeof alphaVaultSummarySchema>;
export type AlphaVaultHumansVsAiKpi = z.infer<typeof alphaVaultHumansVsAiKpiSchema>;
export type AlphaVaultListResponse = z.infer<typeof alphaVaultListResponseSchema>;
export type AlphaVaultPosition = z.infer<typeof alphaVaultPositionSchema>;
export type AlphaVaultTrade = z.infer<typeof alphaVaultTradeSchema>;
export type AlphaVaultSnapshot = z.infer<typeof alphaVaultSnapshotSchema>;
export type AlphaVaultDetailResponse = z.infer<typeof alphaVaultDetailResponseSchema>;
export type AlphaVaultUserPosition = z.infer<typeof alphaVaultUserPositionSchema>;
export type AlphaVaultUserResponse = z.infer<typeof alphaVaultUserResponseSchema>;
export type AlphaVaultWsEvent = z.infer<typeof alphaVaultWsEventSchema>;
