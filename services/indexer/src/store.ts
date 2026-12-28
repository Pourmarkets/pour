import {
  ALPHA_VAULT_LOCKUP_SECONDS,
  DEFAULT_DEPLOYMENT_ID,
  EPOCH_DURATION,
  CHALLENGE_WINDOW,
  ELYSIUM_ADDRESSES,
  FIXED_SUPPLY,
  HARD_ASSET_CATALOG,
  MIN_BUYER_THRESHOLD,
  PREDICT_DEFAULT_FEE_BPS,
  PREDICT_MARKET_KIND,
  PREDICT_OUTCOME,
  PREDICT_SIDE,
  PROTOCOL_FEE_BPS,
  REFERRAL_BPS,
  computeEffectiveFeeBps,
  computeReferrerScore,
  computeTokenScore,
  computeVaultCapacityRemaining,
  computeVaultNavPerShare,
  type FreshnessState,
} from '@pour/shared';
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import { type Address, type Hex, getAddress, zeroAddress, zeroHash } from 'viem';
import {
  type Candle1mRecord,
  type CandleSwapInput,
  addDecimals,
  bucketTimestamp1m,
  buildCandlesFromSwaps,
  computeSwapPriceQuote,
  formatDecimalFromBigInt,
  mergeCandle,
  multiplyDecimals,
  normalizeDecimalString,
  rebuildCandlesForBuckets,
} from './candles.js';
import * as schema from './db/schema.js';
import {
  alphaVaultPositions,
  alphaVaultRequests,
  alphaVaults,
  alphaVaultSnapshots,
  alphaVaultTrades,
  candles1m,
  ctoApplications,
  dailyArenaEntries,
  dailyArenaEpochs,
  deploymentIndexerState,
  dividendConversions,
  fillerFills,
  indexedBlocks,
  indexedEvents,
  indexerState,
  predictBets,
  predictCheckpoints,
  predictClaims,
  predictMarkets,
  preminedSalts,
  swaps,
  tokens,
  xVaultBalances,
} from './db/schema.js';
import type { DecodedPourEvent } from './decoder.js';

export const CTO_VETO_REVIEW_NOTE = 'Creator vetoed CTO (14-day cooldown active)';

const SOCIAL_UNCLAIMED_EXPIRY_SECONDS = 60 * 86_400;
const FIXED_SUPPLY_WHOLE_TOKENS = (FIXED_SUPPLY / 10n ** 18n).toString();
const POSTGRES_INSERT_CHUNK_SIZE = 500;
export const VOLUME_DECAY_INTERVAL_SECONDS = 300;

function chunkArray<T>(items: readonly T[], chunkSize: number = POSTGRES_INSERT_CHUNK_SIZE): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

const QUOTE_DECIMALS_BY_ADDRESS: ReadonlyMap<Address, number> = new Map(
  HARD_ASSET_CATALOG.map((asset) => [getAddress(asset.address), asset.decimals]),
);

export function getAssetDecimals(asset: Address): number {
  return QUOTE_DECIMALS_BY_ADDRESS.get(getAddress(asset)) ?? 18;
}

const FRESHNESS_SEVERITY: Readonly<Record<FreshnessState, number>> = {
  live: 0,
  syncing: 1,
  delayed: 2,
  stale: 3,
};

function worstFreshnessState(states: readonly FreshnessState[]): FreshnessState {
  let worst: FreshnessState = 'live';
  for (const state of states) {
    if (FRESHNESS_SEVERITY[state] > FRESHNESS_SEVERITY[worst]) {
      worst = state;
    }
  }
  return worst;
}

function arenaEpochMapKey(deployment: string, epoch: string): string {
  return deployment === DEFAULT_DEPLOYMENT_ID ? epoch : `${deployment}:${epoch}`;
}

function arenaEntryMapKey(
  deployment: string,
  epoch: string,
  entryType: 'token' | 'referrer',
  address: Address,
): string {
  return deployment === DEFAULT_DEPLOYMENT_ID
    ? `${epoch}:${entryType}:${address}`
    : `${deployment}:${epoch}:${entryType}:${address}`;
}

export interface BlockRecord {
  readonly blockNumber: bigint;
  readonly blockHash: Hex;
  readonly parentHash: Hex;
  readonly timestamp: number;
}

export interface IndexedBlockRecord extends BlockRecord {
  readonly finalized: boolean;
}

export interface TokenMetadataInput {
  readonly poolId: Hex;
  readonly name: string;
  readonly symbol: string;
  readonly dividendRewardAsset?: Address;
  readonly xHandleHash?: Hex;
  readonly antiSniperEnabled?: boolean;
  readonly feeLocked?: boolean;
  readonly isCto?: boolean;
}

export interface PredictMarketMetadataInput {
  readonly marketId: bigint;
  readonly poolIdA: Hex;
  readonly poolIdB: Hex | null;
  readonly tokenAIsCurrency0: boolean;
  readonly tokenBIsCurrency0: boolean;
  readonly feeBps: number;
  readonly partnerRecipient: Address;
}

export interface IndexerBatchInput {
  readonly deployment?: string;
  readonly chainId: number;
  readonly headBlock: bigint;
  readonly finalizedBlock: bigint;
  readonly freshnessState: FreshnessState;
  readonly blocks: readonly BlockRecord[];
  readonly events: readonly DecodedPourEvent[];
  readonly tokenMetadata: ReadonlyMap<Hex, TokenMetadataInput>;
  readonly predictMarketMetadata?: ReadonlyMap<string, PredictMarketMetadataInput>;
  readonly quoteUsdPrices: ReadonlyMap<Address, string>;
  readonly defaultQuoteUsdPrice?: string;
  readonly hypeUsdPrice?: string | null;
  readonly hypeUsdAsOf?: number | null;
  readonly quoteUsdPricesJson?: string | null;
}

export interface DeploymentCursor {
  readonly deployment: string;
  readonly chainId: number;
  readonly lastIndexedBlock: bigint;
  readonly lastIndexedHash: Hex;
  readonly finalizedBlock: bigint;
  readonly headBlock: bigint;
  readonly freshnessState: FreshnessState;
  readonly updatedAt: number;
}

export interface IndexerStateSnapshot {
  readonly chainId: number;
  readonly lastIndexedBlock: bigint;
  readonly lastIndexedHash: Hex;
  readonly finalizedBlock: bigint;
  readonly headBlock: bigint;
  readonly freshnessState: FreshnessState;
  readonly totalPourBurned: bigint;
  readonly totalLaunches: number;
  readonly hypeUsdPrice?: string | null;
  readonly hypeUsdAsOf?: number | null;
  readonly quoteUsdPricesJson?: string | null;
  readonly updatedAt: number;
}

export interface SyncStatusUpdate {
  readonly deployment?: string;
  readonly chainId: number;
  readonly headBlock: bigint;
  readonly finalizedBlock: bigint;
  readonly freshnessState: FreshnessState;
  readonly hypeUsdPrice?: string | null;
  readonly hypeUsdAsOf?: number | null;
  readonly quoteUsdPricesJson?: string | null;
  readonly updatedAt: number;
}

export interface TokenRecord {
  address: Address;
  deployment: string;
  poolId: Hex;
  name: string;
  symbol: string;
  creator: Address;
  quoteAsset: Address;
  vaultMode: number;
  dividendRewardAsset: Address;
  xHandleHash: Hex;
  xHandle: string | null;
  isCto: boolean;
  ctoOriginAddress: Address | null;
  totalFeeBps: number;
  feeLocked: boolean;
  antiSniperEnabled: boolean;
  tokenIsCurrency0: boolean;
  launchedAt: number;
  launchBlock: bigint;
  launchTxHash: Hex;
  devTokensOut: string;
  sqrtPriceX96: string;
  currentTick: number;
  priceQuote: string;
  priceUsd: string;
  marketCapUsd: string;
  volume24hUsd: string;
  totalDividendsUsd: string;
  totalBurnedTokens: string;
  hasImage: boolean;
  pendingCtoLead: Address | null;
  pendingCtoExecutableAt: number | null;
  pendingCtoSplitsJson: string | null;
  ctoVetoCooldownUntil: number | null;
}

export interface SwapRecord {
  readonly id: string;
  readonly deployment: string;
  readonly blockNumber: bigint;
  readonly blockTimestamp: number;
  readonly txHash: Hex;
  readonly logIndex: number;
  readonly poolId: Hex;
  readonly tokenAddress: Address;
  readonly quoteAsset: Address;
  readonly trader: Address;
  readonly referrer: Address | null;
  readonly isBuy: boolean;
  readonly amountToken: string;
  readonly amountQuote: string;
  readonly priceQuote: string;
  readonly priceUsd: string;
  readonly volumeUsd: string;
  readonly protocolFee: string;
  readonly creatorFee: string;
  readonly referrerFee: string;
  readonly effectiveFeeBps: number;
}

export interface DividendConversionRecord {
  readonly id: string;
  readonly deployment: string;
  readonly blockNumber: bigint;
  readonly blockTimestamp: number;
  readonly tokenAddress: Address;
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly quoteSpent: string;
  readonly rewardReceived: string;
  readonly amountUsd: string;
  readonly viaFiller: boolean;
  readonly isEmergency: boolean;
  readonly txHash: Hex;
}

export interface FillerFillRecord {
  readonly id: string;
  readonly deployment: string;
  readonly blockNumber: bigint;
  readonly blockTimestamp: number;
  readonly txHash: Hex;
  readonly logIndex: number;
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly quoteIn: string;
  readonly rewardOut: string;
}

export interface XVaultBalanceRecord {
  deployment: string;
  handleHash: Hex;
  tokenAddress: Address;
  quoteAsset: Address;
  xHandle: string | null;
  boundWallet: Address | null;
  boundXUserId: string | null;
  unclaimedAmount: string;
  claimedAmount: string;
  expiredBurnedAmount: string;
  firstAccruedAt: number;
  expiresAt: number;
  lastBlockNumber: bigint;
}

export interface DailyArenaEpochRecord {
  deployment: string;
  epoch: string;
  potHype: string;
  finalized: boolean;
  leadingToken: Address | null;
  leadingTokenScore: string;
  winnerToken: Address | null;
  buybackAmount: string;
  referrerTotalAwarded: string;
  rolloverAmount: string;
  challengeWindowEnd: string;
  finalizedBlock: bigint | null;
  updatedAt: number;
}

export interface DailyArenaEntryRecord {
  deployment: string;
  epoch: string;
  entryType: 'token' | 'referrer';
  address: Address;
  feesHype: string;
  uniqueParticipants: number;
  isCtoBoost: boolean;
  score: string;
  proposedRank: number | null;
  lastBlockNumber: bigint;
}

export interface PredictMarketRecord {
  id: string;
  deployment: string;
  marketId: bigint;
  kind: number;
  tokenA: Address;
  tokenB: Address | null;
  poolIdA: Hex;
  poolIdB: Hex | null;
  tokenAIsCurrency0: boolean;
  tokenBIsCurrency0: boolean;
  startTickA: number;
  startTickB: number;
  targetTick: number;
  targetTickOffset: number;
  startAt: number;
  betCloseAt: number;
  resolveAt: number;
  feeBps: number;
  maxTotalPotKntq: string;
  yesPoolKntq: string;
  noPoolKntq: string;
  distributablePotKntq: string;
  burnFeeKntq: string;
  partnerFeeKntq: string;
  partnerRecipient: Address;
  hitCount: number;
  lastHitAt: number;
  milestoneHit: boolean;
  startSamplesCount: number;
  lastStartSampleAt: number;
  endSamplesCount: number;
  lastEndSampleAt: number;
  startLocked: boolean;
  endLocked: boolean;
  endTickA: number;
  endTickB: number;
  outcome: number;
  createdBlock: bigint;
  resolvedBlock: bigint | null;
  updatedAt: number;
}

export interface PredictBetRecord {
  id: string;
  deployment: string;
  marketKey: string;
  marketId: bigint;
  bettor: Address;
  side: number;
  amountKntq: string;
  blockNumber: bigint;
  blockTimestamp: number;
  txHash: Hex;
  logIndex: number;
  claimed: boolean;
  claimedPayoutKntq: string;
  claimedBlock: bigint | null;
}

export interface PredictCheckpointRecord {
  id: string;
  deployment: string;
  marketKey: string;
  marketId: bigint;
  eventKind: 'hit' | 'reset' | 'start_sample' | 'end_sample';
  hitCount: number;
  tickA: number;
  tickB: number | null;
  locked: boolean;
  actor: Address | null;
  blockNumber: bigint;
  blockTimestamp: number;
  txHash: Hex;
  logIndex: number;
}

export interface PredictClaimRecord {
  id: string;
  deployment: string;
  marketKey: string;
  marketId: bigint;
  claimer: Address;
  payoutKntq: string;
  blockNumber: bigint;
  blockTimestamp: number;
  txHash: Hex;
  logIndex: number;
}

export interface AlphaVaultRecord {
  deployment: string;
  address: Address;
  name: string;
  manager: Address;
  operator: Address;
  isAiAgent: boolean;
  managerSeedKntq: string;
  maxTokenWeightBps: number;
  dailyDrawdownLimitBps: number;
  minTokenAgeSec: number;
  tradingKntq: string;
  totalOpenCostBasisKntq: string;
  totalShares: string;
  managerShares: string;
  navPerShare: string;
  highWaterMarkNavPerShare: string;
  epochId: number;
  tradeCount: number;
  openPositionsCount: number;
  operatorPaused: boolean;
  pendingDepositsKntq: string;
  pendingRedeemShares: string;
  managerFeeClaimable: string;
  peakNavPerShare: string;
  maxDrawdownBps: number;
  createdBlock: bigint;
  createdAt: number;
  updatedBlock: bigint;
  updatedAt: number;
}

export interface AlphaVaultPositionRecord {
  deployment: string;
  vaultAddress: Address;
  token: Address;
  tokenBalance: string;
  costBasisKntq: string;
  updatedBlock: bigint;
  updatedAt: number;
}

export interface AlphaVaultTradeRecord {
  deployment: string;
  txHash: Hex;
  logIndex: number;
  vaultAddress: Address;
  caller: Address;
  token: Address;
  isBuy: boolean;
  amountIn: string;
  amountOut: string;
  tradingKntqAfter: string;
  openPositionsCount: number;
  blockNumber: bigint;
  timestamp: number;
}

export interface AlphaVaultRequestRecord {
  deployment: string;
  vaultAddress: Address;
  account: Address;
  shares: string;
  shareUnlockAt: number;
  pendingDepositKntq: string;
  depositQueueOrder: bigint | null;
  pendingRedeemShares: string;
  redeemRequestedAt: number | null;
  redeemQueueOrder: bigint | null;
  claimableRedeemKntq: string;
  updatedBlock: bigint;
  updatedAt: number;
}

export interface AlphaVaultSnapshotRecord {
  deployment: string;
  vaultAddress: Address;
  blockNumber: bigint;
  logIndex: number;
  epochId: number;
  navPerShare: string;
  tradingKntq: string;
  totalOpenCostBasisKntq: string;
  tvlKntq: string;
  timestamp: number;
}

export interface IndexerStore {
  getState(): Promise<IndexerStateSnapshot | null>;
  getCursor(deploymentId?: string): Promise<DeploymentCursor | null>;
  getKnownPoolIds?(deploymentId?: string): Promise<ReadonlySet<Hex>>;
  getKnownAlphaVaults?(deploymentId?: string): Promise<ReadonlySet<Address>>;
  getBlock(blockNumber: bigint): Promise<IndexedBlockRecord | null>;
  getRecentBlocksAtOrBefore?(blockNumber: bigint, limit: number): Promise<readonly IndexedBlockRecord[]>;
  getEarliestBlockNumber(): Promise<bigint | null>;
  applyBatch(batch: IndexerBatchInput): Promise<void>;
  rollbackFromBlock(fromBlock: bigint, deploymentId?: string): Promise<void>;
  updateSyncStatus(status: SyncStatusUpdate): Promise<void>;
}

function compareEvents(a: DecodedPourEvent, b: DecodedPourEvent): number {
  if (a.blockNumber < b.blockNumber) return -1;
  if (a.blockNumber > b.blockNumber) return 1;
  return a.logIndex - b.logIndex;
}

function serializeEvent(event: DecodedPourEvent): string {
  return JSON.stringify(event, (_key, value: unknown) =>
    typeof value === 'bigint' ? { __bigint: value.toString() } : value,
  );
}

function deserializeEvent(rawJson: string): DecodedPourEvent {
  return JSON.parse(rawJson, (_key, value: unknown) => {
    if (typeof value === 'object' && value !== null && '__bigint' in value) {
      const record = value as { __bigint: unknown };
      if (typeof record.__bigint === 'string') {
        return BigInt(record.__bigint);
      }
    }
    return value;
  }) as DecodedPourEvent;
}

function resolveEventTokenAddress(
  event: DecodedPourEvent,
  poolToToken: ReadonlyMap<Hex, Address>,
): Address | null {
  switch (event.kind) {
    case 'TokenLaunched':
    case 'PoolRegistered':
    case 'TokenBuybackAccrued':
    case 'TokenBuybackBurned':
    case 'DividendTokenRegistered':
    case 'DividendQuoteAccrued':
    case 'DividendsDistributed':
    case 'DividendClaimed':
    case 'SocialFeeCredited':
    case 'SocialFeeClaimed':
    case 'ExpiredSocialFeeSwept':
    case 'HypeSwapRecorded':
    case 'AssetSwapRecorded':
    case 'CtoTakeoverProposed':
    case 'CtoTakeoverVetoed':
    case 'CtoTakeoverCancelled':
    case 'CtoTakeoverExecuted':
      return getAddress(event.args.token);
    case 'WinnerBuybackQueued':
    case 'WinnerBuybackDispatched':
      return getAddress(event.args.winner);
    case 'PoolFeeLowered':
    case 'PoolFeeLocked':
    case 'DevBuyBypassUpdated':
    case 'SwapFeeRouted':
    case 'SwapFeeDeferred':
    case 'ZapBuy':
    case 'ZapSell':
      return poolToToken.get(event.args.poolId.toLowerCase() as Hex) ?? null;
    case 'PoolSwap':
    case 'PoolInitialized':
      return poolToToken.get(event.args.id.toLowerCase() as Hex) ?? null;
    case 'EpochFinalized':
      return event.args.winningToken !== zeroAddress ? getAddress(event.args.winningToken) : null;
    case 'TokenWinnerProposed':
      return getAddress(event.args.token);
    case 'PourBuybackBurned':
      return getAddress(event.args.pourToken);
    default:
      return null;
  }
}

function resolveEventAlphaVaultAddress(event: DecodedPourEvent): Address | null {
  switch (event.kind) {
    case 'VaultCreated':
      return getAddress(event.args.vault);
    case 'DepositRequested':
    case 'DepositCancelled':
    case 'RedeemRequested':
    case 'RedeemCancelled':
    case 'EpochSettled':
    case 'RedeemClaimed':
    case 'ManagerFeesClaimed':
    case 'EmergencyProRataRedeemed':
    case 'OperatorPausedByDrawdown':
    case 'VaultTradeExecuted':
    case 'DividendsHarvested':
    case 'OperatorUpdated':
    case 'OperatorResumed':
      return getAddress(event.address);
    default:
      return null;
  }
}

function extractEventIndexMeta(
  event: DecodedPourEvent,
  poolToToken: ReadonlyMap<Hex, Address>,
): {
  readonly tokenAddress: Address | null;
  readonly handleHash: Hex | null;
  readonly epoch: string | null;
  readonly rolloverEpoch: string | null;
  readonly predictMarketId: string | null;
  readonly alphaVaultAddress: Address | null;
} {
  const tokenAddress = resolveEventTokenAddress(event, poolToToken);
  const alphaVaultAddress = resolveEventAlphaVaultAddress(event);
  let handleHash: Hex | null = null;
  let epoch: string | null = null;
  let rolloverEpoch: string | null = null;
  let predictMarketId: string | null = null;

  switch (event.kind) {
    case 'SocialFeeCredited':
    case 'HandleBound':
    case 'SocialFeeClaimed':
    case 'BoundWalletTransferred':
    case 'ExpiredSocialFeeSwept':
      handleHash = event.args.handleHash.toLowerCase() as Hex;
      break;
    case 'HypeSwapRecorded':
    case 'AssetSwapRecorded':
    case 'ArenaAssetConverted':
    case 'WinnerBuybackQueued':
    case 'PotFunded':
    case 'TokenWinnerProposed':
    case 'TopReferrerProposed':
      epoch = event.args.epoch.toString();
      break;
    case 'EpochPotCredited':
      epoch = event.args.targetEpoch.toString();
      break;
    case 'EpochFinalized':
      epoch = event.args.epoch.toString();
      if (event.args.surplusRolledOver > 0n) {
        rolloverEpoch = BigInt(Math.floor(event.blockTimestamp / Number(EPOCH_DURATION))).toString();
      }
      break;
    case 'MilestoneMarketCreated':
    case 'DeathmatchMarketCreated':
    case 'BetPlaced':
    case 'MilestoneCheckpointed':
    case 'CheckpointReset':
    case 'DeathmatchStartSampled':
    case 'DeathmatchEndSampled':
    case 'MarketResolved':
    case 'WinningsClaimed':
      predictMarketId = event.args.marketId.toString();
      break;
    default:
      break;
  }

  return { tokenAddress, handleHash, epoch, rolloverEpoch, predictMarketId, alphaVaultAddress };
}

function getQuotePrice(
  quoteAsset: Address,
  quoteUsdPrices: ReadonlyMap<Address, string>,
  fallback: string = '0',
): string {
  const normalized = getAddress(quoteAsset);
  return quoteUsdPrices.get(normalized) ?? (normalized === ELYSIUM_ADDRESSES.USDC ? '1' : fallback);
}

function parseDecimalToE18(raw: string | undefined | null): bigint {
  if (!raw) return 0n;
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return 0n;
  const [whole, frac = ''] = trimmed.split('.');
  const paddedFrac = frac.slice(0, 18).padEnd(18, '0');
  return BigInt(whole!) * 10n ** 18n + BigInt(paddedFrac);
}

function parseQuoteUsdPricesFromState(
  state: { readonly hypeUsdPrice?: string | null; readonly quoteUsdPricesJson?: string | null } | null | undefined,
): Map<Address, string> {
  const map = new Map<Address, string>([[ELYSIUM_ADDRESSES.USDC, '1']]);
  if (state?.hypeUsdPrice && state.hypeUsdPrice.trim().length > 0) {
    const normalized = normalizeDecimalString(state.hypeUsdPrice);
    map.set(zeroAddress, normalized);
    map.set(ELYSIUM_ADDRESSES.WHYPE, normalized);
  }
  if (state?.quoteUsdPricesJson) {
    try {
      const parsed = JSON.parse(state.quoteUsdPricesJson) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, val] of Object.entries(parsed)) {
          if (typeof val === 'string' && /^\d+(?:\.\d+)?$/.test(val.trim())) {
            map.set(getAddress(key), normalizeDecimalString(val));
          }
        }
      }
    } catch {
      // Ignore malformed persisted quoteUsdPricesJson.
    }
  }
  return map;
}

function createInitialTokenRecord(
  deploymentId: string,
  poolId: Hex,
  tokenAddress: Address,
  quoteAsset: Address,
  creator: Address,
  totalFeeBps: number,
  vaultMode: number,
  blockNumber: bigint,
  blockTimestamp: number,
  txHash: Hex,
  meta: TokenMetadataInput | undefined,
): TokenRecord {
  const token = getAddress(tokenAddress);
  const quote = getAddress(quoteAsset);
  return {
    address: token,
    deployment: deploymentId,
    poolId: poolId.toLowerCase() as Hex,
    name: meta?.name ?? 'POUR Token',
    symbol: meta?.symbol ?? 'POUR',
    creator: getAddress(creator),
    quoteAsset: quote,
    vaultMode,
    dividendRewardAsset: meta?.dividendRewardAsset ? getAddress(meta.dividendRewardAsset) : zeroAddress,
    xHandleHash: meta?.xHandleHash ? (meta.xHandleHash.toLowerCase() as Hex) : zeroHash,
    xHandle: null,
    isCto: meta?.isCto ?? false,
    ctoOriginAddress: null,
    totalFeeBps,
    feeLocked: meta?.feeLocked ?? false,
    antiSniperEnabled: meta?.antiSniperEnabled ?? false,
    tokenIsCurrency0: BigInt(token) < BigInt(quote),
    launchedAt: blockTimestamp,
    launchBlock: blockNumber,
    launchTxHash: txHash,
    devTokensOut: '0',
    sqrtPriceX96: '0',
    currentTick: 0,
    priceQuote: '0',
    priceUsd: '0',
    marketCapUsd: '0',
    volume24hUsd: '0',
    totalDividendsUsd: '0',
    totalBurnedTokens: '0',
    hasImage: false,
    pendingCtoLead: null,
    pendingCtoExecutableAt: null,
    pendingCtoSplitsJson: null,
    ctoVetoCooldownUntil: null,
  };
}

function applyTokenMetadataEvent(
  event: DecodedPourEvent,
  deploymentId: string,
  tokensByAddress: Map<Address, TokenRecord>,
  poolToToken: Map<Hex, Address>,
  tokenMetadata: ReadonlyMap<Hex, TokenMetadataInput>,
  pendingDividendRewards: Map<Address, Address>,
  devBuyBypassByPool: Map<Hex, boolean>,
  quoteUsdPrices: ReadonlyMap<Address, string>,
  defaultQuoteUsdPrice: string,
): void {
  if (event.kind === 'PoolRegistered') {
    const poolId = event.args.poolId.toLowerCase() as Hex;
    const token = getAddress(event.args.token);
    poolToToken.set(poolId, token);
    const meta = tokenMetadata.get(poolId);
    const stashedReward = pendingDividendRewards.get(token);
    if (stashedReward) {
      pendingDividendRewards.delete(token);
    }
    const existing = tokensByAddress.get(token);
    if (!existing) {
      const created = createInitialTokenRecord(
        deploymentId,
        poolId,
        token,
        event.args.quoteAsset,
        event.args.creator,
        event.args.totalFeeBps,
        event.args.vaultMode,
        event.blockNumber,
        event.blockTimestamp,
        event.txHash,
        meta,
      );
      if (stashedReward && created.dividendRewardAsset === zeroAddress) {
        created.dividendRewardAsset = stashedReward;
      }
      tokensByAddress.set(token, created);
    } else {
      if (meta) {
        existing.name = meta.name;
        existing.symbol = meta.symbol;
        if (meta.dividendRewardAsset) existing.dividendRewardAsset = getAddress(meta.dividendRewardAsset);
        if (meta.xHandleHash) existing.xHandleHash = meta.xHandleHash.toLowerCase() as Hex;
        if (meta.antiSniperEnabled !== undefined) existing.antiSniperEnabled = meta.antiSniperEnabled;
        if (meta.feeLocked !== undefined) existing.feeLocked = meta.feeLocked;
        if (meta.isCto !== undefined) existing.isCto = meta.isCto;
      }
      if (stashedReward && existing.dividendRewardAsset === zeroAddress) {
        existing.dividendRewardAsset = stashedReward;
      }
    }
    return;
  }

  if (event.kind === 'TokenLaunched') {
    const poolId = event.args.poolId.toLowerCase() as Hex;
    const token = getAddress(event.args.token);
    poolToToken.set(poolId, token);
    const meta = tokenMetadata.get(poolId);
    const stashedReward = pendingDividendRewards.get(token);
    if (stashedReward) {
      pendingDividendRewards.delete(token);
    }
    let existing = tokensByAddress.get(token);
    if (!existing) {
      existing = createInitialTokenRecord(
        deploymentId,
        poolId,
        token,
        event.args.quoteAsset,
        event.args.creator,
        200,
        event.args.vaultMode,
        event.blockNumber,
        event.blockTimestamp,
        event.txHash,
        meta,
      );
      tokensByAddress.set(token, existing);
    }
    if (stashedReward && existing.dividendRewardAsset === zeroAddress) {
      existing.dividendRewardAsset = stashedReward;
    }
    const cto = event.args.ctoOriginAddress !== zeroAddress ? getAddress(event.args.ctoOriginAddress) : null;
    existing.ctoOriginAddress = cto;
    existing.isCto = cto !== null || existing.isCto;
    existing.devTokensOut = event.args.devTokensOut.toString();
    existing.launchBlock = event.blockNumber;
    existing.launchTxHash = event.txHash;
    return;
  }

  if (event.kind === 'DividendTokenRegistered') {
    const tokenAddr = getAddress(event.args.token);
    const reward = getAddress(event.args.rewardAsset);
    const token = tokensByAddress.get(tokenAddr);
    if (token) {
      token.dividendRewardAsset = reward;
    } else {
      pendingDividendRewards.set(tokenAddr, reward);
    }
    return;
  }

  if (event.kind === 'DevBuyBypassUpdated') {
    devBuyBypassByPool.set(event.args.poolId.toLowerCase() as Hex, event.args.active);
    return;
  }

  if (event.kind === 'PoolInitialized') {
    const tokenAddr = poolToToken.get(event.args.id.toLowerCase() as Hex);
    const token = tokenAddr ? tokensByAddress.get(tokenAddr) : undefined;
    if (token) {
      token.sqrtPriceX96 = event.args.sqrtPriceX96.toString();
      token.currentTick = event.args.tick;
      if (token.priceQuote === '0' && event.args.sqrtPriceX96 > 0n) {
        const quoteDecimals = getAssetDecimals(token.quoteAsset);
        const quotePriceUsd = getQuotePrice(token.quoteAsset, quoteUsdPrices, defaultQuoteUsdPrice);
        const priceQuote = computeSwapPriceQuote({
          sqrtPriceX96: event.args.sqrtPriceX96,
          amountToken: 0n,
          amountQuote: 0n,
          tokenIsCurrency0: token.tokenIsCurrency0,
          quoteDecimals,
        });
        const priceUsd = multiplyDecimals(priceQuote, quotePriceUsd, 18);
        token.priceQuote = priceQuote;
        token.priceUsd = priceUsd;
        token.marketCapUsd = multiplyDecimals(priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18);
      }
    }
    return;
  }

  if (event.kind === 'PoolFeeLowered') {
    const tokenAddr = poolToToken.get(event.args.poolId.toLowerCase() as Hex);
    const token = tokenAddr ? tokensByAddress.get(tokenAddr) : undefined;
    if (token) {
      token.totalFeeBps = event.args.newFeeBps;
    }
    return;
  }

  if (event.kind === 'PoolFeeLocked') {
    const tokenAddr = poolToToken.get(event.args.poolId.toLowerCase() as Hex);
    const token = tokenAddr ? tokensByAddress.get(tokenAddr) : undefined;
    if (token) {
      token.feeLocked = true;
      token.totalFeeBps = event.args.lockedFeeBps;
    }
    return;
  }

  if (event.kind === 'TokenBuybackBurned') {
    const token = tokensByAddress.get(getAddress(event.args.token));
    if (token) {
      token.totalBurnedTokens = (BigInt(token.totalBurnedTokens) + event.args.tokenBurned).toString();
    }
    return;
  }

  if (event.kind === 'PourBuybackBurned') {
    const token = tokensByAddress.get(getAddress(event.args.pourToken));
    if (token) {
      token.totalBurnedTokens = (BigInt(token.totalBurnedTokens) + event.args.pourBurned).toString();
    }
    return;
  }

  if (event.kind === 'CtoTakeoverProposed') {
    const token = tokensByAddress.get(getAddress(event.args.token));
    if (token) {
      token.pendingCtoLead = getAddress(event.args.proposedLead);
      token.pendingCtoExecutableAt = event.args.executableAt;
      token.pendingCtoSplitsJson = JSON.stringify(event.args.proposedSplits);
    }
    return;
  }

  if (event.kind === 'CtoTakeoverVetoed') {
    const token = tokensByAddress.get(getAddress(event.args.token));
    if (token) {
      token.pendingCtoLead = null;
      token.pendingCtoExecutableAt = null;
      token.pendingCtoSplitsJson = null;
      token.ctoVetoCooldownUntil = event.args.cooldownUntil;
    }
    return;
  }

  if (event.kind === 'CtoTakeoverCancelled') {
    const token = tokensByAddress.get(getAddress(event.args.token));
    if (token) {
      token.pendingCtoLead = null;
      token.pendingCtoExecutableAt = null;
      token.pendingCtoSplitsJson = null;
    }
    return;
  }

  if (event.kind === 'CtoTakeoverExecuted') {
    const token = tokensByAddress.get(getAddress(event.args.token));
    if (token) {
      token.creator = getAddress(event.args.newCreator);
      token.isCto = true;
      token.pendingCtoLead = null;
      token.pendingCtoExecutableAt = null;
      token.pendingCtoSplitsJson = null;
    }
  }
}

function isSwapBuy(swap: Extract<DecodedPourEvent, { kind: 'PoolSwap' }>, token: TokenRecord): boolean {
  const tokenDelta = token.tokenIsCurrency0 ? swap.args.amount0 : swap.args.amount1;
  return tokenDelta > 0n;
}

function hasTrailingBuybackBurn(
  txEvents: readonly DecodedPourEvent[],
  swapIndex: number,
  poolId: Hex,
  tokenAddress: Address,
): number {
  for (let j = swapIndex + 1; j < txEvents.length; j += 1) {
    const ev = txEvents[j]!;
    if (ev.kind === 'PoolSwap' && ev.args.id.toLowerCase() === poolId) return -1;
    if (
      (ev.kind === 'SwapFeeRouted' || ev.kind === 'SwapFeeDeferred') &&
      ev.args.poolId.toLowerCase() === poolId
    ) {
      return -1;
    }
    if (ev.kind === 'TokenBuybackBurned' && getAddress(ev.args.token) === tokenAddress) {
      return j;
    }
  }
  return -1;
}

function matchFramedSwapEvents(
  txEvents: readonly DecodedPourEvent[],
  swapIndex: number,
  poolId: Hex,
  token: TokenRecord,
  lastConsumedEnd: number,
  usedEventIds: Set<string>,
): {
  readonly feeEvent: Extract<DecodedPourEvent, { kind: 'SwapFeeRouted' | 'SwapFeeDeferred' }> | undefined;
  readonly arenaEvent: Extract<DecodedPourEvent, { kind: 'HypeSwapRecorded' | 'AssetSwapRecorded' }> | undefined;
  readonly zapEvent: Extract<DecodedPourEvent, { kind: 'ZapBuy' | 'ZapSell' }> | undefined;
  readonly nextConsumedEnd: number;
} {
  const isArenaSwapForToken = (
    ev: DecodedPourEvent,
  ): ev is Extract<DecodedPourEvent, { kind: 'HypeSwapRecorded' | 'AssetSwapRecorded' }> =>
    (ev.kind === 'HypeSwapRecorded' || ev.kind === 'AssetSwapRecorded') && getAddress(ev.args.token) === token.address;

  const burnIdx = hasTrailingBuybackBurn(txEvents, swapIndex, poolId, token.address);
  if (burnIdx !== -1) {
    return {
      feeEvent: undefined,
      arenaEvent: undefined,
      zapEvent: undefined,
      nextConsumedEnd: Math.max(lastConsumedEnd, burnIdx),
    };
  }

  let prevSamePoolIdx = -1;
  for (let j = swapIndex - 1; j >= 0; j -= 1) {
    const ev = txEvents[j]!;
    if (ev.kind === 'PoolSwap' && ev.args.id.toLowerCase() === poolId) {
      prevSamePoolIdx = j;
      break;
    }
  }

  let nextSamePoolIdx = txEvents.length;
  for (let j = swapIndex + 1; j < txEvents.length; j += 1) {
    const ev = txEvents[j]!;
    if (ev.kind === 'PoolSwap' && ev.args.id.toLowerCase() === poolId) {
      nextSamePoolIdx = j;
      break;
    }
  }

  const lowerBound = Math.max(lastConsumedEnd, prevSamePoolIdx);

  let feeIdx = -1;
  let feeEvent: Extract<DecodedPourEvent, { kind: 'SwapFeeRouted' | 'SwapFeeDeferred' }> | undefined;
  let arenaIdx = -1;
  let arenaEvent: Extract<DecodedPourEvent, { kind: 'HypeSwapRecorded' | 'AssetSwapRecorded' }> | undefined;
  let zapIdx = -1;
  let zapEvent: Extract<DecodedPourEvent, { kind: 'ZapBuy' | 'ZapSell' }> | undefined;

  // 1. Check beforeSwap window strictly inside (lowerBound, swapIndex)
  for (let j = lowerBound + 1; j < swapIndex; j += 1) {
    const ev = txEvents[j]!;
    if (usedEventIds.has(ev.id)) continue;
    if ((ev.kind === 'SwapFeeRouted' || ev.kind === 'SwapFeeDeferred') && ev.args.poolId.toLowerCase() === poolId) {
      feeIdx = j;
      feeEvent = ev;
      break;
    }
  }

  if (feeEvent) {
    usedEventIds.add(feeEvent.id);
    for (let j = lowerBound + 1; j < swapIndex; j += 1) {
      const ev = txEvents[j]!;
      if (!usedEventIds.has(ev.id) && isArenaSwapForToken(ev)) {
        arenaIdx = j;
        arenaEvent = ev;
        usedEventIds.add(ev.id);
        break;
      }
    }
    if (!arenaEvent) {
      for (let j = swapIndex + 1; j < nextSamePoolIdx; j += 1) {
        const ev = txEvents[j]!;
        if ((ev.kind === 'SwapFeeRouted' || ev.kind === 'SwapFeeDeferred') && ev.args.poolId.toLowerCase() === poolId) {
          break;
        }
        if (ev.kind === 'TokenBuybackBurned' && getAddress(ev.args.token) === token.address) {
          break;
        }
        if (!usedEventIds.has(ev.id) && isArenaSwapForToken(ev)) {
          arenaIdx = j;
          arenaEvent = ev;
          usedEventIds.add(ev.id);
          break;
        }
      }
    }
  } else {
    // 2. Otherwise inspect afterSwap window (swapIndex, nextSamePoolIdx), ensuring we do not steal nextSwap's beforeSwap fee
    const candidateFeeIndices: number[] = [];
    for (let j = swapIndex + 1; j < nextSamePoolIdx; j += 1) {
      const ev = txEvents[j]!;
      if (usedEventIds.has(ev.id)) continue;
      if ((ev.kind === 'SwapFeeRouted' || ev.kind === 'SwapFeeDeferred') && ev.args.poolId.toLowerCase() === poolId) {
        candidateFeeIndices.push(j);
      }
    }

    let allowFirstAfterFee = candidateFeeIndices.length > 0;
    if (candidateFeeIndices.length === 1 && nextSamePoolIdx < txEvents.length) {
      const nextSwap = txEvents[nextSamePoolIdx] as Extract<DecodedPourEvent, { kind: 'PoolSwap' }>;
      const nextIsBuyback = hasTrailingBuybackBurn(txEvents, nextSamePoolIdx, poolId, token.address) !== -1;
      if (!nextIsBuyback) {
        const feePos = candidateFeeIndices[0]!;
        let matchingArena: Extract<DecodedPourEvent, { kind: 'HypeSwapRecorded' | 'AssetSwapRecorded' }> | undefined;
        for (let j = swapIndex + 1; j < feePos; j += 1) {
          const ev = txEvents[j]!;
          if (!usedEventIds.has(ev.id) && isArenaSwapForToken(ev)) {
            matchingArena = ev;
          }
        }
        const currSwap = txEvents[swapIndex] as Extract<DecodedPourEvent, { kind: 'PoolSwap' }>;
        if (
          matchingArena &&
          matchingArena.args.buyHypeVolume > 0n &&
          !isSwapBuy(currSwap, token) &&
          isSwapBuy(nextSwap, token)
        ) {
          allowFirstAfterFee = false;
        }
      }
    }

    if (allowFirstAfterFee) {
      feeIdx = candidateFeeIndices[0]!;
      feeEvent = txEvents[feeIdx] as Extract<DecodedPourEvent, { kind: 'SwapFeeRouted' | 'SwapFeeDeferred' }>;
      usedEventIds.add(feeEvent.id);

      for (let j = swapIndex + 1; j < feeIdx; j += 1) {
        const ev = txEvents[j]!;
        if (!usedEventIds.has(ev.id) && isArenaSwapForToken(ev)) {
          arenaIdx = j;
          arenaEvent = ev;
          usedEventIds.add(ev.id);
          break;
        }
      }
    }
  }

  // ZapBuy / ZapSell is emitted by ZapRouter immediately after its PoolManager.swap executes
  const zapEnd = feeIdx > swapIndex ? Math.min(nextSamePoolIdx, feeIdx + 2) : nextSamePoolIdx;
  for (let j = swapIndex + 1; j < zapEnd; j += 1) {
    const ev = txEvents[j]!;
    if (
      !usedEventIds.has(ev.id) &&
      (ev.kind === 'ZapBuy' || ev.kind === 'ZapSell') &&
      ev.args.poolId.toLowerCase() === poolId
    ) {
      zapIdx = j;
      zapEvent = ev;
      usedEventIds.add(ev.id);
      break;
    }
  }

  const nextConsumedEnd = Math.max(lastConsumedEnd, swapIndex, feeIdx, arenaIdx, zapIdx);
  return { feeEvent, arenaEvent, zapEvent, nextConsumedEnd };
}

function processIncomingBatchEvents(
  deploymentId: string,
  sortedIncoming: readonly DecodedPourEvent[],
  existingIds: ReadonlySet<string>,
  tokensByAddress: Map<Address, TokenRecord>,
  poolToToken: Map<Hex, Address>,
  tokenMetadata: ReadonlyMap<Hex, TokenMetadataInput>,
  quoteUsdPrices: ReadonlyMap<Address, string>,
  defaultQuoteUsdPrice: string,
): {
  readonly acceptedEvents: DecodedPourEvent[];
  readonly newSwaps: SwapRecord[];
  readonly newDividends: DividendConversionRecord[];
  readonly newFillerFills: FillerFillRecord[];
  readonly dirtyTokens: Set<Address>;
} {
  const acceptedEvents: DecodedPourEvent[] = [];
  const newSwaps: SwapRecord[] = [];
  const newDividends: DividendConversionRecord[] = [];
  const newFillerFills: FillerFillRecord[] = [];
  const dirtyTokens = new Set<Address>();
  const pendingDividendRewards = new Map<Address, Address>();
  const devBuyBypassByPool = new Map<Hex, boolean>();

  // Group non-duplicate events into contiguous chronological (blockNumber, txHash) slices
  const txGroups: DecodedPourEvent[][] = [];
  let currentKey = '';
  let currentGroup: DecodedPourEvent[] = [];

  for (const event of sortedIncoming) {
    if (existingIds.has(event.id)) continue;
    const key = `${event.blockNumber.toString()}:${event.txHash.toLowerCase()}`;
    if (key !== currentKey) {
      if (currentGroup.length > 0) {
        txGroups.push(currentGroup);
      }
      currentKey = key;
      currentGroup = [event];
    } else {
      currentGroup.push(event);
    }
  }
  if (currentGroup.length > 0) {
    txGroups.push(currentGroup);
  }

  for (const txEvents of txGroups) {
    const usedEventIds = new Set<string>();
    let lastConsumedEnd = -1;

    for (let i = 0; i < txEvents.length; i += 1) {
      const event = txEvents[i]!;
      applyTokenMetadataEvent(
        event,
        deploymentId,
        tokensByAddress,
        poolToToken,
        tokenMetadata,
        pendingDividendRewards,
        devBuyBypassByPool,
        quoteUsdPrices,
        defaultQuoteUsdPrice,
      );

      if (event.kind === 'PoolSwap' && !poolToToken.has(event.args.id.toLowerCase() as Hex)) {
        continue; // Ignore foreign Uniswap V4 pool swaps unrelated to POUR
      }

      const meta = extractEventIndexMeta(event, poolToToken);
      if (meta.tokenAddress) {
        dirtyTokens.add(meta.tokenAddress);
      }
      acceptedEvents.push(event);

      if (event.kind === 'FillerFilled') {
        newFillerFills.push({
          id: event.id,
          deployment: deploymentId,
          blockNumber: event.blockNumber,
          blockTimestamp: event.blockTimestamp,
          txHash: event.txHash,
          logIndex: event.logIndex,
          quoteAsset: getAddress(event.args.quoteAsset),
          rewardAsset: getAddress(event.args.rewardAsset),
          quoteIn: event.args.quoteIn.toString(),
          rewardOut: event.args.rewardOut.toString(),
        });
        continue;
      }

      if (event.kind === 'DividendsDistributed') {
        const tokenAddr = getAddress(event.args.token);
        const quoteAssetAddr = getAddress(event.args.quoteAsset);
        const rewardAssetAddr = getAddress(event.args.rewardAsset);
        const quoteDecimals = getAssetDecimals(event.args.quoteAsset);
        const quotePriceUsd = getQuotePrice(event.args.quoteAsset, quoteUsdPrices, defaultQuoteUsdPrice);
        const quoteSpentFormatted = formatDecimalFromBigInt(event.args.quoteClip, quoteDecimals, 18);
        const amountUsd = multiplyDecimals(quoteSpentFormatted, quotePriceUsd, 18);
        const viaFiller = txEvents.some(
          (ev) =>
            ev.kind === 'FillerFilled' &&
            getAddress(ev.args.quoteAsset) === quoteAssetAddr &&
            getAddress(ev.args.rewardAsset) === rewardAssetAddr,
        );

        newDividends.push({
          id: event.id,
          deployment: deploymentId,
          blockNumber: event.blockNumber,
          blockTimestamp: event.blockTimestamp,
          tokenAddress: tokenAddr,
          quoteAsset: quoteAssetAddr,
          rewardAsset: rewardAssetAddr,
          quoteSpent: event.args.quoteClip.toString(),
          rewardReceived: event.args.rewardDistributed.toString(),
          amountUsd,
          viaFiller,
          isEmergency: event.args.isEmergency,
          txHash: event.txHash,
        });

        const token = tokensByAddress.get(tokenAddr);
        if (token) {
          token.totalDividendsUsd = addDecimals(token.totalDividendsUsd, amountUsd);
          dirtyTokens.add(tokenAddr);
        }
        continue;
      }

      if (event.kind !== 'PoolSwap') {
        continue;
      }

      const poolId = event.args.id.toLowerCase() as Hex;
      const tokenAddr = poolToToken.get(poolId);
      const token = tokenAddr ? tokensByAddress.get(tokenAddr) : undefined;
      if (!token) {
        continue;
      }

      const { feeEvent, arenaEvent, zapEvent, nextConsumedEnd } = matchFramedSwapEvents(
        txEvents,
        i,
        poolId,
        token,
        lastConsumedEnd,
        usedEventIds,
      );
      lastConsumedEnd = nextConsumedEnd;

      const tokenDelta = token.tokenIsCurrency0 ? event.args.amount0 : event.args.amount1;
      const quoteDelta = token.tokenIsCurrency0 ? event.args.amount1 : event.args.amount0;
      const isBuy = tokenDelta > 0n;
      const amountToken = tokenDelta < 0n ? -tokenDelta : tokenDelta;
      const amountQuote = quoteDelta < 0n ? -quoteDelta : quoteDelta;

      const quoteDecimals = getAssetDecimals(token.quoteAsset);
      const quotePriceUsd = getQuotePrice(token.quoteAsset, quoteUsdPrices, defaultQuoteUsdPrice);
      const priceQuote = computeSwapPriceQuote({
        sqrtPriceX96: event.args.sqrtPriceX96,
        amountToken,
        amountQuote,
        tokenIsCurrency0: token.tokenIsCurrency0,
        quoteDecimals,
      });
      const priceUsd = multiplyDecimals(priceQuote, quotePriceUsd, 18);
      const swapTotalFee =
        feeEvent?.kind === 'SwapFeeRouted'
          ? feeEvent.args.totalFee
          : feeEvent?.kind === 'SwapFeeDeferred'
            ? feeEvent.args.totalFee
            : 0n;
      // Buys deduct fees in beforeSwap (or add on exact-out in afterSwap), so PoolSwap emits net quote.
      // Sells emit gross quote in PoolSwap before afterSwap deducts the fee. Record gross quote consistently.
      const grossQuoteAmount = isBuy ? amountQuote + swapTotalFee : amountQuote;
      const volumeQuoteFormatted = formatDecimalFromBigInt(grossQuoteAmount, quoteDecimals, 18);
      const volumeUsd = multiplyDecimals(volumeQuoteFormatted, quotePriceUsd, 18);

      const devBuyBypass = devBuyBypassByPool.get(poolId) ?? false;
      let protocolFee = 0n;
      let creatorFee = 0n;
      let rawReferrer: Address = zeroAddress;
      let effectiveFeeBps = 0;

      if (feeEvent?.kind === 'SwapFeeRouted') {
        protocolFee = feeEvent.args.protocolFee;
        creatorFee = feeEvent.args.creatorFee;
        rawReferrer = feeEvent.args.referrer;
        effectiveFeeBps =
          feeEvent.args.sniperExcess > 0n && !devBuyBypass
            ? Number(
                computeEffectiveFeeBps({
                  baseFeeBps: BigInt(token.totalFeeBps),
                  antiSniperEnabled: token.antiSniperEnabled,
                  isBuyingMeme: isBuy,
                  launchedAt: BigInt(token.launchedAt),
                  timestamp: BigInt(event.blockTimestamp),
                  devBuyBypass,
                }),
              )
            : token.totalFeeBps;
      } else if (feeEvent?.kind === 'SwapFeeDeferred') {
        rawReferrer = feeEvent.args.referrer;
        effectiveFeeBps = Number(
          computeEffectiveFeeBps({
            baseFeeBps: BigInt(token.totalFeeBps),
            antiSniperEnabled: token.antiSniperEnabled,
            isBuyingMeme: isBuy,
            launchedAt: BigInt(token.launchedAt),
            timestamp: BigInt(event.blockTimestamp),
            devBuyBypass,
          }),
        );
        const baseFee = (feeEvent.args.totalFee * BigInt(token.totalFeeBps)) / BigInt(effectiveFeeBps);
        protocolFee = (baseFee * PROTOCOL_FEE_BPS) / BigInt(token.totalFeeBps);
        creatorFee = baseFee - protocolFee;
      }

      if (
        rawReferrer === zeroAddress &&
        (arenaEvent?.kind === 'HypeSwapRecorded' || arenaEvent?.kind === 'AssetSwapRecorded')
      ) {
        rawReferrer = arenaEvent.args.referrer;
      }
      if (rawReferrer === zeroAddress && zapEvent && (zapEvent.kind === 'ZapBuy' || zapEvent.kind === 'ZapSell')) {
        rawReferrer = zapEvent.args.referrer;
      }

      const referrer = rawReferrer !== zeroAddress ? getAddress(rawReferrer) : null;
      const referrerFee = referrer !== null ? (protocolFee * REFERRAL_BPS) / PROTOCOL_FEE_BPS : 0n;

      let trader = event.args.sender;
      if (
        (arenaEvent?.kind === 'HypeSwapRecorded' || arenaEvent?.kind === 'AssetSwapRecorded') &&
        arenaEvent.args.buyer !== zeroAddress
      ) {
        trader = arenaEvent.args.buyer;
      } else if (zapEvent?.kind === 'ZapBuy') {
        trader = zapEvent.args.buyer;
      } else if (zapEvent?.kind === 'ZapSell') {
        trader = zapEvent.args.seller;
      }

      newSwaps.push({
        id: event.id,
        deployment: deploymentId,
        blockNumber: event.blockNumber,
        blockTimestamp: event.blockTimestamp,
        txHash: event.txHash,
        logIndex: event.logIndex,
        poolId,
        tokenAddress: token.address,
        quoteAsset: token.quoteAsset,
        trader: getAddress(trader),
        referrer,
        isBuy,
        amountToken: amountToken.toString(),
        amountQuote: grossQuoteAmount.toString(),
        priceQuote,
        priceUsd,
        volumeUsd,
        protocolFee: protocolFee.toString(),
        creatorFee: creatorFee.toString(),
        referrerFee: referrerFee.toString(),
        effectiveFeeBps,
      });

      token.sqrtPriceX96 = event.args.sqrtPriceX96.toString();
      token.currentTick = event.args.tick;
      token.priceQuote = priceQuote;
      token.priceUsd = priceUsd;
      token.marketCapUsd = multiplyDecimals(priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18);
      dirtyTokens.add(token.address);
    }
  }

  return { acceptedEvents, newSwaps, newDividends, newFillerFills, dirtyTokens };
}

function reconstructTokenStateFromEvents(
  initialFeeBps: number,
  initialCreator: Address,
  tokenEvents: readonly DecodedPourEvent[],
): {
  readonly creator: Address;
  readonly totalFeeBps: number;
  readonly feeLocked: boolean;
  readonly isCto: boolean;
  readonly ctoOriginAddress: Address | null;
  readonly dividendRewardAsset: Address;
  readonly devTokensOut: string;
  readonly totalBurnedTokens: string;
  readonly sqrtPriceX96: string;
  readonly currentTick: number;
  readonly pendingCtoLead: Address | null;
  readonly pendingCtoExecutableAt: number | null;
  readonly pendingCtoSplitsJson: string | null;
  readonly ctoVetoCooldownUntil: number | null;
} {
  let creator = getAddress(initialCreator);
  let totalFeeBps = initialFeeBps;
  let feeLocked = false;
  let isCto = false;
  let ctoOriginAddress: Address | null = null;
  let dividendRewardAsset: Address = zeroAddress;
  let devTokensOut = '0';
  let totalBurnedTokens = 0n;
  let sqrtPriceX96 = '0';
  let currentTick = 0;
  let pendingCtoLead: Address | null = null;
  let pendingCtoExecutableAt: number | null = null;
  let pendingCtoSplitsJson: string | null = null;
  let ctoVetoCooldownUntil: number | null = null;

  for (const ev of tokenEvents) {
    if (ev.kind === 'PoolRegistered') {
      totalFeeBps = ev.args.totalFeeBps;
      creator = getAddress(ev.args.creator);
    } else if (ev.kind === 'TokenLaunched') {
      creator = getAddress(ev.args.creator);
      const cto = ev.args.ctoOriginAddress !== zeroAddress ? getAddress(ev.args.ctoOriginAddress) : null;
      ctoOriginAddress = cto;
      isCto = cto !== null;
      devTokensOut = ev.args.devTokensOut.toString();
    } else if (ev.kind === 'DividendTokenRegistered') {
      dividendRewardAsset = getAddress(ev.args.rewardAsset);
    } else if (ev.kind === 'PoolFeeLowered') {
      totalFeeBps = ev.args.newFeeBps;
    } else if (ev.kind === 'PoolFeeLocked') {
      feeLocked = true;
      totalFeeBps = ev.args.lockedFeeBps;
    } else if (ev.kind === 'TokenBuybackBurned') {
      totalBurnedTokens += ev.args.tokenBurned;
    } else if (ev.kind === 'PourBuybackBurned') {
      totalBurnedTokens += ev.args.pourBurned;
    } else if (ev.kind === 'PoolInitialized' || ev.kind === 'PoolSwap') {
      sqrtPriceX96 = ev.args.sqrtPriceX96.toString();
      currentTick = ev.args.tick;
    } else if (ev.kind === 'CtoTakeoverProposed') {
      pendingCtoLead = getAddress(ev.args.proposedLead);
      pendingCtoExecutableAt = ev.args.executableAt;
      pendingCtoSplitsJson = JSON.stringify(ev.args.proposedSplits);
    } else if (ev.kind === 'CtoTakeoverVetoed') {
      pendingCtoLead = null;
      pendingCtoExecutableAt = null;
      pendingCtoSplitsJson = null;
      ctoVetoCooldownUntil = ev.args.cooldownUntil;
    } else if (ev.kind === 'CtoTakeoverCancelled') {
      pendingCtoLead = null;
      pendingCtoExecutableAt = null;
      pendingCtoSplitsJson = null;
    } else if (ev.kind === 'CtoTakeoverExecuted') {
      creator = getAddress(ev.args.newCreator);
      isCto = true;
      pendingCtoLead = null;
      pendingCtoExecutableAt = null;
      pendingCtoSplitsJson = null;
    }
  }

  return {
    creator,
    totalFeeBps,
    feeLocked,
    isCto,
    ctoOriginAddress,
    dividendRewardAsset,
    devTokensOut,
    totalBurnedTokens: totalBurnedTokens.toString(),
    sqrtPriceX96,
    currentTick,
    pendingCtoLead,
    pendingCtoExecutableAt,
    pendingCtoSplitsJson,
    ctoVetoCooldownUntil,
  };
}

function reduceSocialEvents(
  deploymentId: string,
  events: readonly DecodedPourEvent[],
  knownHandles?: ReadonlyMap<Hex, string>,
): XVaultBalanceRecord[] {
  const sorted = [...events].sort(compareEvents);
  const bindings = new Map<Hex, { boundWallet: Address | null; boundXUserId: string | null }>();
  const balances = new Map<string, XVaultBalanceRecord>();

  const ensureRow = (
    handleHash: Hex,
    tokenAddress: Address,
    quoteAsset: Address,
    blockNumber: bigint,
  ): XVaultBalanceRecord => {
    const key = `${handleHash}:${tokenAddress}:${quoteAsset}`;
    let row = balances.get(key);
    if (!row) {
      const binding = bindings.get(handleHash);
      row = {
        deployment: deploymentId,
        handleHash,
        tokenAddress,
        quoteAsset,
        xHandle: knownHandles?.get(handleHash) ?? null,
        boundWallet: binding?.boundWallet ?? null,
        boundXUserId: binding?.boundXUserId ?? null,
        unclaimedAmount: '0',
        claimedAmount: '0',
        expiredBurnedAmount: '0',
        firstAccruedAt: 0,
        expiresAt: 0,
        lastBlockNumber: blockNumber,
      };
      balances.set(key, row);
    }
    return row;
  };

  for (const event of sorted) {
    switch (event.kind) {
      case 'SocialFeeCredited': {
        const handleHash = event.args.handleHash.toLowerCase() as Hex;
        const tokenAddr = getAddress(event.args.token);
        const quoteAddr = getAddress(event.args.quoteAsset);
        const row = ensureRow(handleHash, tokenAddr, quoteAddr, event.blockNumber);
        if (row.firstAccruedAt === 0) {
          row.firstAccruedAt = event.blockTimestamp;
          row.expiresAt = event.blockTimestamp + SOCIAL_UNCLAIMED_EXPIRY_SECONDS;
        }
        row.unclaimedAmount = (BigInt(row.unclaimedAmount) + event.args.amount).toString();
        row.lastBlockNumber = event.blockNumber;
        break;
      }

      case 'HandleBound': {
        const handleHash = event.args.handleHash.toLowerCase() as Hex;
        const wallet = getAddress(event.args.wallet);
        const xUserId = event.args.xUserId.toString();
        bindings.set(handleHash, { boundWallet: wallet, boundXUserId: xUserId });
        for (const row of balances.values()) {
          if (row.handleHash === handleHash) {
            row.boundWallet = wallet;
            row.boundXUserId = xUserId;
            if (event.blockNumber > row.lastBlockNumber) {
              row.lastBlockNumber = event.blockNumber;
            }
          }
        }
        break;
      }

      case 'SocialFeeClaimed': {
        const handleHash = event.args.handleHash.toLowerCase() as Hex;
        const tokenAddr = getAddress(event.args.token);
        const quoteAddr = getAddress(event.args.quoteAsset);
        const recipient = getAddress(event.args.recipient);
        const row = ensureRow(handleHash, tokenAddr, quoteAddr, event.blockNumber);
        const currentUnclaimed = BigInt(row.unclaimedAmount);
        row.unclaimedAmount = (currentUnclaimed >= event.args.amount ? currentUnclaimed - event.args.amount : 0n).toString();
        row.claimedAmount = (BigInt(row.claimedAmount) + event.args.amount).toString();
        row.boundWallet = row.boundWallet ?? recipient;
        row.lastBlockNumber = event.blockNumber;
        break;
      }

      case 'BoundWalletTransferred': {
        const handleHash = event.args.handleHash.toLowerCase() as Hex;
        const newWallet = getAddress(event.args.newWallet);
        const prev = bindings.get(handleHash);
        bindings.set(handleHash, { boundWallet: newWallet, boundXUserId: prev?.boundXUserId ?? null });
        for (const row of balances.values()) {
          if (row.handleHash === handleHash) {
            row.boundWallet = newWallet;
            if (event.blockNumber > row.lastBlockNumber) {
              row.lastBlockNumber = event.blockNumber;
            }
          }
        }
        break;
      }

      case 'ExpiredSocialFeeSwept': {
        const handleHash = event.args.handleHash.toLowerCase() as Hex;
        const tokenAddr = getAddress(event.args.token);
        const quoteAddr = getAddress(event.args.quoteAsset);
        const row = ensureRow(handleHash, tokenAddr, quoteAddr, event.blockNumber);
        const currentUnclaimed = BigInt(row.unclaimedAmount);
        row.unclaimedAmount = (currentUnclaimed >= event.args.amount ? currentUnclaimed - event.args.amount : 0n).toString();
        row.expiredBurnedAmount = (BigInt(row.expiredBurnedAmount) + event.args.amount).toString();
        row.firstAccruedAt = 0;
        row.expiresAt = 0;
        row.lastBlockNumber = event.blockNumber;
        break;
      }

      default:
        break;
    }
  }

  return [...balances.values()];
}

function reduceArenaEvents(
  deploymentId: string,
  events: readonly DecodedPourEvent[],
  targetEpochs?: ReadonlySet<string>,
  quoteUsdPrices?: ReadonlyMap<Address, string>,
): {
  readonly epochs: DailyArenaEpochRecord[];
  readonly entries: DailyArenaEntryRecord[];
} {
  const sorted = [...events].sort(compareEvents);
  const epochs = new Map<string, DailyArenaEpochRecord>();
  const entries = new Map<string, DailyArenaEntryRecord>();
  const buyerVolumes = new Map<string, bigint>();
  const countedBuyers = new Set<string>();
  const refBuyerVolumes = new Map<string, bigint>();
  const countedRefBuyers = new Set<string>();
  const topBoards = new Map<string, Address[]>();
  const hasProposedWinner = new Set<string>();

  // Per-epoch HYPE and non-HYPE ERC-20 fee accumulators mirroring DailyArena.sol
  const tokenHypeFees = new Map<string, bigint>();
  const tokenAsset = new Map<string, Address>();
  const tokenAssetFees = new Map<string, bigint>();
  const refHypeFees = new Map<string, bigint>();
  const refAssetFees = new Map<string, Map<Address, bigint>>();
  const epochAssetConvertedIn = new Map<string, bigint>();
  const epochAssetConvertedHype = new Map<string, bigint>();
  const epochAssetImpliedRate = new Map<string, { quoteVol: bigint; hypeVol: bigint }>();

  const shouldInclude = (epochId: string): boolean => !targetEpochs || targetEpochs.has(epochId);

  const hypeUsdE18 =
    parseDecimalToE18(quoteUsdPrices?.get(zeroAddress)) ||
    parseDecimalToE18(quoteUsdPrices?.get(ELYSIUM_ADDRESSES.WHYPE));

  const convertAssetFeeToHypeWei = (epochId: string, asset: Address, rawAssetFee: bigint): bigint => {
    if (rawAssetFee <= 0n) return 0n;
    const eaKey = `${epochId}:${asset}`;
    const cIn = epochAssetConvertedIn.get(eaKey) ?? 0n;
    if (cIn > 0n) {
      const cHype = epochAssetConvertedHype.get(eaKey) ?? 0n;
      return (rawAssetFee * cHype) / cIn;
    }
    // Pre-conversion estimate so non-HYPE tokens/referrers show live weights and remain discoverable by keeper.
    if (hypeUsdE18 > 0n && quoteUsdPrices) {
      const assetUsdE18 = parseDecimalToE18(getQuotePrice(asset, quoteUsdPrices, '0'));
      if (assetUsdE18 > 0n) {
        const decimals = getAssetDecimals(asset);
        const amt18 =
          decimals <= 18
            ? rawAssetFee * 10n ** BigInt(18 - decimals)
            : rawAssetFee / 10n ** BigInt(decimals - 18);
        return (amt18 * assetUsdE18) / hypeUsdE18;
      }
    }
    const implied = epochAssetImpliedRate.get(eaKey);
    if (implied && implied.quoteVol > 0n && implied.hypeVol > 0n) {
      return (rawAssetFee * implied.hypeVol) / implied.quoteVol;
    }
    return 0n;
  };

  const ensureEpoch = (epochId: string, updatedAt: number): DailyArenaEpochRecord => {
    let row = epochs.get(epochId);
    if (!row) {
      row = {
        deployment: deploymentId,
        epoch: epochId,
        potHype: '0',
        finalized: false,
        leadingToken: null,
        leadingTokenScore: '0',
        winnerToken: null,
        buybackAmount: '0',
        referrerTotalAwarded: '0',
        rolloverAmount: '0',
        challengeWindowEnd: ((BigInt(epochId) + 1n) * EPOCH_DURATION + CHALLENGE_WINDOW).toString(),
        finalizedBlock: null,
        updatedAt,
      };
      epochs.set(epochId, row);
    }
    return row;
  };

  const ensureEntry = (
    epochId: string,
    entryType: 'token' | 'referrer',
    address: Address,
    blockNumber: bigint,
  ): DailyArenaEntryRecord => {
    const key = `${epochId}:${entryType}:${address}`;
    let row = entries.get(key);
    if (!row) {
      row = {
        deployment: deploymentId,
        epoch: epochId,
        entryType,
        address,
        feesHype: '0',
        uniqueParticipants: 0,
        isCtoBoost: false,
        score: '0',
        proposedRank: null,
        lastBlockNumber: blockNumber,
      };
      entries.set(key, row);
    }
    return row;
  };

  const recomputeTokenEntry = (epochId: string, tokenAddr: Address, entry: DailyArenaEntryRecord): bigint => {
    const tkKey = `${epochId}:${tokenAddr}`;
    let totalHype = tokenHypeFees.get(tkKey) ?? 0n;
    const asset = tokenAsset.get(tkKey);
    if (asset) {
      totalHype += convertAssetFeeToHypeWei(epochId, asset, tokenAssetFees.get(tkKey) ?? 0n);
    }
    entry.feesHype = totalHype.toString();
    const newScore = computeTokenScore({
      epochTokenFees: totalHype,
      uniqueBuyers: BigInt(entry.uniqueParticipants),
      isCtoDayOne: entry.isCtoBoost,
    });
    entry.score = newScore.toString();
    return newScore;
  };

  const recomputeRefEntry = (epochId: string, refAddr: Address, entry: DailyArenaEntryRecord): bigint => {
    const rkKey = `${epochId}:${refAddr}`;
    let totalHype = refHypeFees.get(rkKey) ?? 0n;
    const assetMap = refAssetFees.get(rkKey);
    if (assetMap) {
      for (const [asset, rawFees] of assetMap.entries()) {
        totalHype += convertAssetFeeToHypeWei(epochId, asset, rawFees);
      }
    }
    entry.feesHype = totalHype.toString();
    const newScore = computeReferrerScore({
      epochRefFees: totalHype,
      uniqueUsers: BigInt(entry.uniqueParticipants),
    });
    entry.score = newScore.toString();
    return newScore;
  };

  const recomputeLeadingToken = (epochId: string): void => {
    const epochRow = epochs.get(epochId);
    if (!epochRow || epochRow.finalized || hasProposedWinner.has(epochId)) return;
    let bestToken: Address | null = null;
    let bestScore = 0n;
    for (const entry of entries.values()) {
      if (entry.epoch !== epochId || entry.entryType !== 'token') continue;
      const score = BigInt(entry.score);
      if (score > bestScore) {
        bestScore = score;
        bestToken = entry.address;
      }
    }
    epochRow.leadingToken = bestToken;
    epochRow.leadingTokenScore = bestScore.toString();
  };

  const recordBuyerVolume = (
    epochId: string,
    tokenAddr: Address,
    tokenEntry: DailyArenaEntryRecord,
    buyerAddr: Address,
    refAddr: Address,
    refEntry: DailyArenaEntryRecord | null,
    buyHypeVolume: bigint,
  ): void => {
    if (buyHypeVolume <= 0n || buyerAddr === zeroAddress) return;
    const buyerKey = `${epochId}:${tokenAddr}:${buyerAddr}`;
    if (!countedBuyers.has(buyerKey)) {
      const nextVol = (buyerVolumes.get(buyerKey) ?? 0n) + buyHypeVolume;
      buyerVolumes.set(buyerKey, nextVol);
      if (nextVol >= MIN_BUYER_THRESHOLD) {
        countedBuyers.add(buyerKey);
        tokenEntry.uniqueParticipants += 1;
      }
    }
    if (refEntry && refAddr !== zeroAddress && refAddr !== buyerAddr) {
      const refBuyerKey = `${epochId}:${refAddr}:${buyerAddr}`;
      if (!countedRefBuyers.has(refBuyerKey)) {
        const nextRefVol = (refBuyerVolumes.get(refBuyerKey) ?? 0n) + buyHypeVolume;
        refBuyerVolumes.set(refBuyerKey, nextRefVol);
        if (nextRefVol >= MIN_BUYER_THRESHOLD) {
          countedRefBuyers.add(refBuyerKey);
          refEntry.uniqueParticipants += 1;
        }
      }
    }
  };

  for (const event of sorted) {
    switch (event.kind) {
      case 'HypeSwapRecorded': {
        const epochId = event.args.epoch.toString();
        if (!shouldInclude(epochId)) break;

        const epochRow = ensureEpoch(epochId, event.blockTimestamp);
        epochRow.potHype = (BigInt(epochRow.potHype) + event.args.potContributionHype).toString();
        epochRow.updatedAt = event.blockTimestamp;

        const tokenAddr = getAddress(event.args.token);
        const tokenEntry = ensureEntry(epochId, 'token', tokenAddr, event.blockNumber);
        const tkKey = `${epochId}:${tokenAddr}`;
        tokenHypeFees.set(tkKey, (tokenHypeFees.get(tkKey) ?? 0n) + event.args.protocolFeeHype);
        tokenEntry.isCtoBoost = tokenEntry.isCtoBoost || event.args.isCtoDayOne;
        tokenEntry.lastBlockNumber = event.blockNumber;

        const buyerAddr = getAddress(event.args.buyer);
        const refAddr = getAddress(event.args.referrer);
        const hasRef = refAddr !== zeroAddress && refAddr !== buyerAddr;
        const refEntry = hasRef ? ensureEntry(epochId, 'referrer', refAddr, event.blockNumber) : null;
        if (refEntry) {
          const rkKey = `${epochId}:${refAddr}`;
          refHypeFees.set(rkKey, (refHypeFees.get(rkKey) ?? 0n) + event.args.protocolFeeHype);
          refEntry.lastBlockNumber = event.blockNumber;
        }

        recordBuyerVolume(epochId, tokenAddr, tokenEntry, buyerAddr, refAddr, refEntry, event.args.buyHypeVolume);

        recomputeTokenEntry(epochId, tokenAddr, tokenEntry);
        recomputeLeadingToken(epochId);
        if (refEntry) {
          recomputeRefEntry(epochId, refAddr, refEntry);
        }
        break;
      }

      case 'AssetSwapRecorded': {
        const epochId = event.args.epoch.toString();
        if (!shouldInclude(epochId)) break;

        const epochRow = ensureEpoch(epochId, event.blockTimestamp);
        epochRow.updatedAt = event.blockTimestamp;

        const assetAddr = getAddress(event.args.asset);
        const tokenAddr = getAddress(event.args.token);
        const tokenEntry = ensureEntry(epochId, 'token', tokenAddr, event.blockNumber);
        const tkKey = `${epochId}:${tokenAddr}`;
        if (!tokenAsset.has(tkKey) && assetAddr !== zeroAddress) {
          tokenAsset.set(tkKey, assetAddr);
        }
        if (event.args.protocolFeeAsset > 0n) {
          tokenAssetFees.set(tkKey, (tokenAssetFees.get(tkKey) ?? 0n) + event.args.protocolFeeAsset);
        }
        tokenEntry.isCtoBoost = tokenEntry.isCtoBoost || event.args.isCtoDayOne;
        tokenEntry.lastBlockNumber = event.blockNumber;

        if (event.args.buyQuoteVolume > 0n && event.args.buyHypeVolume > 0n) {
          const eaKey = `${epochId}:${assetAddr}`;
          const prev = epochAssetImpliedRate.get(eaKey) ?? { quoteVol: 0n, hypeVol: 0n };
          epochAssetImpliedRate.set(eaKey, {
            quoteVol: prev.quoteVol + event.args.buyQuoteVolume,
            hypeVol: prev.hypeVol + event.args.buyHypeVolume,
          });
        }

        const buyerAddr = getAddress(event.args.buyer);
        const refAddr = getAddress(event.args.referrer);
        const hasRef = refAddr !== zeroAddress && refAddr !== buyerAddr;
        const refEntry = hasRef ? ensureEntry(epochId, 'referrer', refAddr, event.blockNumber) : null;
        if (refEntry) {
          if (event.args.protocolFeeAsset > 0n) {
            const rkKey = `${epochId}:${refAddr}`;
            let assetMap = refAssetFees.get(rkKey);
            if (!assetMap) {
              assetMap = new Map<Address, bigint>();
              refAssetFees.set(rkKey, assetMap);
            }
            assetMap.set(assetAddr, (assetMap.get(assetAddr) ?? 0n) + event.args.protocolFeeAsset);
          }
          refEntry.lastBlockNumber = event.blockNumber;
        }

        recordBuyerVolume(epochId, tokenAddr, tokenEntry, buyerAddr, refAddr, refEntry, event.args.buyHypeVolume);

        recomputeTokenEntry(epochId, tokenAddr, tokenEntry);
        recomputeLeadingToken(epochId);
        if (refEntry) {
          recomputeRefEntry(epochId, refAddr, refEntry);
        }
        break;
      }

      case 'ArenaAssetConverted': {
        const epochId = event.args.epoch.toString();
        if (!shouldInclude(epochId)) break;

        const epochRow = ensureEpoch(epochId, event.blockTimestamp);
        epochRow.potHype = (BigInt(epochRow.potHype) + event.args.hypeOut).toString();
        epochRow.updatedAt = event.blockTimestamp;

        const assetAddr = getAddress(event.args.asset);
        const eaKey = `${epochId}:${assetAddr}`;
        epochAssetConvertedIn.set(eaKey, (epochAssetConvertedIn.get(eaKey) ?? 0n) + event.args.assetIn);
        epochAssetConvertedHype.set(eaKey, (epochAssetConvertedHype.get(eaKey) ?? 0n) + event.args.hypeOut);

        for (const entry of entries.values()) {
          if (entry.epoch !== epochId) continue;
          if (entry.entryType === 'token') {
            if (tokenAsset.get(`${epochId}:${entry.address}`) === assetAddr) {
              recomputeTokenEntry(epochId, entry.address, entry);
              entry.lastBlockNumber = event.blockNumber;
            }
          } else {
            const assetMap = refAssetFees.get(`${epochId}:${entry.address}`);
            if (assetMap && assetMap.has(assetAddr)) {
              recomputeRefEntry(epochId, entry.address, entry);
              entry.lastBlockNumber = event.blockNumber;
            }
          }
        }
        recomputeLeadingToken(epochId);
        break;
      }

      case 'PotFunded': {
        const epochId = event.args.epoch.toString();
        if (!shouldInclude(epochId)) break;
        const epochRow = ensureEpoch(epochId, event.blockTimestamp);
        epochRow.potHype = (BigInt(epochRow.potHype) + event.args.amount).toString();
        epochRow.updatedAt = event.blockTimestamp;
        break;
      }

      case 'EpochPotCredited': {
        const epochId = event.args.targetEpoch.toString();
        if (!shouldInclude(epochId)) break;
        const epochRow = ensureEpoch(epochId, event.blockTimestamp);
        epochRow.potHype = (BigInt(epochRow.potHype) + event.args.amount).toString();
        epochRow.updatedAt = event.blockTimestamp;
        break;
      }

      case 'TokenWinnerProposed': {
        const epochId = event.args.epoch.toString();
        if (!shouldInclude(epochId)) break;
        hasProposedWinner.add(epochId);
        const epochRow = ensureEpoch(epochId, event.blockTimestamp);
        epochRow.leadingToken = getAddress(event.args.token);
        epochRow.leadingTokenScore = event.args.score.toString();
        epochRow.updatedAt = event.blockTimestamp;
        break;
      }

      case 'TopReferrerProposed': {
        const epochId = event.args.epoch.toString();
        if (!shouldInclude(epochId)) break;
        ensureEpoch(epochId, event.blockTimestamp);
        const refAddr = getAddress(event.args.referrer);
        const rank = Number(event.args.rank);
        const refEntry = ensureEntry(epochId, 'referrer', refAddr, event.blockNumber);
        refEntry.score = event.args.score.toString();
        refEntry.lastBlockNumber = event.blockNumber;

        if (rank >= 0 && rank < 5) {
          let board = topBoards.get(epochId);
          if (!board) {
            board = [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress];
            topBoards.set(epochId, board);
          }
          const existingIdx = board.indexOf(refAddr);
          if (existingIdx !== -1) {
            board.splice(existingIdx, 1);
            board.push(zeroAddress);
          }
          for (let j = 4; j > rank; j -= 1) {
            board[j] = board[j - 1]!;
          }
          board[rank] = refAddr;

          for (const entry of entries.values()) {
            if (entry.epoch === epochId && entry.entryType === 'referrer') {
              const slotIdx = board.indexOf(entry.address);
              entry.proposedRank = slotIdx !== -1 ? slotIdx : null;
            }
          }
        }
        break;
      }

      case 'EpochFinalized': {
        const epochId = event.args.epoch.toString();
        if (shouldInclude(epochId)) {
          const epochRow = ensureEpoch(epochId, event.blockTimestamp);
          epochRow.finalized = true;
          epochRow.winnerToken = event.args.winningToken !== zeroAddress ? getAddress(event.args.winningToken) : null;
          epochRow.buybackAmount = event.args.buybackAmount.toString();
          epochRow.referrerTotalAwarded = event.args.referrerTotalAwarded.toString();
          epochRow.rolloverAmount = event.args.surplusRolledOver.toString();
          epochRow.finalizedBlock = event.blockNumber;
          epochRow.updatedAt = event.blockTimestamp;
        }
        if (event.args.surplusRolledOver > 0n) {
          const rolloverEpochId = BigInt(Math.floor(event.blockTimestamp / Number(EPOCH_DURATION))).toString();
          if (shouldInclude(rolloverEpochId)) {
            const nextEpochRow = ensureEpoch(rolloverEpochId, event.blockTimestamp);
            nextEpochRow.potHype = (BigInt(nextEpochRow.potHype) + event.args.surplusRolledOver).toString();
            nextEpochRow.updatedAt = event.blockTimestamp;
          }
        }
        break;
      }

      default:
        break;
    }
  }

  return {
    epochs: [...epochs.values()],
    entries: [...entries.values()],
  };
}

function toCandleInputs(swapRecords: readonly SwapRecord[]): CandleSwapInput[] {
  return swapRecords.map((swap) => ({
    tokenAddress: swap.tokenAddress,
    blockNumber: swap.blockNumber,
    blockTimestamp: swap.blockTimestamp,
    logIndex: swap.logIndex,
    priceUsd: swap.priceUsd,
    volumeQuote: formatDecimalFromBigInt(BigInt(swap.amountQuote), getAssetDecimals(swap.quoteAsset), 18),
    volumeUsd: swap.volumeUsd,
  }));
}

function predictMarketKey(deployment: string, marketId: bigint | string): string {
  return `${deployment}:${marketId.toString()}`;
}

function predictClaimKey(deployment: string, marketId: bigint | string, claimer: Address): string {
  return `${deployment}:${marketId.toString()}:${claimer.toLowerCase()}`;
}

function median3(a: number, b: number, c: number): number {
  let x = a;
  let y = b;
  let z = c;
  if (x > y) [x, y] = [y, x];
  if (y > z) [y, z] = [z, y];
  if (x > y) [x, y] = [y, x];
  return y;
}

function buildInitialPredictMarket(
  deploymentId: string,
  event: Extract<DecodedPourEvent, { kind: 'MilestoneMarketCreated' | 'DeathmatchMarketCreated' }>,
  tokensByAddress: ReadonlyMap<Address, TokenRecord>,
  meta: PredictMarketMetadataInput | undefined,
): PredictMarketRecord {
  const marketId = event.args.marketId;
  const id = predictMarketKey(deploymentId, marketId);
  if (event.kind === 'MilestoneMarketCreated') {
    const tokenA = getAddress(event.args.token);
    const knownA = tokensByAddress.get(tokenA);
    const tokenAIsCurrency0 =
      meta?.tokenAIsCurrency0 ?? knownA?.tokenIsCurrency0 ?? event.args.targetTick >= event.args.startTick;
    return {
      id,
      deployment: deploymentId,
      marketId,
      kind: PREDICT_MARKET_KIND.MILESTONE,
      tokenA,
      tokenB: null,
      poolIdA: meta?.poolIdA ?? (event.args.poolId.toLowerCase() as Hex),
      poolIdB: null,
      tokenAIsCurrency0,
      tokenBIsCurrency0: false,
      startTickA: event.args.startTick,
      startTickB: 0,
      targetTick: event.args.targetTick,
      targetTickOffset: Math.abs(event.args.targetTick - event.args.startTick),
      startAt: event.blockTimestamp,
      betCloseAt: event.args.betCloseAt,
      resolveAt: event.args.resolveAt,
      feeBps: meta?.feeBps ?? PREDICT_DEFAULT_FEE_BPS,
      maxTotalPotKntq: event.args.maxTotalPotKntq.toString(),
      yesPoolKntq: '0',
      noPoolKntq: '0',
      distributablePotKntq: '0',
      burnFeeKntq: '0',
      partnerFeeKntq: '0',
      partnerRecipient: meta?.partnerRecipient ?? knownA?.creator ?? zeroAddress,
      hitCount: 0,
      lastHitAt: 0,
      milestoneHit: false,
      startSamplesCount: 0,
      lastStartSampleAt: 0,
      endSamplesCount: 0,
      lastEndSampleAt: 0,
      startLocked: false,
      endLocked: false,
      endTickA: 0,
      endTickB: 0,
      outcome: PREDICT_OUTCOME.UNRESOLVED,
      createdBlock: event.blockNumber,
      resolvedBlock: null,
      updatedAt: event.blockTimestamp,
    };
  }

  const tokenA = getAddress(event.args.tokenA);
  const tokenB = getAddress(event.args.tokenB);
  const knownA = tokensByAddress.get(tokenA);
  const knownB = tokensByAddress.get(tokenB);
  return {
    id,
    deployment: deploymentId,
    marketId,
    kind: PREDICT_MARKET_KIND.DEATHMATCH,
    tokenA,
    tokenB,
    poolIdA: meta?.poolIdA ?? knownA?.poolId ?? zeroHash,
    poolIdB: meta?.poolIdB ?? knownB?.poolId ?? null,
    tokenAIsCurrency0: meta?.tokenAIsCurrency0 ?? knownA?.tokenIsCurrency0 ?? true,
    tokenBIsCurrency0: meta?.tokenBIsCurrency0 ?? knownB?.tokenIsCurrency0 ?? true,
    startTickA: 0,
    startTickB: 0,
    targetTick: 0,
    targetTickOffset: 0,
    startAt: event.blockTimestamp,
    betCloseAt: event.args.betCloseAt,
    resolveAt: event.args.resolveAt,
    feeBps: meta?.feeBps ?? PREDICT_DEFAULT_FEE_BPS,
    maxTotalPotKntq: event.args.maxTotalPotKntq.toString(),
    yesPoolKntq: '0',
    noPoolKntq: '0',
    distributablePotKntq: '0',
    burnFeeKntq: '0',
    partnerFeeKntq: '0',
    partnerRecipient: meta?.partnerRecipient ?? zeroAddress,
    hitCount: 0,
    lastHitAt: 0,
    milestoneHit: false,
    startSamplesCount: 0,
    lastStartSampleAt: 0,
    endSamplesCount: 0,
    lastEndSampleAt: 0,
    startLocked: false,
    endLocked: false,
    endTickA: 0,
    endTickB: 0,
    outcome: PREDICT_OUTCOME.UNRESOLVED,
    createdBlock: event.blockNumber,
    resolvedBlock: null,
    updatedAt: event.blockTimestamp,
  };
}

function reducePredictMarketState(
  base: PredictMarketRecord,
  marketEvents: readonly DecodedPourEvent[],
): PredictMarketRecord {
  const sorted = [...marketEvents].sort(compareEvents);
  let yesPool = 0n;
  let noPool = 0n;
  let distributablePot = '0';
  let burnFee = '0';
  let partnerFee = '0';
  let hitCount = 0;
  let lastHitAt = 0;
  let milestoneHit = false;
  let startSamplesCount = 0;
  let lastStartSampleAt = 0;
  let endSamplesCount = 0;
  let lastEndSampleAt = 0;
  let startLocked = false;
  let endLocked = false;
  let startTickA = base.kind === PREDICT_MARKET_KIND.MILESTONE ? base.startTickA : 0;
  let startTickB = 0;
  let endTickA = 0;
  let endTickB = 0;
  let outcome: number = PREDICT_OUTCOME.UNRESOLVED;
  let resolvedBlock: bigint | null = null;
  let updatedAt = base.startAt;

  const startTicksA: number[] = [];
  const startTicksB: number[] = [];
  const endTicksA: number[] = [];
  const endTicksB: number[] = [];

  for (const ev of sorted) {
    switch (ev.kind) {
      case 'MilestoneMarketCreated':
        startTickA = ev.args.startTick;
        updatedAt = ev.blockTimestamp;
        break;
      case 'DeathmatchMarketCreated':
        updatedAt = ev.blockTimestamp;
        break;
      case 'BetPlaced':
        if (ev.args.side === PREDICT_SIDE.YES) {
          yesPool += ev.args.amountKntq;
        } else if (ev.args.side === PREDICT_SIDE.NO) {
          noPool += ev.args.amountKntq;
        }
        updatedAt = ev.blockTimestamp;
        break;
      case 'MilestoneCheckpointed':
        hitCount = ev.args.hitCount;
        lastHitAt = ev.blockTimestamp;
        milestoneHit = ev.args.milestoneHit;
        updatedAt = ev.blockTimestamp;
        break;
      case 'CheckpointReset':
        hitCount = 0;
        lastHitAt = 0;
        updatedAt = ev.blockTimestamp;
        break;
      case 'DeathmatchStartSampled':
        startSamplesCount = ev.args.sampleCount;
        lastStartSampleAt = ev.blockTimestamp;
        startTicksA.push(ev.args.tickA);
        startTicksB.push(ev.args.tickB);
        startLocked = ev.args.startLocked;
        if (ev.args.startLocked && startTicksA.length >= 3 && startTicksB.length >= 3) {
          startTickA = median3(startTicksA[0]!, startTicksA[1]!, startTicksA[2]!);
          startTickB = median3(startTicksB[0]!, startTicksB[1]!, startTicksB[2]!);
        }
        updatedAt = ev.blockTimestamp;
        break;
      case 'DeathmatchEndSampled':
        endSamplesCount = ev.args.sampleCount;
        lastEndSampleAt = ev.blockTimestamp;
        endTicksA.push(ev.args.tickA);
        endTicksB.push(ev.args.tickB);
        endLocked = ev.args.endLocked;
        if (ev.args.endLocked && endTicksA.length >= 3 && endTicksB.length >= 3) {
          endTickA = median3(endTicksA[0]!, endTicksA[1]!, endTicksA[2]!);
          endTickB = median3(endTicksB[0]!, endTicksB[1]!, endTicksB[2]!);
        }
        updatedAt = ev.blockTimestamp;
        break;
      case 'MarketResolved':
        outcome = ev.args.outcome;
        distributablePot = ev.args.distributablePot.toString();
        burnFee = ev.args.burnFee.toString();
        partnerFee = ev.args.partnerFee.toString();
        resolvedBlock = ev.blockNumber;
        updatedAt = ev.blockTimestamp;
        break;
      case 'WinningsClaimed':
        updatedAt = ev.blockTimestamp;
        break;
      default:
        break;
    }
  }

  return {
    ...base,
    startTickA,
    startTickB,
    yesPoolKntq: yesPool.toString(),
    noPoolKntq: noPool.toString(),
    distributablePotKntq: distributablePot,
    burnFeeKntq: burnFee,
    partnerFeeKntq: partnerFee,
    hitCount,
    lastHitAt,
    milestoneHit,
    startSamplesCount,
    lastStartSampleAt,
    endSamplesCount,
    lastEndSampleAt,
    startLocked,
    endLocked,
    endTickA,
    endTickB,
    outcome,
    resolvedBlock,
    updatedAt,
  };
}

function rowToPredictMarketRecord(row: schema.PredictMarketRow): PredictMarketRecord {
  return {
    id: row.id,
    deployment: row.deployment,
    marketId: row.marketId,
    kind: row.kind,
    tokenA: getAddress(row.tokenA),
    tokenB: row.tokenB ? getAddress(row.tokenB) : null,
    poolIdA: row.poolIdA as Hex,
    poolIdB: row.poolIdB ? (row.poolIdB as Hex) : null,
    tokenAIsCurrency0: row.tokenAIsCurrency0,
    tokenBIsCurrency0: row.tokenBIsCurrency0,
    startTickA: row.startTickA,
    startTickB: row.startTickB,
    targetTick: row.targetTick,
    targetTickOffset: row.targetTickOffset,
    startAt: row.startAt,
    betCloseAt: row.betCloseAt,
    resolveAt: row.resolveAt,
    feeBps: row.feeBps,
    maxTotalPotKntq: row.maxTotalPotKntq,
    yesPoolKntq: row.yesPoolKntq,
    noPoolKntq: row.noPoolKntq,
    distributablePotKntq: row.distributablePotKntq,
    burnFeeKntq: row.burnFeeKntq,
    partnerFeeKntq: row.partnerFeeKntq,
    partnerRecipient: getAddress(row.partnerRecipient),
    hitCount: row.hitCount,
    lastHitAt: row.lastHitAt,
    milestoneHit: row.milestoneHit,
    startSamplesCount: row.startSamplesCount,
    lastStartSampleAt: row.lastStartSampleAt,
    endSamplesCount: row.endSamplesCount,
    lastEndSampleAt: row.lastEndSampleAt,
    startLocked: row.startLocked,
    endLocked: row.endLocked,
    endTickA: row.endTickA,
    endTickB: row.endTickB,
    outcome: row.outcome,
    createdBlock: row.createdBlock,
    resolvedBlock: row.resolvedBlock ?? null,
    updatedAt: row.updatedAt,
  };
}

function extractPredictChildRecords(
  deploymentId: string,
  events: readonly DecodedPourEvent[],
): {
  readonly newBets: PredictBetRecord[];
  readonly newCheckpoints: PredictCheckpointRecord[];
  readonly newClaims: PredictClaimRecord[];
} {
  const newBets: PredictBetRecord[] = [];
  const newCheckpoints: PredictCheckpointRecord[] = [];
  const newClaims: PredictClaimRecord[] = [];

  for (const ev of events) {
    switch (ev.kind) {
      case 'BetPlaced':
        newBets.push({
          id: ev.id,
          deployment: deploymentId,
          marketKey: predictMarketKey(deploymentId, ev.args.marketId),
          marketId: ev.args.marketId,
          bettor: getAddress(ev.args.bettor),
          side: ev.args.side,
          amountKntq: ev.args.amountKntq.toString(),
          blockNumber: ev.blockNumber,
          blockTimestamp: ev.blockTimestamp,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
          claimed: false,
          claimedPayoutKntq: '0',
          claimedBlock: null,
        });
        break;
      case 'MilestoneCheckpointed':
        newCheckpoints.push({
          id: ev.id,
          deployment: deploymentId,
          marketKey: predictMarketKey(deploymentId, ev.args.marketId),
          marketId: ev.args.marketId,
          eventKind: 'hit',
          hitCount: ev.args.hitCount,
          tickA: ev.args.liveTick,
          tickB: null,
          locked: ev.args.milestoneHit,
          actor: null,
          blockNumber: ev.blockNumber,
          blockTimestamp: ev.blockTimestamp,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
        });
        break;
      case 'CheckpointReset':
        newCheckpoints.push({
          id: ev.id,
          deployment: deploymentId,
          marketKey: predictMarketKey(deploymentId, ev.args.marketId),
          marketId: ev.args.marketId,
          eventKind: 'reset',
          hitCount: 0,
          tickA: ev.args.liveTick,
          tickB: null,
          locked: false,
          actor: getAddress(ev.args.challenger),
          blockNumber: ev.blockNumber,
          blockTimestamp: ev.blockTimestamp,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
        });
        break;
      case 'DeathmatchStartSampled':
        newCheckpoints.push({
          id: ev.id,
          deployment: deploymentId,
          marketKey: predictMarketKey(deploymentId, ev.args.marketId),
          marketId: ev.args.marketId,
          eventKind: 'start_sample',
          hitCount: ev.args.sampleCount,
          tickA: ev.args.tickA,
          tickB: ev.args.tickB,
          locked: ev.args.startLocked,
          actor: null,
          blockNumber: ev.blockNumber,
          blockTimestamp: ev.blockTimestamp,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
        });
        break;
      case 'DeathmatchEndSampled':
        newCheckpoints.push({
          id: ev.id,
          deployment: deploymentId,
          marketKey: predictMarketKey(deploymentId, ev.args.marketId),
          marketId: ev.args.marketId,
          eventKind: 'end_sample',
          hitCount: ev.args.sampleCount,
          tickA: ev.args.tickA,
          tickB: ev.args.tickB,
          locked: ev.args.endLocked,
          actor: null,
          blockNumber: ev.blockNumber,
          blockTimestamp: ev.blockTimestamp,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
        });
        break;
      case 'WinningsClaimed': {
        const claimer = getAddress(ev.args.claimer);
        newClaims.push({
          id: predictClaimKey(deploymentId, ev.args.marketId, claimer),
          deployment: deploymentId,
          marketKey: predictMarketKey(deploymentId, ev.args.marketId),
          marketId: ev.args.marketId,
          claimer,
          payoutKntq: ev.args.payoutKntq.toString(),
          blockNumber: ev.blockNumber,
          blockTimestamp: ev.blockTimestamp,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
        });
        break;
      }
      default:
        break;
    }
  }

  return { newBets, newCheckpoints, newClaims };
}

const ALPHA_VAULT_VIRTUAL_SHARES = 1_000n;
const ALPHA_VAULT_VIRTUAL_ASSETS = 1_000n;
const ALPHA_VAULT_MAX_SETTLE_BATCH = 50;

function alphaVaultMapKey(deployment: string, vaultAddress: Address): string {
  return `${deployment}:${vaultAddress}`;
}

interface ReducedAlphaVaultResult {
  readonly vault: AlphaVaultRecord;
  readonly positions: AlphaVaultPositionRecord[];
  readonly trades: AlphaVaultTradeRecord[];
  readonly requests: AlphaVaultRequestRecord[];
  readonly snapshots: AlphaVaultSnapshotRecord[];
}

function reduceAlphaVaultEvents(
  deploymentId: string,
  events: readonly DecodedPourEvent[],
): ReducedAlphaVaultResult | null {
  const sorted = [...events].sort(compareEvents);
  const createEvent = sorted.find(
    (ev): ev is Extract<DecodedPourEvent, { kind: 'VaultCreated' }> => ev.kind === 'VaultCreated',
  );
  if (!createEvent) return null;

  const vaultAddress = getAddress(createEvent.args.vault);
  const manager = getAddress(createEvent.args.manager);
  let operator = getAddress(createEvent.args.operator);
  const seed = createEvent.args.managerSeedKntq;
  let tradingKntq = seed;
  let totalShares = seed;
  let navPerShare = computeVaultNavPerShare(tradingKntq, totalShares);
  let highWaterMarkNavPerShare = navPerShare;
  let peakNavPerShare = navPerShare;
  let maxDrawdownBps = 0;
  let epochId = 0;
  let tradeCount = 0;
  let openPositionsCount = 0;
  let operatorPaused = false;
  let managerFeeClaimable = 0n;
  let updatedBlock = createEvent.blockNumber;
  let updatedAt = createEvent.blockTimestamp;

  const positions = new Map<
    Address,
    { tokenBalance: bigint; costBasisKntq: bigint; updatedBlock: bigint; updatedAt: number }
  >();
  const trades: AlphaVaultTradeRecord[] = [];
  const snapshots: AlphaVaultSnapshotRecord[] = [];
  const reqs = new Map<
    Address,
    {
      shares: bigint;
      shareUnlockAt: number;
      pendingDepositKntq: bigint;
      pendingRedeemShares: bigint;
      redeemRequestedAt: number | null;
      claimableRedeemKntq: bigint;
      updatedBlock: bigint;
      updatedAt: number;
    }
  >();

  const depositQueue: Address[] = [];
  let depositHead = 0;
  const inDepositQueue = new Set<Address>();
  const redeemQueue: Address[] = [];
  let redeemHead = 0;
  const inRedeemQueue = new Set<Address>();

  const ensureReq = (account: Address, blockNumber: bigint, timestamp: number) => {
    let row = reqs.get(account);
    if (!row) {
      row = {
        shares: 0n,
        shareUnlockAt: 0,
        pendingDepositKntq: 0n,
        pendingRedeemShares: 0n,
        redeemRequestedAt: null,
        claimableRedeemKntq: 0n,
        updatedBlock: blockNumber,
        updatedAt: timestamp,
      };
      reqs.set(account, row);
    }
    return row;
  };

  const sumOpenCostBasis = (): bigint => {
    let sum = 0n;
    for (const pos of positions.values()) {
      sum += pos.costBasisKntq;
    }
    return sum;
  };

  const updateDrawdown = (nav: bigint): void => {
    if (nav > peakNavPerShare) {
      peakNavPerShare = nav;
    }
    if (peakNavPerShare > nav) {
      const dd = Number(((peakNavPerShare - nav) * 10_000n) / peakNavPerShare);
      const clamped = dd > 10_000 ? 10_000 : dd;
      if (clamped > maxDrawdownBps) {
        maxDrawdownBps = clamped;
      }
    }
  };

  const pushSnapshot = (blockNumber: bigint, logIndex: number, timestamp: number): void => {
    const costBasis = sumOpenCostBasis();
    const tvlKntq = tradingKntq + costBasis;
    snapshots.push({
      deployment: deploymentId,
      vaultAddress,
      blockNumber,
      logIndex,
      epochId,
      navPerShare: navPerShare.toString(),
      tradingKntq: tradingKntq.toString(),
      totalOpenCostBasisKntq: costBasis.toString(),
      tvlKntq: tvlKntq.toString(),
      timestamp,
    });
  };

  // Seed manager position matching PourAlphaVault.initialize.
  const managerReq = ensureReq(manager, createEvent.blockNumber, createEvent.blockTimestamp);
  managerReq.shares = totalShares;
  managerReq.shareUnlockAt = createEvent.blockTimestamp + ALPHA_VAULT_LOCKUP_SECONDS;
  pushSnapshot(createEvent.blockNumber, createEvent.logIndex, createEvent.blockTimestamp);

  for (const ev of sorted) {
    if (ev.kind === 'VaultCreated') continue;
    updatedBlock = ev.blockNumber;
    updatedAt = ev.blockTimestamp;

    switch (ev.kind) {
      case 'DepositRequested': {
        const user = getAddress(ev.args.user);
        const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
        req.pendingDepositKntq = ev.args.totalPending;
        req.updatedBlock = ev.blockNumber;
        req.updatedAt = ev.blockTimestamp;
        if (!inDepositQueue.has(user)) {
          inDepositQueue.add(user);
          depositQueue.push(user);
        }
        break;
      }
      case 'DepositCancelled': {
        const user = getAddress(ev.args.user);
        const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
        req.pendingDepositKntq = 0n;
        req.updatedBlock = ev.blockNumber;
        req.updatedAt = ev.blockTimestamp;
        // _inDepositQueue intentionally remains true until popped, matching PourAlphaVault.cancelDeposit.
        break;
      }
      case 'RedeemRequested': {
        const user = getAddress(ev.args.user);
        const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
        req.shares = req.shares > ev.args.shares ? req.shares - ev.args.shares : 0n;
        if (req.pendingRedeemShares === 0n) {
          req.redeemRequestedAt = ev.blockTimestamp;
        }
        req.pendingRedeemShares = ev.args.totalPendingShares;
        req.updatedBlock = ev.blockNumber;
        req.updatedAt = ev.blockTimestamp;
        if (!inRedeemQueue.has(user)) {
          inRedeemQueue.add(user);
          redeemQueue.push(user);
        }
        break;
      }
      case 'RedeemCancelled': {
        const user = getAddress(ev.args.user);
        const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
        req.pendingRedeemShares = 0n;
        req.redeemRequestedAt = null;
        req.shares += ev.args.shares;
        req.updatedBlock = ev.blockNumber;
        req.updatedAt = ev.blockTimestamp;
        break;
      }
      case 'EpochSettled': {
        const totalFee = ev.args.managerFeeKntq + ev.args.burnFeeKntq;
        tradingKntq = tradingKntq > totalFee ? tradingKntq - totalFee : 0n;
        managerFeeClaimable += ev.args.managerFeeKntq;

        // 1. Replay FIFO redeem queue (up to MAX_SETTLE_BATCH = 50).
        const redeemRemaining = redeemQueue.length - redeemHead;
        const redeemToVisit =
          redeemRemaining > ALPHA_VAULT_MAX_SETTLE_BATCH ? ALPHA_VAULT_MAX_SETTLE_BATCH : redeemRemaining;
        for (let i = 0; i < redeemToVisit; i += 1) {
          const user = redeemQueue[redeemHead + i]!;
          const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
          const shares = req.pendingRedeemShares;
          if (shares > 0n) {
            const totalBefore = totalShares;
            let kntqOut =
              (shares * (tradingKntq + ALPHA_VAULT_VIRTUAL_ASSETS)) / (totalBefore + ALPHA_VAULT_VIRTUAL_SHARES);
            if (kntqOut > tradingKntq) {
              kntqOut = tradingKntq;
            }
            totalShares = totalBefore > shares ? totalBefore - shares : 0n;
            tradingKntq -= kntqOut;
            req.claimableRedeemKntq += kntqOut;
            req.pendingRedeemShares = 0n;
            req.redeemRequestedAt = null;
            req.updatedBlock = ev.blockNumber;
            req.updatedAt = ev.blockTimestamp;
          }
          inRedeemQueue.delete(user);
        }
        redeemHead += redeemToVisit;

        // 2. Replay FIFO deposit queue enforcing 10x cap against active manager shares only.
        const depositRemaining = depositQueue.length - depositHead;
        const depositToVisit =
          depositRemaining > ALPHA_VAULT_MAX_SETTLE_BATCH ? ALPHA_VAULT_MAX_SETTLE_BATCH : depositRemaining;
        for (let i = 0; i < depositToVisit; i += 1) {
          const user = depositQueue[depositHead + i]!;
          const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
          const pending = req.pendingDepositKntq;
          if (pending === 0n) {
            inDepositQueue.delete(user);
            continue;
          }

          let fillAmount = pending;
          if (user !== manager) {
            const activeManagerShares = reqs.get(manager)?.shares ?? 0n;
            const cap = computeVaultCapacityRemaining(tradingKntq, totalShares, activeManagerShares);
            if (fillAmount > cap.remainingCapacityKntq) {
              fillAmount = cap.remainingCapacityKntq;
            }
          }

          if (fillAmount > 0n) {
            const minted =
              (fillAmount * (totalShares + ALPHA_VAULT_VIRTUAL_SHARES)) / (tradingKntq + ALPHA_VAULT_VIRTUAL_ASSETS);
            req.shares += minted;
            totalShares += minted;
            tradingKntq += fillAmount;
            req.pendingDepositKntq = pending - fillAmount;
            req.shareUnlockAt = ev.blockTimestamp + ALPHA_VAULT_LOCKUP_SECONDS;
            req.updatedBlock = ev.blockNumber;
            req.updatedAt = ev.blockTimestamp;
          }

          if (req.pendingDepositKntq === 0n) {
            inDepositQueue.delete(user);
          } else {
            depositQueue.push(user);
          }
        }
        depositHead += depositToVisit;

        // 3. Anchor authoritative settlement fields from event.
        epochId = Number(ev.args.epochId);
        tradingKntq = ev.args.tradingKntq;
        totalShares = ev.args.totalShares;
        navPerShare = ev.args.navPerShare;
        highWaterMarkNavPerShare = ev.args.highWaterMarkNavPerShare;
        updateDrawdown(navPerShare);
        pushSnapshot(ev.blockNumber, ev.logIndex, ev.blockTimestamp);
        break;
      }
      case 'RedeemClaimed': {
        const user = getAddress(ev.args.user);
        const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
        req.claimableRedeemKntq =
          req.claimableRedeemKntq > ev.args.kntqOut ? req.claimableRedeemKntq - ev.args.kntqOut : 0n;
        req.updatedBlock = ev.blockNumber;
        req.updatedAt = ev.blockTimestamp;
        break;
      }
      case 'ManagerFeesClaimed': {
        managerFeeClaimable = managerFeeClaimable > ev.args.kntqOut ? managerFeeClaimable - ev.args.kntqOut : 0n;
        break;
      }
      case 'EmergencyProRataRedeemed': {
        const user = getAddress(ev.args.user);
        const req = ensureReq(user, ev.blockNumber, ev.blockTimestamp);
        const prevPending = req.pendingRedeemShares;
        const burned = ev.args.sharesBurned;
        req.pendingRedeemShares = prevPending > burned ? prevPending - burned : 0n;
        req.redeemRequestedAt = null;
        req.updatedBlock = ev.blockNumber;
        req.updatedAt = ev.blockTimestamp;

        const totalBefore = totalShares;
        const totalAfter = totalBefore > burned ? totalBefore - burned : 0n;
        totalShares = totalAfter;
        tradingKntq = tradingKntq > ev.args.kntqOut ? tradingKntq - ev.args.kntqOut : 0n;

        for (const [token, pos] of [...positions.entries()]) {
          if (totalBefore === 0n || totalAfter === 0n) {
            positions.delete(token);
            continue;
          }
          const trackedSlice = (pos.tokenBalance * burned) / totalBefore;
          const costSlice = (pos.costBasisKntq * burned) / totalBefore;
          const newBal = pos.tokenBalance - trackedSlice;
          if (newBal === 0n) {
            positions.delete(token);
          } else {
            pos.tokenBalance = newBal;
            pos.costBasisKntq = pos.costBasisKntq > costSlice ? pos.costBasisKntq - costSlice : 0n;
            pos.updatedBlock = ev.blockNumber;
            pos.updatedAt = ev.blockTimestamp;
          }
        }
        openPositionsCount = positions.size;
        navPerShare = computeVaultNavPerShare(tradingKntq + sumOpenCostBasis(), totalShares);
        updateDrawdown(navPerShare);
        pushSnapshot(ev.blockNumber, ev.logIndex, ev.blockTimestamp);
        break;
      }
      case 'VaultTradeExecuted': {
        const token = getAddress(ev.args.token);
        if (ev.args.isBuy) {
          const existing = positions.get(token);
          if (existing) {
            existing.tokenBalance += ev.args.amountOut;
            existing.costBasisKntq += ev.args.amountIn;
            existing.updatedBlock = ev.blockNumber;
            existing.updatedAt = ev.blockTimestamp;
          } else {
            positions.set(token, {
              tokenBalance: ev.args.amountOut,
              costBasisKntq: ev.args.amountIn,
              updatedBlock: ev.blockNumber,
              updatedAt: ev.blockTimestamp,
            });
          }
        } else {
          const existing = positions.get(token);
          if (existing) {
            const prevBal = existing.tokenBalance;
            const prevCost = existing.costBasisKntq;
            const newBal = prevBal > ev.args.amountIn ? prevBal - ev.args.amountIn : 0n;
            const costSold = newBal === 0n || prevBal === 0n ? prevCost : (prevCost * ev.args.amountIn) / prevBal;
            if (newBal === 0n) {
              positions.delete(token);
            } else {
              existing.tokenBalance = newBal;
              existing.costBasisKntq = prevCost - costSold;
              existing.updatedBlock = ev.blockNumber;
              existing.updatedAt = ev.blockTimestamp;
            }
          }
        }

        tradingKntq = ev.args.tradingKntqAfter;
        openPositionsCount = ev.args.openPositionsCount;
        tradeCount += 1;
        navPerShare = computeVaultNavPerShare(tradingKntq + sumOpenCostBasis(), totalShares);
        updateDrawdown(navPerShare);
        trades.push({
          deployment: deploymentId,
          txHash: ev.txHash,
          logIndex: ev.logIndex,
          vaultAddress,
          caller: getAddress(ev.args.caller),
          token,
          isBuy: ev.args.isBuy,
          amountIn: ev.args.amountIn.toString(),
          amountOut: ev.args.amountOut.toString(),
          tradingKntqAfter: ev.args.tradingKntqAfter.toString(),
          openPositionsCount: ev.args.openPositionsCount,
          blockNumber: ev.blockNumber,
          timestamp: ev.blockTimestamp,
        });
        pushSnapshot(ev.blockNumber, ev.logIndex, ev.blockTimestamp);
        break;
      }
      case 'DividendsHarvested': {
        tradingKntq = ev.args.tradingKntqAfter;
        navPerShare = computeVaultNavPerShare(tradingKntq + sumOpenCostBasis(), totalShares);
        updateDrawdown(navPerShare);
        pushSnapshot(ev.blockNumber, ev.logIndex, ev.blockTimestamp);
        break;
      }
      case 'OperatorPausedByDrawdown': {
        operatorPaused = true;
        break;
      }
      case 'OperatorResumed': {
        operatorPaused = false;
        break;
      }
      case 'OperatorUpdated': {
        operator = getAddress(ev.args.newOperator);
        break;
      }
    }
  }

  let pendingDepositsKntq = 0n;
  let pendingRedeemShares = 0n;
  const requests: AlphaVaultRequestRecord[] = [];
  for (const [account, req] of reqs.entries()) {
    pendingDepositsKntq += req.pendingDepositKntq;
    pendingRedeemShares += req.pendingRedeemShares;
    const depIdx = req.pendingDepositKntq > 0n ? depositQueue.indexOf(account, depositHead) : -1;
    const redIdx = req.pendingRedeemShares > 0n ? redeemQueue.indexOf(account, redeemHead) : -1;
    requests.push({
      deployment: deploymentId,
      vaultAddress,
      account,
      shares: req.shares.toString(),
      shareUnlockAt: req.shareUnlockAt,
      pendingDepositKntq: req.pendingDepositKntq.toString(),
      depositQueueOrder: depIdx !== -1 ? BigInt(depIdx) : null,
      pendingRedeemShares: req.pendingRedeemShares.toString(),
      redeemRequestedAt: req.redeemRequestedAt,
      redeemQueueOrder: redIdx !== -1 ? BigInt(redIdx) : null,
      claimableRedeemKntq: req.claimableRedeemKntq.toString(),
      updatedBlock: req.updatedBlock,
      updatedAt: req.updatedAt,
    });
  }

  const positionRecords: AlphaVaultPositionRecord[] = [];
  for (const [token, pos] of positions.entries()) {
    positionRecords.push({
      deployment: deploymentId,
      vaultAddress,
      token,
      tokenBalance: pos.tokenBalance.toString(),
      costBasisKntq: pos.costBasisKntq.toString(),
      updatedBlock: pos.updatedBlock,
      updatedAt: pos.updatedAt,
    });
  }

  const vault: AlphaVaultRecord = {
    deployment: deploymentId,
    address: vaultAddress,
    name: createEvent.args.name,
    manager,
    operator,
    isAiAgent: createEvent.args.isAiAgent,
    managerSeedKntq: seed.toString(),
    maxTokenWeightBps: createEvent.args.maxTokenWeightBps,
    dailyDrawdownLimitBps: createEvent.args.dailyDrawdownLimitBps,
    minTokenAgeSec: createEvent.args.minTokenAgeSec,
    tradingKntq: tradingKntq.toString(),
    totalOpenCostBasisKntq: sumOpenCostBasis().toString(),
    totalShares: totalShares.toString(),
    managerShares: (reqs.get(manager)?.shares ?? 0n).toString(),
    navPerShare: navPerShare.toString(),
    highWaterMarkNavPerShare: highWaterMarkNavPerShare.toString(),
    epochId,
    tradeCount,
    openPositionsCount,
    operatorPaused,
    pendingDepositsKntq: pendingDepositsKntq.toString(),
    pendingRedeemShares: pendingRedeemShares.toString(),
    managerFeeClaimable: managerFeeClaimable.toString(),
    peakNavPerShare: peakNavPerShare.toString(),
    maxDrawdownBps,
    createdBlock: createEvent.blockNumber,
    createdAt: createEvent.blockTimestamp,
    updatedBlock,
    updatedAt,
  };

  return {
    vault,
    positions: positionRecords,
    trades,
    requests,
    snapshots,
  };
}

function collectAffectedScopes(events: readonly DecodedPourEvent[]): {
  readonly handles: Set<Hex>;
  readonly epochs: Set<string>;
  readonly tokens: Set<Address>;
  readonly predictMarketIds: Set<string>;
  readonly alphaVaultAddresses: Set<Address>;
  readonly hadPourBurn: boolean;
} {
  const handles = new Set<Hex>();
  const epochs = new Set<string>();
  const tokenSet = new Set<Address>();
  const predictMarketIds = new Set<string>();
  const alphaVaultAddresses = new Set<Address>();
  let hadPourBurn = false;

  for (const event of events) {
    switch (event.kind) {
      case 'PoolRegistered':
      case 'TokenLaunched':
      case 'DividendTokenRegistered':
      case 'TokenBuybackBurned':
      case 'DividendsDistributed':
      case 'CtoTakeoverProposed':
      case 'CtoTakeoverVetoed':
      case 'CtoTakeoverCancelled':
      case 'CtoTakeoverExecuted':
        tokenSet.add(getAddress(event.args.token));
        break;
      case 'SocialFeeCredited':
      case 'SocialFeeClaimed':
      case 'ExpiredSocialFeeSwept':
        handles.add(event.args.handleHash.toLowerCase() as Hex);
        break;
      case 'HandleBound':
      case 'BoundWalletTransferred':
        handles.add(event.args.handleHash.toLowerCase() as Hex);
        break;
      case 'HypeSwapRecorded':
      case 'AssetSwapRecorded':
      case 'ArenaAssetConverted':
      case 'PotFunded':
      case 'TokenWinnerProposed':
      case 'TopReferrerProposed':
        epochs.add(event.args.epoch.toString());
        break;
      case 'EpochPotCredited':
        epochs.add(event.args.targetEpoch.toString());
        break;
      case 'EpochFinalized':
        epochs.add(event.args.epoch.toString());
        if (event.args.surplusRolledOver > 0n) {
          epochs.add(BigInt(Math.floor(event.blockTimestamp / Number(EPOCH_DURATION))).toString());
        }
        break;
      case 'PourBuybackBurned':
        hadPourBurn = true;
        break;
      case 'MilestoneMarketCreated':
      case 'DeathmatchMarketCreated':
      case 'BetPlaced':
      case 'MilestoneCheckpointed':
      case 'CheckpointReset':
      case 'DeathmatchStartSampled':
      case 'DeathmatchEndSampled':
      case 'MarketResolved':
      case 'WinningsClaimed':
        predictMarketIds.add(event.args.marketId.toString());
        break;
      case 'VaultCreated':
        alphaVaultAddresses.add(getAddress(event.args.vault));
        break;
      case 'DepositRequested':
      case 'DepositCancelled':
      case 'RedeemRequested':
      case 'RedeemCancelled':
      case 'EpochSettled':
      case 'RedeemClaimed':
      case 'ManagerFeesClaimed':
      case 'EmergencyProRataRedeemed':
      case 'OperatorPausedByDrawdown':
      case 'VaultTradeExecuted':
      case 'DividendsHarvested':
      case 'OperatorUpdated':
      case 'OperatorResumed':
        alphaVaultAddresses.add(getAddress(event.address));
        break;
      default:
        break;
    }
  }

  return { handles, epochs, tokens: tokenSet, predictMarketIds, alphaVaultAddresses, hadPourBurn };
}

/** Deterministic in-memory reference `IndexerStore` sharing identical event/rollback reducers with Postgres. */
export class InMemoryIndexerStore implements IndexerStore {
  readonly blocks = new Map<bigint, IndexedBlockRecord>();
  readonly events = new Map<
    string,
    { event: DecodedPourEvent; meta: ReturnType<typeof extractEventIndexMeta>; deployment: string }
  >();
  readonly tokens = new Map<Address, TokenRecord>();
  readonly poolToToken = new Map<Hex, Address>();
  readonly swaps = new Map<string, SwapRecord>();
  readonly candles = new Map<string, Candle1mRecord>();
  readonly dividendConversions = new Map<string, DividendConversionRecord>();
  readonly fillerFills = new Map<string, FillerFillRecord>();
  readonly xVaultBalances = new Map<string, XVaultBalanceRecord>();
  readonly dailyArenaEpochs = new Map<string, DailyArenaEpochRecord>();
  readonly dailyArenaEntries = new Map<string, DailyArenaEntryRecord>();
  readonly predictMarkets = new Map<string, PredictMarketRecord>();
  readonly predictBets = new Map<string, PredictBetRecord>();
  readonly predictCheckpoints = new Map<string, PredictCheckpointRecord>();
  readonly predictClaims = new Map<string, PredictClaimRecord>();
  readonly alphaVaults = new Map<string, AlphaVaultRecord>();
  readonly alphaVaultPositions = new Map<string, AlphaVaultPositionRecord>();
  readonly alphaVaultTrades = new Map<string, AlphaVaultTradeRecord>();
  readonly alphaVaultRequests = new Map<string, AlphaVaultRequestRecord>();
  readonly alphaVaultSnapshots = new Map<string, AlphaVaultSnapshotRecord>();
  readonly deploymentStates = new Map<string, DeploymentCursor>();
  state: IndexerStateSnapshot | null = null;
  private lastVolumeDecayAt = 0;

  private recomputeAggregateState(params: {
    readonly totalPourBurned: bigint;
    readonly hypeUsdPrice?: string | null;
    readonly hypeUsdAsOf?: number | null;
    readonly quoteUsdPricesJson?: string | null;
  }): void {
    const depRows = [...this.deploymentStates.values()];
    if (depRows.length === 0) {
      this.state = null;
      return;
    }

    let minRow = depRows[0]!;
    let minFinalized = minRow.finalizedBlock;
    let maxHead = minRow.headBlock;
    let maxUpdatedAt = minRow.updatedAt;
    for (let i = 1; i < depRows.length; i += 1) {
      const row = depRows[i]!;
      if (row.lastIndexedBlock < minRow.lastIndexedBlock) {
        minRow = row;
      }
      if (row.finalizedBlock < minFinalized) {
        minFinalized = row.finalizedBlock;
      }
      if (row.headBlock > maxHead) {
        maxHead = row.headBlock;
      }
      if (row.updatedAt > maxUpdatedAt) {
        maxUpdatedAt = row.updatedAt;
      }
    }

    const prev = this.state;
    this.state = {
      chainId: minRow.chainId,
      lastIndexedBlock: minRow.lastIndexedBlock,
      lastIndexedHash: minRow.lastIndexedHash,
      finalizedBlock: minFinalized,
      headBlock: maxHead,
      freshnessState: worstFreshnessState(depRows.map((r) => r.freshnessState)),
      totalPourBurned: params.totalPourBurned,
      totalLaunches: this.tokens.size,
      hypeUsdPrice: params.hypeUsdPrice !== undefined ? params.hypeUsdPrice : (prev?.hypeUsdPrice ?? null),
      hypeUsdAsOf: params.hypeUsdAsOf !== undefined ? params.hypeUsdAsOf : (prev?.hypeUsdAsOf ?? null),
      quoteUsdPricesJson:
        params.quoteUsdPricesJson !== undefined ? params.quoteUsdPricesJson : (prev?.quoteUsdPricesJson ?? null),
      updatedAt: maxUpdatedAt,
    };
  }

  private decayQuietVolumesIfDue(headTimestamp: number, excludeTokens: ReadonlySet<Address> = new Set()): void {
    if (headTimestamp <= 0) return;
    if (this.lastVolumeDecayAt === 0 || headTimestamp < this.lastVolumeDecayAt) {
      this.lastVolumeDecayAt = headTimestamp;
      return;
    }
    if (headTimestamp - this.lastVolumeDecayAt < VOLUME_DECAY_INTERVAL_SECONDS) {
      return;
    }
    this.lastVolumeDecayAt = headTimestamp;
    const cutoff24h = headTimestamp - 86_400;
    for (const [tokenAddr, token] of this.tokens.entries()) {
      if (excludeTokens.has(tokenAddr) || token.volume24hUsd === '0') continue;
      let vol24h = '0';
      for (const swap of this.swaps.values()) {
        if (swap.tokenAddress === tokenAddr && swap.blockTimestamp >= cutoff24h) {
          vol24h = addDecimals(vol24h, swap.volumeUsd);
        }
      }
      token.volume24hUsd = vol24h;
    }
  }

  getState(): Promise<IndexerStateSnapshot | null> {
    return Promise.resolve(this.state ? { ...this.state } : null);
  }

  getCursor(deploymentId: string = DEFAULT_DEPLOYMENT_ID): Promise<DeploymentCursor | null> {
    const depState = this.deploymentStates.get(deploymentId);
    if (depState) {
      return Promise.resolve({ ...depState });
    }
    if (this.deploymentStates.size === 0 && deploymentId === DEFAULT_DEPLOYMENT_ID && this.state) {
      return Promise.resolve({
        deployment: deploymentId,
        chainId: this.state.chainId,
        lastIndexedBlock: this.state.lastIndexedBlock,
        lastIndexedHash: this.state.lastIndexedHash,
        finalizedBlock: this.state.finalizedBlock,
        headBlock: this.state.headBlock,
        freshnessState: this.state.freshnessState,
        updatedAt: this.state.updatedAt,
      });
    }
    return Promise.resolve(null);
  }

  getBlock(blockNumber: bigint): Promise<IndexedBlockRecord | null> {
    return Promise.resolve(this.blocks.get(blockNumber) ?? null);
  }

  getRecentBlocksAtOrBefore(blockNumber: bigint, limit: number): Promise<readonly IndexedBlockRecord[]> {
    if (limit <= 0) return Promise.resolve([]);
    const rows = [...this.blocks.values()]
      .filter((b) => b.blockNumber <= blockNumber)
      .sort((a, b) => (a.blockNumber > b.blockNumber ? -1 : a.blockNumber < b.blockNumber ? 1 : 0))
      .slice(0, limit);
    return Promise.resolve(rows);
  }

  getKnownPoolIds(deploymentId: string = DEFAULT_DEPLOYMENT_ID): Promise<ReadonlySet<Hex>> {
    const out = new Set<Hex>();
    for (const token of this.tokens.values()) {
      if (token.deployment === deploymentId) {
        out.add(token.poolId.toLowerCase() as Hex);
      }
    }
    return Promise.resolve(out);
  }

  getKnownAlphaVaults(deploymentId: string = DEFAULT_DEPLOYMENT_ID): Promise<ReadonlySet<Address>> {
    const out = new Set<Address>();
    for (const vault of this.alphaVaults.values()) {
      if (vault.deployment === deploymentId) {
        out.add(getAddress(vault.address));
      }
    }
    return Promise.resolve(out);
  }

  private recomputeAlphaVaultsInMemory(deploymentId: string, vaultAddresses: ReadonlySet<Address>): void {
    for (const vaultAddr of vaultAddresses) {
      const vaultKey = alphaVaultMapKey(deploymentId, vaultAddr);
      this.alphaVaults.delete(vaultKey);
      for (const [k, row] of this.alphaVaultPositions.entries()) {
        if (row.deployment === deploymentId && row.vaultAddress === vaultAddr) {
          this.alphaVaultPositions.delete(k);
        }
      }
      for (const [k, row] of this.alphaVaultTrades.entries()) {
        if (row.deployment === deploymentId && row.vaultAddress === vaultAddr) {
          this.alphaVaultTrades.delete(k);
        }
      }
      for (const [k, row] of this.alphaVaultRequests.entries()) {
        if (row.deployment === deploymentId && row.vaultAddress === vaultAddr) {
          this.alphaVaultRequests.delete(k);
        }
      }
      for (const [k, row] of this.alphaVaultSnapshots.entries()) {
        if (row.deployment === deploymentId && row.vaultAddress === vaultAddr) {
          this.alphaVaultSnapshots.delete(k);
        }
      }

      const vEvents: DecodedPourEvent[] = [];
      for (const entry of this.events.values()) {
        if (entry.deployment === deploymentId && entry.meta.alphaVaultAddress === vaultAddr) {
          vEvents.push(entry.event);
        }
      }
      const reduced = reduceAlphaVaultEvents(deploymentId, vEvents);
      if (!reduced) continue;
      this.alphaVaults.set(vaultKey, reduced.vault);
      for (const pos of reduced.positions) {
        this.alphaVaultPositions.set(`${deploymentId}:${vaultAddr}:${pos.token}`, pos);
      }
      for (const tr of reduced.trades) {
        this.alphaVaultTrades.set(`${deploymentId}:${tr.txHash}:${tr.logIndex}`, tr);
      }
      for (const req of reduced.requests) {
        this.alphaVaultRequests.set(`${deploymentId}:${vaultAddr}:${req.account}`, req);
      }
      for (const snap of reduced.snapshots) {
        this.alphaVaultSnapshots.set(`${deploymentId}:${vaultAddr}:${snap.blockNumber}:${snap.logIndex}`, snap);
      }
    }
  }

  getEarliestBlockNumber(): Promise<bigint | null> {
    let min: bigint | null = null;
    for (const blockNum of this.blocks.keys()) {
      if (min === null || blockNum < min) {
        min = blockNum;
      }
    }
    return Promise.resolve(min);
  }

  applyBatch(batch: IndexerBatchInput): Promise<void> {
    return Promise.resolve().then(() => {
    const deploymentId = batch.deployment ?? DEFAULT_DEPLOYMENT_ID;
    for (const block of batch.blocks) {
      this.blocks.set(block.blockNumber, {
        ...block,
        finalized: block.blockNumber <= batch.finalizedBlock,
      });
    }
    for (const [blockNum, row] of this.blocks.entries()) {
      if (!row.finalized && blockNum <= batch.finalizedBlock) {
        this.blocks.set(blockNum, { ...row, finalized: true });
      }
    }

    // Scope pool/token lookup strictly to this deployment so shared PoolManager swaps never cross deployments.
    const deploymentTokens = new Map<Address, TokenRecord>();
    const deploymentPoolToToken = new Map<Hex, Address>();
    for (const [addr, token] of this.tokens.entries()) {
      if (token.deployment === deploymentId) {
        deploymentTokens.set(addr, token);
        deploymentPoolToToken.set(token.poolId, addr);
      }
    }

    const sortedIncoming = [...batch.events].sort(compareEvents);
    const existingIds = new Set<string>(this.events.keys());
    const { acceptedEvents: newEvents, newSwaps, newDividends, newFillerFills } = processIncomingBatchEvents(
      deploymentId,
      sortedIncoming,
      existingIds,
      deploymentTokens,
      deploymentPoolToToken,
      batch.tokenMetadata,
      batch.quoteUsdPrices,
      batch.defaultQuoteUsdPrice ?? '0',
    );
    for (const [addr, token] of deploymentTokens.entries()) {
      this.tokens.set(addr, token);
      this.poolToToken.set(token.poolId, addr);
    }
    for (const event of newEvents) {
      const meta = extractEventIndexMeta(event, deploymentPoolToToken);
      this.events.set(event.id, { event, meta, deployment: deploymentId });
    }

    for (const swap of newSwaps) {
      this.swaps.set(swap.id, swap);
    }
    for (const div of newDividends) {
      this.dividendConversions.set(div.id, div);
    }
    for (const fill of newFillerFills) {
      this.fillerFills.set(fill.id, fill);
    }

    if (newSwaps.length > 0) {
      const batchCandles = buildCandlesFromSwaps(toCandleInputs(newSwaps));
      for (const incomingCandle of batchCandles) {
        const key = `${incomingCandle.tokenAddress}:${incomingCandle.bucket}`;
        const existing = this.candles.get(key);
        this.candles.set(key, existing ? mergeCandle(existing, incomingCandle) : incomingCandle);
      }
    }

    const latestBlock = batch.blocks[batch.blocks.length - 1];
    const prevDepState = this.deploymentStates.get(deploymentId);
    const headTimestamp = latestBlock?.timestamp ?? prevDepState?.updatedAt ?? this.state?.updatedAt ?? 0;

    // Update rolling 24h USD volume for tokens touched by new swaps
    const touchedTokens = new Set<Address>(newSwaps.map((s) => s.tokenAddress));
    const cutoff24h = headTimestamp - 86_400;
    for (const tokenAddr of touchedTokens) {
      const token = this.tokens.get(tokenAddr);
      if (!token) continue;
      let vol24h = '0';
      for (const swap of this.swaps.values()) {
        if (swap.tokenAddress === tokenAddr && swap.blockTimestamp >= cutoff24h) {
          vol24h = addDecimals(vol24h, swap.volumeUsd);
        }
      }
      token.volume24hUsd = vol24h;
    }
    this.decayQuietVolumesIfDue(headTimestamp, touchedTokens);

    const { handles, epochs, predictMarketIds, alphaVaultAddresses } = collectAffectedScopes(newEvents);

    if (newEvents.length > 0) {
      const { newBets, newCheckpoints, newClaims } = extractPredictChildRecords(deploymentId, newEvents);
      for (const bet of newBets) {
        this.predictBets.set(bet.id, bet);
      }
      for (const cp of newCheckpoints) {
        this.predictCheckpoints.set(cp.id, cp);
      }
      for (const claim of newClaims) {
        this.predictClaims.set(claim.id, claim);
        for (const bet of this.predictBets.values()) {
          if (bet.marketKey === claim.marketKey && bet.bettor === claim.claimer) {
            bet.claimed = true;
            bet.claimedPayoutKntq = claim.payoutKntq;
            bet.claimedBlock = claim.blockNumber;
          }
        }
      }
      for (const ev of newEvents) {
        if (ev.kind === 'MilestoneMarketCreated' || ev.kind === 'DeathmatchMarketCreated') {
          const key = predictMarketKey(deploymentId, ev.args.marketId);
          if (!this.predictMarkets.has(key)) {
            this.predictMarkets.set(
              key,
              buildInitialPredictMarket(
                deploymentId,
                ev,
                deploymentTokens,
                batch.predictMarketMetadata?.get(ev.args.marketId.toString()),
              ),
            );
          }
        }
      }
      if (predictMarketIds.size > 0) {
        for (const mIdStr of predictMarketIds) {
          const key = predictMarketKey(deploymentId, mIdStr);
          const base = this.predictMarkets.get(key);
          if (!base) continue;
          const mEvents: DecodedPourEvent[] = [];
          for (const entry of this.events.values()) {
            if (entry.deployment === deploymentId && entry.meta.predictMarketId === mIdStr) {
              mEvents.push(entry.event);
            }
          }
          this.predictMarkets.set(key, reducePredictMarketState(base, mEvents));
        }
      }
    }

    if (alphaVaultAddresses.size > 0) {
      this.recomputeAlphaVaultsInMemory(deploymentId, alphaVaultAddresses);
    }

    if (handles.size > 0) {
      const knownHandles = new Map<Hex, string>();
      for (const token of deploymentTokens.values()) {
        if (token.xHandle && handles.has(token.xHandleHash)) {
          knownHandles.set(token.xHandleHash, token.xHandle);
        }
      }
      for (const [key, row] of this.xVaultBalances.entries()) {
        if (row.deployment === deploymentId && handles.has(row.handleHash)) {
          if (row.xHandle) {
            knownHandles.set(row.handleHash, row.xHandle);
          }
          this.xVaultBalances.delete(key);
        }
      }
      const handleEvents: DecodedPourEvent[] = [];
      for (const entry of this.events.values()) {
        if (entry.deployment === deploymentId && entry.meta.handleHash && handles.has(entry.meta.handleHash)) {
          handleEvents.push(entry.event);
        }
      }
      for (const row of reduceSocialEvents(deploymentId, handleEvents, knownHandles)) {
        this.xVaultBalances.set(`${row.handleHash}:${row.tokenAddress}:${row.quoteAsset}`, row);
      }
    }

    if (epochs.size > 0) {
      for (const epochNum of epochs) {
        this.dailyArenaEpochs.delete(arenaEpochMapKey(deploymentId, epochNum));
      }
      for (const [key, entry] of this.dailyArenaEntries.entries()) {
        if (entry.deployment === deploymentId && epochs.has(entry.epoch)) {
          this.dailyArenaEntries.delete(key);
        }
      }
      const epochEvents: DecodedPourEvent[] = [];
      for (const entry of this.events.values()) {
        if (entry.deployment !== deploymentId) continue;
        const matchesEpoch = entry.meta.epoch !== null && epochs.has(entry.meta.epoch);
        const matchesRollover = entry.meta.rolloverEpoch !== null && epochs.has(entry.meta.rolloverEpoch);
        if (matchesEpoch || matchesRollover) {
          epochEvents.push(entry.event);
        }
      }
      const reduced = reduceArenaEvents(deploymentId, epochEvents, epochs, batch.quoteUsdPrices);
      for (const row of reduced.epochs) {
        this.dailyArenaEpochs.set(arenaEpochMapKey(deploymentId, row.epoch), row);
      }
      for (const row of reduced.entries) {
        this.dailyArenaEntries.set(arenaEntryMapKey(deploymentId, row.epoch, row.entryType, row.address), row);
      }
    }

    let burnDelta = 0n;
    for (const event of newEvents) {
      if (event.kind === 'PourBuybackBurned') {
        burnDelta += event.args.pourBurned;
      }
    }

    this.deploymentStates.set(deploymentId, {
      deployment: deploymentId,
      chainId: batch.chainId,
      lastIndexedBlock: latestBlock ? latestBlock.blockNumber : (prevDepState?.lastIndexedBlock ?? batch.headBlock),
      lastIndexedHash: latestBlock ? latestBlock.blockHash : (prevDepState?.lastIndexedHash ?? zeroHash),
      finalizedBlock: batch.finalizedBlock,
      headBlock: batch.headBlock,
      freshnessState: batch.freshnessState,
      updatedAt: headTimestamp,
    });

    this.recomputeAggregateState({
      totalPourBurned: (this.state?.totalPourBurned ?? 0n) + burnDelta,
      hypeUsdPrice: batch.hypeUsdPrice,
      hypeUsdAsOf: batch.hypeUsdAsOf,
      quoteUsdPricesJson: batch.quoteUsdPricesJson,
    });
    });
  }

  rollbackFromBlock(fromBlock: bigint, deploymentId?: string): Promise<void> {
    return Promise.resolve().then(() => {
    this.lastVolumeDecayAt = 0;
    const matchesDep = (dep: string): boolean => deploymentId === undefined || dep === deploymentId;

    const deletedEvents: DecodedPourEvent[] = [];
    const affectedDeployments = new Set<string>();
    if (deploymentId !== undefined) {
      affectedDeployments.add(deploymentId);
    }
    for (const [id, entry] of this.events.entries()) {
      if (matchesDep(entry.deployment) && entry.event.blockNumber >= fromBlock) {
        deletedEvents.push(entry.event);
        affectedDeployments.add(entry.deployment);
        this.events.delete(id);
      }
    }

    if (deploymentId === undefined) {
      for (const blockNum of [...this.blocks.keys()]) {
        if (blockNum >= fromBlock) {
          this.blocks.delete(blockNum);
        }
      }
    } else {
      let maxOtherIndexed: bigint | null = null;
      for (const [dep, depState] of this.deploymentStates.entries()) {
        if (dep !== deploymentId && (maxOtherIndexed === null || depState.lastIndexedBlock > maxOtherIndexed)) {
          maxOtherIndexed = depState.lastIndexedBlock;
        }
      }
      for (const blockNum of [...this.blocks.keys()]) {
        if (blockNum >= fromBlock && (maxOtherIndexed === null || blockNum > maxOtherIndexed)) {
          this.blocks.delete(blockNum);
        }
      }
    }

    const affectedBuckets = new Map<string, { tokenAddress: Address; bucket: number }>();
    const affectedTokens = new Set<Address>();

    for (const [id, swap] of this.swaps.entries()) {
      if (matchesDep(swap.deployment) && swap.blockNumber >= fromBlock) {
        this.swaps.delete(id);
        const bucket = bucketTimestamp1m(swap.blockTimestamp);
        affectedBuckets.set(`${swap.tokenAddress}:${bucket}`, { tokenAddress: swap.tokenAddress, bucket });
        affectedTokens.add(swap.tokenAddress);
      }
    }

    for (const [id, div] of this.dividendConversions.entries()) {
      if (matchesDep(div.deployment) && div.blockNumber >= fromBlock) {
        this.dividendConversions.delete(id);
        affectedTokens.add(div.tokenAddress);
      }
    }
    for (const [id, fill] of this.fillerFills.entries()) {
      if (matchesDep(fill.deployment) && fill.blockNumber >= fromBlock) {
        this.fillerFills.delete(id);
      }
    }

    for (const [id, market] of this.predictMarkets.entries()) {
      if (matchesDep(market.deployment) && market.createdBlock >= fromBlock) {
        this.predictMarkets.delete(id);
      }
    }
    for (const [id, bet] of this.predictBets.entries()) {
      if (matchesDep(bet.deployment) && bet.blockNumber >= fromBlock) {
        this.predictBets.delete(id);
      } else if (matchesDep(bet.deployment) && bet.claimedBlock !== null && bet.claimedBlock >= fromBlock) {
        bet.claimed = false;
        bet.claimedPayoutKntq = '0';
        bet.claimedBlock = null;
      }
    }
    for (const [id, cp] of this.predictCheckpoints.entries()) {
      if (matchesDep(cp.deployment) && cp.blockNumber >= fromBlock) {
        this.predictCheckpoints.delete(id);
      }
    }
    for (const [id, claim] of this.predictClaims.entries()) {
      if (matchesDep(claim.deployment) && claim.blockNumber >= fromBlock) {
        this.predictClaims.delete(id);
      }
    }

    for (const [addr, token] of this.tokens.entries()) {
      if (matchesDep(token.deployment) && token.launchBlock >= fromBlock) {
        this.poolToToken.delete(token.poolId);
        this.tokens.delete(addr);
        affectedTokens.delete(addr);
      }
    }

    const {
      handles,
      epochs,
      tokens: scopeTokens,
      predictMarketIds,
      alphaVaultAddresses,
      hadPourBurn,
    } = collectAffectedScopes(deletedEvents);
    for (const deletedEvent of deletedEvents) {
      if (
        deletedEvent.kind === 'PoolFeeLowered' ||
        deletedEvent.kind === 'PoolFeeLocked' ||
        deletedEvent.kind === 'PoolInitialized'
      ) {
        const poolId =
          deletedEvent.kind === 'PoolInitialized'
            ? (deletedEvent.args.id.toLowerCase() as Hex)
            : (deletedEvent.args.poolId.toLowerCase() as Hex);
        const tokenAddr = this.poolToToken.get(poolId);
        if (tokenAddr) {
          affectedTokens.add(tokenAddr);
        }
      }
    }
    for (const tokenAddr of scopeTokens) {
      if (this.tokens.has(tokenAddr)) {
        affectedTokens.add(tokenAddr);
      }
    }

    // Rebuild affected 1m candle buckets from remaining swaps
    if (affectedBuckets.size > 0) {
      for (const bucketKey of affectedBuckets.keys()) {
        this.candles.delete(bucketKey);
      }
      const remainingTargetSwaps = [...this.swaps.values()].filter((s) =>
        affectedBuckets.has(`${s.tokenAddress}:${bucketTimestamp1m(s.blockTimestamp)}`),
      );
      const rebuilt = rebuildCandlesForBuckets(toCandleInputs(remainingTargetSwaps), [...affectedBuckets.values()]);
      for (const candle of rebuilt) {
        this.candles.set(`${candle.tokenAddress}:${candle.bucket}`, candle);
      }
    }

    const rebuildDeps =
      affectedDeployments.size > 0
        ? [...affectedDeployments]
        : [deploymentId ?? DEFAULT_DEPLOYMENT_ID];

    if (predictMarketIds.size > 0) {
      for (const dep of rebuildDeps) {
        for (const mIdStr of predictMarketIds) {
          const key = predictMarketKey(dep, mIdStr);
          const surviving = this.predictMarkets.get(key);
          if (!surviving) continue;
          const mEvents: DecodedPourEvent[] = [];
          for (const entry of this.events.values()) {
            if (entry.deployment === dep && entry.meta.predictMarketId === mIdStr) {
              mEvents.push(entry.event);
            }
          }
          this.predictMarkets.set(key, reducePredictMarketState(surviving, mEvents));
        }
      }
    }

    for (const [k, row] of this.alphaVaults.entries()) {
      if (matchesDep(row.deployment) && row.createdBlock >= fromBlock) {
        alphaVaultAddresses.add(row.address);
        this.alphaVaults.delete(k);
      }
    }
    if (alphaVaultAddresses.size > 0) {
      for (const dep of rebuildDeps) {
        this.recomputeAlphaVaultsInMemory(dep, alphaVaultAddresses);
      }
    }

    // Rebuild affected X-vault balances from remaining events per deployment
    if (handles.size > 0) {
      for (const dep of rebuildDeps) {
        const knownHandles = new Map<Hex, string>();
        for (const token of this.tokens.values()) {
          if (token.deployment === dep && token.xHandle && handles.has(token.xHandleHash)) {
            knownHandles.set(token.xHandleHash, token.xHandle);
          }
        }
        for (const [key, row] of this.xVaultBalances.entries()) {
          if (row.deployment === dep && handles.has(row.handleHash)) {
            if (row.xHandle) {
              knownHandles.set(row.handleHash, row.xHandle);
            }
            this.xVaultBalances.delete(key);
          }
        }
        const remainingHandleEvents: DecodedPourEvent[] = [];
        for (const entry of this.events.values()) {
          if (entry.deployment === dep && entry.meta.handleHash && handles.has(entry.meta.handleHash)) {
            remainingHandleEvents.push(entry.event);
          }
        }
        for (const row of reduceSocialEvents(dep, remainingHandleEvents, knownHandles)) {
          this.xVaultBalances.set(`${row.handleHash}:${row.tokenAddress}:${row.quoteAsset}`, row);
        }
      }
    }

    // Rebuild affected DailyArena epochs & entries from remaining events per deployment
    const stateQuoteUsdPrices = parseQuoteUsdPricesFromState(this.state);
    if (epochs.size > 0) {
      for (const dep of rebuildDeps) {
        for (const epochNum of epochs) {
          this.dailyArenaEpochs.delete(arenaEpochMapKey(dep, epochNum));
        }
        for (const [key, entry] of this.dailyArenaEntries.entries()) {
          if (entry.deployment === dep && epochs.has(entry.epoch)) {
            this.dailyArenaEntries.delete(key);
          }
        }
        const remainingEpochEvents: DecodedPourEvent[] = [];
        for (const entry of this.events.values()) {
          if (entry.deployment !== dep) continue;
          const matchesEpoch = entry.meta.epoch !== null && epochs.has(entry.meta.epoch);
          const matchesRollover = entry.meta.rolloverEpoch !== null && epochs.has(entry.meta.rolloverEpoch);
          if (matchesEpoch || matchesRollover) {
            remainingEpochEvents.push(entry.event);
          }
        }
        const reduced = reduceArenaEvents(dep, remainingEpochEvents, epochs, stateQuoteUsdPrices);
        for (const row of reduced.epochs) {
          this.dailyArenaEpochs.set(arenaEpochMapKey(dep, row.epoch), row);
        }
        for (const row of reduced.entries) {
          this.dailyArenaEntries.set(arenaEntryMapKey(dep, row.epoch, row.entryType, row.address), row);
        }
      }
    }

    // Determine latest remaining block strictly below `fromBlock`
    let latestRemaining: IndexedBlockRecord | null = null;
    for (const block of this.blocks.values()) {
      if (block.blockNumber < fromBlock && (!latestRemaining || block.blockNumber > latestRemaining.blockNumber)) {
        latestRemaining = block;
      }
    }
    const newHeadTs = latestRemaining?.timestamp ?? 0;

    // Recompute affected surviving tokens from remaining events & swaps
    for (const tokenAddr of affectedTokens) {
      const token = this.tokens.get(tokenAddr);
      if (!token) continue;

      const tokenEvents: DecodedPourEvent[] = [];
      for (const entry of this.events.values()) {
        if (entry.deployment === token.deployment && entry.meta.tokenAddress === tokenAddr) {
          tokenEvents.push(entry.event);
        }
      }
      tokenEvents.sort(compareEvents);
      const rebuiltState = reconstructTokenStateFromEvents(token.totalFeeBps, token.creator, tokenEvents);
      token.creator = rebuiltState.creator;
      token.totalFeeBps = rebuiltState.totalFeeBps;
      token.feeLocked = rebuiltState.feeLocked;
      token.isCto = rebuiltState.isCto;
      token.ctoOriginAddress = rebuiltState.ctoOriginAddress;
      token.dividendRewardAsset = rebuiltState.dividendRewardAsset;
      token.devTokensOut = rebuiltState.devTokensOut;
      token.totalBurnedTokens = rebuiltState.totalBurnedTokens;
      token.sqrtPriceX96 = rebuiltState.sqrtPriceX96;
      token.currentTick = rebuiltState.currentTick;
      token.pendingCtoLead = rebuiltState.pendingCtoLead;
      token.pendingCtoExecutableAt = rebuiltState.pendingCtoExecutableAt;
      token.pendingCtoSplitsJson = rebuiltState.pendingCtoSplitsJson;
      token.ctoVetoCooldownUntil = rebuiltState.ctoVetoCooldownUntil;

      const tokenSwaps = [...this.swaps.values()]
        .filter((s) => s.tokenAddress === tokenAddr)
        .sort((a, b) => (a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : a.logIndex - b.logIndex));

      const latestSwap = tokenSwaps[tokenSwaps.length - 1];
      if (latestSwap) {
        token.priceQuote = latestSwap.priceQuote;
        token.priceUsd = latestSwap.priceUsd;
        token.marketCapUsd = multiplyDecimals(latestSwap.priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18);
      } else if (BigInt(rebuiltState.sqrtPriceX96) > 0n) {
        const quoteDecimals = getAssetDecimals(token.quoteAsset);
        const quotePriceUsd = getQuotePrice(token.quoteAsset, stateQuoteUsdPrices, '0');
        const priceQuote = computeSwapPriceQuote({
          sqrtPriceX96: BigInt(rebuiltState.sqrtPriceX96),
          amountToken: 0n,
          amountQuote: 0n,
          tokenIsCurrency0: token.tokenIsCurrency0,
          quoteDecimals,
        });
        const priceUsd = multiplyDecimals(priceQuote, quotePriceUsd, 18);
        token.priceQuote = priceQuote;
        token.priceUsd = priceUsd;
        token.marketCapUsd = multiplyDecimals(priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18);
      } else {
        token.priceQuote = '0';
        token.priceUsd = '0';
        token.marketCapUsd = '0';
      }

      const cutoff24h = newHeadTs - 86_400;
      let vol24h = '0';
      for (const swap of tokenSwaps) {
        if (swap.blockTimestamp >= cutoff24h) {
          vol24h = addDecimals(vol24h, swap.volumeUsd);
        }
      }
      token.volume24hUsd = vol24h;

      let divTotal = '0';
      for (const div of this.dividendConversions.values()) {
        if (div.tokenAddress === tokenAddr) {
          divTotal = addDecimals(divTotal, div.amountUsd);
        }
      }
      token.totalDividendsUsd = divTotal;
    }

    let totalPourBurned = this.state?.totalPourBurned ?? 0n;
    if (hadPourBurn) {
      totalPourBurned = 0n;
      for (const entry of this.events.values()) {
        if (entry.event.kind === 'PourBuybackBurned') {
          totalPourBurned += entry.event.args.pourBurned;
        }
      }
    }

    const targets = deploymentId !== undefined ? [deploymentId] : [...this.deploymentStates.keys()];
    for (const dep of targets) {
      const existing = this.deploymentStates.get(dep);
      if (!existing) continue;
      if (deploymentId === undefined && existing.lastIndexedBlock < fromBlock) continue;
      if (!latestRemaining) {
        this.deploymentStates.delete(dep);
      } else {
        const nextLastBlock = latestRemaining.blockNumber;
        this.deploymentStates.set(dep, {
          ...existing,
          lastIndexedBlock: nextLastBlock,
          lastIndexedHash: latestRemaining.blockHash,
          finalizedBlock: existing.finalizedBlock < nextLastBlock ? existing.finalizedBlock : nextLastBlock,
          updatedAt: newHeadTs,
        });
      }
    }

    if (this.deploymentStates.size === 0) {
      this.state = null;
    } else {
      this.recomputeAggregateState({ totalPourBurned });
    }
    });
  }

  updateSyncStatus(status: SyncStatusUpdate): Promise<void> {
    const deploymentId = status.deployment ?? DEFAULT_DEPLOYMENT_ID;
    for (const [blockNum, block] of this.blocks.entries()) {
      if (!block.finalized && blockNum <= status.finalizedBlock) {
        this.blocks.set(blockNum, { ...block, finalized: true });
      }
    }
    this.decayQuietVolumesIfDue(status.updatedAt);
    const depState = this.deploymentStates.get(deploymentId);
    if (depState) {
      this.deploymentStates.set(deploymentId, {
        ...depState,
        chainId: status.chainId,
        headBlock: status.headBlock,
        finalizedBlock: status.finalizedBlock,
        freshnessState: status.freshnessState,
        updatedAt: status.updatedAt,
      });
      this.recomputeAggregateState({
        totalPourBurned: this.state?.totalPourBurned ?? 0n,
        hypeUsdPrice: status.hypeUsdPrice,
        hypeUsdAsOf: status.hypeUsdAsOf,
        quoteUsdPricesJson: status.quoteUsdPricesJson,
      });
      return Promise.resolve();
    }
    if (!this.state) {
      return Promise.resolve();
    }
    this.state = {
      ...this.state,
      chainId: status.chainId,
      headBlock: status.headBlock,
      finalizedBlock: status.finalizedBlock,
      freshnessState: status.freshnessState,
      hypeUsdPrice: status.hypeUsdPrice !== undefined ? status.hypeUsdPrice : (this.state.hypeUsdPrice ?? null),
      hypeUsdAsOf: status.hypeUsdAsOf !== undefined ? status.hypeUsdAsOf : (this.state.hypeUsdAsOf ?? null),
      quoteUsdPricesJson:
        status.quoteUsdPricesJson !== undefined
          ? status.quoteUsdPricesJson
          : (this.state.quoteUsdPricesJson ?? null),
      updatedAt: status.updatedAt,
    };
    return Promise.resolve();
  }
}

/** Transactional Drizzle PostgreSQL implementation of `IndexerStore`. */
export class PostgresIndexerStore<TQueryResult extends PgQueryResultHKT = PostgresJsQueryResultHKT>
  implements IndexerStore
{
  private lastVolumeDecayAt = 0;

  constructor(private readonly db: PgDatabase<TQueryResult, typeof schema>) {}

  private async recomputePredictMarkets(
    tx: Pick<PgDatabase<TQueryResult, typeof schema>, 'select' | 'update'>,
    dep: string,
    marketIds: readonly string[],
  ): Promise<void> {
    if (marketIds.length === 0) return;
    const marketKeys = marketIds.map((mId) => predictMarketKey(dep, mId));
    const survivingRows = await tx
      .select()
      .from(predictMarkets)
      .where(inArray(predictMarkets.id, marketKeys));
    if (survivingRows.length === 0) return;

    const survivingIds = survivingRows.map((r) => r.marketId.toString());
    const eventRows = await tx
      .select()
      .from(indexedEvents)
      .where(and(eq(indexedEvents.deployment, dep), inArray(indexedEvents.predictMarketId, survivingIds)))
      .orderBy(asc(indexedEvents.blockNumber), asc(indexedEvents.logIndex));

    const eventsByMarket = new Map<string, DecodedPourEvent[]>();
    for (const row of eventRows) {
      if (!row.predictMarketId) continue;
      const list = eventsByMarket.get(row.predictMarketId) ?? [];
      list.push(deserializeEvent(row.payloadJson));
      eventsByMarket.set(row.predictMarketId, list);
    }

    for (const row of survivingRows) {
      const reduced = reducePredictMarketState(
        rowToPredictMarketRecord(row),
        eventsByMarket.get(row.marketId.toString()) ?? [],
      );
      await tx
        .update(predictMarkets)
        .set({
          startTickA: reduced.startTickA,
          startTickB: reduced.startTickB,
          yesPoolKntq: reduced.yesPoolKntq,
          noPoolKntq: reduced.noPoolKntq,
          distributablePotKntq: reduced.distributablePotKntq,
          burnFeeKntq: reduced.burnFeeKntq,
          partnerFeeKntq: reduced.partnerFeeKntq,
          hitCount: reduced.hitCount,
          lastHitAt: reduced.lastHitAt,
          milestoneHit: reduced.milestoneHit,
          startSamplesCount: reduced.startSamplesCount,
          lastStartSampleAt: reduced.lastStartSampleAt,
          endSamplesCount: reduced.endSamplesCount,
          lastEndSampleAt: reduced.lastEndSampleAt,
          startLocked: reduced.startLocked,
          endLocked: reduced.endLocked,
          endTickA: reduced.endTickA,
          endTickB: reduced.endTickB,
          outcome: reduced.outcome,
          resolvedBlock: reduced.resolvedBlock,
          updatedAt: reduced.updatedAt,
        })
        .where(eq(predictMarkets.id, row.id));
    }
  }

  private async decayQuietVolumesIfDue(
    tx: Pick<PgDatabase<TQueryResult, typeof schema>, 'select' | 'update'>,
    headTimestamp: number,
    excludeTokens: ReadonlySet<Address> = new Set(),
  ): Promise<void> {
    if (headTimestamp <= 0) return;
    if (this.lastVolumeDecayAt === 0 || headTimestamp < this.lastVolumeDecayAt) {
      this.lastVolumeDecayAt = headTimestamp;
      return;
    }
    if (headTimestamp - this.lastVolumeDecayAt < VOLUME_DECAY_INTERVAL_SECONDS) {
      return;
    }
    this.lastVolumeDecayAt = headTimestamp;

    const activeRows = await tx
      .select({ address: tokens.address, volume24hUsd: tokens.volume24hUsd })
      .from(tokens)
      .where(gt(tokens.volume24hUsd, '0'));

    const candidateRows = activeRows.filter((row) => !excludeTokens.has(getAddress(row.address)));
    if (candidateRows.length === 0) return;

    const cutoff24h = headTimestamp - 86_400;
    const candidateAddrs = candidateRows.map((row) => getAddress(row.address));
    const sums = new Map<Address, string>();
    for (const addrChunk of chunkArray(candidateAddrs)) {
      const recentSums = await tx
        .select({
          tokenAddress: swaps.tokenAddress,
          totalVolumeUsd: sql<string>`coalesce(sum(${swaps.volumeUsd}), 0)::text`,
        })
        .from(swaps)
        .where(and(inArray(swaps.tokenAddress, addrChunk), gte(swaps.blockTimestamp, cutoff24h)))
        .groupBy(swaps.tokenAddress);
      for (const row of recentSums) {
        const addr = getAddress(row.tokenAddress);
        sums.set(addr, addDecimals(sums.get(addr) ?? '0', normalizeDecimalString(row.totalVolumeUsd)));
      }
    }

    for (const row of candidateRows) {
      const addr = getAddress(row.address);
      const nextVol = normalizeDecimalString(sums.get(addr) ?? '0');
      if (nextVol !== normalizeDecimalString(row.volume24hUsd)) {
        await tx.update(tokens).set({ volume24hUsd: nextVol }).where(eq(tokens.address, addr));
      }
    }
  }

  async getState(): Promise<IndexerStateSnapshot | null> {
    const [row] = await this.db.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
    if (!row) return null;
    return {
      chainId: row.chainId,
      lastIndexedBlock: row.lastIndexedBlock,
      lastIndexedHash: row.lastIndexedHash as Hex,
      finalizedBlock: row.finalizedBlock,
      headBlock: row.headBlock,
      freshnessState: row.freshnessState,
      totalPourBurned: BigInt(row.totalPourBurned),
      totalLaunches: row.totalLaunches,
      hypeUsdPrice: row.hypeUsdPrice ? normalizeDecimalString(row.hypeUsdPrice) : null,
      hypeUsdAsOf: row.hypeUsdAsOf ?? null,
      quoteUsdPricesJson: row.quoteUsdPricesJson ?? null,
      updatedAt: row.updatedAt,
    };
  }

  async getCursor(deploymentId: string = DEFAULT_DEPLOYMENT_ID): Promise<DeploymentCursor | null> {
    const [depRow] = await this.db
      .select()
      .from(deploymentIndexerState)
      .where(eq(deploymentIndexerState.deployment, deploymentId))
      .limit(1);
    if (depRow) {
      return {
        deployment: depRow.deployment,
        chainId: depRow.chainId,
        lastIndexedBlock: depRow.lastIndexedBlock,
        lastIndexedHash: depRow.lastIndexedHash as Hex,
        finalizedBlock: depRow.finalizedBlock,
        headBlock: depRow.headBlock,
        freshnessState: depRow.freshnessState,
        updatedAt: depRow.updatedAt,
      };
    }

    if (deploymentId === DEFAULT_DEPLOYMENT_ID) {
      const [anyDepRow] = await this.db
        .select({ deployment: deploymentIndexerState.deployment })
        .from(deploymentIndexerState)
        .limit(1);
      if (!anyDepRow) {
        const [legacyRow] = await this.db
          .select()
          .from(indexerState)
          .where(eq(indexerState.id, 1))
          .limit(1);
        if (legacyRow) {
          return {
            deployment: deploymentId,
            chainId: legacyRow.chainId,
            lastIndexedBlock: legacyRow.lastIndexedBlock,
            lastIndexedHash: legacyRow.lastIndexedHash as Hex,
            finalizedBlock: legacyRow.finalizedBlock,
            headBlock: legacyRow.headBlock,
            freshnessState: legacyRow.freshnessState,
            updatedAt: legacyRow.updatedAt,
          };
        }
      }
    }

    return null;
  }

  private async recomputeAlphaVaults(
    tx: Pick<PgDatabase<TQueryResult, typeof schema>, 'select' | 'insert' | 'delete'>,
    dep: string,
    vaultAddresses: readonly Address[],
  ): Promise<void> {
    if (vaultAddresses.length === 0) return;
    const normalized = [...new Set(vaultAddresses.map((addr) => getAddress(addr)))];
    await tx
      .delete(alphaVaultPositions)
      .where(and(eq(alphaVaultPositions.deployment, dep), inArray(alphaVaultPositions.vaultAddress, normalized)));
    await tx
      .delete(alphaVaultTrades)
      .where(and(eq(alphaVaultTrades.deployment, dep), inArray(alphaVaultTrades.vaultAddress, normalized)));
    await tx
      .delete(alphaVaultRequests)
      .where(and(eq(alphaVaultRequests.deployment, dep), inArray(alphaVaultRequests.vaultAddress, normalized)));
    await tx
      .delete(alphaVaultSnapshots)
      .where(and(eq(alphaVaultSnapshots.deployment, dep), inArray(alphaVaultSnapshots.vaultAddress, normalized)));
    await tx
      .delete(alphaVaults)
      .where(and(eq(alphaVaults.deployment, dep), inArray(alphaVaults.address, normalized)));

    const eventRows = await tx
      .select()
      .from(indexedEvents)
      .where(and(eq(indexedEvents.deployment, dep), inArray(indexedEvents.alphaVaultAddress, normalized)))
      .orderBy(asc(indexedEvents.blockNumber), asc(indexedEvents.logIndex));

    const eventsByVault = new Map<Address, DecodedPourEvent[]>();
    for (const row of eventRows) {
      if (!row.alphaVaultAddress) continue;
      const addr = getAddress(row.alphaVaultAddress);
      const list = eventsByVault.get(addr) ?? [];
      list.push(deserializeEvent(row.payloadJson));
      eventsByVault.set(addr, list);
    }

    const vaultRows: AlphaVaultRecord[] = [];
    const posRows: AlphaVaultPositionRecord[] = [];
    const tradeRows: AlphaVaultTradeRecord[] = [];
    const reqRows: AlphaVaultRequestRecord[] = [];
    const snapRows: AlphaVaultSnapshotRecord[] = [];
    for (const addr of normalized) {
      const reduced = reduceAlphaVaultEvents(dep, eventsByVault.get(addr) ?? []);
      if (!reduced) continue;
      vaultRows.push(reduced.vault);
      posRows.push(...reduced.positions);
      tradeRows.push(...reduced.trades);
      reqRows.push(...reduced.requests);
      snapRows.push(...reduced.snapshots);
    }

    for (const chunk of chunkArray(vaultRows)) {
      await tx.insert(alphaVaults).values(chunk);
    }
    for (const chunk of chunkArray(posRows)) {
      await tx.insert(alphaVaultPositions).values(chunk);
    }
    for (const chunk of chunkArray(tradeRows)) {
      await tx.insert(alphaVaultTrades).values(chunk);
    }
    for (const chunk of chunkArray(reqRows)) {
      await tx.insert(alphaVaultRequests).values(chunk);
    }
    for (const chunk of chunkArray(snapRows)) {
      await tx.insert(alphaVaultSnapshots).values(chunk);
    }
  }

  async getKnownPoolIds(deploymentId: string = DEFAULT_DEPLOYMENT_ID): Promise<ReadonlySet<Hex>> {
    const rows = await this.db
      .select({ poolId: tokens.poolId })
      .from(tokens)
      .where(eq(tokens.deployment, deploymentId));
    const out = new Set<Hex>();
    for (const row of rows) {
      out.add(row.poolId.toLowerCase() as Hex);
    }
    return out;
  }

  async getKnownAlphaVaults(deploymentId: string = DEFAULT_DEPLOYMENT_ID): Promise<ReadonlySet<Address>> {
    const rows = await this.db
      .select({ address: alphaVaults.address })
      .from(alphaVaults)
      .where(eq(alphaVaults.deployment, deploymentId));
    const out = new Set<Address>();
    for (const row of rows) {
      out.add(getAddress(row.address));
    }
    return out;
  }

  private async syncAggregateIndexerState(
    tx: Pick<
      PgDatabase<TQueryResult, typeof schema>,
      'select' | 'insert' | 'update' | 'delete' | 'execute'
    >,
    opts: {
      readonly burnDelta?: bigint;
      readonly recomputeBurn?: boolean;
      readonly hypeUsdPrice?: string | null;
      readonly hypeUsdAsOf?: number | null;
      readonly quoteUsdPricesJson?: string | null;
    } = {},
  ): Promise<void> {
    // Serialize aggregate indexer_state writes across concurrent deployment sync transactions.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('indexer_state_agg', 0))`);
    const depRows = await tx.select().from(deploymentIndexerState);
    if (depRows.length === 0) {
      await tx.delete(indexerState).where(eq(indexerState.id, 1));
      return;
    }

    const [prevStateRow] = await tx.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);

    let minRow = depRows[0]!;
    let minFinalized = minRow.finalizedBlock;
    let maxHead = minRow.headBlock;
    let maxUpdatedAt = minRow.updatedAt;
    for (let i = 1; i < depRows.length; i += 1) {
      const row = depRows[i]!;
      if (row.lastIndexedBlock < minRow.lastIndexedBlock) {
        minRow = row;
      }
      if (row.finalizedBlock < minFinalized) {
        minFinalized = row.finalizedBlock;
      }
      if (row.headBlock > maxHead) {
        maxHead = row.headBlock;
      }
      if (row.updatedAt > maxUpdatedAt) {
        maxUpdatedAt = row.updatedAt;
      }
    }

    let nextBurned: bigint;
    if (opts.recomputeBurn) {
      const burnRows = await tx
        .select()
        .from(indexedEvents)
        .where(eq(indexedEvents.kind, 'PourBuybackBurned'));
      let sum = 0n;
      for (const br of burnRows) {
        const ev = deserializeEvent(br.payloadJson);
        if (ev.kind === 'PourBuybackBurned') {
          sum += ev.args.pourBurned;
        }
      }
      nextBurned = sum;
    } else {
      nextBurned = (prevStateRow ? BigInt(prevStateRow.totalPourBurned) : 0n) + (opts.burnDelta ?? 0n);
    }

    const countRows = await tx.select({ count: sql<number>`count(*)::int` }).from(tokens);
    const totalLaunches = countRows[0]?.count ?? 0;

    const nextFreshness = worstFreshnessState(depRows.map((r) => r.freshnessState));
    const nextHypeUsdPrice =
      opts.hypeUsdPrice !== undefined ? opts.hypeUsdPrice : (prevStateRow?.hypeUsdPrice ?? null);
    const nextHypeUsdAsOf =
      opts.hypeUsdAsOf !== undefined ? opts.hypeUsdAsOf : (prevStateRow?.hypeUsdAsOf ?? null);
    const nextQuoteUsdPricesJson =
      opts.quoteUsdPricesJson !== undefined
        ? opts.quoteUsdPricesJson
        : (prevStateRow?.quoteUsdPricesJson ?? null);

    await tx
      .insert(indexerState)
      .values({
        id: 1,
        chainId: minRow.chainId,
        lastIndexedBlock: minRow.lastIndexedBlock,
        lastIndexedHash: minRow.lastIndexedHash,
        finalizedBlock: minFinalized,
        headBlock: maxHead,
        freshnessState: nextFreshness,
        totalPourBurned: nextBurned.toString(),
        totalLaunches,
        hypeUsdPrice: nextHypeUsdPrice,
        hypeUsdAsOf: nextHypeUsdAsOf,
        quoteUsdPricesJson: nextQuoteUsdPricesJson,
        updatedAt: maxUpdatedAt,
      })
      .onConflictDoUpdate({
        target: indexerState.id,
        set: {
          chainId: minRow.chainId,
          lastIndexedBlock: minRow.lastIndexedBlock,
          lastIndexedHash: minRow.lastIndexedHash,
          finalizedBlock: minFinalized,
          headBlock: maxHead,
          freshnessState: nextFreshness,
          totalPourBurned: nextBurned.toString(),
          totalLaunches,
          hypeUsdPrice: nextHypeUsdPrice,
          hypeUsdAsOf: nextHypeUsdAsOf,
          quoteUsdPricesJson: nextQuoteUsdPricesJson,
          updatedAt: maxUpdatedAt,
        },
      });
  }

  async getBlock(blockNumber: bigint): Promise<IndexedBlockRecord | null> {
    const [row] = await this.db
      .select()
      .from(indexedBlocks)
      .where(eq(indexedBlocks.blockNumber, blockNumber))
      .limit(1);
    if (!row) return null;
    return {
      blockNumber: row.blockNumber,
      blockHash: row.blockHash as Hex,
      parentHash: row.parentHash as Hex,
      timestamp: row.timestamp,
      finalized: row.finalized,
    };
  }

  async getRecentBlocksAtOrBefore(blockNumber: bigint, limit: number): Promise<readonly IndexedBlockRecord[]> {
    if (limit <= 0) return [];
    const rows = await this.db
      .select()
      .from(indexedBlocks)
      .where(lte(indexedBlocks.blockNumber, blockNumber))
      .orderBy(desc(indexedBlocks.blockNumber))
      .limit(limit);
    return rows.map((row) => ({
      blockNumber: row.blockNumber,
      blockHash: row.blockHash as Hex,
      parentHash: row.parentHash as Hex,
      timestamp: row.timestamp,
      finalized: row.finalized,
    }));
  }

  async getEarliestBlockNumber(): Promise<bigint | null> {
    const [row] = await this.db
      .select({ blockNumber: indexedBlocks.blockNumber })
      .from(indexedBlocks)
      .orderBy(asc(indexedBlocks.blockNumber))
      .limit(1);
    return row ? row.blockNumber : null;
  }

  async applyBatch(batch: IndexerBatchInput): Promise<void> {
    const deploymentId = batch.deployment ?? DEFAULT_DEPLOYMENT_ID;
    await this.db.transaction(async (tx) => {
      if (batch.blocks.length > 0) {
        for (const blockChunk of chunkArray(
          batch.blocks.map((b) => ({
            blockNumber: b.blockNumber,
            blockHash: b.blockHash,
            parentHash: b.parentHash,
            timestamp: b.timestamp,
            finalized: b.blockNumber <= batch.finalizedBlock,
          })),
        )) {
          await tx
            .insert(indexedBlocks)
            .values(blockChunk)
            .onConflictDoUpdate({
              target: indexedBlocks.blockNumber,
              set: {
                blockHash: sql`excluded.block_hash`,
                parentHash: sql`excluded.parent_hash`,
                timestamp: sql`excluded.timestamp`,
                finalized: sql`excluded.finalized`,
              },
            });
        }
      }

      if (batch.finalizedBlock > 0n) {
        await tx
          .update(indexedBlocks)
          .set({ finalized: true })
          .where(and(eq(indexedBlocks.finalized, false), lte(indexedBlocks.blockNumber, batch.finalizedBlock)));
      }

      const latestBlock = batch.blocks[batch.blocks.length - 1];
      const [prevDepRow] = await tx
        .select()
        .from(deploymentIndexerState)
        .where(eq(deploymentIndexerState.deployment, deploymentId))
        .limit(1);
      const [prevStateRow] = await tx.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
      const headTimestamp = latestBlock?.timestamp ?? prevDepRow?.updatedAt ?? prevStateRow?.updatedAt ?? 0;

      const sortedIncoming = [...batch.events].sort(compareEvents);
      let burnDelta = 0n;
      const swapTouchedTokens = new Set<Address>();

      if (sortedIncoming.length > 0) {
        const existingIds = new Set<string>();
        for (const idChunk of chunkArray(sortedIncoming.map((e) => e.id))) {
          const rows = await tx
            .select({ id: indexedEvents.id })
            .from(indexedEvents)
            .where(inArray(indexedEvents.id, idChunk));
          for (const r of rows) {
            existingIds.add(r.id);
          }
        }

        // Load only this deployment's tokens so shared PoolManager swaps never cross deployments.
        const knownTokens = await tx.select().from(tokens).where(eq(tokens.deployment, deploymentId));
        const tokensByAddress = new Map<Address, TokenRecord>();
        const poolToToken = new Map<Hex, Address>();
        for (const row of knownTokens) {
          const addr = getAddress(row.address);
          const poolId = row.poolId.toLowerCase() as Hex;
          poolToToken.set(poolId, addr);
          tokensByAddress.set(addr, {
            address: addr,
            deployment: row.deployment,
            poolId,
            name: row.name,
            symbol: row.symbol,
            creator: getAddress(row.creator),
            quoteAsset: getAddress(row.quoteAsset),
            vaultMode: row.vaultMode,
            dividendRewardAsset: getAddress(row.dividendRewardAsset),
            xHandleHash: row.xHandleHash as Hex,
            xHandle: row.xHandle,
            isCto: row.isCto,
            ctoOriginAddress: row.ctoOriginAddress ? getAddress(row.ctoOriginAddress) : null,
            totalFeeBps: row.totalFeeBps,
            feeLocked: row.feeLocked,
            antiSniperEnabled: row.antiSniperEnabled,
            tokenIsCurrency0: row.tokenIsCurrency0,
            launchedAt: row.launchedAt,
            launchBlock: row.launchBlock,
            launchTxHash: row.launchTxHash as Hex,
            devTokensOut: row.devTokensOut,
            sqrtPriceX96: row.sqrtPriceX96,
            currentTick: row.currentTick,
            priceQuote: row.priceQuote,
            priceUsd: row.priceUsd,
            marketCapUsd: row.marketCapUsd,
            volume24hUsd: row.volume24hUsd,
            totalDividendsUsd: row.totalDividendsUsd,
            totalBurnedTokens: row.totalBurnedTokens,
            hasImage: row.hasImage,
            pendingCtoLead: row.pendingCtoLead ? getAddress(row.pendingCtoLead) : null,
            pendingCtoExecutableAt: row.pendingCtoExecutableAt ?? null,
            pendingCtoSplitsJson: row.pendingCtoSplitsJson ?? null,
            ctoVetoCooldownUntil: row.ctoVetoCooldownUntil ?? null,
          });
        }

        const { acceptedEvents: newEvents, newSwaps, newDividends, newFillerFills, dirtyTokens } =
          processIncomingBatchEvents(
            deploymentId,
            sortedIncoming,
            existingIds,
            tokensByAddress,
            poolToToken,
            batch.tokenMetadata,
            batch.quoteUsdPrices,
            batch.defaultQuoteUsdPrice ?? '0',
          );

        const journalRows = newEvents.map((event) => {
          const meta = extractEventIndexMeta(event, poolToToken);
          return {
            id: event.id,
            deployment: deploymentId,
            blockNumber: event.blockNumber,
            blockTimestamp: event.blockTimestamp,
            txHash: event.txHash,
            logIndex: event.logIndex,
            kind: event.kind,
            tokenAddress: meta.tokenAddress,
            handleHash: meta.handleHash,
            epoch: meta.epoch,
            rolloverEpoch: meta.rolloverEpoch,
            predictMarketId: meta.predictMarketId,
            alphaVaultAddress: meta.alphaVaultAddress,
            payloadJson: serializeEvent(event),
          };
        });

        for (const journalChunk of chunkArray(journalRows)) {
          await tx.insert(indexedEvents).values(journalChunk).onConflictDoNothing();
        }

        for (const swapChunk of chunkArray(newSwaps)) {
          await tx.insert(swaps).values(swapChunk).onConflictDoNothing();
        }

        if (newSwaps.length > 0) {
          const batchCandles = buildCandlesFromSwaps(toCandleInputs(newSwaps));
          for (const incomingCandle of batchCandles) {
            const [existingRow] = await tx
              .select()
              .from(candles1m)
              .where(
                and(eq(candles1m.tokenAddress, incomingCandle.tokenAddress), eq(candles1m.bucket, incomingCandle.bucket)),
              )
              .limit(1);
            const merged = existingRow
              ? mergeCandle(
                  {
                    tokenAddress: getAddress(existingRow.tokenAddress),
                    bucket: existingRow.bucket,
                    open: existingRow.open,
                    high: existingRow.high,
                    low: existingRow.low,
                    close: existingRow.close,
                    volumeQuote: existingRow.volumeQuote,
                    volumeUsd: existingRow.volumeUsd,
                    trades: existingRow.trades,
                    lastBlockNumber: existingRow.lastBlockNumber,
                  },
                  incomingCandle,
                )
              : incomingCandle;
            await tx
              .insert(candles1m)
              .values({ ...merged })
              .onConflictDoUpdate({
                target: [candles1m.tokenAddress, candles1m.bucket],
                set: {
                  open: merged.open,
                  high: merged.high,
                  low: merged.low,
                  close: merged.close,
                  volumeQuote: merged.volumeQuote,
                  volumeUsd: merged.volumeUsd,
                  trades: merged.trades,
                  lastBlockNumber: merged.lastBlockNumber,
                },
              });
          }
        }

        for (const divChunk of chunkArray(newDividends)) {
          await tx.insert(dividendConversions).values(divChunk).onConflictDoNothing();
        }
        for (const fillChunk of chunkArray(newFillerFills)) {
          await tx.insert(fillerFills).values(fillChunk).onConflictDoNothing();
        }

        // Recompute 24h volume for swap-touched tokens
        for (const s of newSwaps) {
          swapTouchedTokens.add(s.tokenAddress);
        }
        if (swapTouchedTokens.size > 0) {
          const cutoff24h = headTimestamp - 86_400;
          const sums = new Map<Address, string>();
          for (const addrChunk of chunkArray([...swapTouchedTokens])) {
            const recentSums = await tx
              .select({
                tokenAddress: swaps.tokenAddress,
                totalVolumeUsd: sql<string>`coalesce(sum(${swaps.volumeUsd}), 0)::text`,
              })
              .from(swaps)
              .where(and(inArray(swaps.tokenAddress, addrChunk), gte(swaps.blockTimestamp, cutoff24h)))
              .groupBy(swaps.tokenAddress);
            for (const r of recentSums) {
              const addr = getAddress(r.tokenAddress);
              sums.set(addr, addDecimals(sums.get(addr) ?? '0', normalizeDecimalString(r.totalVolumeUsd)));
            }
          }
          for (const addr of swapTouchedTokens) {
            const t = tokensByAddress.get(addr);
            if (t) t.volume24hUsd = sums.get(addr) ?? '0';
          }
        }

        for (const addr of dirtyTokens) {
          const token = tokensByAddress.get(addr);
          if (!token) continue;
          await tx
            .insert(tokens)
            .values({ ...token })
            .onConflictDoUpdate({
              target: tokens.address,
              set: {
                name: token.name,
                symbol: token.symbol,
                creator: token.creator,
                dividendRewardAsset: token.dividendRewardAsset,
                xHandleHash: token.xHandleHash,
                isCto: token.isCto,
                ctoOriginAddress: token.ctoOriginAddress,
                totalFeeBps: token.totalFeeBps,
                feeLocked: token.feeLocked,
                antiSniperEnabled: token.antiSniperEnabled,
                devTokensOut: token.devTokensOut,
                sqrtPriceX96: token.sqrtPriceX96,
                currentTick: token.currentTick,
                priceQuote: token.priceQuote,
                priceUsd: token.priceUsd,
                marketCapUsd: token.marketCapUsd,
                volume24hUsd: token.volume24hUsd,
                totalDividendsUsd: token.totalDividendsUsd,
                totalBurnedTokens: token.totalBurnedTokens,
                pendingCtoLead: token.pendingCtoLead,
                pendingCtoExecutableAt: token.pendingCtoExecutableAt,
                pendingCtoSplitsJson: token.pendingCtoSplitsJson,
                ctoVetoCooldownUntil: token.ctoVetoCooldownUntil,
              },
            });
        }

        for (const ev of newEvents) {
          if (ev.kind === 'TokenLaunched') {
            const launchedTokenAddr = getAddress(ev.args.token);
            await tx
              .update(preminedSalts)
              .set({ consumedTxHash: ev.txHash.toLowerCase() })
              .where(sql`lower(${preminedSalts.predictedAddress}) = lower(${launchedTokenAddr})`);
            continue;
          }

          if (ev.kind === 'CtoTakeoverProposed') {
            const tokenLower = ev.args.token.toLowerCase();
            const leadLower = ev.args.proposedLead.toLowerCase();
            const [match] = await tx
              .select({ id: ctoApplications.id })
              .from(ctoApplications)
              .where(
                and(
                  eq(ctoApplications.tokenAddress, tokenLower),
                  eq(ctoApplications.applicant, leadLower),
                  eq(ctoApplications.status, 'pending'),
                ),
              )
              .orderBy(desc(ctoApplications.createdAt), desc(ctoApplications.id))
              .limit(1);
            if (match) {
              await tx
                .update(ctoApplications)
                .set({
                  status: 'proposed',
                  proposeTxHash: ev.txHash.toLowerCase(),
                  executableAt: ev.args.executableAt,
                  updatedAt: ev.blockTimestamp,
                })
                .where(eq(ctoApplications.id, match.id));
            }
            continue;
          }

          if (ev.kind === 'CtoTakeoverCancelled') {
            const tokenLower = ev.args.token.toLowerCase();
            await tx
              .update(ctoApplications)
              .set({
                status: 'pending',
                proposeTxHash: null,
                executableAt: null,
                updatedAt: ev.blockTimestamp,
              })
              .where(and(eq(ctoApplications.tokenAddress, tokenLower), eq(ctoApplications.status, 'proposed')));
            continue;
          }

          if (ev.kind === 'CtoTakeoverVetoed') {
            const tokenLower = ev.args.token.toLowerCase();
            await tx
              .update(ctoApplications)
              .set({
                status: 'vetoed',
                reviewNote: CTO_VETO_REVIEW_NOTE,
                updatedAt: ev.blockTimestamp,
              })
              .where(
                and(
                  eq(ctoApplications.tokenAddress, tokenLower),
                  inArray(ctoApplications.status, ['proposed', 'pending']),
                ),
              );
            continue;
          }

          if (ev.kind === 'CtoTakeoverExecuted') {
            const tokenLower = ev.args.token.toLowerCase();
            const newCreatorLower = ev.args.newCreator.toLowerCase();
            const [exactMatch] = await tx
              .select({ id: ctoApplications.id })
              .from(ctoApplications)
              .where(
                and(
                  eq(ctoApplications.tokenAddress, tokenLower),
                  eq(ctoApplications.applicant, newCreatorLower),
                  eq(ctoApplications.status, 'proposed'),
                ),
              )
              .orderBy(desc(ctoApplications.updatedAt), desc(ctoApplications.id))
              .limit(1);
            const [winner] = exactMatch
              ? [exactMatch]
              : await tx
                  .select({ id: ctoApplications.id })
                  .from(ctoApplications)
                  .where(and(eq(ctoApplications.tokenAddress, tokenLower), eq(ctoApplications.status, 'proposed')))
                  .orderBy(desc(ctoApplications.updatedAt), desc(ctoApplications.id))
                  .limit(1);
            if (winner) {
              await tx
                .update(ctoApplications)
                .set({
                  status: 'executed',
                  executeTxHash: ev.txHash.toLowerCase(),
                  updatedAt: ev.blockTimestamp,
                })
                .where(eq(ctoApplications.id, winner.id));
            }
            await tx
              .update(ctoApplications)
              .set({
                status: 'superseded',
                updatedAt: ev.blockTimestamp,
              })
              .where(and(eq(ctoApplications.tokenAddress, tokenLower), eq(ctoApplications.status, 'pending')));
          }
        }

        const { handles, epochs, predictMarketIds, alphaVaultAddresses } = collectAffectedScopes(newEvents);

        const { newBets, newCheckpoints, newClaims } = extractPredictChildRecords(deploymentId, newEvents);
        for (const betChunk of chunkArray(newBets)) {
          await tx.insert(predictBets).values(betChunk).onConflictDoNothing();
        }
        for (const cpChunk of chunkArray(newCheckpoints)) {
          await tx.insert(predictCheckpoints).values(cpChunk).onConflictDoNothing();
        }
        for (const claimChunk of chunkArray(newClaims)) {
          await tx.insert(predictClaims).values(claimChunk).onConflictDoNothing();
        }
        for (const claim of newClaims) {
          await tx
            .update(predictBets)
            .set({
              claimed: true,
              claimedPayoutKntq: claim.payoutKntq,
              claimedBlock: claim.blockNumber,
            })
            .where(and(eq(predictBets.marketKey, claim.marketKey), eq(predictBets.bettor, claim.claimer)));
        }

        const newMarketBases: PredictMarketRecord[] = [];
        for (const ev of newEvents) {
          if (ev.kind === 'MilestoneMarketCreated' || ev.kind === 'DeathmatchMarketCreated') {
            newMarketBases.push(
              buildInitialPredictMarket(
                deploymentId,
                ev,
                tokensByAddress,
                batch.predictMarketMetadata?.get(ev.args.marketId.toString()),
              ),
            );
          }
        }
        for (const marketChunk of chunkArray(newMarketBases)) {
          await tx.insert(predictMarkets).values(marketChunk).onConflictDoNothing();
        }
        if (predictMarketIds.size > 0) {
          await this.recomputePredictMarkets(tx, deploymentId, [...predictMarketIds]);
        }
        if (alphaVaultAddresses.size > 0) {
          await this.recomputeAlphaVaults(tx, deploymentId, [...alphaVaultAddresses]);
        }

        if (handles.size > 0) {
          const handleList = [...handles];
          const knownHandles = new Map<Hex, string>();
          for (const token of tokensByAddress.values()) {
            if (token.xHandle && handles.has(token.xHandleHash)) {
              knownHandles.set(token.xHandleHash, token.xHandle);
            }
          }
          const existingHandleRows = await tx
            .select({ handleHash: xVaultBalances.handleHash, xHandle: xVaultBalances.xHandle })
            .from(xVaultBalances)
            .where(and(eq(xVaultBalances.deployment, deploymentId), inArray(xVaultBalances.handleHash, handleList)));
          for (const row of existingHandleRows) {
            if (row.xHandle) {
              knownHandles.set(row.handleHash.toLowerCase() as Hex, row.xHandle);
            }
          }
          await tx
            .delete(xVaultBalances)
            .where(and(eq(xVaultBalances.deployment, deploymentId), inArray(xVaultBalances.handleHash, handleList)));
          const rows = await tx
            .select()
            .from(indexedEvents)
            .where(and(eq(indexedEvents.deployment, deploymentId), inArray(indexedEvents.handleHash, handleList)))
            .orderBy(asc(indexedEvents.blockNumber), asc(indexedEvents.logIndex));
          const reduced = reduceSocialEvents(
            deploymentId,
            rows.map((r) => deserializeEvent(r.payloadJson)),
            knownHandles,
          );
          for (const socialChunk of chunkArray(reduced)) {
            await tx.insert(xVaultBalances).values(socialChunk);
          }
        }

        if (epochs.size > 0) {
          const epochList = [...epochs];
          await tx
            .delete(dailyArenaEntries)
            .where(and(eq(dailyArenaEntries.deployment, deploymentId), inArray(dailyArenaEntries.epoch, epochList)));
          await tx
            .delete(dailyArenaEpochs)
            .where(and(eq(dailyArenaEpochs.deployment, deploymentId), inArray(dailyArenaEpochs.epoch, epochList)));
          const rows = await tx
            .select()
            .from(indexedEvents)
            .where(
              and(
                eq(indexedEvents.deployment, deploymentId),
                or(inArray(indexedEvents.epoch, epochList), inArray(indexedEvents.rolloverEpoch, epochList)),
              ),
            )
            .orderBy(asc(indexedEvents.blockNumber), asc(indexedEvents.logIndex));
          const reduced = reduceArenaEvents(
            deploymentId,
            rows.map((r) => deserializeEvent(r.payloadJson)),
            epochs,
            batch.quoteUsdPrices,
          );
          for (const epochChunk of chunkArray(reduced.epochs)) {
            await tx.insert(dailyArenaEpochs).values(epochChunk);
          }
          for (const entryChunk of chunkArray(reduced.entries)) {
            await tx.insert(dailyArenaEntries).values(entryChunk);
          }
        }

        for (const ev of newEvents) {
          if (ev.kind === 'PourBuybackBurned') {
            burnDelta += ev.args.pourBurned;
          }
        }
      }

      await this.decayQuietVolumesIfDue(tx, headTimestamp, swapTouchedTokens);

      const nextLastBlock = latestBlock ? latestBlock.blockNumber : (prevDepRow?.lastIndexedBlock ?? batch.headBlock);
      const nextLastHash = latestBlock ? latestBlock.blockHash : (prevDepRow?.lastIndexedHash ?? zeroHash);

      await tx
        .insert(deploymentIndexerState)
        .values({
          deployment: deploymentId,
          chainId: batch.chainId,
          lastIndexedBlock: nextLastBlock,
          lastIndexedHash: nextLastHash,
          finalizedBlock: batch.finalizedBlock,
          headBlock: batch.headBlock,
          freshnessState: batch.freshnessState,
          updatedAt: headTimestamp,
        })
        .onConflictDoUpdate({
          target: deploymentIndexerState.deployment,
          set: {
            chainId: batch.chainId,
            lastIndexedBlock: nextLastBlock,
            lastIndexedHash: nextLastHash,
            finalizedBlock: batch.finalizedBlock,
            headBlock: batch.headBlock,
            freshnessState: batch.freshnessState,
            updatedAt: headTimestamp,
          },
        });

      await this.syncAggregateIndexerState(tx, {
        burnDelta,
        hypeUsdPrice: batch.hypeUsdPrice,
        hypeUsdAsOf: batch.hypeUsdAsOf,
        quoteUsdPricesJson: batch.quoteUsdPricesJson,
      });
    });
  }

  async rollbackFromBlock(fromBlock: bigint, deploymentId?: string): Promise<void> {
    this.lastVolumeDecayAt = 0;
    await this.db.transaction(async (tx) => {
      const eventsWhere =
        deploymentId !== undefined
          ? and(eq(indexedEvents.deployment, deploymentId), gte(indexedEvents.blockNumber, fromBlock))
          : gte(indexedEvents.blockNumber, fromBlock);
      const swapsWhere =
        deploymentId !== undefined
          ? and(eq(swaps.deployment, deploymentId), gte(swaps.blockNumber, fromBlock))
          : gte(swaps.blockNumber, fromBlock);
      const divsWhere =
        deploymentId !== undefined
          ? and(eq(dividendConversions.deployment, deploymentId), gte(dividendConversions.blockNumber, fromBlock))
          : gte(dividendConversions.blockNumber, fromBlock);
      const fillsWhere =
        deploymentId !== undefined
          ? and(eq(fillerFills.deployment, deploymentId), gte(fillerFills.blockNumber, fromBlock))
          : gte(fillerFills.blockNumber, fromBlock);
      const tokensWhere =
        deploymentId !== undefined
          ? and(eq(tokens.deployment, deploymentId), gte(tokens.launchBlock, fromBlock))
          : gte(tokens.launchBlock, fromBlock);
      const predictMarketsWhere =
        deploymentId !== undefined
          ? and(eq(predictMarkets.deployment, deploymentId), gte(predictMarkets.createdBlock, fromBlock))
          : gte(predictMarkets.createdBlock, fromBlock);
      const predictBetsWhere =
        deploymentId !== undefined
          ? and(eq(predictBets.deployment, deploymentId), gte(predictBets.blockNumber, fromBlock))
          : gte(predictBets.blockNumber, fromBlock);
      const predictBetsClaimedWhere =
        deploymentId !== undefined
          ? and(eq(predictBets.deployment, deploymentId), gte(predictBets.claimedBlock, fromBlock))
          : gte(predictBets.claimedBlock, fromBlock);
      const predictCheckpointsWhere =
        deploymentId !== undefined
          ? and(eq(predictCheckpoints.deployment, deploymentId), gte(predictCheckpoints.blockNumber, fromBlock))
          : gte(predictCheckpoints.blockNumber, fromBlock);
      const predictClaimsWhere =
        deploymentId !== undefined
          ? and(eq(predictClaims.deployment, deploymentId), gte(predictClaims.blockNumber, fromBlock))
          : gte(predictClaims.blockNumber, fromBlock);

      const deletedEventRows = await tx.select().from(indexedEvents).where(eventsWhere);
      const deletedEvents = deletedEventRows.map((r) => deserializeEvent(r.payloadJson));
      const affectedDeployments = new Set<string>(deletedEventRows.map((r) => r.deployment));
      if (deploymentId !== undefined) {
        affectedDeployments.add(deploymentId);
      }

      const deletedSwaps = await tx
        .select({ tokenAddress: swaps.tokenAddress, blockTimestamp: swaps.blockTimestamp })
        .from(swaps)
        .where(swapsWhere);
      const deletedDividends = await tx
        .select({ tokenAddress: dividendConversions.tokenAddress })
        .from(dividendConversions)
        .where(divsWhere);

      const rolledBackLaunches = await tx
        .select({ launchTxHash: tokens.launchTxHash })
        .from(tokens)
        .where(tokensWhere);
      const rolledBackTxHashes = [...new Set(rolledBackLaunches.map((r) => r.launchTxHash.toLowerCase()))];
      for (const txChunk of chunkArray(rolledBackTxHashes)) {
        await tx
          .update(preminedSalts)
          .set({ consumedTxHash: null })
          .where(inArray(preminedSalts.consumedTxHash, txChunk));
      }

      await tx.delete(indexedEvents).where(eventsWhere);
      await tx.delete(swaps).where(swapsWhere);
      await tx.delete(dividendConversions).where(divsWhere);
      await tx.delete(fillerFills).where(fillsWhere);
      await tx.delete(tokens).where(tokensWhere);
      await tx.delete(predictMarkets).where(predictMarketsWhere);
      await tx.delete(predictBets).where(predictBetsWhere);
      await tx.delete(predictCheckpoints).where(predictCheckpointsWhere);
      await tx.delete(predictClaims).where(predictClaimsWhere);
      await tx
        .update(predictBets)
        .set({ claimed: false, claimedPayoutKntq: '0', claimedBlock: null })
        .where(predictBetsClaimedWhere);

      if (deploymentId === undefined) {
        await tx.delete(indexedBlocks).where(gte(indexedBlocks.blockNumber, fromBlock));
      } else {
        const otherDeps = await tx
          .select({ lastIndexedBlock: deploymentIndexerState.lastIndexedBlock })
          .from(deploymentIndexerState)
          .where(ne(deploymentIndexerState.deployment, deploymentId));
        let maxOther: bigint | null = null;
        for (const dep of otherDeps) {
          if (maxOther === null || dep.lastIndexedBlock > maxOther) {
            maxOther = dep.lastIndexedBlock;
          }
        }
        if (maxOther === null) {
          await tx.delete(indexedBlocks).where(gte(indexedBlocks.blockNumber, fromBlock));
        } else if (maxOther < fromBlock) {
          await tx.delete(indexedBlocks).where(gte(indexedBlocks.blockNumber, fromBlock));
        } else {
          await tx.delete(indexedBlocks).where(gt(indexedBlocks.blockNumber, maxOther));
        }
      }

      const affectedBuckets = new Map<string, { tokenAddress: Address; bucket: number }>();
      const affectedTokens = new Set<Address>();
      for (const s of deletedSwaps) {
        const addr = getAddress(s.tokenAddress);
        const bucket = bucketTimestamp1m(s.blockTimestamp);
        affectedBuckets.set(`${addr}:${bucket}`, { tokenAddress: addr, bucket });
        affectedTokens.add(addr);
      }
      for (const d of deletedDividends) {
        affectedTokens.add(getAddress(d.tokenAddress));
      }
      for (const row of deletedEventRows) {
        if (row.tokenAddress) {
          affectedTokens.add(getAddress(row.tokenAddress));
        }
      }

      if (affectedBuckets.size > 0) {
        const bucketList = [...affectedBuckets.values()];
        const bucketTokens = [...new Set(bucketList.map((b) => b.tokenAddress))];
        let minBucket = bucketList[0]!.bucket;
        let maxBucket = bucketList[0]!.bucket;
        for (const bucketEntry of bucketList) {
          if (bucketEntry.bucket < minBucket) minBucket = bucketEntry.bucket;
          if (bucketEntry.bucket > maxBucket) maxBucket = bucketEntry.bucket;
          await tx
            .delete(candles1m)
            .where(and(eq(candles1m.tokenAddress, bucketEntry.tokenAddress), eq(candles1m.bucket, bucketEntry.bucket)));
        }
        const remainingSwaps = await tx
          .select()
          .from(swaps)
          .where(
            and(
              inArray(swaps.tokenAddress, bucketTokens),
              gte(swaps.blockTimestamp, minBucket),
              lt(swaps.blockTimestamp, maxBucket + 60),
            ),
          );
        const candleInputs: CandleSwapInput[] = remainingSwaps.map((s) => ({
          tokenAddress: getAddress(s.tokenAddress),
          blockNumber: s.blockNumber,
          blockTimestamp: s.blockTimestamp,
          logIndex: s.logIndex,
          priceUsd: s.priceUsd,
          volumeQuote: formatDecimalFromBigInt(BigInt(s.amountQuote), getAssetDecimals(s.quoteAsset as Address), 18),
          volumeUsd: s.volumeUsd,
        }));
        const rebuilt = rebuildCandlesForBuckets(candleInputs, bucketList);
        for (const candleChunk of chunkArray(rebuilt)) {
          await tx.insert(candles1m).values(candleChunk);
        }
      }

      const { handles, epochs, predictMarketIds, alphaVaultAddresses, hadPourBurn } =
        collectAffectedScopes(deletedEvents);
      const rebuildDeps =
        affectedDeployments.size > 0
          ? [...affectedDeployments]
          : [deploymentId ?? DEFAULT_DEPLOYMENT_ID];

      for (const row of deletedEventRows) {
        if (row.alphaVaultAddress) {
          alphaVaultAddresses.add(getAddress(row.alphaVaultAddress));
        }
      }

      if (predictMarketIds.size > 0) {
        const marketIdList = [...predictMarketIds];
        for (const dep of rebuildDeps) {
          await this.recomputePredictMarkets(tx, dep, marketIdList);
        }
      }

      if (alphaVaultAddresses.size > 0) {
        const vaultList = [...alphaVaultAddresses];
        for (const dep of rebuildDeps) {
          await this.recomputeAlphaVaults(tx, dep, vaultList);
        }
      }

      if (handles.size > 0) {
        const handleList = [...handles];
        for (const dep of rebuildDeps) {
          const knownHandles = new Map<Hex, string>();
          const existingHandleRows = await tx
            .select({ handleHash: xVaultBalances.handleHash, xHandle: xVaultBalances.xHandle })
            .from(xVaultBalances)
            .where(and(eq(xVaultBalances.deployment, dep), inArray(xVaultBalances.handleHash, handleList)));
          for (const row of existingHandleRows) {
            if (row.xHandle) {
              knownHandles.set(row.handleHash.toLowerCase() as Hex, row.xHandle);
            }
          }
          await tx
            .delete(xVaultBalances)
            .where(and(eq(xVaultBalances.deployment, dep), inArray(xVaultBalances.handleHash, handleList)));
          const remainingRows = await tx
            .select()
            .from(indexedEvents)
            .where(and(eq(indexedEvents.deployment, dep), inArray(indexedEvents.handleHash, handleList)))
            .orderBy(asc(indexedEvents.blockNumber), asc(indexedEvents.logIndex));
          const reduced = reduceSocialEvents(
            dep,
            remainingRows.map((r) => deserializeEvent(r.payloadJson)),
            knownHandles,
          );
          for (const socialChunk of chunkArray(reduced)) {
            await tx.insert(xVaultBalances).values(socialChunk);
          }
        }
      }

      const [currentStateRow] = await tx.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
      const stateQuoteUsdPrices = parseQuoteUsdPricesFromState(currentStateRow);

      if (epochs.size > 0) {
        const epochList = [...epochs];
        for (const dep of rebuildDeps) {
          await tx
            .delete(dailyArenaEntries)
            .where(and(eq(dailyArenaEntries.deployment, dep), inArray(dailyArenaEntries.epoch, epochList)));
          await tx
            .delete(dailyArenaEpochs)
            .where(and(eq(dailyArenaEpochs.deployment, dep), inArray(dailyArenaEpochs.epoch, epochList)));
          const remainingRows = await tx
            .select()
            .from(indexedEvents)
            .where(
              and(
                eq(indexedEvents.deployment, dep),
                or(inArray(indexedEvents.epoch, epochList), inArray(indexedEvents.rolloverEpoch, epochList)),
              ),
            )
            .orderBy(asc(indexedEvents.blockNumber), asc(indexedEvents.logIndex));
          const reduced = reduceArenaEvents(
            dep,
            remainingRows.map((r) => deserializeEvent(r.payloadJson)),
            epochs,
            stateQuoteUsdPrices,
          );
          for (const epochChunk of chunkArray(reduced.epochs)) {
            await tx.insert(dailyArenaEpochs).values(epochChunk);
          }
          for (const entryChunk of chunkArray(reduced.entries)) {
            await tx.insert(dailyArenaEntries).values(entryChunk);
          }
        }
      }

      const [latestBlock] = await tx
        .select()
        .from(indexedBlocks)
        .where(lt(indexedBlocks.blockNumber, fromBlock))
        .orderBy(desc(indexedBlocks.blockNumber))
        .limit(1);
      const newHeadTs = latestBlock?.timestamp ?? 0;

      const survivingAffected =
        affectedTokens.size > 0
          ? await tx.select().from(tokens).where(inArray(tokens.address, [...affectedTokens]))
          : [];
      for (const row of survivingAffected) {
        const tokenAddr = getAddress(row.address);
        const tokenEventRows = await tx
          .select()
          .from(indexedEvents)
          .where(and(eq(indexedEvents.deployment, row.deployment), eq(indexedEvents.tokenAddress, tokenAddr)))
          .orderBy(asc(indexedEvents.blockNumber), asc(indexedEvents.logIndex));
        const tokenEvents = tokenEventRows.map((r) => deserializeEvent(r.payloadJson));

        const rebuiltState = reconstructTokenStateFromEvents(row.totalFeeBps, getAddress(row.creator), tokenEvents);

        const [latestSwap] = await tx
          .select()
          .from(swaps)
          .where(eq(swaps.tokenAddress, tokenAddr))
          .orderBy(desc(swaps.blockNumber), desc(swaps.logIndex))
          .limit(1);

        const cutoff24h = newHeadTs - 86_400;
        const [volAgg] = await tx
          .select({ totalVolumeUsd: sql<string>`coalesce(sum(${swaps.volumeUsd}), 0)::text` })
          .from(swaps)
          .where(and(eq(swaps.tokenAddress, tokenAddr), gte(swaps.blockTimestamp, cutoff24h)));
        const vol24h = normalizeDecimalString(volAgg?.totalVolumeUsd ?? '0');

        const [divAgg] = await tx
          .select({ totalDividendsUsd: sql<string>`coalesce(sum(${dividendConversions.amountUsd}), 0)::text` })
          .from(dividendConversions)
          .where(eq(dividendConversions.tokenAddress, tokenAddr));
        const divUsd = normalizeDecimalString(divAgg?.totalDividendsUsd ?? '0');

        let priceQuote = '0';
        let priceUsd = '0';
        let marketCapUsd = '0';
        if (latestSwap) {
          priceQuote = latestSwap.priceQuote;
          priceUsd = latestSwap.priceUsd;
          marketCapUsd = multiplyDecimals(priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18);
        } else if (BigInt(rebuiltState.sqrtPriceX96) > 0n) {
          const quoteAssetAddr = getAddress(row.quoteAsset);
          const quoteDecimals = getAssetDecimals(quoteAssetAddr);
          const quotePriceUsd = getQuotePrice(quoteAssetAddr, stateQuoteUsdPrices, '0');
          priceQuote = computeSwapPriceQuote({
            sqrtPriceX96: BigInt(rebuiltState.sqrtPriceX96),
            amountToken: 0n,
            amountQuote: 0n,
            tokenIsCurrency0: row.tokenIsCurrency0,
            quoteDecimals,
          });
          priceUsd = multiplyDecimals(priceQuote, quotePriceUsd, 18);
          marketCapUsd = multiplyDecimals(priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18);
        }

        await tx
          .update(tokens)
          .set({
            creator: rebuiltState.creator,
            totalFeeBps: rebuiltState.totalFeeBps,
            feeLocked: rebuiltState.feeLocked,
            isCto: rebuiltState.isCto,
            ctoOriginAddress: rebuiltState.ctoOriginAddress,
            dividendRewardAsset: rebuiltState.dividendRewardAsset,
            devTokensOut: rebuiltState.devTokensOut,
            totalBurnedTokens: rebuiltState.totalBurnedTokens,
            sqrtPriceX96: rebuiltState.sqrtPriceX96,
            currentTick: rebuiltState.currentTick,
            priceQuote,
            priceUsd,
            marketCapUsd,
            volume24hUsd: vol24h,
            totalDividendsUsd: divUsd,
            pendingCtoLead: rebuiltState.pendingCtoLead,
            pendingCtoExecutableAt: rebuiltState.pendingCtoExecutableAt,
            pendingCtoSplitsJson: rebuiltState.pendingCtoSplitsJson,
            ctoVetoCooldownUntil: rebuiltState.ctoVetoCooldownUntil,
          })
          .where(eq(tokens.address, tokenAddr));
      }

      // shortcut: rollback reverts executed/proposed rows matched by txHash; vetoed/superseded rows lack txHash columns, revisit if multi-event rollback reconciliation is required.
      const descendingDeleted = [...deletedEvents].sort((a, b) => compareEvents(b, a));
      for (const ev of descendingDeleted) {
        if (ev.kind === 'CtoTakeoverExecuted') {
          await tx
            .update(ctoApplications)
            .set({ status: 'proposed', executeTxHash: null, updatedAt: newHeadTs })
            .where(
              and(
                eq(ctoApplications.tokenAddress, ev.args.token.toLowerCase()),
                eq(ctoApplications.status, 'executed'),
                eq(ctoApplications.executeTxHash, ev.txHash.toLowerCase()),
              ),
            );
        } else if (ev.kind === 'CtoTakeoverProposed') {
          await tx
            .update(ctoApplications)
            .set({ status: 'pending', proposeTxHash: null, executableAt: null, updatedAt: newHeadTs })
            .where(
              and(
                eq(ctoApplications.tokenAddress, ev.args.token.toLowerCase()),
                eq(ctoApplications.status, 'proposed'),
                eq(ctoApplications.proposeTxHash, ev.txHash.toLowerCase()),
              ),
            );
        }
      }

      const existingDepRows =
        deploymentId !== undefined
          ? await tx
              .select()
              .from(deploymentIndexerState)
              .where(eq(deploymentIndexerState.deployment, deploymentId))
          : await tx
              .select()
              .from(deploymentIndexerState)
              .where(gte(deploymentIndexerState.lastIndexedBlock, fromBlock));

      if (existingDepRows.length > 0) {
        for (const depRow of existingDepRows) {
          if (!latestBlock) {
            await tx
              .delete(deploymentIndexerState)
              .where(eq(deploymentIndexerState.deployment, depRow.deployment));
          } else {
            const nextLastBlock = latestBlock.blockNumber;
            const nextFinalized =
              depRow.finalizedBlock < nextLastBlock ? depRow.finalizedBlock : nextLastBlock;
            await tx
              .update(deploymentIndexerState)
              .set({
                lastIndexedBlock: nextLastBlock,
                lastIndexedHash: latestBlock.blockHash,
                finalizedBlock: nextFinalized,
                updatedAt: newHeadTs,
              })
              .where(eq(deploymentIndexerState.deployment, depRow.deployment));
          }
        }
        await this.syncAggregateIndexerState(tx, { recomputeBurn: hadPourBurn });
        return;
      }

      // Legacy fallback when only singleton indexer_state exists without deployment_indexer_state rows.
      const [stateRow] = await tx.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
      if (stateRow) {
        if (!latestBlock) {
          await tx.delete(indexerState).where(eq(indexerState.id, 1));
          return;
        }

        let totalPourBurned = stateRow.totalPourBurned;
        if (hadPourBurn) {
          const burnRows = await tx
            .select()
            .from(indexedEvents)
            .where(eq(indexedEvents.kind, 'PourBuybackBurned'));
          let sum = 0n;
          for (const br of burnRows) {
            const ev = deserializeEvent(br.payloadJson);
            if (ev.kind === 'PourBuybackBurned') {
              sum += ev.args.pourBurned;
            }
          }
          totalPourBurned = sum.toString();
        }

        const countRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(tokens);
        const tokenCount = countRows[0]?.count ?? 0;

        const nextLastBlock = latestBlock.blockNumber;
        const nextFinalized =
          stateRow.finalizedBlock < nextLastBlock ? stateRow.finalizedBlock : nextLastBlock;

        await tx
          .update(indexerState)
          .set({
            lastIndexedBlock: nextLastBlock,
            lastIndexedHash: latestBlock.blockHash,
            finalizedBlock: nextFinalized,
            totalPourBurned,
            totalLaunches: tokenCount,
            updatedAt: newHeadTs,
          })
          .where(eq(indexerState.id, 1));
      }
    });
  }

  async updateSyncStatus(status: SyncStatusUpdate): Promise<void> {
    const deploymentId = status.deployment ?? DEFAULT_DEPLOYMENT_ID;
    await this.db.transaction(async (tx) => {
      if (status.finalizedBlock > 0n) {
        await tx
          .update(indexedBlocks)
          .set({ finalized: true })
          .where(and(eq(indexedBlocks.finalized, false), lte(indexedBlocks.blockNumber, status.finalizedBlock)));
      }
      await this.decayQuietVolumesIfDue(tx, status.updatedAt);

      const updatedDep = await tx
        .update(deploymentIndexerState)
        .set({
          chainId: status.chainId,
          headBlock: status.headBlock,
          finalizedBlock: status.finalizedBlock,
          freshnessState: status.freshnessState,
          updatedAt: status.updatedAt,
        })
        .where(eq(deploymentIndexerState.deployment, deploymentId))
        .returning({ deployment: deploymentIndexerState.deployment });

      if (updatedDep.length > 0) {
        await this.syncAggregateIndexerState(tx, {
          hypeUsdPrice: status.hypeUsdPrice,
          hypeUsdAsOf: status.hypeUsdAsOf,
          quoteUsdPricesJson: status.quoteUsdPricesJson,
        });
        return;
      }

      const [anyDep] = await tx
        .select({ deployment: deploymentIndexerState.deployment })
        .from(deploymentIndexerState)
        .limit(1);
      if (anyDep) {
        await this.syncAggregateIndexerState(tx, {
          hypeUsdPrice: status.hypeUsdPrice,
          hypeUsdAsOf: status.hypeUsdAsOf,
          quoteUsdPricesJson: status.quoteUsdPricesJson,
        });
        return;
      }

      const pricePatch: {
        hypeUsdPrice?: string | null;
        hypeUsdAsOf?: number | null;
        quoteUsdPricesJson?: string | null;
      } = {};
      if (status.hypeUsdPrice !== undefined) {
        pricePatch.hypeUsdPrice = status.hypeUsdPrice;
      }
      if (status.hypeUsdAsOf !== undefined) {
        pricePatch.hypeUsdAsOf = status.hypeUsdAsOf;
      }
      if (status.quoteUsdPricesJson !== undefined) {
        pricePatch.quoteUsdPricesJson = status.quoteUsdPricesJson;
      }
      await tx
        .update(indexerState)
        .set({
          chainId: status.chainId,
          headBlock: status.headBlock,
          finalizedBlock: status.finalizedBlock,
          freshnessState: status.freshnessState,
          updatedAt: status.updatedAt,
          ...pricePatch,
        })
        .where(eq(indexerState.id, 1));
    });
  }
}
