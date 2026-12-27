import { PGlite } from '@electric-sql/pglite';
import { ELYSIUM_ADDRESSES } from '@pour/shared';
import * as schema from '@pour/indexer/schema';
import { drizzle, type PgliteQueryResultHKT } from 'drizzle-orm/pglite';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Address, type Hex, getAddress, keccak256, toBytes, zeroAddress } from 'viem';
import { PostgresApiRepository } from '../store.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const TRADER = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const REF_1 = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const REF_2 = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');
const GOLD_ADDR = getAddress('0x9000000000000000000000000000000000000001');
const SILVER_ADDR = getAddress('0x9000000000000000000000000000000000000002');

function tokAddr(n: number): Address {
  return getAddress(`0x${n.toString(16).padStart(36, '0')}901d`);
}

function b32(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

describe('PostgresApiRepository against real PostgreSQL (PGlite)', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: PostgresApiRepository<PgliteQueryResultHKT>;

  const now = 1_700_000_100;
  const activeEpoch = Math.floor(now / 86_400);

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    const { apply } = await pushSchema(schema, drizzle(pg));
    await apply();
    repo = new PostgresApiRepository(db, {
      hypeUsdPrice: '25',
      assetFilters: {
        gold: [GOLD_ADDR],
        silver: [SILVER_ADDR],
      },
      now: () => now,
    });
  });

  afterAll(async () => {
    await pg.close();
  });

  beforeEach(async () => {
    await pg.exec(`
      TRUNCATE TABLE
        indexer_state, deployment_indexer_state, indexed_blocks, tokens, swaps, candles_1m,
        dividend_conversions, filler_fills, x_vault_balances, daily_arena_epochs,
        daily_arena_entries, token_images, token_metadata, premined_salts, indexed_events
      RESTART IDENTITY;
    `);
  });

  it('executes cursor pagination, multi-filter, ILIKE search, detail, and candles in Postgres', async () => {
    await db.insert(schema.indexerState).values({
      id: 1,
      chainId: 99901,
      lastIndexedBlock: 500n,
      lastIndexedHash: b32(500),
      finalizedBlock: 450n,
      headBlock: 505n,
      freshnessState: 'live',
      totalPourBurned: (150n * 10n ** 18n).toString(),
      totalLaunches: 5,
      updatedAt: now,
    });

    const tokenRows: schema.NewTokenRow[] = [
      {
        address: tokAddr(1),
        poolId: b32(1),
        name: 'Gold Rush',
        symbol: 'GLDR',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: GOLD_ADDR,
        xHandleHash: b32(0),
        xHandle: null,
        isCto: false,
        ctoOriginAddress: null,
        totalFeeBps: 200,
        feeLocked: false,
        antiSniperEnabled: true,
        tokenIsCurrency0: true,
        launchedAt: now - 100,
        launchBlock: 100n,
        launchTxHash: b32(101),
        priceUsd: '0.01',
        marketCapUsd: '10000000',
        volume24hUsd: '50000',
        totalDividendsUsd: '1200',
        hasImage: true,
      },
      {
        address: tokAddr(2),
        poolId: b32(2),
        name: 'Silver Bullet',
        symbol: 'SLVB',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 1,
        dividendRewardAsset: zeroAddress,
        xHandleHash: keccak256(toBytes('silverkol')),
        xHandle: 'silverkol',
        isCto: false,
        ctoOriginAddress: null,
        totalFeeBps: 200,
        feeLocked: true,
        antiSniperEnabled: false,
        tokenIsCurrency0: true,
        launchedAt: now - 80,
        launchBlock: 110n,
        launchTxHash: b32(102),
        priceUsd: '0.005',
        marketCapUsd: '5000000',
        volume24hUsd: '90000',
        totalDividendsUsd: '0',
        hasImage: false,
      },
      {
        address: tokAddr(3),
        poolId: b32(3),
        name: 'SpaceX Rocket',
        symbol: 'SPCX',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 2,
        dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
        xHandleHash: keccak256(toBytes('elonfan')),
        xHandle: 'elonfan',
        isCto: true,
        ctoOriginAddress: getAddress('0x7777777777777777777777777777777777777777'),
        totalFeeBps: 300,
        feeLocked: false,
        antiSniperEnabled: true,
        tokenIsCurrency0: false,
        launchedAt: now - 60,
        launchBlock: 120n,
        launchTxHash: b32(103),
        priceUsd: '0.02',
        marketCapUsd: '20000000',
        volume24hUsd: '30000',
        totalDividendsUsd: '4500',
        hasImage: false,
      },
      {
        address: tokAddr(4),
        poolId: b32(4),
        name: 'Nvidia AI',
        symbol: 'NVDAX',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: ELYSIUM_ADDRESSES.WNVDAX,
        xHandleHash: b32(0),
        xHandle: null,
        isCto: false,
        ctoOriginAddress: null,
        totalFeeBps: 100,
        feeLocked: false,
        antiSniperEnabled: false,
        tokenIsCurrency0: true,
        launchedAt: now - 40,
        launchBlock: 130n,
        launchTxHash: b32(104),
        priceUsd: '0.015',
        marketCapUsd: '15000000',
        volume24hUsd: '30000',
        totalDividendsUsd: '800',
        hasImage: false,
      },
      {
        address: tokAddr(5),
        poolId: b32(5),
        name: 'Silver Star',
        symbol: 'SLVS',
        creator: CREATOR,
        quoteAsset: SILVER_ADDR,
        vaultMode: 3,
        dividendRewardAsset: zeroAddress,
        xHandleHash: b32(0),
        xHandle: null,
        isCto: false,
        ctoOriginAddress: null,
        totalFeeBps: 200,
        feeLocked: false,
        antiSniperEnabled: false,
        tokenIsCurrency0: true,
        launchedAt: now - 20,
        launchBlock: 140n,
        launchTxHash: b32(105),
        priceUsd: '0.001',
        marketCapUsd: '1000000',
        volume24hUsd: '10000',
        totalDividendsUsd: '100',
        hasImage: false,
      },
    ];
    await db.insert(schema.tokens).values(tokenRows);

    // Multi-page cursor pagination with sort=volume24h (limit=2)
    const page1 = await repo.listTokens({ limit: 2, filter: 'all', sort: 'volume24h' });
    expect(page1.items.map((i) => i.symbol)).toEqual(['SLVB', 'GLDR']);
    expect(page1.items[1]?.imageUrl).toBe(`/v1/tokens/${tokAddr(1)}/image`);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await repo.listTokens({
      cursor: page1.nextCursor!,
      limit: 2,
      filter: 'all',
      sort: 'volume24h',
    });
    expect(page2.items.map((i) => i.symbol)).toEqual(['SPCX', 'NVDAX']);
    expect(page2.hasMore).toBe(true);

    const page3 = await repo.listTokens({
      cursor: page2.nextCursor!,
      limit: 2,
      filter: 'all',
      sort: 'volume24h',
    });
    expect(page3.items.map((i) => i.symbol)).toEqual(['SLVS']);
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBeNull();

    // Filters + parameterized search (including SQL wildcard literal safety)
    const goldPage = await repo.listTokens({ limit: 10, filter: 'gold', sort: 'newest' });
    expect(goldPage.items.map((i) => i.symbol)).toEqual(['GLDR']);

    const silverPage = await repo.listTokens({ limit: 10, filter: 'silver', sort: 'newest' });
    expect(silverPage.items.map((i) => i.symbol)).toEqual(['SLVS']);

    const xClaimPage = await repo.listTokens({ limit: 10, filter: 'x-claimable', sort: 'newest' });
    expect(xClaimPage.items.map((i) => i.symbol)).toEqual(['SPCX', 'SLVB']);

    const ctoPage = await repo.listTokens({ limit: 10, filter: 'cto', sort: 'newest' });
    expect(ctoPage.items.map((i) => i.symbol)).toEqual(['SPCX']);

    const searchPage = await repo.listTokens({ limit: 10, filter: 'all', sort: 'newest', q: 'elon' });
    expect(searchPage.items.map((i) => i.symbol)).toEqual(['SPCX']);

    // Trending tie-break: SPCX & NVDAX both have volume24hUsd = 30000; NVDAX launched later so NVDAX precedes SPCX
    const trendingP1 = await repo.listTokens({ limit: 3, filter: 'all', sort: 'trending' });
    expect(trendingP1.items.map((i) => i.symbol)).toEqual(['SLVB', 'GLDR', 'NVDAX']);
    const trendingP2 = await repo.listTokens({
      cursor: trendingP1.nextCursor!,
      limit: 3,
      filter: 'all',
      sort: 'trending',
    });
    expect(trendingP2.items.map((i) => i.symbol)).toEqual(['SPCX', 'SLVS']);

    const literalPercentPage = await repo.listTokens({ limit: 10, filter: 'all', sort: 'newest', q: '%' });
    expect(literalPercentPage.items).toHaveLength(0);

    // Candles & token detail
    await db.insert(schema.swaps).values({
      id: `${b32(99)}:0`,
      blockNumber: 125n,
      blockTimestamp: now - 30,
      txHash: b32(99),
      logIndex: 0,
      poolId: b32(1),
      tokenAddress: tokAddr(1),
      quoteAsset: zeroAddress,
      trader: TRADER,
      referrer: REF_1,
      isBuy: true,
      amountToken: (1000n * 10n ** 18n).toString(),
      amountQuote: (2n * 10n ** 18n).toString(),
      priceQuote: '0.0004',
      priceUsd: '0.01',
      volumeUsd: '50',
      protocolFee: '8000000000000000',
      creatorFee: '32000000000000000',
      referrerFee: '2000000000000000',
      effectiveFeeBps: 200,
    });
    await db.insert(schema.candles1m).values([
      {
        tokenAddress: tokAddr(1),
        bucket: 1_699_999_980,
        open: '0.008',
        high: '0.012',
        low: '0.007',
        close: '0.01',
        volumeQuote: '2',
        volumeUsd: '50',
        trades: 3,
        lastBlockNumber: 125n,
      },
      {
        tokenAddress: tokAddr(1),
        bucket: 1_700_000_040,
        open: '0.01',
        high: '0.015',
        low: '0.009',
        close: '0.014',
        volumeQuote: '4',
        volumeUsd: '100',
        trades: 5,
        lastBlockNumber: 126n,
      },
    ]);

    const detail = await repo.getTokenDetail(tokAddr(1));
    expect(detail?.token.symbol).toBe('GLDR');
    expect(detail?.recentSwaps).toHaveLength(1);

    const candles = await repo.getTokenCandles(tokAddr(1), { limit: 10 });
    expect(candles?.candles.map((c) => c.bucket)).toEqual([1_699_999_980, 1_700_000_040]);
  });

  it('computes canonical stats, arena payouts (50%/20% caps), unclaimed X vaults, images, and salt pool in Postgres', async () => {
    await db.insert(schema.indexerState).values({
      id: 1,
      chainId: 99901,
      lastIndexedBlock: 900n,
      lastIndexedHash: b32(900),
      finalizedBlock: 850n,
      headBlock: 900n,
      freshnessState: 'live',
      totalPourBurned: (10n * 10n ** 18n).toString(),
      totalLaunches: 1,
      updatedAt: now,
    });

    await db.insert(schema.tokens).values({
      address: tokAddr(1),
      poolId: b32(1),
      name: 'Pour Gold',
      symbol: 'PGOLD',
      creator: CREATOR,
      quoteAsset: zeroAddress,
      vaultMode: 2,
      dividendRewardAsset: GOLD_ADDR,
      xHandleHash: keccak256(toBytes('kol_alpha')),
      xHandle: 'kol_alpha',
      isCto: false,
      ctoOriginAddress: null,
      totalFeeBps: 200,
      feeLocked: false,
      antiSniperEnabled: true,
      tokenIsCurrency0: true,
      launchedAt: now - 200,
      launchBlock: 100n,
      launchTxHash: b32(101),
      priceUsd: '1',
      marketCapUsd: '1000000',
      volume24hUsd: '5000',
      totalDividendsUsd: '300',
      hasImage: false,
    });

    const potHype = 100n * 10n ** 18n;
    await db.insert(schema.dailyArenaEpochs).values({
      epoch: activeEpoch.toString(),
      potHype: potHype.toString(),
      finalized: false,
      leadingToken: tokAddr(1),
      leadingTokenScore: (160n * 10n ** 18n).toString(),
      winnerToken: null,
      buybackAmount: '0',
      referrerTotalAwarded: '0',
      rolloverAmount: '0',
      challengeWindowEnd: ((activeEpoch + 1) * 86_400 + 900).toString(),
      finalizedBlock: null,
      updatedAt: now,
    });

    await db.insert(schema.dailyArenaEntries).values([
      {
        epoch: activeEpoch.toString(),
        entryType: 'token',
        address: tokAddr(1),
        feesHype: (40n * 10n ** 18n).toString(), // 50% cap = 20 HYPE (< 70% * 100)
        uniqueParticipants: 16,
        isCtoBoost: false,
        score: (160n * 10n ** 18n).toString(),
        proposedRank: null,
        lastBlockNumber: 900n,
      },
      {
        epoch: activeEpoch.toString(),
        entryType: 'referrer',
        address: REF_1,
        feesHype: (25n * 10n ** 18n).toString(), // 20% cap = 5 HYPE (< 40% * 30 = 12 HYPE)
        uniqueParticipants: 256,
        isCtoBoost: false,
        score: (400n * 10n ** 18n).toString(),
        proposedRank: 0,
        lastBlockNumber: 900n,
      },
      {
        epoch: activeEpoch.toString(),
        entryType: 'referrer',
        address: REF_2,
        feesHype: (100n * 10n ** 18n).toString(), // 25% * 30 = 7.5 HYPE (< 20% * 100 = 20 HYPE)
        uniqueParticipants: 9,
        isCtoBoost: false,
        score: (300n * 10n ** 18n).toString(),
        proposedRank: 1,
        lastBlockNumber: 900n,
      },
    ]);

    const handleHash = keccak256(toBytes('kol_alpha'));
    const handleHashBeta = keccak256(toBytes('kol_beta'));
    await db.insert(schema.xVaultBalances).values([
      {
        handleHash,
        tokenAddress: tokAddr(1),
        quoteAsset: zeroAddress,
        xHandle: 'kol_alpha',
        boundWallet: null,
        boundXUserId: null,
        unclaimedAmount: (4n * 10n ** 18n).toString(), // 4 HYPE * $25 = $100
        claimedAmount: '0',
        expiredBurnedAmount: '0',
        firstAccruedAt: now - 1000,
        expiresAt: now + 86_400,
        lastBlockNumber: 900n,
      },
      {
        handleHash: handleHashBeta,
        tokenAddress: tokAddr(1),
        quoteAsset: ELYSIUM_ADDRESSES.USDC,
        xHandle: 'kol_beta',
        boundWallet: null,
        boundXUserId: null,
        unclaimedAmount: (10n * 10n ** 6n).toString(), // 10 USDC ($10), raw integer 10_000_000 < 4e18
        claimedAmount: '0',
        expiredBurnedAmount: '0',
        firstAccruedAt: now - 800,
        expiresAt: now + 43_200,
        lastBlockNumber: 900n,
      },
    ]);

    const stats = await repo.getCanonicalStats();
    expect(stats.dailyPotHype).toBe(potHype.toString());
    expect(stats.dailyPotUsd).toBe('2500');
    expect(stats.totalUnclaimedXUsd).toBe('110');
    expect(stats.totalDividendsPaidUsd).toBe('300');
    expect(stats.totalPourBurned).toBe('10');
    expect(stats.totalLaunches).toBe(1);
    expect(stats.totalVolume24hUsd).toBe('5000');
    expect(stats.indexedBlock).toBe(900);

    const arena = await repo.getArenaLeaderboard();
    expect(arena.epoch).toBe(activeEpoch);
    expect(arena.potUsd).toBe('2500');
    expect(arena.tokens[0]?.projectedBuybackHype).toBe((20n * 10n ** 18n).toString());
    expect(arena.referrers[0]?.projectedPrizeHype).toBe((5n * 10n ** 18n).toString());
    expect(arena.referrers[1]?.projectedPrizeHype).toBe('7500000000000000000');

    const vaultsP1 = await repo.listUnclaimedXVaults({ limit: 1, includeExpired: false, sort: 'amount' });
    expect(vaultsP1.items).toHaveLength(1);
    expect(vaultsP1.items[0]?.unclaimedUsd).toBe('100');
    expect(vaultsP1.items[0]?.tokenSymbol).toBe('PGOLD');
    expect(vaultsP1.hasMore).toBe(true);

    const vaultsP2 = await repo.listUnclaimedXVaults({
      cursor: vaultsP1.nextCursor!,
      limit: 1,
      includeExpired: false,
      sort: 'amount',
    });
    expect(vaultsP2.items).toHaveLength(1);
    expect(vaultsP2.items[0]?.xHandle).toBe('kol_beta');
    expect(vaultsP2.items[0]?.unclaimedUsd).toBe('10');
    expect(vaultsP2.hasMore).toBe(false);

    const expiringPage1 = await repo.listUnclaimedXVaults({ limit: 1, includeExpired: false, sort: 'expiring' });
    expect(expiringPage1.items.map((v) => v.xHandle)).toEqual(['kol_beta']);
    expect(expiringPage1.hasMore).toBe(true);
    const expiringPage2 = await repo.listUnclaimedXVaults({
      limit: 1,
      cursor: expiringPage1.nextCursor!,
      includeExpired: false,
      sort: 'expiring',
    });
    expect(expiringPage2.items.map((v) => v.xHandle)).toEqual(['kol_alpha']);
    expect(expiringPage2.hasMore).toBe(false);

    // Leading @ is stripped cleanly when searching unclaimed X vaults
    const atSearch = await repo.listUnclaimedXVaults({
      limit: 10,
      q: '@kol_alpha',
      includeExpired: false,
      sort: 'amount',
    });
    expect(atSearch.items.map((v) => v.xHandle)).toEqual(['kol_alpha']);

    // Image persistence + hasImage toggle + versioned ?v= URL + lightweight auth meta
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const pngSha = 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
    expect(
      await repo.putTokenImage(tokAddr(1), {
        mimeType: 'image/png',
        sha256: pngSha,
        byteSize: pngBytes.length,
        data: pngBytes,
        updatedAt: now,
      }),
    ).toBe(true);
    // Atomic stale timestamp conflict (updated_at <= existing) returns false and preserves newer image
    expect(
      await repo.putTokenImage(tokAddr(1), {
        mimeType: 'image/png',
        sha256: '0000000000000000000000000000000000000000000000000000000000000000',
        byteSize: pngBytes.length,
        data: pngBytes,
        updatedAt: now - 1,
      }),
    ).toBe(false);
    const storedImg = await repo.getTokenImage(tokAddr(1));
    expect(storedImg?.mimeType).toBe('image/png');
    expect(storedImg?.sha256).toBe(pngSha);
    expect(storedImg?.data.equals(pngBytes)).toBe(true);
    const authMeta = await repo.getTokenImageAuthMeta(tokAddr(1));
    expect(authMeta).toEqual({ creator: CREATOR, lastImageUpdatedAt: now });
    const updatedDetail = await repo.getTokenDetail(tokAddr(1));
    expect(updatedDetail?.token.imageUrl).toBe(`/v1/tokens/${tokAddr(1)}/image?v=${pngSha.slice(0, 12)}`);
    expect(updatedDetail?.metadata).toBeNull();

    // Token social metadata persistence + atomic monotonic timestamp guard in real Postgres
    expect(
      await repo.putTokenMetadata(tokAddr(1), {
        description: 'Backed by gold dividends.',
        xUrl: 'https://x.com/pourmarketsxyz',
        websiteUrl: 'https://pourmarkets.xyz/',
        telegramUrl: 'https://t.me/pourmarkets',
        updatedAt: now,
      }),
    ).toBe(true);
    // Older or equal timestamp MUST be rejected atomically without overwriting
    expect(
      await repo.putTokenMetadata(tokAddr(1), {
        description: 'Stale rollback attempt',
        xUrl: null,
        websiteUrl: null,
        telegramUrl: null,
        updatedAt: now,
      }),
    ).toBe(false);
    expect(await repo.getTokenMetadataAuthMeta(tokAddr(1))).toEqual({
      creator: CREATOR,
      lastMetadataUpdatedAt: now,
    });
    const detailWithMeta = await repo.getTokenDetail(tokAddr(1));
    expect(detailWithMeta?.metadata).toEqual({
      description: 'Backed by gold dividends.',
      xUrl: 'https://x.com/pourmarketsxyz',
      websiteUrl: 'https://pourmarkets.xyz/',
      telegramUrl: 'https://t.me/pourmarkets',
      updatedAt: now,
    });
    // Newer timestamp updates cleanly
    expect(
      await repo.putTokenMetadata(tokAddr(1), {
        description: 'Updated description.',
        xUrl: 'https://x.com/pourmarketsxyz',
        websiteUrl: 'https://pourmarkets.xyz/',
        telegramUrl: null,
        updatedAt: now + 5,
      }),
    ).toBe(true);
    const detailAfterUpdate = await repo.getTokenDetail(tokAddr(1));
    expect(detailAfterUpdate?.metadata?.description).toBe('Updated description.');
    expect(detailAfterUpdate?.metadata?.telegramUrl).toBeNull();
    expect(detailAfterUpdate?.metadata?.updatedAt).toBe(now + 5);

    // Salt reservation, launched-token exclusion (C2), 30s reclaim buffer, and FOR UPDATE SKIP LOCKED
    const unlaunchedAddr = tokAddr(99);
    await repo.upsertReservedSalt({
      userSalt: b32(777),
      predictedAddress: unlaunchedAddr,
      creatorAddress: CREATOR,
      reservedAt: now,
      reservationExpiresAt: now + 300,
      consumedTxHash: null,
      createdAt: now,
    });
    // Also insert a salt whose predictedAddress is already launched in `tokens` (tokAddr(1)): MUST NEVER be re-issued
    await repo.upsertReservedSalt({
      userSalt: b32(778),
      predictedAddress: tokAddr(1),
      creatorAddress: CREATOR,
      reservedAt: now - 500,
      reservationExpiresAt: now - 200,
      consumedTxHash: null,
      createdAt: now - 500,
    });

    const reused = await repo.getReservedSaltForCreator(CREATOR, now + 50);
    expect(reused?.userSalt).toBe(b32(777));
    expect(await repo.getSaltPoolStats(now + 50)).toEqual({
      available: 0,
      reserved: 1,
      consumed: 1,
      suffix: '901d',
    });

    // At expiry boundary (now + 300), 30s safety buffer prevents premature reclaim
    expect(await repo.claimAvailableSalt(REF_1, now + 300, now + 585)).toBeNull();

    // After expiry + 30s buffer (now + 331), unlaunched salt is reclaimed atomically; launched salt (778) stays skipped
    const claimed = await repo.claimAvailableSalt(REF_1, now + 331, now + 616);
    expect(claimed?.userSalt).toBe(b32(777));
    expect(claimed?.creatorAddress).toBe(REF_1);
    expect(await repo.getSaltPoolStats(now + 340)).toEqual({
      available: 0,
      reserved: 1,
      consumed: 1,
      suffix: '901d',
    });
  });

  it('serves live hypeUsdPrice and hypeUsdAsOf from indexer_state and never falls back to 25 when unknown', async () => {
    const liveRepo = new PostgresApiRepository(db, { now: () => now });
    await db.insert(schema.indexerState).values({
      id: 1,
      chainId: 99901,
      lastIndexedBlock: 600n,
      lastIndexedHash: b32(600),
      finalizedBlock: 550n,
      headBlock: 600n,
      freshnessState: 'live',
      totalPourBurned: '0',
      totalLaunches: 0,
      hypeUsdPrice: null,
      hypeUsdAsOf: null,
      updatedAt: now,
    });
    await db.insert(schema.dailyArenaEpochs).values({
      epoch: activeEpoch.toString(),
      potHype: (10n * 10n ** 18n).toString(),
      finalized: false,
      leadingToken: null,
      leadingTokenScore: '0',
      winnerToken: null,
      buybackAmount: '0',
      referrerTotalAwarded: '0',
      rolloverAmount: '0',
      challengeWindowEnd: String((activeEpoch + 1) * 86_400 + 900),
      finalizedBlock: null,
      updatedAt: now,
    });

    const unknownStats = await liveRepo.getCanonicalStats();
    expect(unknownStats.hypeUsdPrice).toBeNull();
    expect(unknownStats.hypeUsdAsOf).toBeNull();
    expect(unknownStats.dailyPotUsd).toBe('0');

    // Update indexer_state with live WHYPE/USDC V3 price (61.651504 USD) and live V4 quote prices
    await db.update(schema.indexerState).set({
      hypeUsdPrice: '61.651504',
      hypeUsdAsOf: now - 5,
      quoteUsdPricesJson: JSON.stringify({
        [zeroAddress]: '61.651504',
        [ELYSIUM_ADDRESSES.USDC]: '1',
        [ELYSIUM_ADDRESSES.KHYPE]: '63.4012',
        [ELYSIUM_ADDRESSES.UBTC]: '47091.78',
      }),
    });

    const liveStats = await liveRepo.getCanonicalStats();
    expect(liveStats.hypeUsdPrice).toBe('61.651504');
    expect(liveStats.hypeUsdAsOf).toBe(now - 5);
    expect(liveStats.dailyPotUsd).toBe('616.51504');
    expect(liveStats.quoteUsdPrices?.[ELYSIUM_ADDRESSES.KHYPE]).toBe('63.4012');
    expect(liveStats.quoteUsdPrices?.[ELYSIUM_ADDRESSES.UBTC]).toBe('47091.78');

    const arena = await liveRepo.getArenaLeaderboard();
    expect(arena.potUsd).toBe('616.51504');
  });

  it('populates identical price24hRefUsd in listTokens and getTokenDetail (prior-24h close, first-trade open, or null when no trades)', async () => {
    const youngAddr = tokAddr(201);
    const matureAddr = tokAddr(202);
    const untradedAddr = tokAddr(203);

    await db.insert(schema.tokens).values([
      {
        address: youngAddr,
        poolId: b32(201),
        name: 'Young Token',
        symbol: 'YNG',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: GOLD_ADDR,
        xHandleHash: b32(0),
        xHandle: null,
        isCto: false,
        ctoOriginAddress: null,
        totalFeeBps: 100,
        feeLocked: false,
        antiSniperEnabled: false,
        launchedAt: now - 300,
        launchBlock: 100n,
        launchTxHash: b32(201),
        priceUsd: '0.000002802568298238',
        marketCapUsd: '2802.57',
        volume24hUsd: '13.20',
        totalDividendsUsd: '0',
        hasImage: false,
      },
      {
        address: matureAddr,
        poolId: b32(202),
        name: 'Mature Token',
        symbol: 'MTR',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: GOLD_ADDR,
        xHandleHash: b32(0),
        xHandle: null,
        isCto: false,
        ctoOriginAddress: null,
        totalFeeBps: 100,
        feeLocked: false,
        antiSniperEnabled: false,
        launchedAt: now - 200_000,
        launchBlock: 90n,
        launchTxHash: b32(202),
        priceUsd: '0.015',
        marketCapUsd: '15000000',
        volume24hUsd: '1000',
        totalDividendsUsd: '0',
        hasImage: false,
      },
      {
        address: untradedAddr,
        poolId: b32(203),
        name: 'Untraded Token',
        symbol: 'ZERO',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: GOLD_ADDR,
        xHandleHash: b32(0),
        xHandle: null,
        isCto: false,
        ctoOriginAddress: null,
        totalFeeBps: 100,
        feeLocked: false,
        antiSniperEnabled: false,
        launchedAt: now - 60,
        launchBlock: 110n,
        launchTxHash: b32(203),
        priceUsd: '0',
        marketCapUsd: '0',
        volume24hUsd: '0',
        totalDividendsUsd: '0',
        hasImage: false,
      },
    ]);

    await db.insert(schema.candles1m).values([
      // Young token (<24h): first trade open is 0.000002816045041602, second trade close is 0.000002802568298238
      {
        tokenAddress: youngAddr,
        bucket: now - 240,
        open: '0.000002816045041602',
        high: '0.000002816045041602',
        low: '0.000002816045041602',
        close: '0.000002816045041602',
        volumeQuote: '0.1',
        volumeUsd: '6.63',
        trades: 1,
        lastBlockNumber: 101n,
      },
      {
        tokenAddress: youngAddr,
        bucket: now - 180,
        open: '0.000002802568298238',
        high: '0.000002802568298238',
        low: '0.000002802568298238',
        close: '0.000002802568298238',
        volumeQuote: '0.099',
        volumeUsd: '6.56',
        trades: 1,
        lastBlockNumber: 102n,
      },
      // Mature token (>24h): candle before 24h cutoff closes at 0.012; earlier candle was 0.005; recent candle is 0.015
      {
        tokenAddress: matureAddr,
        bucket: now - 150_000,
        open: '0.005',
        high: '0.005',
        low: '0.005',
        close: '0.005',
        volumeQuote: '1',
        volumeUsd: '25',
        trades: 1,
        lastBlockNumber: 91n,
      },
      {
        tokenAddress: matureAddr,
        bucket: now - 90_000,
        open: '0.010',
        high: '0.012',
        low: '0.010',
        close: '0.012',
        volumeQuote: '2',
        volumeUsd: '50',
        trades: 1,
        lastBlockNumber: 92n,
      },
      {
        tokenAddress: matureAddr,
        bucket: now - 600,
        open: '0.014',
        high: '0.015',
        low: '0.014',
        close: '0.015',
        volumeQuote: '3',
        volumeUsd: '75',
        trades: 1,
        lastBlockNumber: 93n,
      },
    ]);

    const listed = await repo.listTokens({ filter: 'all', sort: 'newest', limit: 10 });
    const byAddr = new Map(listed.items.map((item) => [item.address, item]));

    expect(byAddr.get(youngAddr)?.price24hRefUsd).toBe('0.000002816045041602');
    expect(byAddr.get(matureAddr)?.price24hRefUsd).toBe('0.012');
    expect(byAddr.get(untradedAddr)?.price24hRefUsd).toBeNull();

    const youngDetail = await repo.getTokenDetail(youngAddr);
    const matureDetail = await repo.getTokenDetail(matureAddr);
    const untradedDetail = await repo.getTokenDetail(untradedAddr);

    expect(youngDetail?.token.price24hRefUsd).toBe('0.000002816045041602');
    expect(matureDetail?.token.price24hRefUsd).toBe('0.012');
    expect(untradedDetail?.token.price24hRefUsd).toBeNull();
  });

  it('recomputes dynamic USD pricing from live indexer_state quoteUsdPrices and aggregates filler fills via SQL SUM', async () => {
    const tokenAddr = tokAddr(88);
    await db.insert(schema.indexerState).values({
      id: 1,
      chainId: 99901,
      lastIndexedBlock: 500n,
      lastIndexedHash: b32(500),
      finalizedBlock: 450n,
      headBlock: 500n,
      freshnessState: 'live',
      hypeUsdPrice: '50',
      hypeUsdAsOf: now,
      quoteUsdPricesJson: JSON.stringify({
        [zeroAddress]: '50',
        [ELYSIUM_ADDRESSES.WHYPE]: '50',
        [ELYSIUM_ADDRESSES.USDC]: '1',
      }),
      updatedAt: now,
    });

    await db.insert(schema.tokens).values({
      address: tokenAddr,
      poolId: b32(88),
      name: 'Dynamic Price Coin',
      symbol: 'DYN',
      creator: CREATOR,
      quoteAsset: zeroAddress,
      vaultMode: 0,
      dividendRewardAsset: zeroAddress,
      xHandleHash: b32(0),
      isCto: false,
      totalFeeBps: 200,
      feeLocked: true,
      antiSniperEnabled: false,
      tokenIsCurrency0: true,
      launchedAt: now - 100,
      launchBlock: 10n,
      launchTxHash: b32(88),
      priceQuote: '0.00002',
      // Stale DB values from $40 HYPE
      priceUsd: '0.0008',
      marketCapUsd: '800000',
    });

    await db.insert(schema.fillerFills).values([
      {
        id: `${b32(1)}:0`,
        blockNumber: 499n,
        blockTimestamp: now - 100,
        txHash: b32(1),
        logIndex: 0,
        quoteAsset: zeroAddress,
        rewardAsset: GOLD_ADDR,
        quoteIn: '100',
        rewardOut: '250',
      },
      {
        id: `${b32(2)}:0`,
        blockNumber: 500n,
        blockTimestamp: now - 50,
        txHash: b32(2),
        logIndex: 0,
        quoteAsset: zeroAddress,
        rewardAsset: GOLD_ADDR,
        quoteIn: '200',
        rewardOut: '750',
      },
      {
        id: `${b32(3)}:0`,
        blockNumber: 400n,
        blockTimestamp: now - 100_000,
        txHash: b32(3),
        logIndex: 0,
        quoteAsset: zeroAddress,
        rewardAsset: GOLD_ADDR,
        quoteIn: '999',
        rewardOut: '9999',
      },
    ]);

    const listed = await repo.listTokens({ filter: 'all', sort: 'newest', limit: 10 });
    expect(listed.items[0]?.priceUsd).toBe('0.001'); // 0.00002 * $50
    expect(listed.items[0]?.marketCapUsd).toBe('1000000'); // 0.001 * 1e9

    const detail = await repo.getTokenDetail(tokenAddr);
    expect(detail?.token.priceUsd).toBe('0.001');
    expect(detail?.token.marketCapUsd).toBe('1000000');

    const fillStats = await repo.getFillerFillStats(now - 86_400);
    expect(fillStats.get(GOLD_ADDR)).toEqual({ count: 2, totalRewardOut: 1000n });
  });
});
