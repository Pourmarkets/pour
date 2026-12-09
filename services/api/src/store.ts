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
  candles1m,
  dailyArenaEntries,
  dailyArenaEpochs,
  dividendConversions,
  indexerState,
  preminedSalts,
  swaps,
  tokenImages,
  tokens,
  xVaultBalances,
} from '@pour/indexer/schema';
import { getAssetDecimals } from '@pour/indexer/store';
import {
  type ArenaLeaderboard,
  type ArenaReferrerEntry,
  type ArenaTokenEntry,
  CHALLENGE_WINDOW,
  type CanonicalStats,
  type Candle1m,
  CursorStringSchema,
  DecimalStringSchema,
  ELYSIUM_ADDRESSES,
  EPOCH_DURATION,
  type FreshnessState,
  HARD_ASSET_CATALOG,
  type TokenFilter,
  type TokenSort,
  type TokenSummary,
  type UnclaimedXVault,
  computeArenaPayouts,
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
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { ApiError } from './errors.js';

const MAX_EXPIRES_SORT_KEY = Number.MAX_SAFE_INTEGER;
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

export interface TokenDetailResult {
  readonly token: TokenSummary;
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

export interface CursorPageResult<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  readonly limit: number;
}

export interface RepositoryOptions {
  readonly hypeUsdPrice?: string;
  readonly quoteUsdPrices?: ReadonlyMap<Address, string>;
  readonly assetFilters?: {
    readonly gold?: readonly Address[];
    readonly silver?: readonly Address[];
  };
  readonly now?: () => number;
}

export interface PourApiRepository {
  healthCheck(): Promise<HealthStatus>;
  getCanonicalStats(): Promise<CanonicalStats>;
  listTokens(query: TokenListQuery): Promise<CursorPageResult<TokenSummary>>;
  getTokenDetail(address: Address): Promise<TokenDetailResult | null>;
  getTokenCandles(address: Address, query: TokenCandlesQuery): Promise<TokenCandlesResult | null>;
  getTokenImage(address: Address): Promise<StoredTokenImage | null>;
  putTokenImage(address: Address, image: StoredTokenImage): Promise<void>;
  getArenaLeaderboard(epoch?: number): Promise<ArenaLeaderboard>;
  listUnclaimedXVaults(query: UnclaimedXVaultsQuery): Promise<CursorPageResult<UnclaimedXVault>>;
  getReservedSaltForCreator(creator: Address, nowSeconds: number): Promise<ReservedSaltRecord | null>;
  claimAvailableSalt(creator: Address, nowSeconds: number, expiresAt: number): Promise<ReservedSaltRecord | null>;
  upsertReservedSalt(record: ReservedSaltRecord): Promise<void>;
  getSaltPoolStats(nowSeconds: number): Promise<SaltPoolStats>;
}

interface NormalizedRepoContext {
  readonly hypeUsdPrice: string;
  readonly quoteUsdPrices: ReadonlyMap<Address, string>;
  readonly goldAddresses: readonly Address[];
  readonly silverAddresses: readonly Address[];
  readonly now?: () => number;
}

function createRepoContext(options: RepositoryOptions = {}): NormalizedRepoContext {
  const hypeUsdPrice = DecimalStringSchema.parse(options.hypeUsdPrice ?? '25');
  const quoteUsdPrices = new Map<Address, string>([
    [zeroAddress, hypeUsdPrice],
    [ELYSIUM_ADDRESSES.WHYPE, hypeUsdPrice],
    [ELYSIUM_ADDRESSES.KHYPE, hypeUsdPrice],
    [ELYSIUM_ADDRESSES.USDC, '1'],
  ]);
  if (options.quoteUsdPrices) {
    for (const [addr, price] of options.quoteUsdPrices.entries()) {
      quoteUsdPrices.set(getAddress(addr), DecimalStringSchema.parse(price));
    }
  }

  const metalDefaults = HARD_ASSET_CATALOG.filter((asset) => asset.category === 'metal');
  const goldDefaults = metalDefaults
    .filter((asset) => /gold|xaut|gld/i.test(asset.symbol))
    .map((asset) => getAddress(asset.address));
  const silverDefaults = metalDefaults
    .filter((asset) => /silver|slv/i.test(asset.symbol))
    .map((asset) => getAddress(asset.address));

  const goldAddresses = dedupeAddresses([...goldDefaults, ...(options.assetFilters?.gold ?? [])]);
  const silverAddresses = dedupeAddresses([...silverDefaults, ...(options.assetFilters?.silver ?? [])]);

  return {
    hypeUsdPrice,
    quoteUsdPrices,
    goldAddresses,
    silverAddresses,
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

function mapTokenSummary(row: schema.TokenRow): TokenSummary {
  const address = getAddress(row.address);
  return {
    address,
    poolId: row.poolId.toLowerCase() as Hex,
    name: row.name,
    symbol: row.symbol,
    creator: getAddress(row.creator),
    quoteAsset: getAddress(row.quoteAsset),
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
    priceUsd: normalizeDecimalString(row.priceUsd),
    marketCapUsd: normalizeDecimalString(row.marketCapUsd),
    volume24hUsd: normalizeDecimalString(row.volume24hUsd),
    totalDividendsUsd: normalizeDecimalString(row.totalDividendsUsd),
    imageUrl: row.hasImage ? `/v1/tokens/${address}/image` : null,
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

  const payouts = computeArenaPayouts({
    epochPot: epochPotWei,
    winningTokenFees,
    topReferrers: eligibleReferrers.map((r) => ({
      referrer: r.address,
      epochRefFees: BigInt(r.feesHype),
    })),
  });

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
    projectedPrizeHype: (payouts.referrerAwards[rank]?.award ?? 0n).toString(),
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

  async getCanonicalStats(): Promise<CanonicalStats> {
    const [stateRow] = await this.db.select().from(indexerState).where(eq(indexerState.id, 1)).limit(1);
    const chainNow = this.ctx.now ? this.ctx.now() : (stateRow?.updatedAt ?? Math.floor(Date.now() / 1000));
    const activeEpoch = Math.floor(chainNow / Number(EPOCH_DURATION)).toString();

    const [epochRow] = await this.db
      .select({ potHype: dailyArenaEpochs.potHype })
      .from(dailyArenaEpochs)
      .where(eq(dailyArenaEpochs.epoch, activeEpoch))
      .limit(1);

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
        unclaimedAmount: xVaultBalances.unclaimedAmount,
      })
      .from(xVaultBalances)
      .where(gt(xVaultBalances.unclaimedAmount, '0'));

    let totalUnclaimedXUsd = '0';
    for (const row of vaultRows) {
      const usd = computeUsdFromWei(row.unclaimedAmount, getAddress(row.quoteAsset), this.ctx);
      totalUnclaimedXUsd = addDecimals(totalUnclaimedXUsd, usd);
    }

    const dailyPotHype = epochRow?.potHype ?? '0';
    const dailyPotUsd = computeUsdFromWei(dailyPotHype, zeroAddress, this.ctx);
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
    }

    const trimmedQ = query.q?.trim();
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

    const baseQuery = this.db.select().from(tokens);
    const filteredQuery = conditions.length > 0 ? baseQuery.where(and(...conditions)) : baseQuery;
    const rows = await filteredQuery.orderBy(...orderCols).limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit).map(mapTokenSummary);
    const last = sliced[sliced.length - 1];

    return {
      items: sliced,
      nextCursor: hasMore && last ? encodeTokenCursor(last, query.sort) : null,
      hasMore,
      limit: query.limit,
    };
  }

  async getTokenDetail(address: Address): Promise<TokenDetailResult | null> {
    const normalized = getAddress(address);
    const [tokenRow] = await this.db.select().from(tokens).where(eq(tokens.address, normalized)).limit(1);
    if (!tokenRow) return null;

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

    return {
      token: mapTokenSummary(tokenRow),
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
    const [tokenRow] = await this.db.select().from(tokens).where(eq(tokens.address, normalized)).limit(1);
    if (!tokenRow) return null;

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

    return {
      token: mapTokenSummary(tokenRow),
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

  async putTokenImage(address: Address, image: StoredTokenImage): Promise<void> {
    const normalized = getAddress(address);
    await this.db.transaction(async (tx) => {
      await tx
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
        });
      await tx.update(tokens).set({ hasImage: true }).where(eq(tokens.address, normalized));
    });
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
    const [epochRow] = await this.db
      .select()
      .from(dailyArenaEpochs)
      .where(eq(dailyArenaEpochs.epoch, epochStr))
      .limit(1);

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
    const referrerRows: RawArenaReferrerRow[] = [];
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
        referrerRows.push({
          address,
          feesHype: row.feesHype,
          uniqueParticipants: row.uniqueParticipants,
          score: row.score,
          proposedRank: row.proposedRank,
        });
      }
    }

    return assembleArenaLeaderboard({
      epoch: targetEpoch,
      epochRow: epochRow ?? null,
      tokenRows,
      referrerRows,
      ctx: this.ctx,
    });
  }

  async listUnclaimedXVaults(query: UnclaimedXVaultsQuery): Promise<CursorPageResult<UnclaimedXVault>> {
    const nowSeconds = this.nowSeconds();
    const conditions: SQL[] = [gt(xVaultBalances.unclaimedAmount, '0')];

    if (!query.includeExpired) {
      conditions.push(or(eq(xVaultBalances.expiresAt, 0), gt(xVaultBalances.expiresAt, nowSeconds))!);
    }

    const trimmedQ = query.q?.trim();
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

    const hasMore = rows.length > query.limit;
    const sliced: UnclaimedXVault[] = rows.slice(0, query.limit).map((row) => {
      const quoteAsset = getAddress(row.quoteAsset);
      return {
        handleHash: row.handleHash.toLowerCase() as Hex,
        xHandle: row.xHandle,
        boundWallet: row.boundWallet ? getAddress(row.boundWallet) : null,
        boundXUserId: row.boundXUserId,
        token: getAddress(row.tokenAddress),
        tokenSymbol: row.tokenSymbol ?? 'POUR',
        quoteAsset,
        unclaimedAmount: row.unclaimedAmount,
        unclaimedUsd: computeUsdFromWei(row.unclaimedAmount, quoteAsset, this.ctx),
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
        ),
      )
      .orderBy(desc(preminedSalts.reservationExpiresAt))
      .limit(1);
    return row ? mapSaltRow(row) : null;
  }

  async claimAvailableSalt(
    creator: Address,
    nowSeconds: number,
    expiresAt: number,
  ): Promise<ReservedSaltRecord | null> {
    const normalized = getAddress(creator);
    const [candidate] = await this.db
      .select({ userSalt: preminedSalts.userSalt })
      .from(preminedSalts)
      .where(
        and(
          isNull(preminedSalts.consumedTxHash),
          or(isNull(preminedSalts.reservationExpiresAt), lte(preminedSalts.reservationExpiresAt, nowSeconds)),
        ),
      )
      .orderBy(asc(preminedSalts.createdAt), asc(preminedSalts.userSalt))
      .limit(1);

    if (!candidate) return null;

    const [claimed] = await this.db
      .update(preminedSalts)
      .set({
        creatorAddress: normalized,
        reservedAt: nowSeconds,
        reservationExpiresAt: expiresAt,
      })
      .where(
        and(
          eq(preminedSalts.userSalt, candidate.userSalt),
          isNull(preminedSalts.consumedTxHash),
          or(isNull(preminedSalts.reservationExpiresAt), lte(preminedSalts.reservationExpiresAt, nowSeconds)),
        ),
      )
      .returning();

    return claimed ? mapSaltRow(claimed) : null;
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

  async getSaltPoolStats(nowSeconds: number): Promise<SaltPoolStats> {
    const [row] = await this.db
      .select({
        consumed: sql<number>`count(*) filter (where ${preminedSalts.consumedTxHash} is not null)::int`,
        reserved: sql<number>`count(*) filter (where ${preminedSalts.consumedTxHash} is null and ${preminedSalts.reservationExpiresAt} is not null and ${preminedSalts.reservationExpiresAt} > ${nowSeconds})::int`,
        available: sql<number>`count(*) filter (where ${preminedSalts.consumedTxHash} is null and (${preminedSalts.reservationExpiresAt} is null or ${preminedSalts.reservationExpiresAt} <= ${nowSeconds}))::int`,
      })
      .from(preminedSalts)
      .where(or(isNotNull(preminedSalts.userSalt), isNull(preminedSalts.userSalt)));

    return {
      available: row?.available ?? 0,
      reserved: row?.reserved ?? 0,
      consumed: row?.consumed ?? 0,
      suffix: '901d',
    };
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
  readonly arenaEpochs = new Map<number, InMemoryArenaSeed>();
  readonly xVaults: InMemoryXVaultSeed[] = [];
  readonly salts = new Map<string, ReservedSaltRecord>();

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
    };
    this.tokensMap.set(address, row);
  }

  async healthCheck(): Promise<HealthStatus> {
    if (this.dbDown) {
      return { ok: false, db: 'down', freshnessState: 'stale', indexedBlock: 0 };
    }
    return {
      ok: true,
      db: 'up',
      freshnessState: this.freshnessState,
      indexedBlock: this.indexedBlock,
    };
  }

  async getCanonicalStats(): Promise<CanonicalStats> {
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
    return {
      dailyPotUsd: computeUsdFromWei(dailyPotHype, zeroAddress, this.ctx),
      dailyPotHype,
      totalUnclaimedXUsd: normalizeDecimalString(totalUnclaimedXUsd),
      totalDividendsPaidUsd: normalizeDecimalString(totalDividendsPaidUsd),
      totalPourBurned: formatDecimalFromBigInt(BigInt(this.totalPourBurnedWei), 18, 18),
      totalLaunches: this.totalLaunchesOverride ?? this.tokensMap.size,
      totalVolume24hUsd: normalizeDecimalString(totalVolume24hUsd),
      freshnessState: this.freshnessState,
      indexedBlock: this.indexedBlock,
    };
  }

  async listTokens(query: TokenListQuery): Promise<CursorPageResult<TokenSummary>> {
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

    let summaries = [...this.tokensMap.values()].map(mapTokenSummary);

    summaries = summaries.filter((token) => {
      if (filterSet) {
        if (!filterSet.has(token.dividendRewardAsset) && !filterSet.has(token.quoteAsset)) {
          return false;
        }
      } else if (query.filter === 'x-claimable') {
        if (token.vaultMode !== 1 && token.vaultMode !== 2) return false;
      } else if (query.filter === 'cto') {
        if (!token.isCto) return false;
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
  }

  async getTokenDetail(address: Address): Promise<TokenDetailResult | null> {
    const normalized = getAddress(address);
    const row = this.tokensMap.get(normalized);
    if (!row) return null;

    const recentSwaps = [...(this.swapsByToken.get(normalized) ?? [])]
      .sort((a, b) => (b.blockNumber !== a.blockNumber ? b.blockNumber - a.blockNumber : b.logIndex - a.logIndex))
      .slice(0, 50);

    const recentConversions = [...(this.conversionsByToken.get(normalized) ?? [])]
      .sort((a, b) => (b.blockNumber !== a.blockNumber ? b.blockNumber - a.blockNumber : b.id.localeCompare(a.id)))
      .slice(0, 50);

    return {
      token: mapTokenSummary(row),
      recentSwaps,
      recentConversions,
    };
  }

  async getTokenCandles(address: Address, query: TokenCandlesQuery): Promise<TokenCandlesResult | null> {
    const normalized = getAddress(address);
    const row = this.tokensMap.get(normalized);
    if (!row) return null;

    const all = [...(this.candlesByToken.get(normalized) ?? [])]
      .filter((c) => (query.from === undefined || c.bucket >= query.from) && (query.to === undefined || c.bucket <= query.to))
      .sort((a, b) => a.bucket - b.bucket);

    const candles =
      query.from !== undefined ? all.slice(0, query.limit) : all.slice(Math.max(0, all.length - query.limit));

    return {
      token: mapTokenSummary(row),
      candles,
    };
  }

  async getTokenImage(address: Address): Promise<StoredTokenImage | null> {
    return this.imagesByToken.get(getAddress(address)) ?? null;
  }

  async putTokenImage(address: Address, image: StoredTokenImage): Promise<void> {
    const normalized = getAddress(address);
    this.imagesByToken.set(normalized, image);
    const row = this.tokensMap.get(normalized);
    if (row) {
      row.hasImage = true;
    }
  }

  async getArenaLeaderboard(epoch?: number): Promise<ArenaLeaderboard> {
    const chainNow = this.ctx.now ? this.ctx.now() : (this.stateUpdatedAt ?? Math.floor(Date.now() / 1000));
    const targetEpoch = epoch ?? Math.floor(chainNow / Number(EPOCH_DURATION));
    const seed = this.arenaEpochs.get(targetEpoch);

    return assembleArenaLeaderboard({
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
    });
  }

  async listUnclaimedXVaults(query: UnclaimedXVaultsQuery): Promise<CursorPageResult<UnclaimedXVault>> {
    const nowSeconds = this.nowSeconds();
    const qLower = query.q?.trim().toLowerCase() ?? '';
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
  }

  async getReservedSaltForCreator(creator: Address, nowSeconds: number): Promise<ReservedSaltRecord | null> {
    const normalized = getAddress(creator);
    let best: ReservedSaltRecord | null = null;
    for (const row of this.salts.values()) {
      if (
        row.creatorAddress === normalized &&
        row.consumedTxHash === null &&
        row.reservationExpiresAt !== null &&
        row.reservationExpiresAt > nowSeconds
      ) {
        if (!best || row.reservationExpiresAt > (best.reservationExpiresAt ?? 0)) {
          best = row;
        }
      }
    }
    return best;
  }

  async claimAvailableSalt(
    creator: Address,
    nowSeconds: number,
    expiresAt: number,
  ): Promise<ReservedSaltRecord | null> {
    const normalized = getAddress(creator);
    const candidates = [...this.salts.values()]
      .filter(
        (row) =>
          row.consumedTxHash === null &&
          (row.reservationExpiresAt === null || row.reservationExpiresAt <= nowSeconds),
      )
      .sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : compareHexAsc(a.userSalt, b.userSalt)));

    const first = candidates[0];
    if (!first) return null;

    const updated: ReservedSaltRecord = {
      ...first,
      creatorAddress: normalized,
      reservedAt: nowSeconds,
      reservationExpiresAt: expiresAt,
    };
    this.salts.set(updated.userSalt.toLowerCase(), updated);
    return updated;
  }

  async upsertReservedSalt(record: ReservedSaltRecord): Promise<void> {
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
  }

  async getSaltPoolStats(nowSeconds: number): Promise<SaltPoolStats> {
    let available = 0;
    let reserved = 0;
    let consumed = 0;
    for (const row of this.salts.values()) {
      if (row.consumedTxHash !== null) {
        consumed += 1;
      } else if (row.reservationExpiresAt !== null && row.reservationExpiresAt > nowSeconds) {
        reserved += 1;
      } else {
        available += 1;
      }
    }
    return { available, reserved, consumed, suffix: '901d' };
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
