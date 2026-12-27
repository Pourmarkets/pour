import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Address, type Hex, getAddress, keccak256, toBytes, zeroAddress } from 'viem';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { InMemoryApiRepository } from '../store.js';

const GOLD_ADDR = getAddress('0x9000000000000000000000000000000000000001');
const SILVER_ADDR = getAddress('0x9000000000000000000000000000000000000002');
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');

function tokAddr(n: number): Address {
  return getAddress(`0x${n.toString(16).padStart(36, '0')}901d`);
}

function b32(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function createTestApp() {
  const config = loadApiConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    CORS_ORIGINS: 'https://pourmarkets.xyz',
    GOLD_ASSET_ADDRESSES: GOLD_ADDR,
    SILVER_ASSET_ADDRESSES: SILVER_ADDR,
  });

  const repo = new InMemoryApiRepository({
    assetFilters: {
      gold: [GOLD_ADDR],
      silver: [SILVER_ADDR],
    },
  });

  const baseTime = 1_700_000_000;
  repo.seedToken({
    address: tokAddr(1),
    poolId: b32(1),
    name: 'Gold Bullion',
    symbol: 'GOLDM',
    creator: CREATOR,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: GOLD_ADDR,
    launchedAt: baseTime + 10,
    priceUsd: '0.01',
    marketCapUsd: '10000000',
    volume24hUsd: '50000',
    totalDividendsUsd: '3000',
    hasImage: true,
  });
  repo.seedToken({
    address: tokAddr(2),
    poolId: b32(2),
    name: 'Silver Mint',
    symbol: 'SLVRM',
    creator: CREATOR,
    quoteAsset: SILVER_ADDR,
    vaultMode: 3,
    dividendRewardAsset: zeroAddress,
    launchedAt: baseTime + 20,
    priceUsd: '0.02',
    marketCapUsd: '20000000',
    volume24hUsd: '90000',
    totalDividendsUsd: '100',
    hasImage: false,
  });
  repo.seedToken({
    address: tokAddr(3),
    poolId: b32(3),
    name: 'SpaceX Orbiter',
    symbol: 'ORBT',
    creator: CREATOR,
    quoteAsset: zeroAddress,
    vaultMode: 1,
    dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
    xHandleHash: keccak256(toBytes('spacerocket')),
    xHandle: 'spacerocket',
    launchedAt: baseTime + 30,
    priceUsd: '0.03',
    marketCapUsd: '30000000',
    volume24hUsd: '70000',
    totalDividendsUsd: '2000',
  });
  repo.seedToken({
    address: tokAddr(4),
    poolId: b32(4),
    name: 'Nvidia Compute',
    symbol: 'NVDAI',
    creator: CREATOR,
    quoteAsset: zeroAddress,
    vaultMode: 2,
    dividendRewardAsset: ELYSIUM_ADDRESSES.WNVDAX,
    xHandleHash: keccak256(toBytes('jensen_fan')),
    xHandle: 'jensen_fan',
    isCto: true,
    ctoOriginAddress: getAddress('0x7777777777777777777777777777777777777777'),
    launchedAt: baseTime + 40,
    priceUsd: '0.04',
    marketCapUsd: '40000000',
    volume24hUsd: '70000',
    totalDividendsUsd: '9000',
  });
  repo.seedToken({
    address: tokAddr(5),
    poolId: b32(5),
    name: 'Tesla Cyber',
    symbol: 'CYBR',
    creator: CREATOR,
    quoteAsset: ELYSIUM_ADDRESSES.EQTSLA,
    vaultMode: 4,
    dividendRewardAsset: zeroAddress,
    launchedAt: baseTime + 50,
    priceUsd: '0.005',
    marketCapUsd: '5000000',
    volume24hUsd: '10000',
    totalDividendsUsd: '50',
  });
  repo.seedToken({
    address: tokAddr(6),
    poolId: b32(6),
    name: 'Kinetiq Hype',
    symbol: 'KHP',
    creator: CREATOR,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.KHYPE,
    launchedAt: baseTime + 60,
    priceUsd: '0.008',
    marketCapUsd: '8000000',
    volume24hUsd: '25000',
    totalDividendsUsd: '1500',
  });

  repo.swapsByToken.set(tokAddr(1), [
    {
      id: `${b32(10)}:0`,
      blockNumber: 100,
      blockTimestamp: baseTime + 15,
      txHash: b32(10),
      logIndex: 0,
      trader: CREATOR,
      referrer: null,
      isBuy: true,
      amountToken: '1000',
      amountQuote: '10',
      priceQuote: '0.01',
      priceUsd: '0.01',
      volumeUsd: '250',
      protocolFee: '4',
      creatorFee: '16',
      referrerFee: '0',
      effectiveFeeBps: 200,
    },
  ]);
  repo.conversionsByToken.set(tokAddr(1), [
    {
      id: `${b32(11)}:0`,
      blockNumber: 101,
      blockTimestamp: baseTime + 20,
      quoteAsset: zeroAddress,
      rewardAsset: GOLD_ADDR,
      quoteSpent: '100',
      rewardReceived: '50',
      amountUsd: '250',
      viaFiller: true,
      isEmergency: false,
      txHash: b32(11),
    },
  ]);
  repo.candlesByToken.set(tokAddr(1), [
    {
      bucket: 1_700_000_040,
      open: '0.01',
      high: '0.012',
      low: '0.009',
      close: '0.011',
      volumeQuote: '10',
      volumeUsd: '250',
      trades: 4,
    },
    {
      bucket: 1_700_000_100,
      open: '0.011',
      high: '0.013',
      low: '0.01',
      close: '0.012',
      volumeQuote: '20',
      volumeUsd: '500',
      trades: 6,
    },
  ]);

  return { app: buildApiApp({ config, repo }).app, repo };
}

describe('GET /v1/tokens discovery, cursor pagination, filters, sorts, detail & candles', () => {
  it('paginates deterministically with zero duplicates/skips and forbids data: image URIs', async () => {
    const { app } = createTestApp();
    const seen: string[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < 5; page += 1) {
      const url = cursor ? `/v1/tokens?limit=2&sort=trending&cursor=${cursor}` : '/v1/tokens?limit=2&sort=trending';
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
      const body = res.json<{
        items: Array<{ address: string; symbol: string; imageUrl: string | null }>;
        nextCursor: string | null;
        hasMore: boolean;
      }>();

      for (const item of body.items) {
        seen.push(item.symbol);
        if (item.imageUrl !== null) {
          expect(item.imageUrl.startsWith('/v1/tokens/')).toBe(true);
          expect(item.imageUrl.toLowerCase().startsWith('data:')).toBe(false);
        }
      }

      if (!body.hasMore) {
        expect(body.nextCursor).toBeNull();
        break;
      }
      cursor = body.nextCursor!;
    }

    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    // trending: vol 90k (SLVRM), vol 70k launched+40 (NVDAI), vol 70k launched+30 (ORBT), 50k (GOLDM), 25k (KHP), 10k (CYBR)
    expect(seen).toEqual(['SLVRM', 'NVDAI', 'ORBT', 'GOLDM', 'KHP', 'CYBR']);
    await app.close();
  });

  it('supports all 10 filters, all 5 sorts, search q, and rejects malformed cursors with 400', async () => {
    const { app } = createTestApp();

    const expectedByFilter: Record<string, string[]> = {
      all: ['SLVRM', 'NVDAI', 'ORBT', 'GOLDM', 'KHP', 'CYBR'],
      gold: ['GOLDM'],
      silver: ['SLVRM'],
      spacex: ['ORBT'],
      nvda: ['NVDAI'],
      tsla: ['CYBR'],
      khype: ['KHP'],
      kntq: [],
      'x-claimable': ['NVDAI', 'ORBT'],
      cto: ['NVDAI'],
    };

    for (const [filter, expected] of Object.entries(expectedByFilter)) {
      const res = await app.inject({ method: 'GET', url: `/v1/tokens?filter=${filter}` });
      expect(res.statusCode).toBe(200);
      const symbols = res.json<{ items: Array<{ symbol: string }> }>().items.map((i) => i.symbol);
      expect(symbols).toEqual(expected);
    }

    const sorts: Array<[string, string[]]> = [
      ['trending', ['SLVRM', 'NVDAI', 'ORBT', 'GOLDM', 'KHP', 'CYBR']],
      ['volume24h', ['SLVRM', 'ORBT', 'NVDAI', 'GOLDM', 'KHP', 'CYBR']],
      ['newest', ['KHP', 'CYBR', 'NVDAI', 'ORBT', 'SLVRM', 'GOLDM']],
      ['marketCap', ['NVDAI', 'ORBT', 'SLVRM', 'GOLDM', 'KHP', 'CYBR']],
      ['dividends', ['NVDAI', 'GOLDM', 'ORBT', 'KHP', 'SLVRM', 'CYBR']],
    ];
    for (const [sort, expected] of sorts) {
      const res = await app.inject({ method: 'GET', url: `/v1/tokens?sort=${sort}` });
      expect(res.statusCode).toBe(200);
      const symbols = res.json<{ items: Array<{ symbol: string }> }>().items.map((i) => i.symbol);
      expect(symbols).toEqual(expected);
    }

    const searchRes = await app.inject({ method: 'GET', url: '/v1/tokens?q=jensen' });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json<{ items: Array<{ symbol: string }> }>().items.map((i) => i.symbol)).toEqual(['NVDAI']);

    const badCursor = await app.inject({ method: 'GET', url: '/v1/tokens?cursor=not-a-valid-cursor' });
    expect(badCursor.statusCode).toBe(400);

    // Cross-sort cursor tampering rejected with 400
    const page1 = await app.inject({ method: 'GET', url: '/v1/tokens?limit=1&sort=marketCap' });
    const mcapCursor = page1.json<{ nextCursor: string }>().nextCursor;
    const wrongSort = await app.inject({
      method: 'GET',
      url: `/v1/tokens?limit=1&sort=newest&cursor=${mcapCursor}`,
    });
    expect(wrongSort.statusCode).toBe(400);
    await app.close();
  });

  it('serves token detail and bounded 1m OHLCV candles and rejects invalid addresses/unknown tokens', async () => {
    const { app } = createTestApp();

    const invalid = await app.inject({ method: 'GET', url: '/v1/tokens/0xbad' });
    expect(invalid.statusCode).toBe(400);

    const missing = await app.inject({ method: 'GET', url: `/v1/tokens/${tokAddr(999)}` });
    expect(missing.statusCode).toBe(404);

    const detail = await app.inject({ method: 'GET', url: `/v1/tokens/${tokAddr(1)}` });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json<{
      token: { symbol: string; imageUrl: string | null };
      recentSwaps: unknown[];
      recentConversions: unknown[];
    }>();
    expect(detailBody.token.symbol).toBe('GOLDM');
    expect(detailBody.token.imageUrl).toBe(`/v1/tokens/${tokAddr(1)}/image`);
    expect(detailBody.recentSwaps).toHaveLength(1);
    expect(detailBody.recentConversions).toHaveLength(1);

    const badRange = await app.inject({
      method: 'GET',
      url: `/v1/tokens/${tokAddr(1)}/candles?from=2000&to=1000`,
    });
    expect(badRange.statusCode).toBe(400);

    const unsafeFrom = await app.inject({
      method: 'GET',
      url: `/v1/tokens/${tokAddr(1)}/candles?from=99999999999999999999`,
    });
    expect(unsafeFrom.statusCode).toBe(400);

    const candles = await app.inject({
      method: 'GET',
      url: `/v1/tokens/${tokAddr(1)}/candles?from=1700000100&limit=10`,
    });
    expect(candles.statusCode).toBe(200);
    expect(candles.json<{ candles: Array<{ bucket: number }> }>().candles.map((c) => c.bucket)).toEqual([
      1_700_000_100,
    ]);
    await app.close();
  });

  it('recomputes dynamic USD price and market cap from priceQuote and live quoteUsdPrices, and caches hot read routes with Cache-Control', async () => {
    let nowSec = 1_700_000_000;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository({
      hypeUsdPrice: '50',
      quoteUsdPrices: new Map([[zeroAddress, '50']]),
      now: () => nowSec,
    });
    const addr = tokAddr(42);
    // DB holds stale $40 HYPE snapshot (priceUsd = 0.0004, mcap = 400000), while priceQuote = 0.00001 HYPE and live HYPE = $50!
    repo.seedToken({
      address: addr,
      poolId: b32(42),
      name: 'Content Token',
      symbol: 'CONTENT',
      quoteAsset: zeroAddress,
      priceQuote: '0.00001',
      priceUsd: '0.0004',
      marketCapUsd: '400000',
    });

    const listSpy = vi.spyOn(repo, 'listTokens');
    const detailSpy = vi.spyOn(repo, 'getTokenDetail');
    const statsSpy = vi.spyOn(repo, 'getCanonicalStats');
    const arenaSpy = vi.spyOn(repo, 'getArenaLeaderboard');

    const { app } = buildApiApp({ config, repo, readCacheTtlMs: 2_000, now: () => nowSec });

    const [listRes1, listRes2] = await Promise.all([
      app.inject({ method: 'GET', url: '/v1/tokens?limit=10' }),
      app.inject({ method: 'GET', url: '/v1/tokens?limit=10' }),
    ]);
    expect(listRes1.statusCode).toBe(200);
    expect(listRes2.statusCode).toBe(200);
    expect(listRes1.headers['cache-control']).toBe('public, max-age=2, stale-while-revalidate=5');
    // Single-flight + TTL cache deduplicates both concurrent requests into 1 repo call
    expect(listSpy).toHaveBeenCalledTimes(1);
    const listItem = listRes1.json<{ items: Array<{ priceUsd: string; marketCapUsd: string }> }>().items[0]!;
    expect(listItem.priceUsd).toBe('0.0005'); // 0.00001 * $50
    expect(listItem.marketCapUsd).toBe('500000'); // 0.0005 * 1e9

    const detailRes1 = await app.inject({ method: 'GET', url: `/v1/tokens/${addr}` });
    const detailRes2 = await app.inject({ method: 'GET', url: `/v1/tokens/${addr}` });
    expect(detailRes1.statusCode).toBe(200);
    expect(detailRes1.headers['cache-control']).toBe('public, max-age=2, stale-while-revalidate=5');
    expect(detailRes2.statusCode).toBe(200);
    expect(detailSpy).toHaveBeenCalledTimes(1);
    const detailBody = detailRes1.json<{ token: { priceUsd: string; marketCapUsd: string } }>();
    expect(detailBody.token.priceUsd).toBe('0.0005');
    expect(detailBody.token.marketCapUsd).toBe('500000');

    const stats1 = await app.inject({ method: 'GET', url: '/v1/stats' });
    const stats2 = await app.inject({ method: 'GET', url: '/v1/stats' });
    expect(stats1.headers['cache-control']).toBe('public, max-age=2, stale-while-revalidate=5');
    expect(stats2.statusCode).toBe(200);
    expect(statsSpy).toHaveBeenCalledTimes(1);

    const arena1 = await app.inject({ method: 'GET', url: '/v1/arena/20500' });
    const arena2 = await app.inject({ method: 'GET', url: '/v1/arena/20500' });
    expect(arena1.headers['cache-control']).toBe('public, max-age=2, stale-while-revalidate=5');
    expect(arena2.statusCode).toBe(200);
    expect(arenaSpy).toHaveBeenCalledTimes(1);

    // Advance past 2s TTL -> cache refreshes cleanly
    nowSec += 3;
    await app.inject({ method: 'GET', url: '/v1/stats' });
    expect(statsSpy).toHaveBeenCalledTimes(2);

    await app.close();
  });
});
