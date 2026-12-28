import {
  addDecimals,
  compareDecimals,
  formatDecimalFromBigInt,
  multiplyDecimals,
  normalizeDecimalString,
} from '@pour/indexer/candles';
import { createIndexerDb, type IndexerDbHandle } from '@pour/indexer/db';
import * as schema from '@pour/indexer/schema';
import {
  alphaVaultPositions,
  alphaVaultRequests,
  alphaVaultSnapshots,
  alphaVaultTrades,
  alphaVaults,
  candles1m,
  ctoApplications,
  dailyArenaEntries,
  dailyArenaEpochs,
  deploymentIndexerState,
  dividendConversions,
  fillerFills,
  indexedEvents,
  indexerState,
  predictBets,
  predictCheckpoints,
  predictClaims,
  predictMarkets,
  preminedSalts,
  swaps,
  tokenImages,
  tokenMetadata,
  tokens,
  xVaultBalances,
} from '@pour/indexer/schema';
import { getAssetDecimals } from '@pour/indexer/store';
import {
  ALPHA_VAULT_EMERGENCY_EXIT_SECONDS,
  ALPHA_VAULT_KPI_MIN_TRADES,
  ALPHA_VAULT_KPI_MIN_TVL_KNTQ,
  ALPHA_VAULT_NAV_PRECISION,
  ALPHA_VAULT_VIRTUAL_ASSETS,
  ALPHA_VAULT_VIRTUAL_SHARES,
  type AlphaVaultDetailResponse,
  type AlphaVaultHumansVsAiKpi,
  type AlphaVaultListResponse,
  type AlphaVaultPosition,
  type AlphaVaultSnapshot,
  type AlphaVaultSummary,
  type AlphaVaultTrade,
  type AlphaVaultUserPosition,
  type AlphaVaultUserResponse,
  type AlphaVaultWsEvent,
  type ArenaLeaderboard,
  type ArenaReferrerEntry,
  type ArenaTokenEntry,
  CHALLENGE_WINDOW,
  type CanonicalStats,
  type Candle1m,
  type ClaimEventItem,
  type CtoApplicationStatus,
  type CtoSplitRecipient,
  CtoSplitRecipientSchema,
  CursorStringSchema,
  DEFAULT_DEPLOYMENT_ID,
  DecimalStringSchema,
  type DeploymentHealth,
  ELYSIUM_ADDRESSES,
  EPOCH_DURATION,
  FIXED_SUPPLY,
  type FreshnessState,
  HARD_ASSET_CATALOG,
  PREDICT_MARKET_KIND,
  PREDICT_OUTCOME,
  PREDICT_SIDE,
  type PourDeploymentConfig,
  type PredictBetRow,
  type PredictCheckpointKind,
  type PredictCheckpointRow,
  type PredictMarketKind,
  type PredictMarketSummary,
  type PredictOutcome,
  type PredictSide,
  type PredictUserPosition,
  type TokenFilter,
  type TokenMetadata,
  type TokenSort,
  type TokenSummary,
  type UnclaimedXVault,
  computeArenaPayouts,
  computeVaultCapacityRemaining,
} from '@pour/shared';
import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { ApiError } from './errors.js';
import type {
  PredictBetBroadcastInput,
  PredictCheckpointBroadcastInput,
  PredictResolvedBroadcastInput,
} from './ws.js';

const MAX_EXPIRES_SORT_KEY = Number.MAX_SAFE_INTEGER;
const FIXED_SUPPLY_WHOLE_TOKENS = (FIXED_SUPPLY / 10n ** 18n).toString();
export const SALT_RECLAIM_BUFFER_SECONDS = 30;
const HEX_40_PATTERN = /^[0-9a-fA-F]{40}$/;
const HEX_64_PATTERN = /^[0-9a-fA-F]{64}$/;
const UINT_PATTERN = /^\d+$/;

export type ApiDatabase = PgDatabase<PostgresJsQueryResultHKT, typeof schema>;
export type ApiDbHandle = IndexerDbHandle;

export function createApiDb(databaseUrl: string): ApiDbHandle {
  return createIndexerDb(databaseUrl);
}

export interface HealthStatus {
  readonly ok: boolean;
  readonly db: 'up' | 'down';
  readonly freshnessState: FreshnessState;
  readonly indexedBlock: number;
}

export interface TokenListQuery {
  readonly cursor?: string;
  readonly limit: number;
  readonly filter: TokenFilter;
  readonly sort: TokenSort;
  readonly q?: string;
  readonly allowedDeployments?: readonly string[];
}

export interface TokenSwapItem {
  readonly id: string;
  readonly blockNumber: number;
  readonly blockTimestamp: number;
  readonly txHash: Hex;
  readonly logIndex: number;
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

export interface TokenDividendItem {
  readonly id: string;
  readonly blockNumber: number;
  readonly blockTimestamp: number;
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly quoteSpent: string;
  readonly rewardReceived: string;
  readonly amountUsd: string;
  readonly viaFiller: boolean;
  readonly isEmergency: boolean;
  readonly txHash: Hex;
}

export interface RecentDividendConversion extends TokenDividendItem {
  readonly token: Address;
}

export interface RecentGlobalSwapItem {
  readonly id: string;
  readonly token: Address;
  readonly blockNumber: number;
  readonly logIndex: number;
  readonly blockTimestamp: number;
  readonly txHash: Hex;
  readonly trader?: Address;
  readonly referrer?: Address | null;
  readonly isBuy: boolean;
  readonly amountToken?: string;
  readonly amountQuote: string;
  readonly priceQuote: string;
  readonly priceUsd: string;
  readonly volumeUsd: string;
  readonly protocolFee?: string;
  readonly creatorFee?: string;
  readonly referrerFee?: string;
  readonly effectiveFeeBps?: number;
  readonly marketCapUsd?: string;
  readonly volume24hUsd?: string;
}

export interface ClaimsQuery {
  readonly account?: Address;
  readonly token?: Address;
  readonly limit?: number;
}

export interface TokenDetailResult {
  readonly token: TokenSummary;
  readonly metadata?: TokenMetadata | null;
  readonly holderCount?: number;
  readonly recentSwaps: readonly TokenSwapItem[];
  readonly recentConversions: readonly TokenDividendItem[];
}

export interface TokenCandlesQuery {
  readonly from?: number;
  readonly to?: number;
  readonly limit: number;
}

export interface TokenCandlesResult {
  readonly token: TokenSummary;
  readonly candles: readonly Candle1m[];
}

export interface TokenImageAuthMeta {
  readonly creator: Address;
  readonly lastImageUpdatedAt: number | null;
}

export interface TokenMetadataAuthMeta {
  readonly creator: Address;
  readonly lastMetadataUpdatedAt: number | null;
}

export interface TokenCtoMeta {
  readonly address: Address;
  readonly deployment: string;
  readonly creator: Address;
  readonly vaultMode: number;
  readonly launchedAt: number;
}

export interface CtoApplicationRecord {
  readonly id: string;
  readonly tokenAddress: Address;
  readonly applicant: Address;
  readonly status: CtoApplicationStatus;
  readonly reason: string;
  readonly proofUrl: string;
  readonly xUrl: string | null;
  readonly websiteUrl: string | null;
  readonly telegramUrl: string | null;
  readonly proposedSplits: readonly CtoSplitRecipient[];
  readonly creatorBalanceWei: string;
  readonly applicantBalanceWei: string;
  readonly reviewNote: string | null;
  readonly proposeTxHash: Hex | null;
  readonly executeTxHash: Hex | null;
  readonly executableAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CtoApplicationListQuery {
  readonly token?: Address;
  readonly status?: CtoApplicationStatus;
  readonly applicant?: Address;
  readonly cursor?: string;
  readonly limit: number;
  readonly allowedDeployments?: readonly string[];
}

export interface CtoApplicationPageResult {
  readonly items: readonly CtoApplicationRecord[];
  readonly nextCursor: string | null;
}

export interface StoredTokenImage {
  readonly mimeType: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly data: Buffer;
  readonly updatedAt: number;
}

export interface UnclaimedXVaultsQuery {
  readonly cursor?: string;
  readonly limit: number;
  readonly q?: string;
  readonly includeExpired: boolean;
  readonly sort: 'amount' | 'expiring';
}

export interface ReservedSaltRecord {
  readonly userSalt: Hex;
  readonly predictedAddress: Address;
  readonly creatorAddress: Address | null;
  readonly reservedAt: number | null;
  readonly reservationExpiresAt: number | null;
  readonly consumedTxHash: Hex | null;
  readonly createdAt: number;
}

export interface SaltPoolStats {
  readonly available: number;
  readonly reserved: number;
  readonly consumed: number;
  readonly suffix: '901d';
}

export interface FillerFillStats {
  readonly count: number;
  readonly totalRewardOut: bigint;
}

export interface CursorPageResult<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly limit: number;
}

export interface PredictMarketListQuery {
  readonly token?: Address;
  readonly kind?: 'milestone' | 'deathmatch' | 'all';
  readonly status?: 'active' | 'resolved' | 'all';
  readonly deployment?: string;
  readonly limit: number;
}

export interface EnrichedPredictMarketSummary extends PredictMarketSummary {
  readonly id: string;
  readonly targetTickOffset: number;
  readonly tokenACurrentTick: number | null;
  readonly tokenAPriceUsd: string | null;
  readonly tokenAMarketCapUsd: string | null;
  readonly tokenBCurrentTick: number | null;
  readonly tokenBPriceUsd: string | null;
  readonly tokenBMarketCapUsd: string | null;
}

export interface PredictMarketDetailResult {
  readonly market: EnrichedPredictMarketSummary;
  readonly recentBets: readonly PredictBetRow[];
  readonly checkpoints: readonly PredictCheckpointRow[];
}

export interface ApiPredictUserPosition extends PredictUserPosition {
  readonly marketKey: string;
  readonly deployment: string;
  readonly claimedPayoutKntq: string;
}

export interface RecentPredictEventsResult {
  readonly bets: readonly PredictBetBroadcastInput[];
  readonly checkpoints: readonly PredictCheckpointBroadcastInput[];
  readonly resolutions: readonly PredictResolvedBroadcastInput[];
}

export interface AlphaVaultListQuery {
  readonly type?: 'all' | 'ai' | 'human';
  readonly sort?: 'roi' | 'tvl' | 'drawdown';
  readonly deployment?: string;
  readonly limit: number;
  readonly offset: number;
  readonly nowSeconds?: number;
}

export interface AlphaVaultDetailOptions {
  readonly deployment?: string;
  readonly nowSeconds?: number;
}

export interface AlphaVaultUserOptions {
  readonly deployment?: string;
  readonly nowSeconds?: number;
}

export interface AlphaVaultWsEventRecord {
  readonly id: string;
  readonly blockNumber: number;
  readonly logIndex: number;
  readonly event: AlphaVaultWsEvent;
}

export interface RepositoryOptions {
  /** Test-only bootstrap price override (production reads live WHYPE/USDC price from `indexer_state`). */
  readonly hypeUsdPrice?: string | null;
  readonly hypeUsdAsOf?: number | null;
  readonly quoteUsdPrices?: ReadonlyMap<Address, string>;
  readonly assetFilters?: {
    readonly gold?: readonly Address[];
    readonly silver?: readonly Address[];
  };
  readonly deployments?: readonly PourDeploymentConfig[];
  readonly now?: () => number;
}

export interface PourApiRepository {
  healthCheck(): Promise<HealthStatus>;
  getDeploymentHealth?(deploymentIds: readonly string[]): Promise<Record<string, DeploymentHealth>>;
  getCanonicalStats(): Promise<CanonicalStats>;
  listTokens(query: TokenListQuery): Promise<CursorPageResult<TokenSummary>>;
  getTokenDetail(address: Address): Promise<TokenDetailResult | null>;
  getTokenCandles(address: Address, query: TokenCandlesQuery): Promise<TokenCandlesResult | null>;
  getTokenImageAuthMeta(address: Address): Promise<TokenImageAuthMeta | null>;
  getTokenImage(address: Address): Promise<StoredTokenImage | null>;
  putTokenImage(address: Address, image: StoredTokenImage): Promise<boolean>;
  getTokenMetadataAuthMeta(address: Address): Promise<TokenMetadataAuthMeta | null>;
  putTokenMetadata(address: Address, metadata: TokenMetadata): Promise<boolean>;
  getArenaLeaderboard(epoch?: number): Promise<ArenaLeaderboard>;
  listUnclaimedXVaults(query: UnclaimedXVaultsQuery): Promise<CursorPageResult<UnclaimedXVault>>;
  getReservedSaltForCreator(creator: Address, nowSeconds: number): Promise<ReservedSaltRecord | null>;
  claimAvailableSalt(creator: Address, nowSeconds: number, expiresAt: number): Promise<ReservedSaltRecord | null>;
  upsertReservedSalt(record: ReservedSaltRecord): Promise<void>;
  markSaltConsumed(userSalt: Hex, consumedTxHash: Hex): Promise<void>;
  deleteSalt(userSalt: Hex): Promise<void>;
  getSaltPoolStats(nowSeconds: number): Promise<SaltPoolStats>;
  getFillerFillStats(windowStartTimestamp: number): Promise<ReadonlyMap<Address, FillerFillStats>>;
  listRecentSwaps?(limit?: number): Promise<readonly RecentGlobalSwapItem[]>;
  listRecentDividendConversions(limit?: number): Promise<readonly RecentDividendConversion[]>;
  listRecentClaims(query?: ClaimsQuery): Promise<readonly ClaimEventItem[]>;
  getTokenCtoMeta(address: Address): Promise<TokenCtoMeta | null>;
  hasActiveCtoApplication(tokenAddress: Address, applicant: Address): Promise<boolean>;
  createCtoApplication(record: CtoApplicationRecord): Promise<boolean>;
  getCtoApplicationById(id: string): Promise<CtoApplicationRecord | null>;
  listCtoApplications(query: CtoApplicationListQuery): Promise<CtoApplicationPageResult>;
  rejectCtoApplication(id: string, reviewNote: string | null, updatedAt: number): Promise<CtoApplicationRecord | null>;
  listPredictMarkets(query: PredictMarketListQuery): Promise<readonly EnrichedPredictMarketSummary[]>;
  getPredictMarketDetail(marketKey: string): Promise<PredictMarketDetailResult | null>;
  listUserPredictPositions(account: Address, deployment?: string): Promise<readonly ApiPredictUserPosition[]>;
  listRecentPredictEvents?(limit?: number): Promise<RecentPredictEventsResult>;
  listAlphaVaults(query: AlphaVaultListQuery): Promise<AlphaVaultListResponse>;
  getAlphaVaultDetail(
    address: Address,
    options?: AlphaVaultDetailOptions,
  ): Promise<AlphaVaultDetailResponse | null>;
  getAlphaVaultUserPositions(
    account: Address,
    options?: AlphaVaultUserOptions,
  ): Promise<AlphaVaultUserResponse>;
  listRecentAlphaVaultEvents?(
    sinceBlock?: number,
    limit?: number,
  ): Promise<readonly AlphaVaultWsEventRecord[]>;
}

interface NormalizedRepoContext {
  readonly hypeUsdPrice: string | null;
  readonly hypeUsdAsOf: number | null;
  readonly quoteUsdPrices: ReadonlyMap<Address, string>;
  readonly goldAddresses: readonly Address[];
  readonly silverAddresses: readonly Address[];
  readonly ctoDeploymentIds: readonly string[] | null;
  readonly now?: () => number;
}

function buildQuoteUsdMap(
  hypeUsdPrice: string | null,
  overrides?: ReadonlyMap<Address, string>,
): ReadonlyMap<Address, string> {
  const quoteUsdPrices = new Map<Address, string>([[ELYSIUM_ADDRESSES.USDC, '1']]);
  if (hypeUsdPrice !== null) {
    quoteUsdPrices.set(zeroAddress, hypeUsdPrice);
    quoteUsdPrices.set(ELYSIUM_ADDRESSES.WHYPE, hypeUsdPrice);
  }
  if (overrides) {
    for (const [addr, price] of overrides.entries()) {
      quoteUsdPrices.set(getAddress(addr), DecimalStringSchema.parse(price));
    }
  }
  return quoteUsdPrices;
}

function createRepoContext(options: RepositoryOptions = {}): NormalizedRepoContext {
  const hypeUsdPrice = options.hypeUsdPrice
    ? normalizeDecimalString(DecimalStringSchema.parse(options.hypeUsdPrice))
    : null;
  const hypeUsdAsOf = options.hypeUsdAsOf ?? null;
  const quoteUsdPrices = buildQuoteUsdMap(hypeUsdPrice, options.quoteUsdPrices);

  const metalDefaults = HARD_ASSET_CATALOG.filter((asset) => asset.category === 'metal');
  const goldDefaults = metalDefaults
    .filter((asset) => /gold|xaut|gld/i.test(asset.symbol))
    .map((asset) => getAddress(asset.address));
  const silverDefaults = metalDefaults
    .filter((asset) => /silver|slv/i.test(asset.symbol))
    .map((asset) => getAddress(asset.address));

  const goldAddresses = dedupeAddresses([...goldDefaults, ...(options.assetFilters?.gold ?? [])]);
  const silverAddresses = dedupeAddresses([...silverDefaults, ...(options.assetFilters?.silver ?? [])]);

  const ctoDeploymentIds = options.deployments
    ? options.deployments.filter((dep) => dep.supportsCto).map((dep) => dep.id)
    : null;

  return {
    hypeUsdPrice,
    hypeUsdAsOf,
    quoteUsdPrices,
    goldAddresses,
    silverAddresses,
    ctoDeploymentIds,
    now: options.now,
  };
}

function dedupeAddresses(addresses: readonly Address[]): Address[] {
  const seen = new Set<Address>();
  const result: Address[] = [];
  for (const addr of addresses) {
    const normalized = getAddress(addr);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function getQuoteUsdPrice(quoteAsset: Address, ctx: NormalizedRepoContext): string {
  const normalized = getAddress(quoteAsset);
  return ctx.quoteUsdPrices.get(normalized) ?? '0';
}

function computeUsdFromWei(amountWei: string, asset: Address, ctx: NormalizedRepoContext): string {
  const wei = BigInt(amountWei);
  if (wei === 0n) return '0';
  const decimals = getAssetDecimals(asset);
  const price = getQuoteUsdPrice(asset, ctx);
  if (price === '0') return '0';
  const formatted = formatDecimalFromBigInt(wei, decimals, 18);
  return normalizeDecimalString(multiplyDecimals(formatted, price, 18));
}

function buildTokenImageUrl(address: Address, hasImage: boolean, imageSha256?: string | null): string | null {
  if (!hasImage) return null;
  if (imageSha256 && imageSha256.length >= 12) {
    return `/v1/tokens/${address}/image?v=${imageSha256.slice(0, 12)}`;
  }
  return `/v1/tokens/${address}/image`;
}

const CTO_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function parseCtoSplitsJson(raw: string | null): CtoSplitRecipient[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const splits: CtoSplitRecipient[] = [];
    for (const entry of parsed) {
      const checked = CtoSplitRecipientSchema.safeParse(entry);
      if (!checked.success) return [];
      splits.push({
        account: getAddress(checked.data.account),
        bps: checked.data.bps,
      });
    }
    return splits;
  } catch {
    return [];
  }
}

function mapCtoApplicationRow(row: schema.CtoApplicationRow): CtoApplicationRecord {
  return {
    id: row.id,
    tokenAddress: getAddress(row.tokenAddress),
    applicant: getAddress(row.applicant),
    status: row.status,
    reason: row.reason,
    proofUrl: row.proofUrl,
    xUrl: row.xUrl ?? null,
    websiteUrl: row.websiteUrl ?? null,
    telegramUrl: row.telegramUrl ?? null,
    proposedSplits: parseCtoSplitsJson(row.proposedSplitsJson),
    creatorBalanceWei: row.creatorBalanceWei,
    applicantBalanceWei: row.applicantBalanceWei,
    reviewNote: row.reviewNote ?? null,
    proposeTxHash: row.proposeTxHash ? (row.proposeTxHash.toLowerCase() as Hex) : null,
    executeTxHash: row.executeTxHash ? (row.executeTxHash.toLowerCase() as Hex) : null,
    executableAt: row.executableAt != null ? Number(row.executableAt) : null,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

function encodeCtoCursor(record: Pick<CtoApplicationRecord, 'createdAt' | 'id'>): string {
  return CursorStringSchema.parse(`cto:${record.createdAt}:${record.id}`);
}

function decodeCtoCursor(rawCursor: string): { readonly createdAt: number; readonly id: string } {
  if (!CursorStringSchema.safeParse(rawCursor).success) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed CTO pagination cursor');
  }
  const parts = rawCursor.split(':');
  if (parts.length !== 3 || parts[0] !== 'cto') {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed CTO pagination cursor');
  }
  const createdAt = parseSafeUint(parts[1] ?? '');
  const id = parts[2] ?? '';
  if (createdAt === null || !CTO_ID_PATTERN.test(id)) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed CTO pagination cursor');
  }
  return { createdAt, id };
}

function mapTokenSummary(
  row: schema.TokenRow,
  imageSha256?: string | null,
  price24hRefUsd?: string | null,
  quoteUsdPrices?: ReadonlyMap<Address, string>,
): TokenSummary {
  const address = getAddress(row.address);
  const quoteAsset = getAddress(row.quoteAsset);
  const priceQuote = normalizeDecimalString(row.priceQuote);
  let priceUsd = normalizeDecimalString(row.priceUsd);
  let marketCapUsd = normalizeDecimalString(row.marketCapUsd);

  const liveQuoteUsd = quoteUsdPrices?.get(quoteAsset);
  if (compareDecimals(priceQuote, '0') > 0 && liveQuoteUsd && compareDecimals(liveQuoteUsd, '0') > 0) {
    priceUsd = normalizeDecimalString(multiplyDecimals(priceQuote, liveQuoteUsd, 18));
    marketCapUsd = normalizeDecimalString(multiplyDecimals(priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18));
  }

  return {
    address,
    poolId: row.poolId.toLowerCase() as Hex,
    name: row.name,
    symbol: row.symbol,
    creator: getAddress(row.creator),
    quoteAsset,
    vaultMode: row.vaultMode,
    dividendRewardAsset: getAddress(row.dividendRewardAsset),
    xHandleHash: row.xHandleHash.toLowerCase() as Hex,
    xHandle: row.xHandle,
    isCto: row.isCto,
    ctoOriginAddress: row.ctoOriginAddress ? getAddress(row.ctoOriginAddress) : null,
    totalFeeBps: row.totalFeeBps,
    feeLocked: row.feeLocked,
    antiSniperEnabled: row.antiSniperEnabled,
    launchedAt: row.launchedAt,
    priceUsd,
    price24hRefUsd: price24hRefUsd ? normalizeDecimalString(price24hRefUsd) : null,
    marketCapUsd,
    volume24hUsd: normalizeDecimalString(row.volume24hUsd),
    totalDividendsUsd: normalizeDecimalString(row.totalDividendsUsd),
    imageUrl: buildTokenImageUrl(address, row.hasImage, imageSha256),
    deployment: row.deployment,
    pendingCto:
      row.pendingCtoLead && row.pendingCtoExecutableAt != null
        ? {
            proposedLead: getAddress(row.pendingCtoLead),
            executableAt: Number(row.pendingCtoExecutableAt),
            proposedSplits: parseCtoSplitsJson(row.pendingCtoSplitsJson),
          }
        : null,
    ctoVetoCooldownUntil: row.ctoVetoCooldownUntil != null ? Number(row.ctoVetoCooldownUntil) : null,
  };
}

type DecodedTokenCursor =
  | { readonly sort: 'trending'; readonly volume24hUsd: string; readonly launchedAt: number; readonly addressLower: string }
  | { readonly sort: 'newest'; readonly launchedAt: number; readonly addressLower: string }
  | { readonly sort: 'volume24h' | 'marketCap' | 'dividends'; readonly value: string; readonly addressLower: string };

function encodeTokenCursor(token: TokenSummary, sort: TokenSort): string {
  const addrHex = token.address.slice(2).toLowerCase();
  let raw: string;
  switch (sort) {
    case 'trending':
      raw = `trending:${normalizeDecimalString(token.volume24hUsd)}:${token.launchedAt}:${addrHex}`;
      break;
    case 'newest':
      raw = `newest:${token.launchedAt}:${addrHex}`;
      break;
    case 'volume24h':
      raw = `volume24h:${normalizeDecimalString(token.volume24hUsd)}:${addrHex}`;
      break;
    case 'marketCap':
      raw = `marketCap:${normalizeDecimalString(token.marketCapUsd)}:${addrHex}`;
      break;
    case 'dividends':
      raw = `dividends:${normalizeDecimalString(token.totalDividendsUsd)}:${addrHex}`;
      break;
  }
  return CursorStringSchema.parse(raw);
}

function parseSafeUint(raw: string): number | null {
  if (!UINT_PATTERN.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function decodeTokenCursor(rawCursor: string, expectedSort: TokenSort): DecodedTokenCursor {
  if (!CursorStringSchema.safeParse(rawCursor).success) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed pagination cursor');
  }
  const parts = rawCursor.split(':');
  if (parts[0] !== expectedSort) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Pagination cursor does not match active sort order');
  }

  if (expectedSort === 'trending') {
    if (parts.length !== 4) {
      throw new ApiError(400, 'INVALID_CURSOR', 'Malformed trending pagination cursor');
    }
    const vol = DecimalStringSchema.safeParse(parts[1]);
    const launchedAt = parseSafeUint(parts[2] ?? '');
    const addrHex = parts[3] ?? '';
    if (!vol.success || launchedAt === null || !HEX_40_PATTERN.test(addrHex)) {
      throw new ApiError(400, 'INVALID_CURSOR', 'Malformed trending pagination cursor');
    }
    return {
      sort: 'trending',
      volume24hUsd: normalizeDecimalString(vol.data),
      launchedAt,
      addressLower: `0x${addrHex.toLowerCase()}`,
    };
  }

  if (expectedSort === 'newest') {
    if (parts.length !== 3) {
      throw new ApiError(400, 'INVALID_CURSOR', 'Malformed newest pagination cursor');
    }
    const launchedAt = parseSafeUint(parts[1] ?? '');
    const addrHex = parts[2] ?? '';
    if (launchedAt === null || !HEX_40_PATTERN.test(addrHex)) {
      throw new ApiError(400, 'INVALID_CURSOR', 'Malformed newest pagination cursor');
    }
    return {
      sort: 'newest',
      launchedAt,
      addressLower: `0x${addrHex.toLowerCase()}`,
    };
  }

  if (parts.length !== 3) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed pagination cursor');
  }
  const dec = DecimalStringSchema.safeParse(parts[1]);
  const addrHex = parts[2] ?? '';
  if (!dec.success || !HEX_40_PATTERN.test(addrHex)) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed pagination cursor');
  }
  return {
    sort: expectedSort,
    value: normalizeDecimalString(dec.data),
    addressLower: `0x${addrHex.toLowerCase()}`,
  };
}

interface DecodedSocialCursor {
  readonly sort: 'amount' | 'expiring';
  readonly key: string;
  readonly handleHashLower: string;
  readonly tokenLower: string;
  readonly quoteLower: string;
}

function encodeSocialCursor(vault: UnclaimedXVault, sort: 'amount' | 'expiring'): string {
  const key =
    sort === 'amount'
      ? vault.unclaimedAmount
      : String(vault.expiresAt === 0 ? MAX_EXPIRES_SORT_KEY : vault.expiresAt);
  const raw = `${sort}:${key}:${vault.handleHash.slice(2).toLowerCase()}:${vault.token.slice(2).toLowerCase()}:${vault.quoteAsset.slice(2).toLowerCase()}`;
  return CursorStringSchema.parse(raw);
}

function decodeSocialCursor(rawCursor: string, expectedSort: 'amount' | 'expiring'): DecodedSocialCursor {
  if (!CursorStringSchema.safeParse(rawCursor).success) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed pagination cursor');
  }
  const parts = rawCursor.split(':');
  if (parts.length !== 5 || parts[0] !== expectedSort) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed or mismatched social vault cursor');
  }
  const key = parts[1] ?? '';
  const handleHex = parts[2] ?? '';
  const tokenHex = parts[3] ?? '';
  const quoteHex = parts[4] ?? '';
  if (
    !UINT_PATTERN.test(key) ||
    !HEX_64_PATTERN.test(handleHex) ||
    !HEX_40_PATTERN.test(tokenHex) ||
    !HEX_40_PATTERN.test(quoteHex)
  ) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed social vault cursor');
  }
  if (expectedSort === 'expiring' && parseSafeUint(key) === null) {
    throw new ApiError(400, 'INVALID_CURSOR', 'Malformed social vault cursor expiry');
  }
  return {
    sort: expectedSort,
    key,
    handleHashLower: `0x${handleHex.toLowerCase()}`,
    tokenLower: `0x${tokenHex.toLowerCase()}`,
    quoteLower: `0x${quoteHex.toLowerCase()}`,
  };
}

function resolveFilterAddresses(filter: TokenFilter, ctx: NormalizedRepoContext): readonly Address[] | null {
  switch (filter) {
    case 'gold':
      return ctx.goldAddresses;
    case 'silver':
      return ctx.silverAddresses;
    case 'spacex':
      return [ELYSIUM_ADDRESSES.EQSPCX];
    case 'nvda':
      return [ELYSIUM_ADDRESSES.WNVDAX];
    case 'tsla':
      return [ELYSIUM_ADDRESSES.EQTSLA];
    case 'khype':
      return [ELYSIUM_ADDRESSES.KHYPE];
    case 'kntq':
      return [ELYSIUM_ADDRESSES.KNTQ];
    default:
      return null;
  }
}

function compareTokenRows(a: TokenSummary, b: TokenSummary, sort: TokenSort): number {
  const addrCmp = compareHexAsc(a.address, b.address);
  switch (sort) {
    case 'trending': {
      const volCmp = compareDecimals(b.volume24hUsd, a.volume24hUsd);
      if (volCmp !== 0) return volCmp;
      if (b.launchedAt !== a.launchedAt) return b.launchedAt - a.launchedAt;
      return addrCmp;
    }
    case 'volume24h': {
      const cmp = compareDecimals(b.volume24hUsd, a.volume24hUsd);
      return cmp !== 0 ? cmp : addrCmp;
    }
    case 'newest':
      return b.launchedAt !== a.launchedAt ? b.launchedAt - a.launchedAt : addrCmp;
    case 'marketCap': {
      const cmp = compareDecimals(b.marketCapUsd, a.marketCapUsd);
      return cmp !== 0 ? cmp : addrCmp;
    }
    case 'dividends': {
      const cmp = compareDecimals(b.totalDividendsUsd, a.totalDividendsUsd);
      return cmp !== 0 ? cmp : addrCmp;
    }
  }
}

function compareHexAsc(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  return al < bl ? -1 : al > bl ? 1 : 0;
}

function matchesTokenCursor(token: TokenSummary, cursor: DecodedTokenCursor): boolean {
  const tokenAddr = token.address.toLowerCase();
  switch (cursor.sort) {
    case 'trending': {
      const volCmp = compareDecimals(token.volume24hUsd, cursor.volume24hUsd);
      if (volCmp < 0) return true;
      if (volCmp > 0) return false;
      if (token.launchedAt < cursor.launchedAt) return true;
      if (token.launchedAt > cursor.launchedAt) return false;
      return tokenAddr > cursor.addressLower;
    }
    case 'newest':
      if (token.launchedAt < cursor.launchedAt) return true;
      if (token.launchedAt > cursor.launchedAt) return false;
      return tokenAddr > cursor.addressLower;
    case 'volume24h': {
      const cmp = compareDecimals(token.volume24hUsd, cursor.value);
      return cmp < 0 || (cmp === 0 && tokenAddr > cursor.addressLower);
    }
    case 'marketCap': {
      const cmp = compareDecimals(token.marketCapUsd, cursor.value);
      return cmp < 0 || (cmp === 0 && tokenAddr > cursor.addressLower);
    }
    case 'dividends': {
      const cmp = compareDecimals(token.totalDividendsUsd, cursor.value);
      return cmp < 0 || (cmp === 0 && tokenAddr > cursor.addressLower);
    }
  }
}

interface RawArenaTokenRow {
  readonly address: Address;
  readonly symbol: string;
  readonly feesHype: string;
  readonly uniqueParticipants: number;
  readonly isCtoBoost: boolean;
  readonly score: string;
}

interface RawArenaReferrerRow {
  readonly address: Address;
  readonly feesHype: string;
  readonly uniqueParticipants: number;
  readonly score: string;
  readonly proposedRank: number | null;
}

function assembleArenaLeaderboard(params: {
  readonly epoch: number;
  readonly epochRow: {
    readonly potHype: string;
    readonly finalized: boolean;
    readonly leadingToken: string | null;
    readonly leadingTokenScore: string;
    readonly winnerToken: string | null;
    readonly challengeWindowEnd: string;
  } | null;
  readonly tokenRows: readonly RawArenaTokenRow[];
  readonly referrerRows: readonly RawArenaReferrerRow[];
  readonly ctx: NormalizedRepoContext;
}): ArenaLeaderboard {
  const { epoch, epochRow, tokenRows, referrerRows, ctx } = params;
  const epochPotWei = BigInt(epochRow?.potHype ?? '0');
  const epochEnd = (epoch + 1) * Number(EPOCH_DURATION);
  const challengeWindowEnd = epochRow
    ? Number(epochRow.challengeWindowEnd)
    : epochEnd + Number(CHALLENGE_WINDOW);

  const sortedTokens = [...tokenRows].sort((a, b) => {
    const scoreDiff = BigInt(b.score) - BigInt(a.score);
    if (scoreDiff !== 0n) return scoreDiff > 0n ? 1 : -1;
    const feeDiff = BigInt(b.feesHype) - BigInt(a.feesHype);
    if (feeDiff !== 0n) return feeDiff > 0n ? 1 : -1;
    return compareHexAsc(a.address, b.address);
  });

  const eligibleReferrers = [...referrerRows]
    .filter((r) => BigInt(r.score) > 0n)
    .sort((a, b) => {
      if (a.proposedRank !== null && b.proposedRank !== null && a.proposedRank !== b.proposedRank) {
        return a.proposedRank - b.proposedRank;
      }
      if (a.proposedRank !== null && b.proposedRank === null) return -1;
      if (a.proposedRank === null && b.proposedRank !== null) return 1;
      const scoreDiff = BigInt(b.score) - BigInt(a.score);
      if (scoreDiff !== 0n) return scoreDiff > 0n ? 1 : -1;
      const feeDiff = BigInt(b.feesHype) - BigInt(a.feesHype);
      if (feeDiff !== 0n) return feeDiff > 0n ? 1 : -1;
      return compareHexAsc(a.address, b.address);
    })
    .slice(0, 5);

  let winningTokenAddr: Address | null = null;
  let winningTokenScore = 0n;
  let winningTokenFees: bigint | null = null;

  if (epochRow?.finalized) {
    if (epochRow.winnerToken && getAddress(epochRow.winnerToken) !== zeroAddress) {
      winningTokenAddr = getAddress(epochRow.winnerToken);
      const winnerEntry = sortedTokens.find((t) => t.address === winningTokenAddr);
      winningTokenFees = winnerEntry ? BigInt(winnerEntry.feesHype) : 0n;
      winningTokenScore = winnerEntry ? BigInt(winnerEntry.score) : BigInt(epochRow.leadingTokenScore);
    }
  } else {
    const topEligible = sortedTokens.find((t) => BigInt(t.score) > 0n);
    if (topEligible) {
      winningTokenAddr = topEligible.address;
      winningTokenScore = BigInt(topEligible.score);
      winningTokenFees = BigInt(topEligible.feesHype);
    } else if (epochRow?.leadingToken && getAddress(epochRow.leadingToken) !== zeroAddress) {
      winningTokenAddr = getAddress(epochRow.leadingToken);
      winningTokenScore = BigInt(epochRow.leadingTokenScore);
      const matched = sortedTokens.find((t) => t.address === winningTokenAddr);
      winningTokenFees = matched && BigInt(matched.score) > 0n ? BigInt(matched.feesHype) : null;
    }
  }

  const isFinalized = epochRow?.finalized ?? false;
  const referrersForPayout = isFinalized
    ? eligibleReferrers.filter((r) => r.proposedRank !== null)
    : eligibleReferrers;

  const payouts = computeArenaPayouts({
    epochPot: epochPotWei,
    winningTokenFees,
    topReferrers: referrersForPayout.map((r) => ({
      referrer: r.address,
      epochRefFees: BigInt(r.feesHype),
    })),
  });
  const awardByReferrer = new Map<Address, bigint>();
  for (const item of payouts.referrerAwards) {
    awardByReferrer.set(getAddress(item.referrer), item.award);
  }

  const tokensOut: ArenaTokenEntry[] = sortedTokens.map((t) => ({
    token: t.address,
    symbol: t.symbol,
    feesHype: t.feesHype,
    uniqueBuyers: t.uniqueParticipants,
    isCtoBoost: t.isCtoBoost,
    score: t.score,
    projectedBuybackHype:
      winningTokenAddr !== null && t.address === winningTokenAddr ? payouts.buybackAmount.toString() : '0',
  }));

  const referrersOut: ArenaReferrerEntry[] = eligibleReferrers.map((r, rank) => ({
    rank,
    referrer: r.address,
    feesHype: r.feesHype,
    uniqueUsers: r.uniqueParticipants,
    score: r.score,
    projectedPrizeHype: (awardByReferrer.get(getAddress(r.address)) ?? 0n).toString(),
  }));

  return {
    epoch,
    epochEnd,
    challengeWindowEnd,
    potHype: epochPotWei.toString(),
    potUsd: computeUsdFromWei(epochPotWei.toString(), zeroAddress, ctx),
    finalized: epochRow?.finalized ?? false,
    leadingToken: winningTokenAddr,
    leadingTokenScore: winningTokenScore.toString(),
    tokens: tokensOut,
    referrers: referrersOut,
  };
}

/** PostgreSQL-backed `PourApiRepository` built with Drizzle ORM against `@pour/indexer/schema`. */
export class PostgresApiRepository<TQueryResult extends PgQueryResultHKT = PostgresJsQueryResultHKT>
  implements PourApiRepository
{
  private readonly ctx: NormalizedRepoContext;

  constructor(
    private readonly db: PgDatabase<TQueryResult, typeof schema>,
    options: RepositoryOptions = {},
  ) {
    this.ctx = createRepoContext(options);
  }

  private nowSeconds(): number {
    return this.ctx.now ? this.ctx.now() : Math.floor(Date.now() / 1000);
  }

  /** Resolves the 24h reference USD price per token (close <= now-24h, else first-trade open, else null). */
  private async resolvePrice24hRefMap(tokenAddresses: readonly Address[]): Promise<Map<Address, string>> {
    const refMap = new Map<Address, string>();
    if (tokenAddresses.length === 0) return refMap;

    const normalized = dedupeAddresses(tokenAddresses);
    const cutoff24h = this.nowSeconds() - 86_400;

    const priorRows = await this.db
      .selectDistinctOn([candles1m.tokenAddress], {
        tokenAddress: candles1m.tokenAddress,
        priceUsd: candles1m.close,
      })
      .from(candles1m)
      .where(and(inArray(candles1m.tokenAddress, normalized), lte(candles1m.bucket, cutoff24h)))
      .orderBy(candles1m.tokenAddress, desc(candles1m.bucket));

    for (const row of priorRows) {
      refMap.set(getAddress(row.tokenAddress), normalizeDecimalString(row.priceUsd));
    }

    const remaining = normalized.filter((addr) => !refMap.has(addr));
    if (remaining.length > 0) {
      const firstRows = await this.db
        .selectDistinctOn([candles1m.tokenAddress], {
          tokenAddress: candles1m.tokenAddress,
          priceUsd: candles1m.open,
        })
        .from(candles1m)
        .where(inArray(candles1m.tokenAddress, remaining))
        .orderBy(candles1m.tokenAddress, asc(candles1m.bucket));

      for (const row of firstRows) {
        refMap.set(getAddress(row.tokenAddress), normalizeDecimalString(row.priceUsd));
      }
    }

    return refMap;
  }

  private async resolveLivePriceContext(existingStateRow?: schema.IndexerStateRow | null): Promise<{
    readonly ctx: NormalizedRepoContext;
    readonly hypeUsdPrice: string | null;
    readonly hypeUsdAsOf: number | null;
    readonly quoteUsdPrices: Record<Address, string> | null;
  }> {
    const stateRow =
      existingStateRow !== undefined
        ? existingStateRow
        : ((await this.db.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1))[0] ?? null);
    const dbHypeUsd =
      stateRow?.hypeUsdPrice && stateRow.hypeUsdPrice.trim().length > 0
        ? normalizeDecimalString(stateRow.hypeUsdPrice)
        : null;
    const hypeUsdPrice = dbHypeUsd ?? this.ctx.hypeUsdPrice;
    const hypeUsdAsOf = stateRow?.hypeUsdAsOf ?? this.ctx.hypeUsdAsOf;

    const parsedQuotePrices: Record<Address, string> = {};
    if (stateRow?.quoteUsdPricesJson) {
      try {
        const raw = JSON.parse(stateRow.quoteUsdPricesJson) as Record<string, unknown>;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [key, val] of Object.entries(raw)) {
            if (typeof val === 'string' && /^\d+(?:\.\d+)?$/.test(val.trim())) {
              parsedQuotePrices[getAddress(key)] = normalizeDecimalString(val);
            }
          }
        }
      } catch {
        // Ignore malformed JSON; fall back cleanly to known HYPE/USDC prices only.
      }
    }

    const mergedPrices = new Map<Address, string>(this.ctx.quoteUsdPrices);
    mergedPrices.set(ELYSIUM_ADDRESSES.USDC, '1');
    if (hypeUsdPrice !== null) {
      mergedPrices.set(zeroAddress, hypeUsdPrice);
      mergedPrices.set(ELYSIUM_ADDRESSES.WHYPE, hypeUsdPrice);
    }
    for (const [addr, usd] of Object.entries(parsedQuotePrices)) {
      mergedPrices.set(getAddress(addr), usd);
    }

    const quoteUsdRecord: Record<Address, string> = {};
    for (const [addr, usd] of mergedPrices.entries()) {
      quoteUsdRecord[addr] = usd;
    }

    return {
      ctx: {
        ...this.ctx,
        hypeUsdPrice,
        hypeUsdAsOf,
        quoteUsdPrices: mergedPrices,
      },
      hypeUsdPrice,
      hypeUsdAsOf,
      quoteUsdPrices: Object.keys(quoteUsdRecord).length > 0 ? quoteUsdRecord : null,
    };
  }

  async healthCheck(): Promise<HealthStatus> {
    try {
      await this.db.execute(sql`SELECT 1`);
      const [stateRow] = await this.db.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
      return {
        ok: true,
        db: 'up',
        freshnessState: stateRow?.freshnessState ?? 'syncing',
        indexedBlock: stateRow ? Number(stateRow.lastIndexedBlock) : 0,
      };
    } catch {
      return {
        ok: false,
        db: 'down',
        freshnessState: 'stale',
        indexedBlock: 0,
      };
    }
  }

  async getDeploymentHealth(deploymentIds: readonly string[]): Promise<Record<string, DeploymentHealth>> {
    const depRows = await this.db.select().from(deploymentIndexerState);
    const out: Record<string, DeploymentHealth> = {};

    if (depRows.length === 0) {
      if (deploymentIds.length === 1) {
        const [stateRow] = await this.db.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
        const state: FreshnessState = stateRow?.freshnessState ?? 'syncing';
        out[deploymentIds[0]!] = {
          ok: stateRow !== undefined && state === 'live',
          freshnessState: state,
          indexedBlock: stateRow ? Number(stateRow.lastIndexedBlock) : 0,
          headBlock: stateRow ? Number(stateRow.headBlock) : 0,
        };
        return out;
      }
      for (const id of deploymentIds) {
        out[id] = {
          ok: false,
          freshnessState: 'stale',
          indexedBlock: 0,
          headBlock: 0,
        };
      }
      return out;
    }

    const byId = new Map<string, schema.DeploymentIndexerStateRow>(
      depRows.map((row) => [row.deployment, row]),
    );
    for (const id of deploymentIds) {
      const row = byId.get(id);
      if (!row) {
        out[id] = {
          ok: false,
          freshnessState: 'stale',
          indexedBlock: 0,
          headBlock: 0,
        };
      } else {
        out[id] = {
          ok: row.freshnessState === 'live',
          freshnessState: row.freshnessState,
          indexedBlock: Number(row.lastIndexedBlock),
          headBlock: Number(row.headBlock),
        };
      }
    }
    return out;
  }

  async getCanonicalStats(): Promise<CanonicalStats> {
    const [stateRow] = await this.db.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
    const chainNow = this.ctx.now ? this.ctx.now() : (stateRow?.updatedAt ?? Math.floor(Date.now() / 1000));
    const activeEpoch = Math.floor(chainNow / Number(EPOCH_DURATION)).toString();

    const epochRows = await this.db
      .select({ potHype: dailyArenaEpochs.potHype })
      .from(dailyArenaEpochs)
      .where(eq(dailyArenaEpochs.epoch, activeEpoch));
    let dailyPotHypeBig = 0n;
    for (const row of epochRows) {
      dailyPotHypeBig += BigInt(row.potHype);
    }

    const tokenAggRows = await this.db
      .select({
        count: sql<number>`count(*)::int`,
        totalDividends: sql<string>`coalesce(sum(${tokens.totalDividendsUsd}), 0)::text`,
        totalVolume24h: sql<string>`coalesce(sum(${tokens.volume24hUsd}), 0)::text`,
      })
      .from(tokens);

    const vaultRows = await this.db
      .select({
        quoteAsset: xVaultBalances.quoteAsset,
        unclaimedAmount: sql<string>`coalesce(sum(${xVaultBalances.unclaimedAmount}), 0)::text`,
      })
      .from(xVaultBalances)
      .where(gt(xVaultBalances.unclaimedAmount, '0'))
      .groupBy(xVaultBalances.quoteAsset);

    const { ctx: liveCtx, hypeUsdPrice, hypeUsdAsOf, quoteUsdPrices } = await this.resolveLivePriceContext(
      stateRow ?? null,
    );

    let totalUnclaimedXUsd = '0';
    for (const row of vaultRows) {
      const usd = computeUsdFromWei(row.unclaimedAmount, getAddress(row.quoteAsset), liveCtx);
      totalUnclaimedXUsd = addDecimals(totalUnclaimedXUsd, usd);
    }

    const dailyPotHype = dailyPotHypeBig.toString();
    const dailyPotUsd = computeUsdFromWei(dailyPotHype, zeroAddress, liveCtx);
    const totalPourBurned = formatDecimalFromBigInt(BigInt(stateRow?.totalPourBurned ?? '0'), 18, 18);
    const tokenAgg = tokenAggRows[0];

    return {
      dailyPotUsd,
      dailyPotHype,
      totalUnclaimedXUsd: normalizeDecimalString(totalUnclaimedXUsd),
      totalDividendsPaidUsd: normalizeDecimalString(tokenAgg?.totalDividends ?? '0'),
      totalPourBurned,
      totalLaunches: stateRow?.totalLaunches ?? tokenAgg?.count ?? 0,
      totalVolume24hUsd: normalizeDecimalString(tokenAgg?.totalVolume24h ?? '0'),
      hypeUsdPrice,
      hypeUsdAsOf,
      quoteUsdPrices,
      freshnessState: stateRow?.freshnessState ?? 'syncing',
      indexedBlock: stateRow ? Number(stateRow.lastIndexedBlock) : 0,
    };
  }

  async listTokens(query: TokenListQuery): Promise<CursorPageResult<TokenSummary>> {
    const conditions: SQL[] = [];

    const filterAddresses = resolveFilterAddresses(query.filter, this.ctx);
    if (filterAddresses !== null) {
      if (filterAddresses.length === 0) {
        if (query.cursor !== undefined) {
          decodeTokenCursor(query.cursor, query.sort);
        }
        return { items: [], nextCursor: null, hasMore: false, limit: query.limit };
      }
      conditions.push(
        or(
          inArray(tokens.dividendRewardAsset, [...filterAddresses]),
          inArray(tokens.quoteAsset, [...filterAddresses]),
        )!,
      );
    } else if (query.filter === 'x-claimable') {
      conditions.push(inArray(tokens.vaultMode, [1, 2]));
    } else if (query.filter === 'cto') {
      conditions.push(eq(tokens.isCto, true));
      const allowedDeployments = query.allowedDeployments ?? this.ctx.ctoDeploymentIds;
      if (allowedDeployments !== null) {
        if (allowedDeployments.length === 0) {
          if (query.cursor !== undefined) {
            decodeTokenCursor(query.cursor, query.sort);
          }
          return { items: [], nextCursor: null, hasMore: false, limit: query.limit };
        }
        conditions.push(inArray(tokens.deployment, [...allowedDeployments]));
      }
    }

    const trimmedQ = query.q?.trim().replace(/^@+/, '');
    if (trimmedQ && trimmedQ.length > 0) {
      const pattern = `%${escapeIlikePattern(trimmedQ)}%`;
      conditions.push(
        or(
          ilike(tokens.name, pattern),
          ilike(tokens.symbol, pattern),
          ilike(tokens.address, pattern),
          ilike(tokens.xHandle, pattern),
        )!,
      );
    }

    const lowerAddrSql = sql<string>`lower(${tokens.address})`;
    if (query.cursor !== undefined) {
      const cursor = decodeTokenCursor(query.cursor, query.sort);
      switch (cursor.sort) {
        case 'trending':
          conditions.push(
            or(
              lt(tokens.volume24hUsd, cursor.volume24hUsd),
              and(eq(tokens.volume24hUsd, cursor.volume24hUsd), lt(tokens.launchedAt, cursor.launchedAt)),
              and(
                eq(tokens.volume24hUsd, cursor.volume24hUsd),
                eq(tokens.launchedAt, cursor.launchedAt),
                gt(lowerAddrSql, cursor.addressLower),
              ),
            )!,
          );
          break;
        case 'newest':
          conditions.push(
            or(
              lt(tokens.launchedAt, cursor.launchedAt),
              and(eq(tokens.launchedAt, cursor.launchedAt), gt(lowerAddrSql, cursor.addressLower)),
            )!,
          );
          break;
        case 'volume24h':
          conditions.push(
            or(
              lt(tokens.volume24hUsd, cursor.value),
              and(eq(tokens.volume24hUsd, cursor.value), gt(lowerAddrSql, cursor.addressLower)),
            )!,
          );
          break;
        case 'marketCap':
          conditions.push(
            or(
              lt(tokens.marketCapUsd, cursor.value),
              and(eq(tokens.marketCapUsd, cursor.value), gt(lowerAddrSql, cursor.addressLower)),
            )!,
          );
          break;
        case 'dividends':
          conditions.push(
            or(
              lt(tokens.totalDividendsUsd, cursor.value),
              and(eq(tokens.totalDividendsUsd, cursor.value), gt(lowerAddrSql, cursor.addressLower)),
            )!,
          );
          break;
      }
    }

    let orderCols: SQL[];
    switch (query.sort) {
      case 'trending':
        orderCols = [desc(tokens.volume24hUsd), desc(tokens.launchedAt), asc(lowerAddrSql)];
        break;
      case 'volume24h':
        orderCols = [desc(tokens.volume24hUsd), asc(lowerAddrSql)];
        break;
      case 'newest':
        orderCols = [desc(tokens.launchedAt), asc(lowerAddrSql)];
        break;
      case 'marketCap':
        orderCols = [desc(tokens.marketCapUsd), asc(lowerAddrSql)];
        break;
      case 'dividends':
        orderCols = [desc(tokens.totalDividendsUsd), asc(lowerAddrSql)];
        break;
    }

    const baseQuery = this.db
      .select({
        token: tokens,
        imageSha256: tokenImages.sha256,
      })
      .from(tokens)
      .leftJoin(tokenImages, eq(tokens.address, tokenImages.tokenAddress));
    const filteredQuery = conditions.length > 0 ? baseQuery.where(and(...conditions)) : baseQuery;
    const rows = await filteredQuery.orderBy(...orderCols).limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);
    const [refMap, { ctx: liveCtx }] = await Promise.all([
      this.resolvePrice24hRefMap(pageRows.map((row) => getAddress(row.token.address))),
      this.resolveLivePriceContext(),
    ]);
    const sliced = pageRows.map((row) => {
      const addr = getAddress(row.token.address);
      return mapTokenSummary(row.token, row.imageSha256, refMap.get(addr) ?? null, liveCtx.quoteUsdPrices);
    });
    const last = sliced[sliced.length - 1];
    const lastRow = pageRows[pageRows.length - 1];
    const cursorTarget =
      last && lastRow && query.sort === 'marketCap'
        ? { ...last, marketCapUsd: normalizeDecimalString(lastRow.token.marketCapUsd) }
        : last;

    return {
      items: sliced,
      nextCursor: hasMore && cursorTarget ? encodeTokenCursor(cursorTarget, query.sort) : null,
      hasMore,
      limit: query.limit,
    };
  }

  async getTokenDetail(address: Address): Promise<TokenDetailResult | null> {
    const normalized = getAddress(address);
    const [joined] = await this.db
      .select({
        token: tokens,
        imageSha256: tokenImages.sha256,
        metadata: tokenMetadata,
      })
      .from(tokens)
      .leftJoin(tokenImages, eq(tokens.address, tokenImages.tokenAddress))
      .leftJoin(tokenMetadata, eq(tokens.address, tokenMetadata.tokenAddress))
      .where(eq(tokens.address, normalized))
      .limit(1);
    if (!joined) return null;

    const recentSwapRows = await this.db
      .select()
      .from(swaps)
      .where(eq(swaps.tokenAddress, normalized))
      .orderBy(desc(swaps.blockNumber), desc(swaps.logIndex))
      .limit(50);

    const recentConversionRows = await this.db
      .select()
      .from(dividendConversions)
      .where(eq(dividendConversions.tokenAddress, normalized))
      .orderBy(desc(dividendConversions.blockNumber), desc(dividendConversions.id))
      .limit(50);

    // shortcut: holderCount derives net-positive balances from indexed swaps; ignores direct ERC-20 transfers outside the pool.
    const holderRes = await this.db.execute(sql`
      SELECT count(*)::int AS count FROM (
        SELECT lower(${swaps.trader}) AS holder
        FROM ${swaps}
        WHERE ${swaps.tokenAddress} = ${normalized}
        GROUP BY lower(${swaps.trader})
        HAVING sum(CASE WHEN ${swaps.isBuy} THEN ${swaps.amountToken} ELSE -${swaps.amountToken} END) > 0
      ) AS holders
    `);
    const holderRows = Array.isArray(holderRes)
      ? holderRes
      : ((holderRes as { rows?: unknown[] }).rows ?? []);
    const holderCount = Number((holderRows[0] as { count?: number | string } | undefined)?.count ?? 0);

    const [refMap, { ctx: liveCtx }] = await Promise.all([
      this.resolvePrice24hRefMap([normalized]),
      this.resolveLivePriceContext(),
    ]);

    return {
      token: mapTokenSummary(joined.token, joined.imageSha256, refMap.get(normalized) ?? null, liveCtx.quoteUsdPrices),
      metadata: joined.metadata
        ? {
            description: joined.metadata.description ?? null,
            xUrl: joined.metadata.xUrl ?? null,
            websiteUrl: joined.metadata.websiteUrl ?? null,
            telegramUrl: joined.metadata.telegramUrl ?? null,
            updatedAt: joined.metadata.updatedAt,
          }
        : null,
      holderCount,
      recentSwaps: recentSwapRows.map((row) => ({
        id: row.id,
        blockNumber: Number(row.blockNumber),
        blockTimestamp: row.blockTimestamp,
        txHash: row.txHash as Hex,
        logIndex: row.logIndex,
        trader: getAddress(row.trader),
        referrer: row.referrer ? getAddress(row.referrer) : null,
        isBuy: row.isBuy,
        amountToken: row.amountToken,
        amountQuote: row.amountQuote,
        priceQuote: normalizeDecimalString(row.priceQuote),
        priceUsd: normalizeDecimalString(row.priceUsd),
        volumeUsd: normalizeDecimalString(row.volumeUsd),
        protocolFee: row.protocolFee,
        creatorFee: row.creatorFee,
        referrerFee: row.referrerFee,
        effectiveFeeBps: row.effectiveFeeBps,
      })),
      recentConversions: recentConversionRows.map((row) => ({
        id: row.id,
        blockNumber: Number(row.blockNumber),
        blockTimestamp: row.blockTimestamp,
        quoteAsset: getAddress(row.quoteAsset),
        rewardAsset: getAddress(row.rewardAsset),
        quoteSpent: row.quoteSpent,
        rewardReceived: row.rewardReceived,
        amountUsd: normalizeDecimalString(row.amountUsd),
        viaFiller: row.viaFiller,
        isEmergency: row.isEmergency,
        txHash: row.txHash as Hex,
      })),
    };
  }

  async getTokenCandles(address: Address, query: TokenCandlesQuery): Promise<TokenCandlesResult | null> {
    const normalized = getAddress(address);
    const [joined] = await this.db
      .select({
        token: tokens,
        imageSha256: tokenImages.sha256,
      })
      .from(tokens)
      .leftJoin(tokenImages, eq(tokens.address, tokenImages.tokenAddress))
      .where(eq(tokens.address, normalized))
      .limit(1);
    if (!joined) return null;

    const conditions: SQL[] = [eq(candles1m.tokenAddress, normalized)];
    if (query.from !== undefined) {
      conditions.push(gte(candles1m.bucket, query.from));
    }
    if (query.to !== undefined) {
      conditions.push(lte(candles1m.bucket, query.to));
    }

    const ascending = query.from !== undefined;
    const rows = await this.db
      .select()
      .from(candles1m)
      .where(and(...conditions))
      .orderBy(ascending ? asc(candles1m.bucket) : desc(candles1m.bucket))
      .limit(query.limit);

    const ordered = ascending ? rows : [...rows].reverse();
    const [refMap, { ctx: liveCtx }] = await Promise.all([
      this.resolvePrice24hRefMap([normalized]),
      this.resolveLivePriceContext(),
    ]);

    return {
      token: mapTokenSummary(joined.token, joined.imageSha256, refMap.get(normalized) ?? null, liveCtx.quoteUsdPrices),
      candles: ordered.map((row) => ({
        bucket: row.bucket,
        open: normalizeDecimalString(row.open),
        high: normalizeDecimalString(row.high),
        low: normalizeDecimalString(row.low),
        close: normalizeDecimalString(row.close),
        volumeQuote: normalizeDecimalString(row.volumeQuote),
        volumeUsd: normalizeDecimalString(row.volumeUsd),
        trades: row.trades,
      })),
    };
  }

  async getTokenImageAuthMeta(address: Address): Promise<TokenImageAuthMeta | null> {
    const normalized = getAddress(address);
    const [row] = await this.db
      .select({
        creator: tokens.creator,
        lastImageUpdatedAt: tokenImages.updatedAt,
      })
      .from(tokens)
      .leftJoin(tokenImages, eq(tokens.address, tokenImages.tokenAddress))
      .where(eq(tokens.address, normalized))
      .limit(1);
    if (!row) return null;
    return {
      creator: getAddress(row.creator),
      lastImageUpdatedAt: row.lastImageUpdatedAt ?? null,
    };
  }

  async getTokenImage(address: Address): Promise<StoredTokenImage | null> {
    const normalized = getAddress(address);
    const [row] = await this.db
      .select()
      .from(tokenImages)
      .where(eq(tokenImages.tokenAddress, normalized))
      .limit(1);
    if (!row) return null;
    return {
      mimeType: row.mimeType,
      sha256: row.sha256,
      byteSize: row.byteSize,
      data: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data),
      updatedAt: row.updatedAt,
    };
  }

  async putTokenImage(address: Address, image: StoredTokenImage): Promise<boolean> {
    const normalized = getAddress(address);
    return this.db.transaction(async (tx) => {
      const upserted = await tx
        .insert(tokenImages)
        .values({
          tokenAddress: normalized,
          mimeType: image.mimeType,
          sha256: image.sha256,
          byteSize: image.byteSize,
          data: image.data,
          updatedAt: image.updatedAt,
        })
        .onConflictDoUpdate({
          target: tokenImages.tokenAddress,
          set: {
            mimeType: image.mimeType,
            sha256: image.sha256,
            byteSize: image.byteSize,
            data: image.data,
            updatedAt: image.updatedAt,
          },
          where: lt(tokenImages.updatedAt, image.updatedAt),
        })
        .returning({ tokenAddress: tokenImages.tokenAddress });
      if (upserted.length === 0) {
        return false;
      }
      await tx.update(tokens).set({ hasImage: true }).where(eq(tokens.address, normalized));
      return true;
    });
  }

  async getTokenMetadataAuthMeta(address: Address): Promise<TokenMetadataAuthMeta | null> {
    const normalized = getAddress(address);
    const [row] = await this.db
      .select({
        creator: tokens.creator,
        lastMetadataUpdatedAt: tokenMetadata.updatedAt,
      })
      .from(tokens)
      .leftJoin(tokenMetadata, eq(tokens.address, tokenMetadata.tokenAddress))
      .where(eq(tokens.address, normalized))
      .limit(1);
    if (!row) return null;
    return {
      creator: getAddress(row.creator),
      lastMetadataUpdatedAt: row.lastMetadataUpdatedAt ?? null,
    };
  }

  async putTokenMetadata(address: Address, metadata: TokenMetadata): Promise<boolean> {
    const normalized = getAddress(address);
    const upserted = await this.db
      .insert(tokenMetadata)
      .values({
        tokenAddress: normalized,
        description: metadata.description,
        xUrl: metadata.xUrl,
        websiteUrl: metadata.websiteUrl,
        telegramUrl: metadata.telegramUrl,
        updatedAt: metadata.updatedAt,
      })
      .onConflictDoUpdate({
        target: tokenMetadata.tokenAddress,
        set: {
          description: metadata.description,
          xUrl: metadata.xUrl,
          websiteUrl: metadata.websiteUrl,
          telegramUrl: metadata.telegramUrl,
          updatedAt: metadata.updatedAt,
        },
        where: lt(tokenMetadata.updatedAt, metadata.updatedAt),
      })
      .returning({ tokenAddress: tokenMetadata.tokenAddress });
    return upserted.length > 0;
  }

  async getArenaLeaderboard(epoch?: number): Promise<ArenaLeaderboard> {
    let targetEpoch = epoch;
    if (targetEpoch === undefined) {
      const [stateRow] = await this.db
        .select({ updatedAt: indexerState.updatedAt })
        .from(indexerState)
        .where(eq(indexerState.id, 1))
        .limit(1);
      const chainNow = this.ctx.now ? this.ctx.now() : (stateRow?.updatedAt ?? Math.floor(Date.now() / 1000));
      targetEpoch = Math.floor(chainNow / Number(EPOCH_DURATION));
    }

    const epochStr = targetEpoch.toString();
    const epochRows = await this.db
      .select()
      .from(dailyArenaEpochs)
      .where(eq(dailyArenaEpochs.epoch, epochStr));

    let mergedEpochRow: {
      readonly potHype: string;
      readonly finalized: boolean;
      readonly leadingToken: string | null;
      readonly leadingTokenScore: string;
      readonly winnerToken: string | null;
      readonly challengeWindowEnd: string;
    } | null = null;
    if (epochRows.length > 0) {
      let totalPot = 0n;
      let allFinalized = true;
      let bestLeadingToken: string | null = null;
      let bestLeadingScore = 0n;
      let bestWinnerToken: string | null = null;
      for (const row of epochRows) {
        totalPot += BigInt(row.potHype);
        if (!row.finalized) allFinalized = false;
        const score = BigInt(row.leadingTokenScore);
        if (score > bestLeadingScore || (bestLeadingToken === null && row.leadingToken !== null)) {
          bestLeadingScore = score;
          bestLeadingToken = row.leadingToken;
        }
        if (row.winnerToken && (bestWinnerToken === null || score >= bestLeadingScore)) {
          bestWinnerToken = row.winnerToken;
        }
      }
      mergedEpochRow = {
        potHype: totalPot.toString(),
        finalized: allFinalized,
        leadingToken: bestLeadingToken,
        leadingTokenScore: bestLeadingScore.toString(),
        winnerToken: bestWinnerToken,
        challengeWindowEnd: epochRows[0]!.challengeWindowEnd,
      };
    }

    const entryRows = await this.db
      .select({
        entryType: dailyArenaEntries.entryType,
        address: dailyArenaEntries.address,
        feesHype: dailyArenaEntries.feesHype,
        uniqueParticipants: dailyArenaEntries.uniqueParticipants,
        isCtoBoost: dailyArenaEntries.isCtoBoost,
        score: dailyArenaEntries.score,
        proposedRank: dailyArenaEntries.proposedRank,
        symbol: tokens.symbol,
      })
      .from(dailyArenaEntries)
      .leftJoin(tokens, eq(dailyArenaEntries.address, tokens.address))
      .where(eq(dailyArenaEntries.epoch, epochStr));

    const tokenRows: RawArenaTokenRow[] = [];
    const referrersByAddr = new Map<Address, RawArenaReferrerRow>();
    for (const row of entryRows) {
      const address = getAddress(row.address);
      if (row.entryType === 'token') {
        tokenRows.push({
          address,
          symbol: row.symbol ?? 'POUR',
          feesHype: row.feesHype,
          uniqueParticipants: row.uniqueParticipants,
          isCtoBoost: row.isCtoBoost,
          score: row.score,
        });
      } else {
        const existing = referrersByAddr.get(address);
        if (!existing) {
          referrersByAddr.set(address, {
            address,
            feesHype: row.feesHype,
            uniqueParticipants: row.uniqueParticipants,
            score: row.score,
            proposedRank: row.proposedRank,
          });
        } else {
          referrersByAddr.set(address, {
            address,
            feesHype: (BigInt(existing.feesHype) + BigInt(row.feesHype)).toString(),
            uniqueParticipants: existing.uniqueParticipants + row.uniqueParticipants,
            score: (BigInt(existing.score) + BigInt(row.score)).toString(),
            proposedRank:
              existing.proposedRank !== null && row.proposedRank !== null
                ? Math.min(existing.proposedRank, row.proposedRank)
                : (existing.proposedRank ?? row.proposedRank),
          });
        }
      }
    }
    const referrerRows: RawArenaReferrerRow[] = [...referrersByAddr.values()];

    const { ctx: liveCtx } = await this.resolveLivePriceContext();
    return assembleArenaLeaderboard({
      epoch: targetEpoch,
      epochRow: mergedEpochRow,
      tokenRows,
      referrerRows,
      ctx: liveCtx,
    });
  }

  async listUnclaimedXVaults(query: UnclaimedXVaultsQuery): Promise<CursorPageResult<UnclaimedXVault>> {
    const nowSeconds = this.nowSeconds();
    const conditions: SQL[] = [gt(xVaultBalances.unclaimedAmount, '0')];

    if (!query.includeExpired) {
      conditions.push(or(eq(xVaultBalances.expiresAt, 0), gt(xVaultBalances.expiresAt, nowSeconds))!);
    }

    const trimmedQ = query.q?.trim().replace(/^@+/, '');
    if (trimmedQ && trimmedQ.length > 0) {
      const pattern = `%${escapeIlikePattern(trimmedQ)}%`;
      conditions.push(
        or(
          ilike(xVaultBalances.xHandle, pattern),
          ilike(xVaultBalances.handleHash, pattern),
          ilike(xVaultBalances.tokenAddress, pattern),
          ilike(tokens.symbol, pattern),
        )!,
      );
    }

    const lowerHandleSql = sql<string>`lower(${xVaultBalances.handleHash})`;
    const lowerTokenSql = sql<string>`lower(${xVaultBalances.tokenAddress})`;
    const lowerQuoteSql = sql<string>`lower(${xVaultBalances.quoteAsset})`;
    const expirySortSql = sql<number>`CASE WHEN ${xVaultBalances.expiresAt} = 0 THEN 9007199254740991 ELSE ${xVaultBalances.expiresAt} END`;

    const tieBreakerGt = (cursor: DecodedSocialCursor): SQL =>
      or(
        gt(lowerHandleSql, cursor.handleHashLower),
        and(eq(lowerHandleSql, cursor.handleHashLower), gt(lowerTokenSql, cursor.tokenLower)),
        and(
          eq(lowerHandleSql, cursor.handleHashLower),
          eq(lowerTokenSql, cursor.tokenLower),
          gt(lowerQuoteSql, cursor.quoteLower),
        ),
      )!;

    if (query.cursor !== undefined) {
      const cursor = decodeSocialCursor(query.cursor, query.sort);
      if (cursor.sort === 'amount') {
        conditions.push(
          or(
            lt(xVaultBalances.unclaimedAmount, cursor.key),
            and(eq(xVaultBalances.unclaimedAmount, cursor.key), tieBreakerGt(cursor)),
          )!,
        );
      } else {
        const expKey = Number(cursor.key);
        conditions.push(
          or(
            sql`${expirySortSql} > ${expKey}`,
            and(sql`${expirySortSql} = ${expKey}`, tieBreakerGt(cursor)),
          )!,
        );
      }
    }

    const orderCols =
      query.sort === 'amount'
        ? [desc(xVaultBalances.unclaimedAmount), asc(lowerHandleSql), asc(lowerTokenSql), asc(lowerQuoteSql)]
        : [asc(expirySortSql), asc(lowerHandleSql), asc(lowerTokenSql), asc(lowerQuoteSql)];

    const rows = await this.db
      .select({
        deployment: xVaultBalances.deployment,
        handleHash: xVaultBalances.handleHash,
        xHandle: xVaultBalances.xHandle,
        boundWallet: xVaultBalances.boundWallet,
        boundXUserId: xVaultBalances.boundXUserId,
        tokenAddress: xVaultBalances.tokenAddress,
        quoteAsset: xVaultBalances.quoteAsset,
        unclaimedAmount: xVaultBalances.unclaimedAmount,
        firstAccruedAt: xVaultBalances.firstAccruedAt,
        expiresAt: xVaultBalances.expiresAt,
        tokenSymbol: tokens.symbol,
      })
      .from(xVaultBalances)
      .leftJoin(tokens, eq(xVaultBalances.tokenAddress, tokens.address))
      .where(and(...conditions))
      .orderBy(...orderCols)
      .limit(query.limit + 1);

    const { ctx: liveCtx } = await this.resolveLivePriceContext();
    const hasMore = rows.length > query.limit;
    const sliced: UnclaimedXVault[] = rows.slice(0, query.limit).map((row) => {
      const quoteAsset = getAddress(row.quoteAsset);
      return {
        deployment: row.deployment,
        handleHash: row.handleHash.toLowerCase() as Hex,
        xHandle: row.xHandle,
        boundWallet: row.boundWallet ? getAddress(row.boundWallet) : null,
        boundXUserId: row.boundXUserId,
        token: getAddress(row.tokenAddress),
        tokenSymbol: row.tokenSymbol ?? 'POUR',
        quoteAsset,
        unclaimedAmount: row.unclaimedAmount,
        unclaimedUsd: computeUsdFromWei(row.unclaimedAmount, quoteAsset, liveCtx),
        firstAccruedAt: row.firstAccruedAt,
        expiresAt: row.expiresAt,
        expired: row.expiresAt > 0 && nowSeconds >= row.expiresAt,
      };
    });

    const last = sliced[sliced.length - 1];
    return {
      items: sliced,
      nextCursor: hasMore && last ? encodeSocialCursor(last, query.sort) : null,
      hasMore,
      limit: query.limit,
    };
  }

  async getReservedSaltForCreator(creator: Address, nowSeconds: number): Promise<ReservedSaltRecord | null> {
    const normalized = getAddress(creator);
    const [row] = await this.db
      .select()
      .from(preminedSalts)
      .where(
        and(
          eq(preminedSalts.creatorAddress, normalized),
          isNull(preminedSalts.consumedTxHash),
          gt(preminedSalts.reservationExpiresAt, nowSeconds),
          sql`NOT EXISTS (SELECT 1 FROM ${tokens} WHERE lower(${tokens.address}) = lower(${preminedSalts.predictedAddress}))`,
        ),
      )
      .orderBy(desc(preminedSalts.reservationExpiresAt), asc(preminedSalts.userSalt))
      .limit(1);
    return row ? mapSaltRow(row) : null;
  }

  async claimAvailableSalt(
    creator: Address,
    nowSeconds: number,
    expiresAt: number,
  ): Promise<ReservedSaltRecord | null> {
    const normalized = getAddress(creator);
    const reclaimCutoff = nowSeconds - SALT_RECLAIM_BUFFER_SECONDS;
    const result = await this.db.execute(sql`
      UPDATE ${preminedSalts}
      SET
        creator_address = ${normalized},
        reserved_at = ${nowSeconds},
        reservation_expires_at = ${expiresAt}
      WHERE user_salt = (
        SELECT p.user_salt
        FROM ${preminedSalts} p
        WHERE p.consumed_tx_hash IS NULL
          AND (p.reservation_expires_at IS NULL OR p.reservation_expires_at < ${reclaimCutoff})
          AND NOT EXISTS (
            SELECT 1 FROM ${tokens} t
            WHERE lower(t.address) = lower(p.predicted_address)
          )
        ORDER BY p.created_at ASC, p.user_salt ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING
        user_salt AS "userSalt",
        predicted_address AS "predictedAddress",
        creator_address AS "creatorAddress",
        reserved_at AS "reservedAt",
        reservation_expires_at AS "reservationExpiresAt",
        consumed_tx_hash AS "consumedTxHash",
        created_at AS "createdAt"
    `);

    const rawRows = Array.isArray(result)
      ? result
      : ((result as { rows?: unknown[] }).rows ?? []);
    const claimed = rawRows[0] as
      | {
          userSalt: string;
          predictedAddress: string;
          creatorAddress: string | null;
          reservedAt: number | string | null;
          reservationExpiresAt: number | string | null;
          consumedTxHash: string | null;
          createdAt: number | string;
        }
      | undefined;

    if (!claimed) return null;
    return {
      userSalt: claimed.userSalt.toLowerCase() as Hex,
      predictedAddress: getAddress(claimed.predictedAddress),
      creatorAddress: claimed.creatorAddress ? getAddress(claimed.creatorAddress) : null,
      reservedAt: claimed.reservedAt !== null ? Number(claimed.reservedAt) : null,
      reservationExpiresAt: claimed.reservationExpiresAt !== null ? Number(claimed.reservationExpiresAt) : null,
      consumedTxHash: claimed.consumedTxHash ? (claimed.consumedTxHash.toLowerCase() as Hex) : null,
      createdAt: Number(claimed.createdAt),
    };
  }

  async upsertReservedSalt(record: ReservedSaltRecord): Promise<void> {
    const normalizedCreator = record.creatorAddress ? getAddress(record.creatorAddress) : null;
    await this.db
      .insert(preminedSalts)
      .values({
        userSalt: record.userSalt.toLowerCase(),
        predictedAddress: getAddress(record.predictedAddress),
        creatorAddress: normalizedCreator,
        reservedAt: record.reservedAt,
        reservationExpiresAt: record.reservationExpiresAt,
        consumedTxHash: record.consumedTxHash ? record.consumedTxHash.toLowerCase() : null,
        createdAt: record.createdAt,
      })
      .onConflictDoUpdate({
        target: preminedSalts.userSalt,
        set: {
          predictedAddress: getAddress(record.predictedAddress),
          creatorAddress: normalizedCreator,
          reservedAt: record.reservedAt,
          reservationExpiresAt: record.reservationExpiresAt,
          consumedTxHash: record.consumedTxHash ? record.consumedTxHash.toLowerCase() : null,
        },
      });
  }

  async markSaltConsumed(userSalt: Hex, consumedTxHash: Hex): Promise<void> {
    await this.db
      .update(preminedSalts)
      .set({ consumedTxHash: consumedTxHash.toLowerCase() })
      .where(eq(preminedSalts.userSalt, userSalt.toLowerCase()));
  }

  async deleteSalt(userSalt: Hex): Promise<void> {
    await this.db.delete(preminedSalts).where(eq(preminedSalts.userSalt, userSalt.toLowerCase()));
  }

  async getSaltPoolStats(nowSeconds: number): Promise<SaltPoolStats> {
    const reclaimCutoff = nowSeconds - SALT_RECLAIM_BUFFER_SECONDS;
    const isLaunchedSql = sql`EXISTS (SELECT 1 FROM ${tokens} WHERE lower(${tokens.address}) = lower(${preminedSalts.predictedAddress}))`;
    const [row] = await this.db
      .select({
        consumed: sql<number>`count(*) filter (where ${preminedSalts.consumedTxHash} is not null or ${isLaunchedSql})::int`,
        reserved: sql<number>`count(*) filter (where ${preminedSalts.consumedTxHash} is null and not ${isLaunchedSql} and ${preminedSalts.reservationExpiresAt} is not null and ${preminedSalts.reservationExpiresAt} >= ${reclaimCutoff})::int`,
        available: sql<number>`count(*) filter (where ${preminedSalts.consumedTxHash} is null and not ${isLaunchedSql} and (${preminedSalts.reservationExpiresAt} is null or ${preminedSalts.reservationExpiresAt} < ${reclaimCutoff}))::int`,
      })
      .from(preminedSalts);

    return {
      available: row?.available ?? 0,
      reserved: row?.reserved ?? 0,
      consumed: row?.consumed ?? 0,
      suffix: '901d',
    };
  }

  async getFillerFillStats(windowStartTimestamp: number): Promise<ReadonlyMap<Address, FillerFillStats>> {
    const rows = await this.db
      .select({
        rewardAsset: fillerFills.rewardAsset,
        count: sql<number>`count(*)::int`,
        totalRewardOut: sql<string>`coalesce(sum(${fillerFills.rewardOut}), 0)::text`,
      })
      .from(fillerFills)
      .where(gte(fillerFills.blockTimestamp, windowStartTimestamp))
      .groupBy(fillerFills.rewardAsset);

    const stats = new Map<Address, { count: number; totalRewardOut: bigint }>();
    for (const row of rows) {
      const addr = getAddress(row.rewardAsset);
      const prev = stats.get(addr) ?? { count: 0, totalRewardOut: 0n };
      stats.set(addr, {
        count: prev.count + Number(row.count),
        totalRewardOut: prev.totalRewardOut + BigInt(row.totalRewardOut),
      });
    }
    return stats;
  }

  async listRecentSwaps(limit: number = 25): Promise<readonly RecentGlobalSwapItem[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = await this.db
      .select({
        swap: swaps,
        marketCapUsd: tokens.marketCapUsd,
        volume24hUsd: tokens.volume24hUsd,
      })
      .from(swaps)
      .leftJoin(tokens, eq(swaps.tokenAddress, tokens.address))
      .orderBy(desc(swaps.blockNumber), desc(swaps.logIndex))
      .limit(safeLimit);

    return rows.map(({ swap, marketCapUsd, volume24hUsd }) => ({
      id: swap.id,
      token: getAddress(swap.tokenAddress),
      blockNumber: Number(swap.blockNumber),
      logIndex: swap.logIndex,
      blockTimestamp: swap.blockTimestamp,
      txHash: swap.txHash as Hex,
      trader: getAddress(swap.trader),
      referrer: swap.referrer ? getAddress(swap.referrer) : null,
      isBuy: swap.isBuy,
      amountToken: swap.amountToken,
      amountQuote: swap.amountQuote,
      priceQuote: normalizeDecimalString(swap.priceQuote),
      priceUsd: normalizeDecimalString(swap.priceUsd),
      volumeUsd: normalizeDecimalString(swap.volumeUsd),
      protocolFee: swap.protocolFee,
      creatorFee: swap.creatorFee,
      referrerFee: swap.referrerFee,
      effectiveFeeBps: swap.effectiveFeeBps,
      ...(marketCapUsd !== null ? { marketCapUsd: normalizeDecimalString(marketCapUsd) } : {}),
      ...(volume24hUsd !== null ? { volume24hUsd: normalizeDecimalString(volume24hUsd) } : {}),
    }));
  }

  async listRecentDividendConversions(limit: number = 25): Promise<readonly RecentDividendConversion[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = await this.db
      .select()
      .from(dividendConversions)
      .orderBy(desc(dividendConversions.blockNumber), desc(dividendConversions.id))
      .limit(safeLimit);

    return rows.map((row) => ({
      id: row.id,
      token: getAddress(row.tokenAddress),
      blockNumber: Number(row.blockNumber),
      blockTimestamp: row.blockTimestamp,
      quoteAsset: getAddress(row.quoteAsset),
      rewardAsset: getAddress(row.rewardAsset),
      quoteSpent: row.quoteSpent,
      rewardReceived: row.rewardReceived,
      amountUsd: normalizeDecimalString(row.amountUsd),
      viaFiller: row.viaFiller,
      isEmergency: row.isEmergency,
      txHash: row.txHash as Hex,
    }));
  }

  async listRecentClaims(query: ClaimsQuery = {}): Promise<readonly ClaimEventItem[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 30)));
    const claimKinds = [
      'DividendClaimed',
      'SocialFeeClaimed',
      'ReferralClaimed',
      'PrizeClaimed',
      'TeamFeesClaimed',
    ];
    const conditions: SQL[] = [inArray(indexedEvents.kind, claimKinds)];
    if (query.token) {
      conditions.push(eq(indexedEvents.tokenAddress, getAddress(query.token)));
    }

    const fetchCap = query.account ? Math.min(500, safeLimit * 10) : safeLimit;
    const rows = await this.db
      .select()
      .from(indexedEvents)
      .where(and(...conditions))
      .orderBy(desc(indexedEvents.blockNumber), desc(indexedEvents.logIndex))
      .limit(fetchCap);

    const targetAccount = query.account ? getAddress(query.account).toLowerCase() : null;
    const items: ClaimEventItem[] = [];
    for (const row of rows) {
      const normalized = parseClaimFromIndexedEventRow(row);
      if (!normalized) continue;
      if (targetAccount && normalized.account.toLowerCase() !== targetAccount) continue;
      items.push(normalized);
      if (items.length >= safeLimit) break;
    }
    return items;
  }

  async getTokenCtoMeta(address: Address): Promise<TokenCtoMeta | null> {
    const normalized = getAddress(address);
    const [row] = await this.db
      .select({
        address: tokens.address,
        deployment: tokens.deployment,
        creator: tokens.creator,
        vaultMode: tokens.vaultMode,
        launchedAt: tokens.launchedAt,
      })
      .from(tokens)
      .where(eq(tokens.address, normalized))
      .limit(1);
    if (!row) return null;
    return {
      address: getAddress(row.address),
      deployment: row.deployment,
      creator: getAddress(row.creator),
      vaultMode: row.vaultMode,
      launchedAt: Number(row.launchedAt),
    };
  }

  async hasActiveCtoApplication(tokenAddress: Address, applicant: Address): Promise<boolean> {
    const [row] = await this.db
      .select({ id: ctoApplications.id })
      .from(ctoApplications)
      .where(
        and(
          eq(ctoApplications.tokenAddress, tokenAddress.toLowerCase()),
          eq(ctoApplications.applicant, applicant.toLowerCase()),
          inArray(ctoApplications.status, ['pending', 'proposed']),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async createCtoApplication(record: CtoApplicationRecord): Promise<boolean> {
    const tokenLower = record.tokenAddress.toLowerCase();
    const applicantLower = record.applicant.toLowerCase();
    const lockKey = `cto_app:${tokenLower}:${applicantLower}`;

    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
      const [existing] = await tx
        .select({ id: ctoApplications.id })
        .from(ctoApplications)
        .where(
          and(
            eq(ctoApplications.tokenAddress, tokenLower),
            eq(ctoApplications.applicant, applicantLower),
            inArray(ctoApplications.status, ['pending', 'proposed']),
          ),
        )
        .limit(1);
      if (existing) {
        return false;
      }

      await tx.insert(ctoApplications).values({
        id: record.id,
        tokenAddress: tokenLower,
        applicant: applicantLower,
        status: record.status,
        reason: record.reason,
        proofUrl: record.proofUrl,
        xUrl: record.xUrl,
        websiteUrl: record.websiteUrl,
        telegramUrl: record.telegramUrl,
        proposedSplitsJson: JSON.stringify(
          record.proposedSplits.map((split) => ({
            account: getAddress(split.account),
            bps: split.bps,
          })),
        ),
        creatorBalanceWei: record.creatorBalanceWei,
        applicantBalanceWei: record.applicantBalanceWei,
        reviewNote: record.reviewNote,
        proposeTxHash: record.proposeTxHash ? record.proposeTxHash.toLowerCase() : null,
        executeTxHash: record.executeTxHash ? record.executeTxHash.toLowerCase() : null,
        executableAt: record.executableAt,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
      return true;
    });
  }

  async getCtoApplicationById(id: string): Promise<CtoApplicationRecord | null> {
    const [row] = await this.db
      .select()
      .from(ctoApplications)
      .where(eq(ctoApplications.id, id))
      .limit(1);
    return row ? mapCtoApplicationRow(row) : null;
  }

  async listCtoApplications(query: CtoApplicationListQuery): Promise<CtoApplicationPageResult> {
    const allowedDeployments = query.allowedDeployments ?? this.ctx.ctoDeploymentIds;
    if (allowedDeployments !== null && allowedDeployments.length === 0) {
      if (query.cursor !== undefined) {
        decodeCtoCursor(query.cursor);
      }
      return { items: [], nextCursor: null };
    }

    const conditions: SQL[] = [];
    if (query.token) {
      conditions.push(eq(ctoApplications.tokenAddress, query.token.toLowerCase()));
    }
    if (query.status) {
      conditions.push(eq(ctoApplications.status, query.status));
    }
    if (query.applicant) {
      conditions.push(eq(ctoApplications.applicant, query.applicant.toLowerCase()));
    }
    if (query.cursor !== undefined) {
      const cursor = decodeCtoCursor(query.cursor);
      conditions.push(
        or(
          lt(ctoApplications.createdAt, cursor.createdAt),
          and(eq(ctoApplications.createdAt, cursor.createdAt), lt(ctoApplications.id, cursor.id)),
        )!,
      );
    }

    let rows: schema.CtoApplicationRow[];
    if (allowedDeployments !== null) {
      conditions.push(inArray(tokens.deployment, [...allowedDeployments]));
      const joined = await this.db
        .select({ app: ctoApplications })
        .from(ctoApplications)
        .innerJoin(tokens, sql`lower(${tokens.address}) = ${ctoApplications.tokenAddress}`)
        .where(and(...conditions))
        .orderBy(desc(ctoApplications.createdAt), desc(ctoApplications.id))
        .limit(query.limit + 1);
      rows = joined.map((entry) => entry.app);
    } else {
      const baseQuery = this.db.select().from(ctoApplications);
      const filtered = conditions.length > 0 ? baseQuery.where(and(...conditions)) : baseQuery;
      rows = await filtered
        .orderBy(desc(ctoApplications.createdAt), desc(ctoApplications.id))
        .limit(query.limit + 1);
    }

    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map(mapCtoApplicationRow);
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: hasMore && last ? encodeCtoCursor(last) : null,
    };
  }

  async rejectCtoApplication(
    id: string,
    reviewNote: string | null,
    updatedAt: number,
  ): Promise<CtoApplicationRecord | null> {
    const [updated] = await this.db
      .update(ctoApplications)
      .set({
        status: 'rejected',
        reviewNote,
        updatedAt,
      })
      .where(and(eq(ctoApplications.id, id), eq(ctoApplications.status, 'pending')))
      .returning();
    return updated ? mapCtoApplicationRow(updated) : null;
  }

  private async enrichPredictMarkets(
    marketRows: readonly schema.PredictMarketRow[],
  ): Promise<EnrichedPredictMarketSummary[]> {
    if (marketRows.length === 0) return [];

    const tokenAddrList: Address[] = [];
    const marketKeys: string[] = [];
    for (const row of marketRows) {
      marketKeys.push(row.id);
      tokenAddrList.push(getAddress(row.tokenA));
      if (row.tokenB) {
        tokenAddrList.push(getAddress(row.tokenB));
      }
    }
    const uniqueTokenAddrs = dedupeAddresses(tokenAddrList);

    const [tokenRows, bettorCountRows, { ctx: liveCtx }] = await Promise.all([
      uniqueTokenAddrs.length > 0
        ? this.db
            .select({
              token: tokens,
              imageSha256: tokenImages.sha256,
            })
            .from(tokens)
            .leftJoin(tokenImages, eq(tokens.address, tokenImages.tokenAddress))
            .where(inArray(tokens.address, uniqueTokenAddrs))
        : Promise.resolve([]),
      this.db
        .select({
          marketKey: predictBets.marketKey,
          bettorCount: sql<number>`count(distinct lower(${predictBets.bettor}))::int`,
        })
        .from(predictBets)
        .where(inArray(predictBets.marketKey, marketKeys))
        .groupBy(predictBets.marketKey),
      this.resolveLivePriceContext(),
    ]);

    const tokenMetaMap = new Map<Address, PredictTokenMeta>();
    for (const entry of tokenRows) {
      tokenMetaMap.set(
        getAddress(entry.token.address),
        extractPredictTokenMeta(entry.token, entry.imageSha256, liveCtx.quoteUsdPrices),
      );
    }

    const bettorCounts = new Map<string, number>();
    for (const entry of bettorCountRows) {
      bettorCounts.set(entry.marketKey, Number(entry.bettorCount));
    }

    return marketRows.map((row) =>
      mapPredictMarketSummary(row, tokenMetaMap, bettorCounts.get(row.id) ?? 0),
    );
  }

  async listPredictMarkets(query: PredictMarketListQuery): Promise<readonly EnrichedPredictMarketSummary[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(query.limit)));
    const conditions: SQL[] = [];

    if (query.token) {
      const tokenLower = getAddress(query.token).toLowerCase();
      conditions.push(
        or(
          eq(sql<string>`lower(${predictMarkets.tokenA})`, tokenLower),
          eq(sql<string>`lower(${predictMarkets.tokenB})`, tokenLower),
        )!,
      );
    }
    if (query.kind === 'milestone') {
      conditions.push(eq(predictMarkets.kind, PREDICT_MARKET_KIND.MILESTONE));
    } else if (query.kind === 'deathmatch') {
      conditions.push(eq(predictMarkets.kind, PREDICT_MARKET_KIND.DEATHMATCH));
    }
    if (query.status === 'active') {
      conditions.push(eq(predictMarkets.outcome, PREDICT_OUTCOME.UNRESOLVED));
    } else if (query.status === 'resolved') {
      conditions.push(ne(predictMarkets.outcome, PREDICT_OUTCOME.UNRESOLVED));
    }
    if (query.deployment) {
      conditions.push(eq(predictMarkets.deployment, query.deployment));
    }

    const activeFirstSql = sql<number>`CASE WHEN ${predictMarkets.outcome} = 0 THEN 0 ELSE 1 END`;
    const baseQuery = this.db.select().from(predictMarkets);
    const filtered = conditions.length > 0 ? baseQuery.where(and(...conditions)) : baseQuery;
    const rows = await filtered
      .orderBy(asc(activeFirstSql), desc(predictMarkets.createdBlock), desc(predictMarkets.marketId), asc(predictMarkets.deployment))
      .limit(safeLimit);

    return this.enrichPredictMarkets(rows);
  }

  async getPredictMarketDetail(marketKey: string): Promise<PredictMarketDetailResult | null> {
    const [marketRow] = await this.db
      .select()
      .from(predictMarkets)
      .where(eq(predictMarkets.id, marketKey))
      .limit(1);
    if (!marketRow) return null;

    const [enrichedMarkets, betRows, checkpointRows] = await Promise.all([
      this.enrichPredictMarkets([marketRow]),
      this.db
        .select()
        .from(predictBets)
        .where(eq(predictBets.marketKey, marketKey))
        .orderBy(desc(predictBets.blockNumber), desc(predictBets.logIndex))
        .limit(50),
      this.db
        .select()
        .from(predictCheckpoints)
        .where(eq(predictCheckpoints.marketKey, marketKey))
        .orderBy(asc(predictCheckpoints.blockNumber), asc(predictCheckpoints.logIndex))
        .limit(500),
    ]);

    return {
      market: enrichedMarkets[0]!,
      recentBets: betRows.map(mapPredictBetRow),
      checkpoints: checkpointRows.map(mapPredictCheckpointRow),
    };
  }

  async listUserPredictPositions(
    account: Address,
    deployment?: string,
  ): Promise<readonly ApiPredictUserPosition[]> {
    const normalizedAccount = getAddress(account);
    const accountLower = normalizedAccount.toLowerCase();

    const betConditions: SQL[] = [eq(sql<string>`lower(${predictBets.bettor})`, accountLower)];
    if (deployment) {
      betConditions.push(eq(predictBets.deployment, deployment));
    }

    const aggRows = await this.db
      .select({
        marketKey: predictBets.marketKey,
        yesStakeKntq: sql<string>`coalesce(sum(CASE WHEN ${predictBets.side} = ${PREDICT_SIDE.YES} THEN ${predictBets.amountKntq} ELSE 0 END), 0)::text`,
        noStakeKntq: sql<string>`coalesce(sum(CASE WHEN ${predictBets.side} = ${PREDICT_SIDE.NO} THEN ${predictBets.amountKntq} ELSE 0 END), 0)::text`,
      })
      .from(predictBets)
      .where(and(...betConditions))
      .groupBy(predictBets.marketKey);

    if (aggRows.length === 0) return [];

    const marketKeys = aggRows.map((row) => row.marketKey);
    const [marketRows, claimRows] = await Promise.all([
      this.db.select().from(predictMarkets).where(inArray(predictMarkets.id, marketKeys)),
      this.db
        .select()
        .from(predictClaims)
        .where(
          and(
            inArray(predictClaims.marketKey, marketKeys),
            eq(sql<string>`lower(${predictClaims.claimer})`, accountLower),
          ),
        ),
    ]);

    const marketByKey = new Map<string, schema.PredictMarketRow>(
      marketRows.map((row) => [row.id, row]),
    );
    const claimByKey = new Map<string, schema.PredictClaimRow>(
      claimRows.map((row) => [row.marketKey, row]),
    );

    const positions: Array<{ readonly pos: ApiPredictUserPosition; readonly createdBlock: bigint; readonly marketId: bigint }> = [];
    for (const agg of aggRows) {
      const market = marketByKey.get(agg.marketKey);
      if (!market) continue;
      positions.push({
        pos: computeUserPredictPosition({
          market,
          account: normalizedAccount,
          yesStakeKntq: agg.yesStakeKntq,
          noStakeKntq: agg.noStakeKntq,
          claim: claimByKey.get(agg.marketKey),
        }),
        createdBlock: market.createdBlock,
        marketId: market.marketId,
      });
    }

    return sortUserPredictPositions(positions);
  }

  async listRecentPredictEvents(limit: number = 50): Promise<RecentPredictEventsResult> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const [betRows, checkpointRows, resolvedRows] = await Promise.all([
      this.db
        .select({
          bet: predictBets,
          yesPoolKntq: predictMarkets.yesPoolKntq,
          noPoolKntq: predictMarkets.noPoolKntq,
        })
        .from(predictBets)
        .leftJoin(predictMarkets, eq(predictBets.marketKey, predictMarkets.id))
        .orderBy(desc(predictBets.blockNumber), desc(predictBets.logIndex))
        .limit(safeLimit),
      this.db
        .select()
        .from(predictCheckpoints)
        .orderBy(desc(predictCheckpoints.blockNumber), desc(predictCheckpoints.logIndex))
        .limit(safeLimit),
      this.db
        .select()
        .from(predictMarkets)
        .where(ne(predictMarkets.outcome, PREDICT_OUTCOME.UNRESOLVED))
        .orderBy(desc(predictMarkets.resolvedBlock), desc(predictMarkets.marketId))
        .limit(safeLimit),
    ]);

    return {
      bets: betRows.map(({ bet, yesPoolKntq, noPoolKntq }) =>
        mapPredictBetBroadcast(bet, yesPoolKntq ?? '0', noPoolKntq ?? '0'),
      ),
      checkpoints: checkpointRows.map(mapPredictCheckpointBroadcast),
      resolutions: resolvedRows
        .map(mapPredictResolvedBroadcast)
        .filter((item): item is PredictResolvedBroadcastInput => item !== null),
    };
  }

  async listAlphaVaults(query: AlphaVaultListQuery): Promise<AlphaVaultListResponse> {
    const nowSec = query.nowSeconds ?? this.nowSeconds();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(query.limit)));
    const safeOffset = Math.max(0, Math.floor(query.offset));
    const typeFilter = query.type ?? 'all';
    const sortOrder = query.sort ?? 'roi';

    const vaultRows = query.deployment
      ? await this.db.select().from(alphaVaults).where(eq(alphaVaults.deployment, query.deployment))
      : await this.db.select().from(alphaVaults);

    if (vaultRows.length === 0) {
      return {
        vaults: [],
        kpi: computeHumansVsAiKpi([]),
        total: 0,
      };
    }

    const cutoff7d = nowSec - ALPHA_VAULT_SEVEN_DAYS_SEC;
    const recentConditions: SQL[] = [gte(alphaVaultSnapshots.timestamp, cutoff7d)];
    const baselineConditions: SQL[] = [lte(alphaVaultSnapshots.timestamp, cutoff7d)];
    if (query.deployment) {
      recentConditions.push(eq(alphaVaultSnapshots.deployment, query.deployment));
      baselineConditions.push(eq(alphaVaultSnapshots.deployment, query.deployment));
    }

    const [recentSnapshotRows, baselineSnapshotRows] = await Promise.all([
      this.db
        .select()
        .from(alphaVaultSnapshots)
        .where(and(...recentConditions))
        .orderBy(asc(alphaVaultSnapshots.blockNumber), asc(alphaVaultSnapshots.logIndex)),
      this.db
        .selectDistinctOn([alphaVaultSnapshots.deployment, alphaVaultSnapshots.vaultAddress])
        .from(alphaVaultSnapshots)
        .where(and(...baselineConditions))
        .orderBy(
          asc(alphaVaultSnapshots.deployment),
          asc(alphaVaultSnapshots.vaultAddress),
          desc(alphaVaultSnapshots.blockNumber),
          desc(alphaVaultSnapshots.logIndex),
        ),
    ]);

    const snapshotsByVault = groupAlphaVaultSnapshots(recentSnapshotRows);
    const baselineByVault = new Map<string, schema.AlphaVaultSnapshotRow>();
    for (const snap of baselineSnapshotRows) {
      baselineByVault.set(alphaVaultKey(snap.deployment, snap.vaultAddress), snap);
    }

    const allSummaries = vaultRows.map((row) => {
      const key = alphaVaultKey(row.deployment, row.address);
      return computeAlphaVaultSummary(
        row,
        snapshotsByVault.get(key) ?? [],
        nowSec,
        baselineByVault.get(key) ?? null,
      );
    });

    const kpi = computeHumansVsAiKpi(allSummaries);
    const filtered = filterAlphaVaultSummaries(allSummaries, typeFilter);
    const sorted = sortAlphaVaultSummaries(filtered, sortOrder);

    return {
      vaults: sorted.slice(safeOffset, safeOffset + safeLimit),
      kpi,
      total: sorted.length,
    };
  }

  async getAlphaVaultDetail(
    address: Address,
    options: AlphaVaultDetailOptions = {},
  ): Promise<AlphaVaultDetailResponse | null> {
    const nowSec = options.nowSeconds ?? this.nowSeconds();
    const normalized = getAddress(address);
    const addressLower = normalized.toLowerCase();

    const vaultConditions: SQL[] = [eq(sql<string>`lower(${alphaVaults.address})`, addressLower)];
    if (options.deployment) {
      vaultConditions.push(eq(alphaVaults.deployment, options.deployment));
    }

    const matchedVaults = await this.db
      .select()
      .from(alphaVaults)
      .where(and(...vaultConditions))
      .orderBy(desc(alphaVaults.updatedBlock));

    const vaultRow = pickAlphaVaultRow(matchedVaults);
    if (!vaultRow) return null;

    const [positionRows, tradeRows, recentSnapshotsDesc] = await Promise.all([
      this.db
        .select()
        .from(alphaVaultPositions)
        .where(
          and(
            eq(alphaVaultPositions.deployment, vaultRow.deployment),
            eq(alphaVaultPositions.vaultAddress, vaultRow.address),
          ),
        ),
      this.db
        .select()
        .from(alphaVaultTrades)
        .where(
          and(
            eq(alphaVaultTrades.deployment, vaultRow.deployment),
            eq(alphaVaultTrades.vaultAddress, vaultRow.address),
          ),
        )
        .orderBy(desc(alphaVaultTrades.blockNumber), desc(alphaVaultTrades.logIndex))
        .limit(50),
      this.db
        .select()
        .from(alphaVaultSnapshots)
        .where(
          and(
            eq(alphaVaultSnapshots.deployment, vaultRow.deployment),
            eq(alphaVaultSnapshots.vaultAddress, vaultRow.address),
          ),
        )
        .orderBy(desc(alphaVaultSnapshots.blockNumber), desc(alphaVaultSnapshots.logIndex))
        .limit(ALPHA_VAULT_DETAIL_SNAPSHOT_LIMIT),
    ]);

    const snapshotRows = [...recentSnapshotsDesc].reverse();
    const cutoff7d = nowSec - ALPHA_VAULT_SEVEN_DAYS_SEC;
    let baselineSnapshot: schema.AlphaVaultSnapshotRow | null = null;
    const earliestLoaded = snapshotRows[0];
    if (!earliestLoaded || Number(earliestLoaded.timestamp) > cutoff7d) {
      const [priorRow] = await this.db
        .select()
        .from(alphaVaultSnapshots)
        .where(
          and(
            eq(alphaVaultSnapshots.deployment, vaultRow.deployment),
            eq(alphaVaultSnapshots.vaultAddress, vaultRow.address),
            lte(alphaVaultSnapshots.timestamp, cutoff7d),
          ),
        )
        .orderBy(desc(alphaVaultSnapshots.blockNumber), desc(alphaVaultSnapshots.logIndex))
        .limit(1);
      baselineSnapshot = priorRow ?? null;
    }

    const tokenAddrLowers = new Set<string>();
    for (const pos of positionRows) tokenAddrLowers.add(pos.token.toLowerCase());
    for (const trade of tradeRows) tokenAddrLowers.add(trade.token.toLowerCase());

    const tokenMetaMap = new Map<string, { readonly symbol: string; readonly name: string }>();
    if (tokenAddrLowers.size > 0) {
      const tokenRows = await this.db
        .select({
          address: tokens.address,
          symbol: tokens.symbol,
          name: tokens.name,
        })
        .from(tokens)
        .where(inArray(sql<string>`lower(${tokens.address})`, [...tokenAddrLowers]));
      for (const t of tokenRows) {
        tokenMetaMap.set(t.address.toLowerCase(), { symbol: t.symbol, name: t.name });
      }
    }

    return buildAlphaVaultDetailResponse(
      vaultRow,
      positionRows,
      tradeRows,
      snapshotRows,
      tokenMetaMap,
      nowSec,
      baselineSnapshot,
    );
  }

  async getAlphaVaultUserPositions(
    account: Address,
    options: AlphaVaultUserOptions = {},
  ): Promise<AlphaVaultUserResponse> {
    const nowSec = options.nowSeconds ?? this.nowSeconds();
    const normalized = getAddress(account);
    const accountLower = normalized.toLowerCase();

    const reqConditions: SQL[] = [eq(sql<string>`lower(${alphaVaultRequests.account})`, accountLower)];
    const mgrConditions: SQL[] = [eq(sql<string>`lower(${alphaVaults.manager})`, accountLower)];
    if (options.deployment) {
      reqConditions.push(eq(alphaVaultRequests.deployment, options.deployment));
      mgrConditions.push(eq(alphaVaults.deployment, options.deployment));
    }

    const [requestRows, managedVaultRows] = await Promise.all([
      this.db.select().from(alphaVaultRequests).where(and(...reqConditions)),
      this.db.select().from(alphaVaults).where(and(...mgrConditions)),
    ]);

    const vaultMap = new Map<string, schema.AlphaVaultRow>();
    for (const v of managedVaultRows) {
      vaultMap.set(alphaVaultKey(v.deployment, v.address), v);
    }

    const missingVaultAddrs = new Set<string>();
    for (const req of requestRows) {
      const key = alphaVaultKey(req.deployment, req.vaultAddress);
      if (!vaultMap.has(key)) {
        missingVaultAddrs.add(req.vaultAddress.toLowerCase());
      }
    }

    if (missingVaultAddrs.size > 0) {
      const extraConditions: SQL[] = [
        inArray(sql<string>`lower(${alphaVaults.address})`, [...missingVaultAddrs]),
      ];
      if (options.deployment) {
        extraConditions.push(eq(alphaVaults.deployment, options.deployment));
      }
      const extraVaults = await this.db
        .select()
        .from(alphaVaults)
        .where(and(...extraConditions));
      for (const v of extraVaults) {
        vaultMap.set(alphaVaultKey(v.deployment, v.address), v);
      }
    }

    return buildAlphaVaultUserResponse(normalized, [...vaultMap.values()], requestRows, nowSec);
  }

  async listRecentAlphaVaultEvents(
    sinceBlock?: number,
    limit: number = 200,
  ): Promise<readonly AlphaVaultWsEventRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const vaultEventKinds = ['EpochSettled', 'OperatorPausedByDrawdown'];

    const tradeRowsPromise =
      sinceBlock !== undefined
        ? this.db
            .select()
            .from(alphaVaultTrades)
            .where(gt(alphaVaultTrades.blockNumber, BigInt(sinceBlock)))
            .orderBy(desc(alphaVaultTrades.blockNumber), desc(alphaVaultTrades.logIndex))
            .limit(safeLimit)
        : this.db
            .select()
            .from(alphaVaultTrades)
            .orderBy(desc(alphaVaultTrades.blockNumber), desc(alphaVaultTrades.logIndex))
            .limit(safeLimit);

    const indexedEventRowsPromise =
      sinceBlock !== undefined
        ? this.db
            .select()
            .from(indexedEvents)
            .where(
              and(
                inArray(indexedEvents.kind, vaultEventKinds),
                gt(indexedEvents.blockNumber, BigInt(sinceBlock)),
              ),
            )
            .orderBy(desc(indexedEvents.blockNumber), desc(indexedEvents.logIndex))
            .limit(safeLimit)
        : this.db
            .select()
            .from(indexedEvents)
            .where(inArray(indexedEvents.kind, vaultEventKinds))
            .orderBy(desc(indexedEvents.blockNumber), desc(indexedEvents.logIndex))
            .limit(safeLimit);

    const [tradeRows, eventRows] = await Promise.all([tradeRowsPromise, indexedEventRowsPromise]);

    const tokenLowers = new Set<string>(tradeRows.map((t) => t.token.toLowerCase()));
    const symbolMap = new Map<string, string>();
    if (tokenLowers.size > 0) {
      const tokenRows = await this.db
        .select({ address: tokens.address, symbol: tokens.symbol })
        .from(tokens)
        .where(inArray(sql<string>`lower(${tokens.address})`, [...tokenLowers]));
      for (const t of tokenRows) {
        symbolMap.set(t.address.toLowerCase(), t.symbol);
      }
    }

    return mergeAlphaVaultWsEvents(tradeRows, eventRows, symbolMap, safeLimit);
  }
}

function mapSaltRow(row: schema.PreminedSaltRow): ReservedSaltRecord {
  return {
    userSalt: row.userSalt.toLowerCase() as Hex,
    predictedAddress: getAddress(row.predictedAddress),
    creatorAddress: row.creatorAddress ? getAddress(row.creatorAddress) : null,
    reservedAt: row.reservedAt,
    reservationExpiresAt: row.reservationExpiresAt,
    consumedTxHash: row.consumedTxHash ? (row.consumedTxHash.toLowerCase() as Hex) : null,
    createdAt: row.createdAt,
  };
}

export interface InMemoryArenaSeed {
  readonly epoch: number;
  readonly potHype: string;
  readonly finalized: boolean;
  readonly leadingToken: Address | null;
  readonly leadingTokenScore: string;
  readonly winnerToken: Address | null;
  readonly challengeWindowEnd?: string;
  readonly tokens: readonly RawArenaTokenRow[];
  readonly referrers: readonly RawArenaReferrerRow[];
}

export interface InMemoryXVaultSeed {
  readonly deployment?: string;
  readonly handleHash: Hex;
  readonly xHandle: string | null;
  readonly boundWallet: Address | null;
  readonly boundXUserId: string | null;
  readonly tokenAddress: Address;
  readonly quoteAsset: Address;
  readonly unclaimedAmount: string;
  readonly firstAccruedAt: number;
  readonly expiresAt: number;
}

/** Deterministic in-memory `PourApiRepository` matching `PostgresApiRepository` semantics 1:1. */
export class InMemoryApiRepository implements PourApiRepository {
  readonly tokensMap = new Map<Address, schema.TokenRow>();
  readonly swapsByToken = new Map<Address, TokenSwapItem[]>();
  readonly conversionsByToken = new Map<Address, TokenDividendItem[]>();
  readonly candlesByToken = new Map<Address, Candle1m[]>();
  readonly imagesByToken = new Map<Address, StoredTokenImage>();
  readonly metadataByToken = new Map<Address, TokenMetadata>();
  readonly arenaEpochs = new Map<number, InMemoryArenaSeed>();
  readonly xVaults: InMemoryXVaultSeed[] = [];
  readonly salts = new Map<string, ReservedSaltRecord>();
  readonly fillerFills: Array<{
    readonly rewardAsset: Address;
    readonly rewardOut: bigint;
    readonly blockTimestamp: number;
  }> = [];
  readonly claimEvents: ClaimEventItem[] = [];
  readonly ctoApplicationsMap = new Map<string, schema.CtoApplicationRow>();
  readonly predictMarketsMap = new Map<string, schema.PredictMarketRow>();
  readonly predictBetsMap = new Map<string, schema.PredictBetRow>();
  readonly predictCheckpointsMap = new Map<string, schema.PredictCheckpointRow>();
  readonly predictClaimsMap = new Map<string, schema.PredictClaimRow>();
  readonly alphaVaultsMap = new Map<string, schema.AlphaVaultRow>();
  readonly alphaVaultPositionsList: schema.AlphaVaultPositionRow[] = [];
  readonly alphaVaultTradesList: schema.AlphaVaultTradeRow[] = [];
  readonly alphaVaultRequestsList: schema.AlphaVaultRequestRow[] = [];
  readonly alphaVaultSnapshotsList: schema.AlphaVaultSnapshotRow[] = [];
  readonly alphaVaultIndexedEventsList: schema.IndexedEventRow[] = [];
  readonly deploymentHealthMap = new Map<string, DeploymentHealth>();

  dbDown = false;
  freshnessState: FreshnessState = 'live';
  indexedBlock = 0;
  totalPourBurnedWei = '0';
  totalLaunchesOverride: number | null = null;
  stateUpdatedAt: number | null = null;

  private readonly ctx: NormalizedRepoContext;

  constructor(options: RepositoryOptions = {}) {
    this.ctx = createRepoContext(options);
  }

  private nowSeconds(): number {
    return this.ctx.now ? this.ctx.now() : Math.floor(Date.now() / 1000);
  }

  seedToken(input: Partial<schema.TokenRow> & Pick<schema.TokenRow, 'address' | 'poolId' | 'name' | 'symbol'>): void {
    const address = getAddress(input.address);
    const quoteAsset = getAddress(input.quoteAsset ?? zeroAddress);
    const dividendRewardAsset = getAddress(input.dividendRewardAsset ?? zeroAddress);
    const row: schema.TokenRow = {
      address,
      deployment: input.deployment ?? DEFAULT_DEPLOYMENT_ID,
      poolId: input.poolId.toLowerCase(),
      name: input.name,
      symbol: input.symbol,
      creator: getAddress(input.creator ?? '0x8888888888888888888888888888888888888888'),
      quoteAsset,
      vaultMode: input.vaultMode ?? 0,
      dividendRewardAsset,
      xHandleHash: (input.xHandleHash ?? `0x${'00'.repeat(32)}`).toLowerCase(),
      xHandle: input.xHandle ?? null,
      isCto: input.isCto ?? false,
      ctoOriginAddress: input.ctoOriginAddress ? getAddress(input.ctoOriginAddress) : null,
      totalFeeBps: input.totalFeeBps ?? 200,
      feeLocked: input.feeLocked ?? false,
      antiSniperEnabled: input.antiSniperEnabled ?? false,
      tokenIsCurrency0: input.tokenIsCurrency0 ?? BigInt(address) < BigInt(quoteAsset),
      launchedAt: input.launchedAt ?? 1_700_000_000,
      launchBlock: input.launchBlock ?? 1n,
      launchTxHash: (input.launchTxHash ?? `0x${'11'.repeat(32)}`).toLowerCase(),
      devTokensOut: input.devTokensOut ?? '0',
      sqrtPriceX96: input.sqrtPriceX96 ?? '0',
      currentTick: input.currentTick ?? 0,
      priceQuote: input.priceQuote ?? '0',
      priceUsd: input.priceUsd ?? '0',
      marketCapUsd: input.marketCapUsd ?? '0',
      volume24hUsd: input.volume24hUsd ?? '0',
      totalDividendsUsd: input.totalDividendsUsd ?? '0',
      totalBurnedTokens: input.totalBurnedTokens ?? '0',
      hasImage: input.hasImage ?? false,
      pendingCtoLead: input.pendingCtoLead ? getAddress(input.pendingCtoLead) : null,
      pendingCtoExecutableAt: input.pendingCtoExecutableAt ?? null,
      pendingCtoSplitsJson: input.pendingCtoSplitsJson ?? null,
      ctoVetoCooldownUntil: input.ctoVetoCooldownUntil ?? null,
    };
    this.tokensMap.set(address, row);
  }

  healthCheck(): Promise<HealthStatus> {
    if (this.dbDown) {
      return Promise.resolve({ ok: false, db: 'down', freshnessState: 'stale', indexedBlock: 0 });
    }
    return Promise.resolve({
      ok: true,
      db: 'up',
      freshnessState: this.freshnessState,
      indexedBlock: this.indexedBlock,
    });
  }

  getDeploymentHealth(deploymentIds: readonly string[]): Promise<Record<string, DeploymentHealth>> {
    const out: Record<string, DeploymentHealth> = {};
    if (this.dbDown) {
      for (const id of deploymentIds) {
        out[id] = { ok: false, freshnessState: 'stale', indexedBlock: 0, headBlock: 0 };
      }
      return Promise.resolve(out);
    }

    if (this.deploymentHealthMap.size === 0) {
      if (deploymentIds.length === 1) {
        out[deploymentIds[0]!] = {
          ok: this.freshnessState === 'live',
          freshnessState: this.freshnessState,
          indexedBlock: this.indexedBlock,
          headBlock: this.indexedBlock,
        };
        return Promise.resolve(out);
      }
      for (const id of deploymentIds) {
        out[id] = { ok: false, freshnessState: 'stale', indexedBlock: 0, headBlock: 0 };
      }
      return Promise.resolve(out);
    }

    for (const id of deploymentIds) {
      const entry = this.deploymentHealthMap.get(id);
      out[id] = entry
        ? { ...entry, ok: entry.ok && entry.freshnessState === 'live' }
        : { ok: false, freshnessState: 'stale', indexedBlock: 0, headBlock: 0 };
    }
    return Promise.resolve(out);
  }

  getCanonicalStats(): Promise<CanonicalStats> {
    return Promise.resolve().then(() => {
    const chainNow = this.ctx.now ? this.ctx.now() : (this.stateUpdatedAt ?? Math.floor(Date.now() / 1000));
    const activeEpoch = Math.floor(chainNow / Number(EPOCH_DURATION));
    const epochSeed = this.arenaEpochs.get(activeEpoch);

    let totalDividendsPaidUsd = '0';
    let totalVolume24hUsd = '0';
    for (const token of this.tokensMap.values()) {
      totalDividendsPaidUsd = addDecimals(totalDividendsPaidUsd, normalizeDecimalString(token.totalDividendsUsd));
      totalVolume24hUsd = addDecimals(totalVolume24hUsd, normalizeDecimalString(token.volume24hUsd));
    }

    let totalUnclaimedXUsd = '0';
    for (const vault of this.xVaults) {
      if (BigInt(vault.unclaimedAmount) > 0n) {
        totalUnclaimedXUsd = addDecimals(
          totalUnclaimedXUsd,
          computeUsdFromWei(vault.unclaimedAmount, vault.quoteAsset, this.ctx),
        );
      }
    }

    const dailyPotHype = epochSeed?.potHype ?? '0';
    const quoteUsdPrices: Record<Address, string> = {};
    for (const [addr, usd] of this.ctx.quoteUsdPrices.entries()) {
      quoteUsdPrices[addr] = usd;
    }
    return {
      dailyPotUsd: computeUsdFromWei(dailyPotHype, zeroAddress, this.ctx),
      dailyPotHype,
      totalUnclaimedXUsd: normalizeDecimalString(totalUnclaimedXUsd),
      totalDividendsPaidUsd: normalizeDecimalString(totalDividendsPaidUsd),
      totalPourBurned: formatDecimalFromBigInt(BigInt(this.totalPourBurnedWei), 18, 18),
      totalLaunches: this.totalLaunchesOverride ?? this.tokensMap.size,
      totalVolume24hUsd: normalizeDecimalString(totalVolume24hUsd),
      hypeUsdPrice: this.ctx.hypeUsdPrice,
      hypeUsdAsOf: this.ctx.hypeUsdAsOf ?? (this.ctx.hypeUsdPrice ? chainNow : null),
      quoteUsdPrices: Object.keys(quoteUsdPrices).length > 0 ? quoteUsdPrices : null,
      freshnessState: this.freshnessState,
      indexedBlock: this.indexedBlock,
    };
    });
  }

  private resolveInMemoryPrice24hRefUsd(normalized: Address): string | null {
    const nowSec = this.ctx.now ? this.ctx.now() : Math.floor(Date.now() / 1000);
    const cutoff24h = nowSec - 86_400;
    const candles = [...(this.candlesByToken.get(normalized) ?? [])].sort((a, b) => a.bucket - b.bucket);
    if (candles.length > 0) {
      let priorClose: string | null = null;
      for (const c of candles) {
        if (c.bucket <= cutoff24h) {
          priorClose = c.close;
        } else {
          break;
        }
      }
      return normalizeDecimalString(priorClose ?? candles[0]!.open);
    }
    const tokenSwaps = [...(this.swapsByToken.get(normalized) ?? [])].sort((a, b) =>
      a.blockNumber !== b.blockNumber ? a.blockNumber - b.blockNumber : a.logIndex - b.logIndex,
    );
    if (tokenSwaps.length > 0) {
      let priorPrice: string | null = null;
      for (const s of tokenSwaps) {
        if (s.blockTimestamp <= cutoff24h) {
          priorPrice = s.priceUsd;
        } else {
          break;
        }
      }
      return normalizeDecimalString(priorPrice ?? tokenSwaps[0]!.priceUsd);
    }
    return null;
  }

  listTokens(query: TokenListQuery): Promise<CursorPageResult<TokenSummary>> {
    return Promise.resolve().then(() => {
    const filterAddresses = resolveFilterAddresses(query.filter, this.ctx);
    const filterSet: ReadonlySet<string> | null = filterAddresses ? new Set<string>(filterAddresses) : null;
    if (filterSet && filterSet.size === 0) {
      if (query.cursor !== undefined) {
        decodeTokenCursor(query.cursor, query.sort);
      }
      return { items: [], nextCursor: null, hasMore: false, limit: query.limit };
    }

    const qLower = query.q?.trim().toLowerCase() ?? '';
    const decodedCursor = query.cursor !== undefined ? decodeTokenCursor(query.cursor, query.sort) : null;
    const allowedCtoDeployments =
      query.filter === 'cto' ? (query.allowedDeployments ?? this.ctx.ctoDeploymentIds) : null;
    const allowedCtoSet = allowedCtoDeployments !== null ? new Set(allowedCtoDeployments) : null;

    let summaries = [...this.tokensMap.values()].map((row) => {
      const normalized = getAddress(row.address);
      return mapTokenSummary(
        row,
        this.imagesByToken.get(normalized)?.sha256,
        this.resolveInMemoryPrice24hRefUsd(normalized),
        this.ctx.quoteUsdPrices,
      );
    });

    summaries = summaries.filter((token) => {
      if (filterSet) {
        if (!filterSet.has(token.dividendRewardAsset) && !filterSet.has(token.quoteAsset)) {
          return false;
        }
      } else if (query.filter === 'x-claimable') {
        if (token.vaultMode !== 1 && token.vaultMode !== 2) return false;
      } else if (query.filter === 'cto') {
        if (!token.isCto) return false;
        if (allowedCtoSet !== null && !allowedCtoSet.has(token.deployment ?? DEFAULT_DEPLOYMENT_ID)) {
          return false;
        }
      }

      if (qLower.length > 0) {
        const haystacks = [
          token.name.toLowerCase(),
          token.symbol.toLowerCase(),
          token.address.toLowerCase(),
          token.xHandle?.toLowerCase() ?? '',
        ];
        if (!haystacks.some((h) => h.includes(qLower))) {
          return false;
        }
      }

      if (decodedCursor && !matchesTokenCursor(token, decodedCursor)) {
        return false;
      }

      return true;
    });

    summaries.sort((a, b) => compareTokenRows(a, b, query.sort));

    const hasMore = summaries.length > query.limit;
    const items = summaries.slice(0, query.limit);
    const last = items[items.length - 1];

    return {
      items,
      nextCursor: hasMore && last ? encodeTokenCursor(last, query.sort) : null,
      hasMore,
      limit: query.limit,
    };
    });
  }

  getTokenDetail(address: Address): Promise<TokenDetailResult | null> {
    return Promise.resolve().then(() => {
    const normalized = getAddress(address);
    const row = this.tokensMap.get(normalized);
    if (!row) return null;

    const allSwaps = this.swapsByToken.get(normalized) ?? [];
    const recentSwaps = [...allSwaps]
      .sort((a, b) => (b.blockNumber !== a.blockNumber ? b.blockNumber - a.blockNumber : b.logIndex - a.logIndex))
      .slice(0, 50);

    const netByHolder = new Map<string, bigint>();
    for (const s of allSwaps) {
      const key = s.trader.toLowerCase();
      const delta = s.isBuy ? BigInt(s.amountToken) : -BigInt(s.amountToken);
      netByHolder.set(key, (netByHolder.get(key) ?? 0n) + delta);
    }
    let holderCount = 0;
    for (const bal of netByHolder.values()) {
      if (bal > 0n) holderCount += 1;
    }

    const recentConversions = [...(this.conversionsByToken.get(normalized) ?? [])]
      .sort((a, b) => (b.blockNumber !== a.blockNumber ? b.blockNumber - a.blockNumber : b.id.localeCompare(a.id)))
      .slice(0, 50);

    return {
      token: mapTokenSummary(
        row,
        this.imagesByToken.get(normalized)?.sha256,
        this.resolveInMemoryPrice24hRefUsd(normalized),
        this.ctx.quoteUsdPrices,
      ),
      metadata: this.metadataByToken.get(normalized) ?? null,
      holderCount,
      recentSwaps,
      recentConversions,
    };
    });
  }

  getTokenCandles(address: Address, query: TokenCandlesQuery): Promise<TokenCandlesResult | null> {
    return Promise.resolve().then(() => {
    const normalized = getAddress(address);
    const row = this.tokensMap.get(normalized);
    if (!row) return null;

    const all = [...(this.candlesByToken.get(normalized) ?? [])]
      .filter((c) => (query.from === undefined || c.bucket >= query.from) && (query.to === undefined || c.bucket <= query.to))
      .sort((a, b) => a.bucket - b.bucket);

    const candles =
      query.from !== undefined ? all.slice(0, query.limit) : all.slice(Math.max(0, all.length - query.limit));

    return {
      token: mapTokenSummary(
        row,
        this.imagesByToken.get(normalized)?.sha256,
        this.resolveInMemoryPrice24hRefUsd(normalized),
        this.ctx.quoteUsdPrices,
      ),
      candles,
    };
    });
  }

  getTokenImageAuthMeta(address: Address): Promise<TokenImageAuthMeta | null> {
    const normalized = getAddress(address);
    const row = this.tokensMap.get(normalized);
    if (!row) return Promise.resolve(null);
    const img = this.imagesByToken.get(normalized);
    return Promise.resolve({
      creator: getAddress(row.creator),
      lastImageUpdatedAt: img ? img.updatedAt : null,
    });
  }

  getTokenImage(address: Address): Promise<StoredTokenImage | null> {
    return Promise.resolve(this.imagesByToken.get(getAddress(address)) ?? null);
  }

  putTokenImage(address: Address, image: StoredTokenImage): Promise<boolean> {
    const normalized = getAddress(address);
    const existing = this.imagesByToken.get(normalized);
    if (existing && existing.updatedAt >= image.updatedAt) {
      return Promise.resolve(false);
    }
    this.imagesByToken.set(normalized, image);
    const row = this.tokensMap.get(normalized);
    if (row) {
      row.hasImage = true;
    }
    return Promise.resolve(true);
  }

  getTokenMetadataAuthMeta(address: Address): Promise<TokenMetadataAuthMeta | null> {
    const normalized = getAddress(address);
    const row = this.tokensMap.get(normalized);
    if (!row) return Promise.resolve(null);
    const existing = this.metadataByToken.get(normalized);
    return Promise.resolve({
      creator: getAddress(row.creator),
      lastMetadataUpdatedAt: existing ? existing.updatedAt : null,
    });
  }

  putTokenMetadata(address: Address, metadata: TokenMetadata): Promise<boolean> {
    const normalized = getAddress(address);
    const existing = this.metadataByToken.get(normalized);
    if (existing && existing.updatedAt >= metadata.updatedAt) {
      return Promise.resolve(false);
    }
    this.metadataByToken.set(normalized, metadata);
    return Promise.resolve(true);
  }

  getArenaLeaderboard(epoch?: number): Promise<ArenaLeaderboard> {
    const chainNow = this.ctx.now ? this.ctx.now() : (this.stateUpdatedAt ?? Math.floor(Date.now() / 1000));
    const targetEpoch = epoch ?? Math.floor(chainNow / Number(EPOCH_DURATION));
    const seed = this.arenaEpochs.get(targetEpoch);

    return Promise.resolve(assembleArenaLeaderboard({
      epoch: targetEpoch,
      epochRow: seed
        ? {
            potHype: seed.potHype,
            finalized: seed.finalized,
            leadingToken: seed.leadingToken,
            leadingTokenScore: seed.leadingTokenScore,
            winnerToken: seed.winnerToken,
            challengeWindowEnd:
              seed.challengeWindowEnd ?? ((targetEpoch + 1) * Number(EPOCH_DURATION) + Number(CHALLENGE_WINDOW)).toString(),
          }
        : null,
      tokenRows: seed?.tokens ?? [],
      referrerRows: seed?.referrers ?? [],
      ctx: this.ctx,
    }));
  }

  listUnclaimedXVaults(query: UnclaimedXVaultsQuery): Promise<CursorPageResult<UnclaimedXVault>> {
    return Promise.resolve().then(() => {
    const nowSeconds = this.nowSeconds();
    const qLower = query.q?.trim().replace(/^@+/, '').toLowerCase() ?? '';
    const decodedCursor = query.cursor !== undefined ? decodeSocialCursor(query.cursor, query.sort) : null;

    let items: UnclaimedXVault[] = [];
    for (const v of this.xVaults) {
      if (BigInt(v.unclaimedAmount) <= 0n) continue;
      const expired = v.expiresAt > 0 && nowSeconds >= v.expiresAt;
      if (!query.includeExpired && expired) continue;

      const tokenAddr = getAddress(v.tokenAddress);
      const quoteAsset = getAddress(v.quoteAsset);
      const symbol = this.tokensMap.get(tokenAddr)?.symbol ?? 'POUR';

      if (qLower.length > 0) {
        const haystacks = [
          v.xHandle?.toLowerCase() ?? '',
          v.handleHash.toLowerCase(),
          tokenAddr.toLowerCase(),
          symbol.toLowerCase(),
        ];
        if (!haystacks.some((h) => h.includes(qLower))) continue;
      }

      const item: UnclaimedXVault = {
        deployment: v.deployment ?? this.tokensMap.get(tokenAddr)?.deployment ?? DEFAULT_DEPLOYMENT_ID,
        handleHash: v.handleHash.toLowerCase() as Hex,
        xHandle: v.xHandle,
        boundWallet: v.boundWallet ? getAddress(v.boundWallet) : null,
        boundXUserId: v.boundXUserId,
        token: tokenAddr,
        tokenSymbol: symbol,
        quoteAsset,
        unclaimedAmount: v.unclaimedAmount,
        unclaimedUsd: computeUsdFromWei(v.unclaimedAmount, quoteAsset, this.ctx),
        firstAccruedAt: v.firstAccruedAt,
        expiresAt: v.expiresAt,
        expired,
      };

      if (decodedCursor && !matchesSocialCursor(item, decodedCursor)) {
        continue;
      }

      items.push(item);
    }

    items.sort((a, b) => compareSocialVaults(a, b, query.sort));

    const hasMore = items.length > query.limit;
    items = items.slice(0, query.limit);
    const last = items[items.length - 1];

    return {
      items,
      nextCursor: hasMore && last ? encodeSocialCursor(last, query.sort) : null,
      hasMore,
      limit: query.limit,
    };
    });
  }

  private isPredictedAddressLaunched(predictedAddress: Address): boolean {
    return this.tokensMap.has(getAddress(predictedAddress));
  }

  getReservedSaltForCreator(creator: Address, nowSeconds: number): Promise<ReservedSaltRecord | null> {
    const normalized = getAddress(creator);
    let best: ReservedSaltRecord | null = null;
    for (const row of this.salts.values()) {
      if (
        row.creatorAddress === normalized &&
        row.consumedTxHash === null &&
        !this.isPredictedAddressLaunched(row.predictedAddress) &&
        row.reservationExpiresAt !== null &&
        row.reservationExpiresAt > nowSeconds
      ) {
        if (
          !best ||
          row.reservationExpiresAt > (best.reservationExpiresAt ?? 0) ||
          (row.reservationExpiresAt === best.reservationExpiresAt &&
            compareHexAsc(row.userSalt, best.userSalt) < 0)
        ) {
          best = row;
        }
      }
    }
    return Promise.resolve(best);
  }

  claimAvailableSalt(
    creator: Address,
    nowSeconds: number,
    expiresAt: number,
  ): Promise<ReservedSaltRecord | null> {
    const normalized = getAddress(creator);
    const reclaimCutoff = nowSeconds - SALT_RECLAIM_BUFFER_SECONDS;
    const candidates = [...this.salts.values()]
      .filter(
        (row) =>
          row.consumedTxHash === null &&
          !this.isPredictedAddressLaunched(row.predictedAddress) &&
          (row.reservationExpiresAt === null || row.reservationExpiresAt < reclaimCutoff),
      )
      .sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : compareHexAsc(a.userSalt, b.userSalt)));

    const first = candidates[0];
    if (!first) return Promise.resolve(null);

    const updated: ReservedSaltRecord = {
      ...first,
      creatorAddress: normalized,
      reservedAt: nowSeconds,
      reservationExpiresAt: expiresAt,
    };
    this.salts.set(updated.userSalt.toLowerCase(), updated);
    return Promise.resolve(updated);
  }

  upsertReservedSalt(record: ReservedSaltRecord): Promise<void> {
    const normalized: ReservedSaltRecord = {
      userSalt: record.userSalt.toLowerCase() as Hex,
      predictedAddress: getAddress(record.predictedAddress),
      creatorAddress: record.creatorAddress ? getAddress(record.creatorAddress) : null,
      reservedAt: record.reservedAt,
      reservationExpiresAt: record.reservationExpiresAt,
      consumedTxHash: record.consumedTxHash ? (record.consumedTxHash.toLowerCase() as Hex) : null,
      createdAt: record.createdAt,
    };
    this.salts.set(normalized.userSalt, normalized);
    return Promise.resolve();
  }

  markSaltConsumed(userSalt: Hex, consumedTxHash: Hex): Promise<void> {
    const key = userSalt.toLowerCase();
    const existing = this.salts.get(key);
    if (existing) {
      this.salts.set(key, {
        ...existing,
        consumedTxHash: consumedTxHash.toLowerCase() as Hex,
      });
    }
    return Promise.resolve();
  }

  deleteSalt(userSalt: Hex): Promise<void> {
    this.salts.delete(userSalt.toLowerCase());
    return Promise.resolve();
  }

  getSaltPoolStats(nowSeconds: number): Promise<SaltPoolStats> {
    const reclaimCutoff = nowSeconds - SALT_RECLAIM_BUFFER_SECONDS;
    let available = 0;
    let reserved = 0;
    let consumed = 0;
    for (const row of this.salts.values()) {
      if (row.consumedTxHash !== null || this.isPredictedAddressLaunched(row.predictedAddress)) {
        consumed += 1;
      } else if (row.reservationExpiresAt !== null && row.reservationExpiresAt >= reclaimCutoff) {
        reserved += 1;
      } else {
        available += 1;
      }
    }
    return Promise.resolve({ available, reserved, consumed, suffix: '901d' });
  }

  getFillerFillStats(windowStartTimestamp: number): Promise<ReadonlyMap<Address, FillerFillStats>> {
    const stats = new Map<Address, { count: number; totalRewardOut: bigint }>();
    for (const fill of this.fillerFills) {
      if (fill.blockTimestamp < windowStartTimestamp) continue;
      const addr = getAddress(fill.rewardAsset);
      const prev = stats.get(addr) ?? { count: 0, totalRewardOut: 0n };
      stats.set(addr, {
        count: prev.count + 1,
        totalRewardOut: prev.totalRewardOut + fill.rewardOut,
      });
    }
    return Promise.resolve(stats);
  }

  listRecentSwaps(limit: number = 25): Promise<readonly RecentGlobalSwapItem[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const items: RecentGlobalSwapItem[] = [];
    for (const [token, list] of this.swapsByToken.entries()) {
      const checksumToken = getAddress(token);
      const tokenRow = this.tokensMap.get(checksumToken);
      const marketCapUsd = tokenRow ? normalizeDecimalString(tokenRow.marketCapUsd) : undefined;
      const volume24hUsd = tokenRow ? normalizeDecimalString(tokenRow.volume24hUsd) : undefined;
      for (const row of list) {
        items.push({
          id: row.id,
          token: checksumToken,
          blockNumber: row.blockNumber,
          logIndex: row.logIndex,
          blockTimestamp: row.blockTimestamp,
          txHash: row.txHash,
          trader: getAddress(row.trader),
          referrer: row.referrer ? getAddress(row.referrer) : null,
          isBuy: row.isBuy,
          amountToken: row.amountToken,
          amountQuote: row.amountQuote,
          priceQuote: normalizeDecimalString(row.priceQuote),
          priceUsd: normalizeDecimalString(row.priceUsd),
          volumeUsd: normalizeDecimalString(row.volumeUsd),
          protocolFee: row.protocolFee,
          creatorFee: row.creatorFee,
          referrerFee: row.referrerFee,
          effectiveFeeBps: row.effectiveFeeBps,
          ...(marketCapUsd !== undefined ? { marketCapUsd } : {}),
          ...(volume24hUsd !== undefined ? { volume24hUsd } : {}),
        });
      }
    }
    return Promise.resolve(
      items
        .sort((a, b) =>
          b.blockNumber !== a.blockNumber ? b.blockNumber - a.blockNumber : b.logIndex - a.logIndex,
        )
        .slice(0, safeLimit),
    );
  }

  listRecentDividendConversions(limit: number = 25): Promise<readonly RecentDividendConversion[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const items: RecentDividendConversion[] = [];
    for (const [token, list] of this.conversionsByToken.entries()) {
      const checksumToken = getAddress(token);
      for (const row of list) {
        items.push({
          ...row,
          token: checksumToken,
          quoteAsset: getAddress(row.quoteAsset),
          rewardAsset: getAddress(row.rewardAsset),
          amountUsd: normalizeDecimalString(row.amountUsd),
        });
      }
    }
    return Promise.resolve(
      items
        .sort((a, b) => b.blockNumber - a.blockNumber || b.id.localeCompare(a.id))
        .slice(0, safeLimit),
    );
  }

  listRecentClaims(query: ClaimsQuery = {}): Promise<readonly ClaimEventItem[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 30)));
    const targetAccount = query.account ? getAddress(query.account).toLowerCase() : null;
    const targetToken = query.token ? getAddress(query.token).toLowerCase() : null;
    return Promise.resolve(
      [...this.claimEvents]
        .filter((item) => {
          if (targetAccount && item.account.toLowerCase() !== targetAccount) return false;
          if (targetToken && item.token?.toLowerCase() !== targetToken) return false;
          return true;
        })
        .sort((a, b) => b.blockNumber - a.blockNumber || b.id.localeCompare(a.id))
        .slice(0, safeLimit)
        .map((item) => ({ ...item, deployment: item.deployment ?? DEFAULT_DEPLOYMENT_ID })),
    );
  }

  getTokenCtoMeta(address: Address): Promise<TokenCtoMeta | null> {
    const normalized = getAddress(address);
    const row = this.tokensMap.get(normalized);
    if (!row) return Promise.resolve(null);
    return Promise.resolve({
      address: normalized,
      deployment: row.deployment,
      creator: getAddress(row.creator),
      vaultMode: row.vaultMode,
      launchedAt: Number(row.launchedAt),
    });
  }

  hasActiveCtoApplication(tokenAddress: Address, applicant: Address): Promise<boolean> {
    const tokenLower = tokenAddress.toLowerCase();
    const applicantLower = applicant.toLowerCase();
    for (const row of this.ctoApplicationsMap.values()) {
      if (
        row.tokenAddress === tokenLower &&
        row.applicant === applicantLower &&
        (row.status === 'pending' || row.status === 'proposed')
      ) {
        return Promise.resolve(true);
      }
    }
    return Promise.resolve(false);
  }

  createCtoApplication(record: CtoApplicationRecord): Promise<boolean> {
    const tokenLower = record.tokenAddress.toLowerCase();
    const applicantLower = record.applicant.toLowerCase();
    for (const row of this.ctoApplicationsMap.values()) {
      if (
        row.tokenAddress === tokenLower &&
        row.applicant === applicantLower &&
        (row.status === 'pending' || row.status === 'proposed')
      ) {
        return Promise.resolve(false);
      }
    }
    this.ctoApplicationsMap.set(record.id, {
      id: record.id,
      tokenAddress: tokenLower,
      applicant: applicantLower,
      status: record.status,
      reason: record.reason,
      proofUrl: record.proofUrl,
      xUrl: record.xUrl,
      websiteUrl: record.websiteUrl,
      telegramUrl: record.telegramUrl,
      proposedSplitsJson: JSON.stringify(
        record.proposedSplits.map((split) => ({
          account: getAddress(split.account),
          bps: split.bps,
        })),
      ),
      creatorBalanceWei: record.creatorBalanceWei,
      applicantBalanceWei: record.applicantBalanceWei,
      reviewNote: record.reviewNote,
      proposeTxHash: record.proposeTxHash ? record.proposeTxHash.toLowerCase() : null,
      executeTxHash: record.executeTxHash ? record.executeTxHash.toLowerCase() : null,
      executableAt: record.executableAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    return Promise.resolve(true);
  }

  getCtoApplicationById(id: string): Promise<CtoApplicationRecord | null> {
    const row = this.ctoApplicationsMap.get(id);
    return Promise.resolve(row ? mapCtoApplicationRow(row) : null);
  }

  listCtoApplications(query: CtoApplicationListQuery): Promise<CtoApplicationPageResult> {
    return Promise.resolve().then(() => {
      const tokenLower = query.token?.toLowerCase();
      const applicantLower = query.applicant?.toLowerCase();
      const cursor = query.cursor !== undefined ? decodeCtoCursor(query.cursor) : null;
      const allowedDeployments = query.allowedDeployments ?? this.ctx.ctoDeploymentIds;
      const allowedSet = allowedDeployments !== null ? new Set(allowedDeployments) : null;

      const filtered = [...this.ctoApplicationsMap.values()]
        .filter((row) => {
          if (allowedSet !== null) {
            const tokenRow = this.tokensMap.get(getAddress(row.tokenAddress));
            if (!tokenRow || !allowedSet.has(tokenRow.deployment)) return false;
          }
          if (tokenLower && row.tokenAddress !== tokenLower) return false;
          if (query.status && row.status !== query.status) return false;
          if (applicantLower && row.applicant !== applicantLower) return false;
          if (cursor) {
            if (row.createdAt > cursor.createdAt) return false;
            if (row.createdAt === cursor.createdAt && row.id >= cursor.id) return false;
          }
          return true;
        })
        .sort((a, b) => {
          if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
          return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
        });

      const hasMore = filtered.length > query.limit;
      const items = filtered.slice(0, query.limit).map(mapCtoApplicationRow);
      const last = items[items.length - 1];
      return {
        items,
        nextCursor: hasMore && last ? encodeCtoCursor(last) : null,
      };
    });
  }

  rejectCtoApplication(
    id: string,
    reviewNote: string | null,
    updatedAt: number,
  ): Promise<CtoApplicationRecord | null> {
    const row = this.ctoApplicationsMap.get(id);
    if (!row || row.status !== 'pending') {
      return Promise.resolve(null);
    }
    const updated: schema.CtoApplicationRow = {
      ...row,
      status: 'rejected',
      reviewNote,
      updatedAt,
    };
    this.ctoApplicationsMap.set(id, updated);
    return Promise.resolve(mapCtoApplicationRow(updated));
  }

  private enrichInMemoryPredictMarket(row: schema.PredictMarketRow): EnrichedPredictMarketSummary {
    const tokenMetaMap = new Map<Address, PredictTokenMeta>();
    for (const rawAddr of [row.tokenA, row.tokenB]) {
      if (!rawAddr) continue;
      const addr = getAddress(rawAddr);
      const tokenRow = this.tokensMap.get(addr);
      if (tokenRow) {
        tokenMetaMap.set(
          addr,
          extractPredictTokenMeta(tokenRow, this.imagesByToken.get(addr)?.sha256, this.ctx.quoteUsdPrices),
        );
      }
    }
    const bettors = new Set<string>();
    for (const bet of this.predictBetsMap.values()) {
      if (bet.marketKey === row.id) {
        bettors.add(bet.bettor.toLowerCase());
      }
    }
    return mapPredictMarketSummary(row, tokenMetaMap, bettors.size);
  }

  listPredictMarkets(query: PredictMarketListQuery): Promise<readonly EnrichedPredictMarketSummary[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(query.limit)));
    const targetTokenLower = query.token ? getAddress(query.token).toLowerCase() : null;

    const filtered = [...this.predictMarketsMap.values()]
      .filter((row) => {
        if (targetTokenLower) {
          const matchA = row.tokenA.toLowerCase() === targetTokenLower;
          const matchB = row.tokenB?.toLowerCase() === targetTokenLower;
          if (!matchA && !matchB) return false;
        }
        if (query.kind === 'milestone' && row.kind !== PREDICT_MARKET_KIND.MILESTONE) return false;
        if (query.kind === 'deathmatch' && row.kind !== PREDICT_MARKET_KIND.DEATHMATCH) return false;
        if (query.status === 'active' && row.outcome !== PREDICT_OUTCOME.UNRESOLVED) return false;
        if (query.status === 'resolved' && row.outcome === PREDICT_OUTCOME.UNRESOLVED) return false;
        if (query.deployment && row.deployment !== query.deployment) return false;
        return true;
      })
      .sort((a, b) => {
        const activeA = a.outcome === PREDICT_OUTCOME.UNRESOLVED ? 0 : 1;
        const activeB = b.outcome === PREDICT_OUTCOME.UNRESOLVED ? 0 : 1;
        if (activeA !== activeB) return activeA - activeB;
        if (b.createdBlock !== a.createdBlock) return b.createdBlock > a.createdBlock ? 1 : -1;
        if (b.marketId !== a.marketId) return b.marketId > a.marketId ? 1 : -1;
        return a.deployment.localeCompare(b.deployment);
      })
      .slice(0, safeLimit);

    return Promise.resolve(filtered.map((row) => this.enrichInMemoryPredictMarket(row)));
  }

  getPredictMarketDetail(marketKey: string): Promise<PredictMarketDetailResult | null> {
    const marketRow = this.predictMarketsMap.get(marketKey);
    if (!marketRow) return Promise.resolve(null);

    const recentBets = [...this.predictBetsMap.values()]
      .filter((bet) => bet.marketKey === marketKey)
      .sort((a, b) =>
        b.blockNumber !== a.blockNumber
          ? b.blockNumber > a.blockNumber
            ? 1
            : -1
          : b.logIndex - a.logIndex,
      )
      .slice(0, 50)
      .map(mapPredictBetRow);

    const checkpoints = [...this.predictCheckpointsMap.values()]
      .filter((cp) => cp.marketKey === marketKey)
      .sort((a, b) =>
        a.blockNumber !== b.blockNumber
          ? a.blockNumber < b.blockNumber
            ? -1
            : 1
          : a.logIndex - b.logIndex,
      )
      .slice(0, 500)
      .map(mapPredictCheckpointRow);

    return Promise.resolve({
      market: this.enrichInMemoryPredictMarket(marketRow),
      recentBets,
      checkpoints,
    });
  }

  listUserPredictPositions(
    account: Address,
    deployment?: string,
  ): Promise<readonly ApiPredictUserPosition[]> {
    const normalizedAccount = getAddress(account);
    const accountLower = normalizedAccount.toLowerCase();

    const stakesByMarket = new Map<string, { yes: bigint; no: bigint }>();
    for (const bet of this.predictBetsMap.values()) {
      if (bet.bettor.toLowerCase() !== accountLower) continue;
      if (deployment && bet.deployment !== deployment) continue;
      const prev = stakesByMarket.get(bet.marketKey) ?? { yes: 0n, no: 0n };
      if (bet.side === PREDICT_SIDE.YES) {
        prev.yes += BigInt(bet.amountKntq);
      } else if (bet.side === PREDICT_SIDE.NO) {
        prev.no += BigInt(bet.amountKntq);
      }
      stakesByMarket.set(bet.marketKey, prev);
    }

    const claimByKey = new Map<string, schema.PredictClaimRow>();
    for (const claim of this.predictClaimsMap.values()) {
      if (claim.claimer.toLowerCase() === accountLower) {
        claimByKey.set(claim.marketKey, claim);
      }
    }

    const positions: Array<{ readonly pos: ApiPredictUserPosition; readonly createdBlock: bigint; readonly marketId: bigint }> = [];
    for (const [marketKey, stakes] of stakesByMarket.entries()) {
      const market = this.predictMarketsMap.get(marketKey);
      if (!market) continue;
      positions.push({
        pos: computeUserPredictPosition({
          market,
          account: normalizedAccount,
          yesStakeKntq: stakes.yes.toString(),
          noStakeKntq: stakes.no.toString(),
          claim: claimByKey.get(marketKey),
        }),
        createdBlock: market.createdBlock,
        marketId: market.marketId,
      });
    }

    return Promise.resolve(sortUserPredictPositions(positions));
  }

  listRecentPredictEvents(limit: number = 50): Promise<RecentPredictEventsResult> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const bets = [...this.predictBetsMap.values()]
      .sort((a, b) =>
        b.blockNumber !== a.blockNumber
          ? b.blockNumber > a.blockNumber
            ? 1
            : -1
          : b.logIndex - a.logIndex,
      )
      .slice(0, safeLimit)
      .map((bet) => {
        const market = this.predictMarketsMap.get(bet.marketKey);
        return mapPredictBetBroadcast(bet, market?.yesPoolKntq ?? '0', market?.noPoolKntq ?? '0');
      });

    const checkpoints = [...this.predictCheckpointsMap.values()]
      .sort((a, b) =>
        b.blockNumber !== a.blockNumber
          ? b.blockNumber > a.blockNumber
            ? 1
            : -1
          : b.logIndex - a.logIndex,
      )
      .slice(0, safeLimit)
      .map(mapPredictCheckpointBroadcast);

    const resolutions = [...this.predictMarketsMap.values()]
      .filter((row) => row.outcome !== PREDICT_OUTCOME.UNRESOLVED)
      .sort((a, b) => {
        const blockA = a.resolvedBlock ?? a.createdBlock;
        const blockB = b.resolvedBlock ?? b.createdBlock;
        if (blockB !== blockA) return blockB > blockA ? 1 : -1;
        return b.marketId > a.marketId ? 1 : b.marketId < a.marketId ? -1 : 0;
      })
      .slice(0, safeLimit)
      .map(mapPredictResolvedBroadcast)
      .filter((item): item is PredictResolvedBroadcastInput => item !== null);

    return Promise.resolve({ bets, checkpoints, resolutions });
  }

  listAlphaVaults(query: AlphaVaultListQuery): Promise<AlphaVaultListResponse> {
    const nowSec = query.nowSeconds ?? this.nowSeconds();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(query.limit)));
    const safeOffset = Math.max(0, Math.floor(query.offset));
    const typeFilter = query.type ?? 'all';
    const sortOrder = query.sort ?? 'roi';

    const vaultRows = [...this.alphaVaultsMap.values()].filter(
      (row) => !query.deployment || row.deployment === query.deployment,
    );
    if (vaultRows.length === 0) {
      return Promise.resolve({
        vaults: [],
        kpi: computeHumansVsAiKpi([]),
        total: 0,
      });
    }

    const sortedSnaps = [...this.alphaVaultSnapshotsList]
      .filter((s) => !query.deployment || s.deployment === query.deployment)
      .sort((a, b) =>
        a.blockNumber !== b.blockNumber
          ? a.blockNumber < b.blockNumber
            ? -1
            : 1
          : a.logIndex - b.logIndex,
      );
    const snapshotsByVault = groupAlphaVaultSnapshots(sortedSnaps);
    const allSummaries = vaultRows.map((row) =>
      computeAlphaVaultSummary(
        row,
        snapshotsByVault.get(alphaVaultKey(row.deployment, row.address)) ?? [],
        nowSec,
      ),
    );

    const kpi = computeHumansVsAiKpi(allSummaries);
    const filtered = filterAlphaVaultSummaries(allSummaries, typeFilter);
    const sorted = sortAlphaVaultSummaries(filtered, sortOrder);

    return Promise.resolve({
      vaults: sorted.slice(safeOffset, safeOffset + safeLimit),
      kpi,
      total: sorted.length,
    });
  }

  getAlphaVaultDetail(
    address: Address,
    options: AlphaVaultDetailOptions = {},
  ): Promise<AlphaVaultDetailResponse | null> {
    const nowSec = options.nowSeconds ?? this.nowSeconds();
    const addressLower = getAddress(address).toLowerCase();

    const matchedVaults = [...this.alphaVaultsMap.values()]
      .filter(
        (v) =>
          v.address.toLowerCase() === addressLower &&
          (!options.deployment || v.deployment === options.deployment),
      )
      .sort((a, b) =>
        b.updatedBlock !== a.updatedBlock ? (b.updatedBlock > a.updatedBlock ? 1 : -1) : 0,
      );

    const vaultRow = pickAlphaVaultRow(matchedVaults);
    if (!vaultRow) return Promise.resolve(null);

    const positionRows = this.alphaVaultPositionsList.filter(
      (p) => p.deployment === vaultRow.deployment && p.vaultAddress.toLowerCase() === addressLower,
    );
    const tradeRows = [...this.alphaVaultTradesList]
      .filter(
        (t) =>
          t.deployment === vaultRow.deployment && t.vaultAddress.toLowerCase() === addressLower,
      )
      .sort((a, b) =>
        b.blockNumber !== a.blockNumber
          ? b.blockNumber > a.blockNumber
            ? 1
            : -1
          : b.logIndex - a.logIndex,
      )
      .slice(0, 50);
    const snapshotRows = [...this.alphaVaultSnapshotsList]
      .filter(
        (s) =>
          s.deployment === vaultRow.deployment && s.vaultAddress.toLowerCase() === addressLower,
      )
      .sort((a, b) =>
        a.blockNumber !== b.blockNumber
          ? a.blockNumber < b.blockNumber
            ? -1
            : 1
          : a.logIndex - b.logIndex,
      );

    const tokenMetaMap = new Map<string, { readonly symbol: string; readonly name: string }>();
    for (const tokenRow of this.tokensMap.values()) {
      tokenMetaMap.set(tokenRow.address.toLowerCase(), {
        symbol: tokenRow.symbol,
        name: tokenRow.name,
      });
    }

    return Promise.resolve(
      buildAlphaVaultDetailResponse(
        vaultRow,
        positionRows,
        tradeRows,
        snapshotRows,
        tokenMetaMap,
        nowSec,
      ),
    );
  }

  getAlphaVaultUserPositions(
    account: Address,
    options: AlphaVaultUserOptions = {},
  ): Promise<AlphaVaultUserResponse> {
    const nowSec = options.nowSeconds ?? this.nowSeconds();
    const normalized = getAddress(account);
    const accountLower = normalized.toLowerCase();

    const requestRows = this.alphaVaultRequestsList.filter(
      (r) =>
        r.account.toLowerCase() === accountLower &&
        (!options.deployment || r.deployment === options.deployment),
    );
    const vaultRows = [...this.alphaVaultsMap.values()].filter(
      (v) => !options.deployment || v.deployment === options.deployment,
    );

    return Promise.resolve(
      buildAlphaVaultUserResponse(normalized, vaultRows, requestRows, nowSec),
    );
  }

  listRecentAlphaVaultEvents(
    sinceBlock?: number,
    limit: number = 200,
  ): Promise<readonly AlphaVaultWsEventRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const sinceBigInt = sinceBlock !== undefined ? BigInt(sinceBlock) : null;

    const tradeRows = this.alphaVaultTradesList.filter(
      (t) => sinceBigInt === null || t.blockNumber > sinceBigInt,
    );
    const eventRows = this.alphaVaultIndexedEventsList.filter(
      (e) =>
        (e.kind === 'EpochSettled' || e.kind === 'OperatorPausedByDrawdown') &&
        (sinceBigInt === null || e.blockNumber > sinceBigInt),
    );
    const symbolMap = new Map<string, string>();
    for (const tokenRow of this.tokensMap.values()) {
      symbolMap.set(tokenRow.address.toLowerCase(), tokenRow.symbol);
    }

    return Promise.resolve(
      mergeAlphaVaultWsEvents(tradeRows, eventRows, symbolMap, safeLimit),
    );
  }
}

interface PredictTokenMeta {
  readonly symbol: string;
  readonly name: string;
  readonly imageUrl: string | null;
  readonly currentTick: number;
  readonly priceUsd: string;
  readonly marketCapUsd: string;
}

function extractPredictTokenMeta(
  row: schema.TokenRow,
  imageSha256?: string | null,
  quoteUsdPrices?: ReadonlyMap<Address, string>,
): PredictTokenMeta {
  const address = getAddress(row.address);
  const quoteAsset = getAddress(row.quoteAsset);
  const priceQuote = normalizeDecimalString(row.priceQuote);
  let priceUsd = normalizeDecimalString(row.priceUsd);
  let marketCapUsd = normalizeDecimalString(row.marketCapUsd);

  const liveQuoteUsd = quoteUsdPrices?.get(quoteAsset);
  if (compareDecimals(priceQuote, '0') > 0 && liveQuoteUsd && compareDecimals(liveQuoteUsd, '0') > 0) {
    priceUsd = normalizeDecimalString(multiplyDecimals(priceQuote, liveQuoteUsd, 18));
    marketCapUsd = normalizeDecimalString(multiplyDecimals(priceUsd, FIXED_SUPPLY_WHOLE_TOKENS, 18));
  }

  return {
    symbol: row.symbol,
    name: row.name,
    imageUrl: buildTokenImageUrl(address, row.hasImage, imageSha256),
    currentTick: row.currentTick,
    priceUsd,
    marketCapUsd,
  };
}

function mapPredictKind(kind: number): PredictMarketKind {
  return kind === PREDICT_MARKET_KIND.DEATHMATCH ? 'deathmatch' : 'milestone';
}

function mapPredictOutcome(outcome: number): PredictOutcome {
  switch (outcome) {
    case PREDICT_OUTCOME.YES:
      return 'yes';
    case PREDICT_OUTCOME.NO:
      return 'no';
    case PREDICT_OUTCOME.REFUND:
      return 'refund';
    default:
      return 'unresolved';
  }
}

function mapPredictSide(side: number): PredictSide {
  return side === PREDICT_SIDE.NO ? 'no' : 'yes';
}

function mapPredictCheckpointKind(
  eventKind: 'hit' | 'reset' | 'start_sample' | 'end_sample',
): PredictCheckpointKind {
  switch (eventKind) {
    case 'hit':
      return 'milestone_hit';
    case 'reset':
      return 'milestone_reset';
    case 'start_sample':
      return 'deathmatch_start';
    case 'end_sample':
      return 'deathmatch_end';
  }
}

function mapPredictMarketSummary(
  row: schema.PredictMarketRow,
  tokenMetaMap: ReadonlyMap<Address, PredictTokenMeta>,
  bettorCount: number,
): EnrichedPredictMarketSummary {
  const isMilestone = row.kind === PREDICT_MARKET_KIND.MILESTONE;
  const tokenA = getAddress(row.tokenA);
  const tokenB = row.tokenB ? getAddress(row.tokenB) : null;
  const metaA = tokenMetaMap.get(tokenA) ?? null;
  const metaB = tokenB ? (tokenMetaMap.get(tokenB) ?? null) : null;

  return {
    id: row.id,
    marketId: row.marketId.toString(),
    deployment: row.deployment,
    kind: mapPredictKind(row.kind),
    outcome: mapPredictOutcome(row.outcome),
    tokenA,
    tokenASymbol: metaA?.symbol ?? null,
    tokenAName: metaA?.name ?? null,
    tokenAImageUrl: metaA?.imageUrl ?? null,
    tokenACurrentTick: metaA?.currentTick ?? null,
    tokenAPriceUsd: metaA?.priceUsd ?? null,
    tokenAMarketCapUsd: metaA?.marketCapUsd ?? null,
    tokenB,
    tokenBSymbol: metaB?.symbol ?? null,
    tokenBName: metaB?.name ?? null,
    tokenBImageUrl: metaB?.imageUrl ?? null,
    tokenBCurrentTick: metaB?.currentTick ?? null,
    tokenBPriceUsd: metaB?.priceUsd ?? null,
    tokenBMarketCapUsd: metaB?.marketCapUsd ?? null,
    poolIdA: row.poolIdA.toLowerCase() as Hex,
    poolIdB: row.poolIdB ? (row.poolIdB.toLowerCase() as Hex) : null,
    isToken0A: row.tokenAIsCurrency0,
    isToken0B: row.tokenBIsCurrency0,
    partnerRecipient: getAddress(row.partnerRecipient),
    feeBps: row.feeBps,
    createdAt: Number(row.startAt),
    betCloseAt: Number(row.betCloseAt),
    resolveAt: Number(row.resolveAt),
    targetTick: isMilestone ? row.targetTick : null,
    targetTickOffset: isMilestone ? row.targetTickOffset : 0,
    startTickA: isMilestone ? row.startTickA : row.startLocked ? row.startTickA : null,
    startTickB: isMilestone ? null : row.startLocked ? row.startTickB : null,
    endTickA: isMilestone ? null : row.endLocked ? row.endTickA : null,
    endTickB: isMilestone ? null : row.endLocked ? row.endTickB : null,
    milestoneHit: row.milestoneHit,
    hitCount: row.hitCount,
    lastHitAt: Number(row.lastHitAt),
    startLocked: row.startLocked,
    startSampleCount: row.startSamplesCount,
    lastStartSampleAt: Number(row.lastStartSampleAt),
    endLocked: row.endLocked,
    endSampleCount: row.endSamplesCount,
    lastEndSampleAt: Number(row.lastEndSampleAt),
    maxTotalPotKntq: row.maxTotalPotKntq,
    yesPoolKntq: row.yesPoolKntq,
    noPoolKntq: row.noPoolKntq,
    distributablePotKntq: row.distributablePotKntq,
    burnFeeKntq: row.burnFeeKntq,
    partnerFeeKntq: row.partnerFeeKntq,
    bettorCount,
  };
}

function mapPredictBetRow(row: schema.PredictBetRow): PredictBetRow {
  return {
    id: row.id,
    marketId: row.marketId.toString(),
    bettor: getAddress(row.bettor),
    side: mapPredictSide(row.side),
    amountKntq: row.amountKntq,
    blockNumber: Number(row.blockNumber),
    blockTimestamp: Number(row.blockTimestamp),
    txHash: row.txHash.toLowerCase() as Hex,
    logIndex: row.logIndex,
  };
}

function mapPredictCheckpointRow(row: schema.PredictCheckpointRow): PredictCheckpointRow {
  return {
    id: row.id,
    marketId: row.marketId.toString(),
    kind: mapPredictCheckpointKind(row.eventKind),
    sampleCount: row.hitCount,
    tickA: row.tickA,
    tickB: row.tickB ?? null,
    locked: row.locked,
    actor: row.actor ? getAddress(row.actor) : null,
    blockNumber: Number(row.blockNumber),
    blockTimestamp: Number(row.blockTimestamp),
    txHash: row.txHash.toLowerCase() as Hex,
    logIndex: row.logIndex,
  };
}

function mapPredictBetBroadcast(
  row: schema.PredictBetRow,
  yesPoolKntq: string,
  noPoolKntq: string,
): PredictBetBroadcastInput {
  return {
    id: row.id,
    deployment: row.deployment,
    marketKey: row.marketKey,
    marketId: row.marketId.toString(),
    bettor: getAddress(row.bettor),
    side: mapPredictSide(row.side),
    amountKntq: row.amountKntq,
    yesPoolKntq,
    noPoolKntq,
    blockNumber: Number(row.blockNumber),
    blockTimestamp: Number(row.blockTimestamp),
    txHash: row.txHash.toLowerCase() as Hex,
    logIndex: row.logIndex,
  };
}

function mapPredictCheckpointBroadcast(row: schema.PredictCheckpointRow): PredictCheckpointBroadcastInput {
  return {
    id: row.id,
    deployment: row.deployment,
    marketKey: row.marketKey,
    marketId: row.marketId.toString(),
    kind: mapPredictCheckpointKind(row.eventKind),
    sampleCount: row.hitCount,
    tickA: row.tickA,
    tickB: row.tickB ?? null,
    locked: row.locked,
    actor: row.actor ? getAddress(row.actor) : null,
    blockNumber: Number(row.blockNumber),
    blockTimestamp: Number(row.blockTimestamp),
    txHash: row.txHash.toLowerCase() as Hex,
    logIndex: row.logIndex,
  };
}

function mapPredictResolvedBroadcast(row: schema.PredictMarketRow): PredictResolvedBroadcastInput | null {
  const outcome = mapPredictOutcome(row.outcome);
  if (outcome === 'unresolved') return null;
  const resolvedBlock = row.resolvedBlock !== null ? Number(row.resolvedBlock) : Number(row.createdBlock);
  return {
    id: `resolved:${row.id}:${resolvedBlock}`,
    deployment: row.deployment,
    marketKey: row.id,
    marketId: row.marketId.toString(),
    kind: mapPredictKind(row.kind),
    outcome,
    yesPoolKntq: row.yesPoolKntq,
    noPoolKntq: row.noPoolKntq,
    distributablePotKntq: row.distributablePotKntq,
    burnFeeKntq: row.burnFeeKntq,
    partnerFeeKntq: row.partnerFeeKntq,
    resolvedBlock,
    updatedAt: Number(row.updatedAt),
  };
}

function computeUserPredictPosition(params: {
  readonly market: schema.PredictMarketRow;
  readonly account: Address;
  readonly yesStakeKntq: string;
  readonly noStakeKntq: string;
  readonly claim: schema.PredictClaimRow | undefined;
}): ApiPredictUserPosition {
  const { market, account, yesStakeKntq, noStakeKntq, claim } = params;
  const yesStake = BigInt(yesStakeKntq);
  const noStake = BigInt(noStakeKntq);
  const yesPool = BigInt(market.yesPoolKntq);
  const noPool = BigInt(market.noPoolKntq);
  const distributablePot = BigInt(market.distributablePotKntq);

  let claimed = false;
  let claimedPayoutKntq = '0';
  let claimableKntq = '0';

  if (claim) {
    claimed = true;
    claimedPayoutKntq = claim.payoutKntq;
    claimableKntq = '0';
  } else if (market.outcome === PREDICT_OUTCOME.REFUND) {
    claimableKntq = (yesStake + noStake).toString();
  } else if (market.outcome === PREDICT_OUTCOME.YES) {
    claimableKntq = yesPool > 0n ? ((yesStake * distributablePot) / yesPool).toString() : '0';
  } else if (market.outcome === PREDICT_OUTCOME.NO) {
    claimableKntq = noPool > 0n ? ((noStake * distributablePot) / noPool).toString() : '0';
  }

  return {
    marketId: market.marketId.toString(),
    marketKey: market.id,
    deployment: market.deployment,
    user: getAddress(account),
    yesStakeKntq,
    noStakeKntq,
    claimedKntq: claimedPayoutKntq,
    claimedPayoutKntq,
    claimableKntq,
    claimed,
    outcome: mapPredictOutcome(market.outcome),
  };
}

function sortUserPredictPositions(
  entries: Array<{ readonly pos: ApiPredictUserPosition; readonly createdBlock: bigint; readonly marketId: bigint }>,
): ApiPredictUserPosition[] {
  return entries
    .sort((a, b) => {
      const claimableA = BigInt(a.pos.claimableKntq) > 0n ? 0 : 1;
      const claimableB = BigInt(b.pos.claimableKntq) > 0n ? 0 : 1;
      if (claimableA !== claimableB) return claimableA - claimableB;
      if (b.createdBlock !== a.createdBlock) return b.createdBlock > a.createdBlock ? 1 : -1;
      if (b.marketId !== a.marketId) return b.marketId > a.marketId ? 1 : -1;
      return a.pos.deployment.localeCompare(b.pos.deployment);
    })
    .map((entry) => entry.pos);
}

function extractSerializedBigInt(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value).toString();
  if (typeof value === 'string' && UINT_PATTERN.test(value)) return value;
  if (
    typeof value === 'object' &&
    value !== null &&
    '__bigint' in value &&
    typeof (value as { __bigint?: unknown }).__bigint === 'string'
  ) {
    return (value as { __bigint: string }).__bigint;
  }
  return '0';
}

function parseClaimFromIndexedEventRow(row: schema.IndexedEventRow): ClaimEventItem | null {
  let parsed: { args?: Record<string, unknown> };
  try {
    parsed = JSON.parse(row.payloadJson) as { args?: Record<string, unknown> };
  } catch {
    return null;
  }
  const args = parsed.args ?? {};
  const amount = extractSerializedBigInt(args.amount);
  const blockNumber = Number(row.blockNumber);
  const txHash = row.txHash as Hex;

  try {
    switch (row.kind) {
      case 'DividendClaimed':
        return {
          id: row.id,
          deployment: row.deployment,
          kind: 'dividend',
          account: getAddress(args.account as Address),
          token: getAddress(args.token as Address),
          asset: getAddress(args.rewardAsset as Address),
          amount,
          blockNumber,
          blockTimestamp: row.blockTimestamp,
          txHash,
        };
      case 'SocialFeeClaimed':
        return {
          id: row.id,
          deployment: row.deployment,
          kind: 'social',
          account: getAddress(args.recipient as Address),
          token: getAddress(args.token as Address),
          asset: getAddress(args.quoteAsset as Address),
          amount,
          blockNumber,
          blockTimestamp: row.blockTimestamp,
          txHash,
        };
      case 'ReferralClaimed':
        return {
          id: row.id,
          deployment: row.deployment,
          kind: 'referral',
          account: getAddress(args.referrer as Address),
          token: null,
          asset: getAddress(args.asset as Address),
          amount,
          blockNumber,
          blockTimestamp: row.blockTimestamp,
          txHash,
        };
      case 'PrizeClaimed':
        return {
          id: row.id,
          deployment: row.deployment,
          kind: 'arena',
          account: getAddress(args.referrer as Address),
          token: null,
          asset: zeroAddress,
          amount,
          blockNumber,
          blockTimestamp: row.blockTimestamp,
          txHash,
        };
      case 'TeamFeesClaimed':
        return {
          id: row.id,
          deployment: row.deployment,
          kind: 'team',
          account: getAddress(args.recipient as Address),
          token: null,
          asset: getAddress(args.asset as Address),
          amount,
          blockNumber,
          blockTimestamp: row.blockTimestamp,
          txHash,
        };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function compareSocialKeyTie(a: UnclaimedXVault, b: UnclaimedXVault): number {
  return (
    compareHexAsc(a.handleHash, b.handleHash) ||
    compareHexAsc(a.token, b.token) ||
    compareHexAsc(a.quoteAsset, b.quoteAsset)
  );
}

function compareSocialVaults(a: UnclaimedXVault, b: UnclaimedXVault, sort: 'amount' | 'expiring'): number {
  if (sort === 'amount') {
    const diff = BigInt(b.unclaimedAmount) - BigInt(a.unclaimedAmount);
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    return compareSocialKeyTie(a, b);
  }
  const expA = a.expiresAt === 0 ? MAX_EXPIRES_SORT_KEY : a.expiresAt;
  const expB = b.expiresAt === 0 ? MAX_EXPIRES_SORT_KEY : b.expiresAt;
  if (expA !== expB) return expA - expB;
  return compareSocialKeyTie(a, b);
}

function matchesSocialCursor(item: UnclaimedXVault, cursor: DecodedSocialCursor): boolean {
  const tieCmp =
    compareHexAsc(item.handleHash, cursor.handleHashLower) ||
    compareHexAsc(item.token, cursor.tokenLower) ||
    compareHexAsc(item.quoteAsset, cursor.quoteLower);

  if (cursor.sort === 'amount') {
    const itemAmt = BigInt(item.unclaimedAmount);
    const curAmt = BigInt(cursor.key);
    return itemAmt < curAmt || (itemAmt === curAmt && tieCmp > 0);
  }

  const itemExp = item.expiresAt === 0 ? MAX_EXPIRES_SORT_KEY : item.expiresAt;
  const curExp = Number(cursor.key);
  return itemExp > curExp || (itemExp === curExp && tieCmp > 0);
}

const ALPHA_VAULT_SEVEN_DAYS_SEC = 7 * 86_400;
const ALPHA_VAULT_SPARKLINE_MAX_POINTS = 24;
const ALPHA_VAULT_DETAIL_SNAPSHOT_LIMIT = 200;

function alphaVaultKey(deployment: string, address: string): string {
  return `${deployment}:${address.toLowerCase()}`;
}

function pickAlphaVaultRow(rows: readonly schema.AlphaVaultRow[]): schema.AlphaVaultRow | null {
  if (rows.length === 0) return null;
  const defaultMatch = rows.find((row) => row.deployment === DEFAULT_DEPLOYMENT_ID);
  return defaultMatch ?? rows[0]!;
}

function groupAlphaVaultSnapshots(
  rows: readonly schema.AlphaVaultSnapshotRow[],
): Map<string, schema.AlphaVaultSnapshotRow[]> {
  const byVault = new Map<string, schema.AlphaVaultSnapshotRow[]>();
  for (const row of rows) {
    const key = alphaVaultKey(row.deployment, row.vaultAddress);
    const list = byVault.get(key);
    if (list) {
      list.push(row);
    } else {
      byVault.set(key, [row]);
    }
  }
  return byVault;
}

function formatNavSparklinePoint(nav: bigint): number {
  const halfUnit = ALPHA_VAULT_NAV_PRECISION / 2n;
  const scaled = (nav * 10_000n + halfUnit) / ALPHA_VAULT_NAV_PRECISION;
  return Number(scaled) / 10_000;
}

function computeAlphaVaultSparkline(
  snapshotsAsc: readonly schema.AlphaVaultSnapshotRow[],
  currentNav: bigint,
  cutoff7d: number,
): number[] {
  const recent = snapshotsAsc.filter((s) => Number(s.timestamp) >= cutoff7d);
  if (recent.length === 0) {
    return [formatNavSparklinePoint(currentNav)];
  }
  if (recent.length <= ALPHA_VAULT_SPARKLINE_MAX_POINTS) {
    return recent.map((s) => formatNavSparklinePoint(BigInt(s.navPerShare)));
  }
  const sampled: number[] = [];
  const lastIdx = recent.length - 1;
  for (let i = 0; i < ALPHA_VAULT_SPARKLINE_MAX_POINTS; i += 1) {
    const idx = Math.round((i * lastIdx) / (ALPHA_VAULT_SPARKLINE_MAX_POINTS - 1));
    sampled.push(formatNavSparklinePoint(BigInt(recent[idx]!.navPerShare)));
  }
  return sampled;
}

function computeAlphaVaultSummary(
  row: schema.AlphaVaultRow,
  snapshotsAsc: readonly schema.AlphaVaultSnapshotRow[],
  nowSec: number,
  baselineSnapshot?: schema.AlphaVaultSnapshotRow | null,
): AlphaVaultSummary {
  const tradingKntq = BigInt(row.tradingKntq);
  const totalOpenCostBasisKntq = BigInt(row.totalOpenCostBasisKntq);
  const tvlKntq = tradingKntq + totalOpenCostBasisKntq;
  const totalShares = BigInt(row.totalShares);
  const managerShares = BigInt(row.managerShares);
  const navPerShare = BigInt(row.navPerShare);

  const roiBps =
    navPerShare === 0n
      ? 0
      : Number(((navPerShare - ALPHA_VAULT_NAV_PRECISION) * 10_000n) / ALPHA_VAULT_NAV_PRECISION);

  const cutoff7d = nowSec - ALPHA_VAULT_SEVEN_DAYS_SEC;
  let priorNav: bigint | null =
    baselineSnapshot != null ? BigInt(baselineSnapshot.navPerShare) : null;
  if (priorNav === null) {
    for (const snap of snapshotsAsc) {
      if (Number(snap.timestamp) <= cutoff7d) {
        priorNav = BigInt(snap.navPerShare);
      } else {
        break;
      }
    }
  }
  const baseNav =
    priorNav ??
    (snapshotsAsc.length > 0 ? BigInt(snapshotsAsc[0]!.navPerShare) : ALPHA_VAULT_NAV_PRECISION);
  const roi7dBps =
    navPerShare === 0n || baseNav === 0n
      ? 0
      : Number(((navPerShare - baseNav) * 10_000n) / baseNav);

  const capacityFillBps = computeVaultCapacityRemaining(
    tradingKntq,
    totalShares,
    managerShares,
  ).fillBps;
  const sparkline = computeAlphaVaultSparkline(snapshotsAsc, navPerShare, cutoff7d);

  return {
    deployment: row.deployment,
    address: getAddress(row.address),
    name: row.name,
    manager: getAddress(row.manager),
    operator: getAddress(row.operator),
    isAiAgent: row.isAiAgent,
    managerSeedKntq: row.managerSeedKntq,
    maxTokenWeightBps: row.maxTokenWeightBps,
    dailyDrawdownLimitBps: row.dailyDrawdownLimitBps,
    minTokenAgeSec: row.minTokenAgeSec,
    tradingKntq: row.tradingKntq,
    totalOpenCostBasisKntq: row.totalOpenCostBasisKntq,
    tvlKntq: tvlKntq.toString(),
    totalShares: row.totalShares,
    managerShares: row.managerShares,
    navPerShare: row.navPerShare,
    highWaterMarkNavPerShare: row.highWaterMarkNavPerShare,
    epochId: row.epochId,
    tradeCount: row.tradeCount,
    openPositionsCount: row.openPositionsCount,
    operatorPaused: row.operatorPaused,
    roiBps,
    roi7dBps,
    maxDrawdownBps: row.maxDrawdownBps,
    capacityFillBps,
    sparkline,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

function computeHumansVsAiKpi(allSummaries: readonly AlphaVaultSummary[]): AlphaVaultHumansVsAiKpi {
  let aiCount = 0;
  let aiRoiSum = 0;
  let aiTvl = 0n;
  let aiTrades = 0;

  let humanCount = 0;
  let humanRoiSum = 0;
  let humanTvl = 0n;
  let humanTrades = 0;

  for (const vault of allSummaries) {
    const tvl = BigInt(vault.tvlKntq);
    if (tvl < ALPHA_VAULT_KPI_MIN_TVL_KNTQ || vault.tradeCount < ALPHA_VAULT_KPI_MIN_TRADES) {
      continue;
    }
    if (vault.isAiAgent) {
      aiCount += 1;
      aiRoiSum += vault.roi7dBps;
      aiTvl += tvl;
      aiTrades += vault.tradeCount;
    } else {
      humanCount += 1;
      humanRoiSum += vault.roi7dBps;
      humanTvl += tvl;
      humanTrades += vault.tradeCount;
    }
  }

  return {
    minTvlKntq: ALPHA_VAULT_KPI_MIN_TVL_KNTQ.toString(),
    minTrades: ALPHA_VAULT_KPI_MIN_TRADES,
    ai: {
      qualifiedCount: aiCount,
      avgRoi7dBps: aiCount > 0 ? Math.round(aiRoiSum / aiCount) || 0 : 0,
      totalTvlKntq: aiTvl.toString(),
      totalTrades: aiTrades,
    },
    human: {
      qualifiedCount: humanCount,
      avgRoi7dBps: humanCount > 0 ? Math.round(humanRoiSum / humanCount) || 0 : 0,
      totalTvlKntq: humanTvl.toString(),
      totalTrades: humanTrades,
    },
  };
}

function filterAlphaVaultSummaries(
  summaries: readonly AlphaVaultSummary[],
  type: 'all' | 'ai' | 'human',
): AlphaVaultSummary[] {
  if (type === 'ai') return summaries.filter((v) => v.isAiAgent);
  if (type === 'human') return summaries.filter((v) => !v.isAiAgent);
  return [...summaries];
}

function compareUintStringsDesc(a: string, b: string): number {
  const ba = BigInt(a);
  const bb = BigInt(b);
  if (bb > ba) return 1;
  if (bb < ba) return -1;
  return 0;
}

function sortAlphaVaultSummaries(
  summaries: readonly AlphaVaultSummary[],
  sort: 'roi' | 'tvl' | 'drawdown',
): AlphaVaultSummary[] {
  return [...summaries].sort((a, b) => {
    if (sort === 'tvl') {
      return (
        compareUintStringsDesc(a.tvlKntq, b.tvlKntq) ||
        b.roi7dBps - a.roi7dBps ||
        compareHexAsc(a.address, b.address)
      );
    }
    if (sort === 'drawdown') {
      return (
        a.maxDrawdownBps - b.maxDrawdownBps ||
        b.roi7dBps - a.roi7dBps ||
        compareHexAsc(a.address, b.address)
      );
    }
    return (
      b.roi7dBps - a.roi7dBps ||
      compareUintStringsDesc(a.tvlKntq, b.tvlKntq) ||
      compareHexAsc(a.address, b.address)
    );
  });
}

function buildAlphaVaultDetailResponse(
  vaultRow: schema.AlphaVaultRow,
  positionRows: readonly schema.AlphaVaultPositionRow[],
  tradeRows: readonly schema.AlphaVaultTradeRow[],
  snapshotsAsc: readonly schema.AlphaVaultSnapshotRow[],
  tokenMetaMap: ReadonlyMap<string, { readonly symbol: string; readonly name: string }>,
  nowSec: number,
  baselineSnapshot?: schema.AlphaVaultSnapshotRow | null,
): AlphaVaultDetailResponse {
  const vault = computeAlphaVaultSummary(vaultRow, snapshotsAsc, nowSec, baselineSnapshot);
  const tvlKntq = BigInt(vault.tvlKntq);

  const positions: AlphaVaultPosition[] = positionRows
    .map((pos) => {
      const tokenAddr = getAddress(pos.token);
      const meta = tokenMetaMap.get(tokenAddr.toLowerCase());
      const rawWeight =
        tvlKntq > 0n ? Number((BigInt(pos.costBasisKntq) * 10_000n) / tvlKntq) : 0;
      const weightBps = Math.max(0, Math.min(10_000, rawWeight));
      return {
        token: tokenAddr,
        symbol: meta?.symbol ? meta.symbol.slice(0, 32) : 'TOKEN',
        name: meta?.name ? meta.name.slice(0, 64) : 'Unknown',
        tokenBalance: pos.tokenBalance,
        costBasisKntq: pos.costBasisKntq,
        weightBps,
        updatedAt: Number(pos.updatedAt),
      };
    })
    .sort(
      (a, b) =>
        compareUintStringsDesc(a.costBasisKntq, b.costBasisKntq) ||
        compareHexAsc(a.token, b.token),
    );

  const trades: AlphaVaultTrade[] = tradeRows.map((trade) => {
    const tokenAddr = getAddress(trade.token);
    const meta = tokenMetaMap.get(tokenAddr.toLowerCase());
    return {
      id: `${trade.txHash.toLowerCase()}:${trade.logIndex}`,
      vaultAddress: getAddress(trade.vaultAddress),
      caller: getAddress(trade.caller),
      token: tokenAddr,
      symbol: meta?.symbol ? meta.symbol.slice(0, 32) : 'TOKEN',
      isBuy: trade.isBuy,
      amountIn: trade.amountIn,
      amountOut: trade.amountOut,
      tradingKntqAfter: trade.tradingKntqAfter,
      openPositionsCount: trade.openPositionsCount,
      txHash: trade.txHash.toLowerCase() as Hex,
      blockNumber: Number(trade.blockNumber),
      timestamp: Number(trade.timestamp),
    };
  });

  const recentSnapshots =
    snapshotsAsc.length > ALPHA_VAULT_DETAIL_SNAPSHOT_LIMIT
      ? snapshotsAsc.slice(-ALPHA_VAULT_DETAIL_SNAPSHOT_LIMIT)
      : snapshotsAsc;
  const snapshots: AlphaVaultSnapshot[] = recentSnapshots.map((snap) => ({
    timestamp: Number(snap.timestamp),
    blockNumber: Number(snap.blockNumber),
    epochId: snap.epochId,
    navPerShare: snap.navPerShare,
    tradingKntq: snap.tradingKntq,
    totalOpenCostBasisKntq: snap.totalOpenCostBasisKntq,
    tvlKntq: snap.tvlKntq,
  }));

  return {
    vault,
    positions,
    trades,
    snapshots,
    pendingDepositsKntq: vaultRow.pendingDepositsKntq,
    pendingRedeemShares: vaultRow.pendingRedeemShares,
  };
}

function buildAlphaVaultUserResponse(
  account: Address,
  vaultRows: readonly schema.AlphaVaultRow[],
  requestRows: readonly schema.AlphaVaultRequestRow[],
  nowSec: number,
): AlphaVaultUserResponse {
  const accountLower = account.toLowerCase();
  const reqByKey = new Map<string, schema.AlphaVaultRequestRow>();
  for (const req of requestRows) {
    reqByKey.set(alphaVaultKey(req.deployment, req.vaultAddress), req);
  }

  const positions: AlphaVaultUserPosition[] = [];
  let totalClaimableKntq = 0n;
  let totalEstimatedKntq = 0n;

  for (const vault of vaultRows) {
    const key = alphaVaultKey(vault.deployment, vault.address);
    const req = reqByKey.get(key);
    const isManager = vault.manager.toLowerCase() === accountLower;
    const managerFeeClaimable = isManager ? BigInt(vault.managerFeeClaimable) : 0n;

    if (!req && managerFeeClaimable === 0n) continue;

    const shares = req ? BigInt(req.shares) : 0n;
    const pendingDepositKntq = req ? BigInt(req.pendingDepositKntq) : 0n;
    const pendingRedeemShares = req ? BigInt(req.pendingRedeemShares) : 0n;
    const claimableRedeemKntq = req ? BigInt(req.claimableRedeemKntq) : 0n;

    if (
      shares === 0n &&
      pendingDepositKntq === 0n &&
      pendingRedeemShares === 0n &&
      claimableRedeemKntq === 0n &&
      managerFeeClaimable === 0n
    ) {
      continue;
    }

    const tvlKntq = BigInt(vault.tradingKntq) + BigInt(vault.totalOpenCostBasisKntq);
    const totalShares = BigInt(vault.totalShares);
    const estimatedKntqValue =
      ((shares + pendingRedeemShares) * (tvlKntq + ALPHA_VAULT_VIRTUAL_ASSETS)) /
      (totalShares + ALPHA_VAULT_VIRTUAL_SHARES);

    const redeemRequestedAt =
      req?.redeemRequestedAt != null && Number(req.redeemRequestedAt) > 0
        ? Number(req.redeemRequestedAt)
        : 0;
    const emergencyExitAt =
      pendingRedeemShares > 0n && redeemRequestedAt > 0
        ? redeemRequestedAt + ALPHA_VAULT_EMERGENCY_EXIT_SECONDS
        : 0;
    const emergencyExitReady =
      pendingRedeemShares > 0n && redeemRequestedAt > 0 && nowSec >= emergencyExitAt;

    totalClaimableKntq += claimableRedeemKntq + managerFeeClaimable;
    totalEstimatedKntq += estimatedKntqValue;

    positions.push({
      vaultAddress: getAddress(vault.address),
      vaultName: vault.name,
      isAiAgent: vault.isAiAgent,
      deployment: vault.deployment,
      shares: shares.toString(),
      estimatedKntqValue: estimatedKntqValue.toString(),
      shareUnlockAt: req ? Number(req.shareUnlockAt) : 0,
      pendingDepositKntq: pendingDepositKntq.toString(),
      pendingRedeemShares: pendingRedeemShares.toString(),
      redeemRequestedAt,
      claimableRedeemKntq: claimableRedeemKntq.toString(),
      managerFeeClaimable: managerFeeClaimable.toString(),
      emergencyExitReady,
      emergencyExitAt,
    });
  }

  positions.sort((a, b) => {
    const claimA = BigInt(a.claimableRedeemKntq) + BigInt(a.managerFeeClaimable) > 0n ? 0 : 1;
    const claimB = BigInt(b.claimableRedeemKntq) + BigInt(b.managerFeeClaimable) > 0n ? 0 : 1;
    if (claimA !== claimB) return claimA - claimB;
    return (
      compareUintStringsDesc(a.estimatedKntqValue, b.estimatedKntqValue) ||
      compareHexAsc(a.vaultAddress, b.vaultAddress)
    );
  });

  return {
    account,
    positions,
    totalClaimableKntq: totalClaimableKntq.toString(),
    totalEstimatedKntq: totalEstimatedKntq.toString(),
  };
}

function parseAlphaVaultIndexedEventRow(
  row: schema.IndexedEventRow,
): AlphaVaultWsEventRecord | null {
  let parsed: { address?: string; args?: Record<string, unknown> };
  try {
    parsed = JSON.parse(row.payloadJson) as { address?: string; args?: Record<string, unknown> };
  } catch {
    return null;
  }
  const rawVaultAddr = row.alphaVaultAddress ?? parsed.address;
  if (!rawVaultAddr) return null;

  let vaultAddress: Address;
  try {
    vaultAddress = getAddress(rawVaultAddr);
  } catch {
    return null;
  }

  const args = parsed.args ?? {};
  const blockNumber = Number(row.blockNumber);
  const timestamp = Number(row.blockTimestamp);
  const txHash = row.txHash.toLowerCase();

  if (row.kind === 'EpochSettled') {
    return {
      id: `vault_settled:${row.deployment}:${row.id}`,
      blockNumber,
      logIndex: row.logIndex,
      event: {
        type: 'vault_settled',
        deployment: row.deployment,
        vaultAddress,
        blockNumber,
        timestamp,
        payload: {
          txHash,
          logIndex: row.logIndex,
          epochId: Number(extractSerializedBigInt(args.epochId)),
          navPerShare: extractSerializedBigInt(args.navPerShare),
          highWaterMarkNavPerShare: extractSerializedBigInt(args.highWaterMarkNavPerShare),
          tradingKntq: extractSerializedBigInt(args.tradingKntq),
          totalShares: extractSerializedBigInt(args.totalShares),
          managerFeeKntq: extractSerializedBigInt(args.managerFeeKntq),
          burnFeeKntq: extractSerializedBigInt(args.burnFeeKntq),
          depositsFilledKntq: extractSerializedBigInt(args.depositsFilledKntq),
          redemptionsFilledKntq: extractSerializedBigInt(args.redemptionsFilledKntq),
        },
      },
    };
  }

  if (row.kind === 'OperatorPausedByDrawdown') {
    return {
      id: `vault_paused:${row.deployment}:${row.id}`,
      blockNumber,
      logIndex: row.logIndex,
      event: {
        type: 'vault_paused',
        deployment: row.deployment,
        vaultAddress,
        blockNumber,
        timestamp,
        payload: {
          txHash,
          logIndex: row.logIndex,
          operatorPaused: true,
          dayStartEquityKntq: extractSerializedBigInt(args.dayStartEquityKntq),
          currentBookEquityKntq: extractSerializedBigInt(args.currentBookEquityKntq),
          dailyDrawdownLimitBps: Number(extractSerializedBigInt(args.dailyDrawdownLimitBps)),
        },
      },
    };
  }

  return null;
}

function mergeAlphaVaultWsEvents(
  tradeRows: readonly schema.AlphaVaultTradeRow[],
  indexedEventRows: readonly schema.IndexedEventRow[],
  symbolMap: ReadonlyMap<string, string>,
  safeLimit: number,
): AlphaVaultWsEventRecord[] {
  const merged: AlphaVaultWsEventRecord[] = [];

  for (const trade of tradeRows) {
    const tokenAddr = getAddress(trade.token);
    const blockNumber = Number(trade.blockNumber);
    merged.push({
      id: `vault_trade:${trade.deployment}:${trade.txHash.toLowerCase()}:${trade.logIndex}`,
      blockNumber,
      logIndex: trade.logIndex,
      event: {
        type: 'vault_trade',
        deployment: trade.deployment,
        vaultAddress: getAddress(trade.vaultAddress),
        blockNumber,
        timestamp: Number(trade.timestamp),
        payload: {
          txHash: trade.txHash.toLowerCase(),
          logIndex: trade.logIndex,
          caller: getAddress(trade.caller),
          token: tokenAddr,
          symbol: symbolMap.get(tokenAddr.toLowerCase()) || 'TOKEN',
          isBuy: trade.isBuy,
          amountIn: trade.amountIn,
          amountOut: trade.amountOut,
          tradingKntqAfter: trade.tradingKntqAfter,
          openPositionsCount: trade.openPositionsCount,
        },
      },
    });
  }

  for (const row of indexedEventRows) {
    const parsed = parseAlphaVaultIndexedEventRow(row);
    if (parsed) merged.push(parsed);
  }

  merged.sort(
    (a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex || b.id.localeCompare(a.id),
  );

  return merged.slice(0, safeLimit).reverse();
}
