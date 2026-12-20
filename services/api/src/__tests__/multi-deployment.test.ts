import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import * as schema from '@pour/indexer/schema';
import { PostgresIndexerStore } from '@pour/indexer/store';
import {
  CTO_MIN_TOKEN_AGE_SECONDS,
  DeploymentHealthSchema,
  ELYSIUM_ADDRESSES,
  MIN_BUYER_THRESHOLD,
} from '@pour/shared';
import { eq } from 'drizzle-orm';
import { type PgliteQueryResultHKT, drizzle } from 'drizzle-orm/pglite';
import { type Address, type Hex, getAddress, keccak256, toBytes, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { PostgresApiRepository } from '../store.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const GEN_A_CONTRACTS = {
  launchFactory: getAddress('0x1111111111111111111111111111111111110001'),
  launchHook: getAddress('0x1111111111111111111111111111111111110002'),
  zapRouter: getAddress('0x1111111111111111111111111111111111110003'),
  dividendVault: getAddress('0x1111111111111111111111111111111111110004'),
  socialFeeVault: getAddress('0x1111111111111111111111111111111111110005'),
  referralVault: getAddress('0x1111111111111111111111111111111111110006'),
  dailyArena: getAddress('0x1111111111111111111111111111111111110007'),
};

const V4_CONTRACTS = {
  launchFactory: getAddress('0x2222222222222222222222222222222222220001'),
  launchHook: getAddress('0x2222222222222222222222222222222222220002'),
  zapRouter: getAddress('0x2222222222222222222222222222222222220003'),
  dividendVault: getAddress('0x2222222222222222222222222222222222220004'),
  socialFeeVault: getAddress('0x2222222222222222222222222222222222220005'),
  referralVault: getAddress('0x2222222222222222222222222222222222220006'),
  dailyArena: getAddress('0x2222222222222222222222222222222222220007'),
  pourBuybackVault: getAddress('0x2222222222222222222222222222222222220008'),
};

const WINK_TOKEN = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa901d');
const V4_TOKEN = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb901d');
const WINK_POOL = `0x${'a1'.repeat(32)}` as Hex;
const V4_POOL = `0x${'b2'.repeat(32)}` as Hex;
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const TRADER_A = getAddress('0x7777777777777777777777777777777777770001');
const TRADER_B = getAddress('0x7777777777777777777777777777777777770002');
const TRADER_C = getAddress('0x7777777777777777777777777777777777770003');
const REFERRER = getAddress('0x6666666666666666666666666666666666660001');
const APPLICANT = privateKeyToAccount(
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
);
const HANDLE_HASH = keccak256(toBytes('wink_creator'));
const QUOTE_PRICES = new Map<Address, string>([
  [zeroAddress, '25'],
  [ELYSIUM_ADDRESSES.USDC, '1'],
]);

function h(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

describe('Multi-deployment end-to-end API (gen-a $WINK + v4) against real PostgreSQL (PGlite)', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let indexerStore: PostgresIndexerStore<PgliteQueryResultHKT>;

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    const { apply } = await pushSchema(schema, drizzle(pg));
    await apply();
    indexerStore = new PostgresIndexerStore(db);
  });

  afterAll(async () => {
    await pg.close();
  });

  beforeEach(async () => {
    await pg.exec(`
      TRUNCATE TABLE
        indexer_state, deployment_indexer_state, indexed_blocks, tokens, swaps, candles_1m,
        dividend_conversions, filler_fills, x_vault_balances, daily_arena_epochs,
        daily_arena_entries, token_images, token_metadata, premined_salts,
        indexed_events, cto_applications
      RESTART IDENTITY;
    `);
  });

  it('serves $WINK (gen-a) with real trades, candles, holder count, dividends, claims, arena, excludes it from CTO, and reports per-deployment /healthz', async () => {
    const launchTs = 1_790_000_040;
    const now = launchTs + CTO_MIN_TOKEN_AGE_SECONDS + 120;
    const epoch = BigInt(Math.floor(now / 86_400));

    // 1. Ingest $WINK on gen-a (launch + 3 buys + 1 full sell exit -> 2 net holders, 2 candle buckets, dividend conversion, X-vault, dividend claim, arena swap)
    await indexerStore.applyBatch({
      deployment: 'gen-a',
      chainId: 99901,
      headBlock: 200n,
      finalizedBlock: 190n,
      freshnessState: 'live',
      blocks: [
        { blockNumber: 100n, blockHash: h(100), parentHash: h(99), timestamp: launchTs },
        { blockNumber: 150n, blockHash: h(150), parentHash: h(149), timestamp: now - 120 },
        { blockNumber: 200n, blockHash: h(200), parentHash: h(199), timestamp: now - 30 },
      ],
      events: [
        {
          id: `${h(1)}:0`,
          kind: 'DividendTokenRegistered',
          blockNumber: 100n,
          blockTimestamp: launchTs,
          txHash: h(1),
          logIndex: 0,
          address: GEN_A_CONTRACTS.dividendVault,
          args: { token: WINK_TOKEN, quoteAsset: zeroAddress, rewardAsset: ELYSIUM_ADDRESSES.XAUT0 },
        },
        {
          id: `${h(1)}:1`,
          kind: 'PoolRegistered',
          blockNumber: 100n,
          blockTimestamp: launchTs,
          txHash: h(1),
          logIndex: 1,
          address: GEN_A_CONTRACTS.launchHook,
          args: {
            poolId: WINK_POOL,
            token: WINK_TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 2,
          },
        },
        {
          id: `${h(1)}:2`,
          kind: 'TokenLaunched',
          blockNumber: 100n,
          blockTimestamp: launchTs,
          txHash: h(1),
          logIndex: 2,
          address: GEN_A_CONTRACTS.launchFactory,
          args: {
            token: WINK_TOKEN,
            poolId: WINK_POOL,
            creator: CREATOR,
            quoteAsset: zeroAddress,
            vaultMode: 2,
            // Even if an older token carried a legacy CTO origin address, CTO routes must still exclude gen-a
            ctoOriginAddress: getAddress('0x3333333333333333333333333333333333330001'),
            devTokensOut: 0n,
          },
        },
        // Swap 1: TRADER_A buys 1000 WINK
        {
          id: `${h(2)}:0`,
          kind: 'PoolSwap',
          blockNumber: 150n,
          blockTimestamp: now - 120,
          txHash: h(2),
          logIndex: 0,
          address: ELYSIUM_ADDRESSES.PoolManager,
          args: {
            id: WINK_POOL,
            sender: TRADER_A,
            amount0: -(2n * 10n ** 18n),
            amount1: 1000n * 10n ** 18n,
            sqrtPriceX96: 1n << 96n,
            liquidity: 10n ** 21n,
            tick: 0,
            fee: 0,
          },
        },
        // Swap 2: TRADER_B buys 500 WINK
        {
          id: `${h(3)}:0`,
          kind: 'PoolSwap',
          blockNumber: 150n,
          blockTimestamp: now - 110,
          txHash: h(3),
          logIndex: 0,
          address: ELYSIUM_ADDRESSES.PoolManager,
          args: {
            id: WINK_POOL,
            sender: TRADER_B,
            amount0: -(1n * 10n ** 18n),
            amount1: 500n * 10n ** 18n,
            sqrtPriceX96: 1n << 96n,
            liquidity: 10n ** 21n,
            tick: 1,
            fee: 0,
          },
        },
        // Swap 3: TRADER_C buys 750 WINK in next minute bucket
        {
          id: `${h(4)}:0`,
          kind: 'PoolSwap',
          blockNumber: 200n,
          blockTimestamp: now - 30,
          txHash: h(4),
          logIndex: 0,
          address: ELYSIUM_ADDRESSES.PoolManager,
          args: {
            id: WINK_POOL,
            sender: TRADER_C,
            amount0: -(15n * 10n ** 17n),
            amount1: 750n * 10n ** 18n,
            sqrtPriceX96: (1n << 96n) * 2n,
            liquidity: 10n ** 21n,
            tick: 10,
            fee: 0,
          },
        },
        // Swap 4: TRADER_B sells all 500 WINK (exits completely -> net holders = 2: TRADER_A & TRADER_C)
        {
          id: `${h(5)}:0`,
          kind: 'PoolSwap',
          blockNumber: 200n,
          blockTimestamp: now - 25,
          txHash: h(5),
          logIndex: 0,
          address: ELYSIUM_ADDRESSES.PoolManager,
          args: {
            id: WINK_POOL,
            sender: TRADER_B,
            amount0: 1n * 10n ** 18n,
            amount1: -(500n * 10n ** 18n),
            sqrtPriceX96: (1n << 96n) * 2n,
            liquidity: 10n ** 21n,
            tick: 9,
            fee: 0,
          },
        },
        {
          id: `${h(5)}:1`,
          kind: 'DividendsDistributed',
          blockNumber: 200n,
          blockTimestamp: now - 25,
          txHash: h(5),
          logIndex: 1,
          address: GEN_A_CONTRACTS.dividendVault,
          args: {
            token: WINK_TOKEN,
            quoteAsset: zeroAddress,
            rewardAsset: ELYSIUM_ADDRESSES.XAUT0,
            quoteClip: 4n * 10n ** 18n,
            rewardDistributed: 3n * 10n ** 4n,
            accRewardPerShare: 10n ** 18n,
            isEmergency: false,
          },
        },
        {
          id: `${h(5)}:2`,
          kind: 'DividendClaimed',
          blockNumber: 200n,
          blockTimestamp: now - 25,
          txHash: h(5),
          logIndex: 2,
          address: GEN_A_CONTRACTS.dividendVault,
          args: {
            token: WINK_TOKEN,
            account: TRADER_A,
            rewardAsset: ELYSIUM_ADDRESSES.XAUT0,
            amount: 10_000n,
          },
        },
        {
          id: `${h(5)}:3`,
          kind: 'SocialFeeCredited',
          blockNumber: 200n,
          blockTimestamp: now - 25,
          txHash: h(5),
          logIndex: 3,
          address: GEN_A_CONTRACTS.socialFeeVault,
          args: {
            token: WINK_TOKEN,
            handleHash: HANDLE_HASH,
            quoteAsset: zeroAddress,
            amount: 2n * 10n ** 18n,
          },
        },
        {
          id: `${h(5)}:4`,
          kind: 'HypeSwapRecorded',
          blockNumber: 200n,
          blockTimestamp: now - 25,
          txHash: h(5),
          logIndex: 4,
          address: GEN_A_CONTRACTS.dailyArena,
          args: {
            epoch,
            token: WINK_TOKEN,
            buyer: TRADER_A,
            referrer: REFERRER,
            buyHypeVolume: MIN_BUYER_THRESHOLD,
            protocolFeeHype: 2n * 10n ** 17n,
            potContributionHype: 5n * 10n ** 17n,
            isCtoDayOne: false,
          },
        },
      ],
      tokenMetadata: new Map([[WINK_POOL, { poolId: WINK_POOL, name: 'Wink', symbol: 'WINK' }]]),
      quoteUsdPrices: QUOTE_PRICES,
      hypeUsdPrice: '25',
      hypeUsdAsOf: now,
    });

    // 2. Ingest $V4T on v4 in the SAME epoch
    await indexerStore.applyBatch({
      deployment: 'v4',
      chainId: 99901,
      headBlock: 205n,
      finalizedBlock: 195n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 205n, blockHash: h(205), parentHash: h(204), timestamp: now - 10 }],
      events: [
        {
          id: `${h(6)}:0`,
          kind: 'PoolRegistered',
          blockNumber: 205n,
          blockTimestamp: now - 10,
          txHash: h(6),
          logIndex: 0,
          address: V4_CONTRACTS.launchHook,
          args: {
            poolId: V4_POOL,
            token: V4_TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 0,
          },
        },
        {
          id: `${h(6)}:1`,
          kind: 'TokenLaunched',
          blockNumber: 205n,
          blockTimestamp: now - 10,
          txHash: h(6),
          logIndex: 1,
          address: V4_CONTRACTS.launchFactory,
          args: {
            token: V4_TOKEN,
            poolId: V4_POOL,
            creator: CREATOR,
            quoteAsset: zeroAddress,
            vaultMode: 0,
            ctoOriginAddress: getAddress('0x4444444444444444444444444444444444440001'),
            devTokensOut: 0n,
          },
        },
        {
          id: `${h(6)}:2`,
          kind: 'HypeSwapRecorded',
          blockNumber: 205n,
          blockTimestamp: now - 10,
          txHash: h(6),
          logIndex: 2,
          address: V4_CONTRACTS.dailyArena,
          args: {
            epoch,
            token: V4_TOKEN,
            buyer: TRADER_C,
            referrer: REFERRER,
            buyHypeVolume: MIN_BUYER_THRESHOLD,
            protocolFeeHype: 3n * 10n ** 17n,
            potContributionHype: 8n * 10n ** 17n,
            isCtoDayOne: false,
          },
        },
      ],
      tokenMetadata: new Map([[V4_POOL, { poolId: V4_POOL, name: 'Current Launch', symbol: 'V4T' }]]),
      quoteUsdPrices: QUOTE_PRICES,
      hypeUsdPrice: '25',
      hypeUsdAsOf: now,
    });

    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      POUR_DEPLOYMENTS_JSON: JSON.stringify([
        {
          id: 'gen-a',
          startBlock: '100',
          isDefault: false,
          supportsCto: false,
          supportsMultiAssetArena: false,
          contracts: GEN_A_CONTRACTS,
        },
        {
          id: 'v4',
          startBlock: '200',
          isDefault: true,
          supportsCto: true,
          supportsMultiAssetArena: true,
          contracts: V4_CONTRACTS,
        },
      ]),
    });

    const repo = new PostgresApiRepository(db, {
      hypeUsdPrice: '25',
      deployments: config.deployments,
      now: () => now,
    });

    // Seed CTO applications directly in DB (one on gen-a $WINK, one on v4 $V4T) to prove GET excludes gen-a
    await repo.createCtoApplication({
      id: 'cto-gen-a',
      tokenAddress: WINK_TOKEN,
      applicant: APPLICANT.address,
      status: 'pending',
      reason: 'Legacy token application that must never appear in CTO feeds.',
      proofUrl: 'https://x.com/example/status/1',
      xUrl: null,
      websiteUrl: null,
      telegramUrl: null,
      proposedSplits: [],
      creatorBalanceWei: '0',
      applicantBalanceWei: '1000000000000000000000000',
      reviewNote: null,
      proposeTxHash: null,
      executeTxHash: null,
      executableAt: null,
      createdAt: now - 5,
      updatedAt: now - 5,
    });
    await repo.createCtoApplication({
      id: 'cto-v4',
      tokenAddress: V4_TOKEN,
      applicant: APPLICANT.address,
      status: 'pending',
      reason: 'Active v4 token CTO application that must be returned.',
      proofUrl: 'https://x.com/example/status/2',
      xUrl: null,
      websiteUrl: null,
      telegramUrl: null,
      proposedSplits: [],
      creatorBalanceWei: '0',
      applicantBalanceWei: '1000000000000000000000000',
      reviewNote: null,
      proposeTxHash: null,
      executeTxHash: null,
      executableAt: null,
      createdAt: now,
      updatedAt: now,
    });

    const { app } = buildApiApp({
      config,
      repo,
      rpcHealthCheck: () => Promise.resolve({ ok: true, blockNumber: '205' }),
      now: () => now,
    });

    // A. /v1/tokens mixes gen-a ($WINK) and v4 ($V4T) seamlessly
    const allTokensRes = await app.inject({ method: 'GET', url: '/v1/tokens?sort=volume24h' });
    expect(allTokensRes.statusCode).toBe(200);
    const allTokens = allTokensRes.json<{ items: Array<{ symbol: string; deployment?: string }> }>().items;
    expect(allTokens.map((t) => ({ symbol: t.symbol, deployment: t.deployment }))).toEqual([
      { symbol: 'WINK', deployment: 'gen-a' },
      { symbol: 'V4T', deployment: 'v4' },
    ]);

    // B. /v1/tokens?filter=cto excludes gen-a even when isCto=true
    const ctoFilterRes = await app.inject({ method: 'GET', url: '/v1/tokens?filter=cto' });
    expect(ctoFilterRes.statusCode).toBe(200);
    expect(ctoFilterRes.json<{ items: Array<{ symbol: string }> }>().items.map((t) => t.symbol)).toEqual(['V4T']);

    // C. /v1/tokens/:winkAddr returns real trades, holderCount (2 net-positive holders), and dividend numbers
    const detailRes = await app.inject({ method: 'GET', url: `/v1/tokens/${WINK_TOKEN}` });
    expect(detailRes.statusCode).toBe(200);
    const detail = detailRes.json<{
      token: { symbol: string; deployment: string; totalDividendsUsd: string };
      holderCount: number;
      recentSwaps: unknown[];
      recentConversions: Array<{ amountUsd: string }>;
    }>();
    expect(detail.token.symbol).toBe('WINK');
    expect(detail.token.deployment).toBe('gen-a');
    expect(detail.holderCount).toBe(2);
    expect(detail.recentSwaps).toHaveLength(4);
    expect(detail.recentConversions).toHaveLength(1);
    expect(detail.token.totalDividendsUsd).toBe('100'); // 4 HYPE * $25

    // D. /v1/tokens/:winkAddr/candles returns real 1m chart candles
    const candlesRes = await app.inject({ method: 'GET', url: `/v1/tokens/${WINK_TOKEN}/candles` });
    expect(candlesRes.statusCode).toBe(200);
    const candlesBody = candlesRes.json<{ candles: Array<{ trades: number }> }>();
    expect(candlesBody.candles).toHaveLength(2);
    expect(candlesBody.candles.reduce((sum, c) => sum + c.trades, 0)).toBe(4);

    // E. /v1/claims, /v1/social/unclaimed, /v1/stats, /v1/arena/current aggregate across gen-a + v4
    const claimsRes = await app.inject({ method: 'GET', url: `/v1/claims?token=${WINK_TOKEN}` });
    expect(claimsRes.statusCode).toBe(200);
    expect(claimsRes.json<{ items: Array<{ deployment?: string; kind: string }> }>().items).toEqual([
      expect.objectContaining({ deployment: 'gen-a', kind: 'dividend' }),
    ]);

    const unclaimedRes = await app.inject({ method: 'GET', url: '/v1/social/unclaimed' });
    expect(unclaimedRes.statusCode).toBe(200);
    expect(unclaimedRes.json<{ items: Array<{ deployment?: string; tokenSymbol: string }> }>().items).toEqual([
      expect.objectContaining({ deployment: 'gen-a', tokenSymbol: 'WINK' }),
    ]);

    const statsRes = await app.inject({ method: 'GET', url: '/v1/stats' });
    expect(statsRes.statusCode).toBe(200);
    expect(statsRes.json<{ totalLaunches: number; dailyPotHype: string }>()).toMatchObject({
      totalLaunches: 2,
      dailyPotHype: (13n * 10n ** 17n).toString(), // 0.5 + 0.8 HYPE across gen-a + v4
    });

    const arenaRes = await app.inject({ method: 'GET', url: '/v1/arena/current' });
    expect(arenaRes.statusCode).toBe(200);
    const arena = arenaRes.json<{ potHype: string; tokens: Array<{ symbol: string }> }>();
    expect(arena.potHype).toBe((13n * 10n ** 17n).toString());
    expect(arena.tokens.map((t) => t.symbol).sort()).toEqual(['V4T', 'WINK']);

    // F. POST /v1/cto/applications rejects gen-a token with 400 CTO_NOT_SUPPORTED
    const rejectPostRes = await app.inject({
      method: 'POST',
      url: '/v1/cto/applications',
      headers: {
        'x-pour-signature': `0x${'11'.repeat(65)}`,
        'x-pour-timestamp': String(now),
      },
      payload: {
        tokenAddress: WINK_TOKEN,
        applicant: APPLICANT.address,
        reason: 'Trying to apply for CTO on an older deployment token that does not support CTO.',
        proofUrl: 'https://x.com/example/status/3',
      },
    });
    expect(rejectPostRes.statusCode).toBe(400);
    expect(rejectPostRes.json<{ error: { code: string } }>().error.code).toBe('CTO_NOT_SUPPORTED');

    // G. GET /v1/cto/applications excludes gen-a and returns only v4 applications
    const ctoListRes = await app.inject({ method: 'GET', url: '/v1/cto/applications' });
    expect(ctoListRes.statusCode).toBe(200);
    expect(ctoListRes.json<{ items: Array<{ id: string }> }>().items.map((i) => i.id)).toEqual(['cto-v4']);

    // H. /healthz reports indexedBlock per deployment and returns 200 when all are live
    const healthyRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(healthyRes.statusCode).toBe(200);
    const healthyBody = healthyRes.json<{
      ok: boolean;
      deployments: Record<string, unknown>;
    }>();
    expect(healthyBody.ok).toBe(true);
    expect(DeploymentHealthSchema.parse(healthyBody.deployments['gen-a'])).toEqual({
      ok: true,
      freshnessState: 'live',
      indexedBlock: 200,
      headBlock: 200,
    });
    expect(DeploymentHealthSchema.parse(healthyBody.deployments.v4)).toEqual({
      ok: true,
      freshnessState: 'live',
      indexedBlock: 205,
      headBlock: 205,
    });

    // I. /healthz returns 503 (ok: false) if ANY configured deployment falls behind
    await db
      .update(schema.deploymentIndexerState)
      .set({ freshnessState: 'delayed' })
      .where(eq(schema.deploymentIndexerState.deployment, 'gen-a'));

    const degradedRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(degradedRes.statusCode).toBe(503);
    const degradedBody = degradedRes.json<{
      ok: boolean;
      deployments: Record<string, { ok: boolean; freshnessState: string; indexedBlock: number }>;
    }>();
    expect(degradedBody.ok).toBe(false);
    expect(degradedBody.deployments['gen-a']?.ok).toBe(false);
    expect(degradedBody.deployments['gen-a']?.freshnessState).toBe('delayed');
    expect(degradedBody.deployments.v4?.ok).toBe(true);

    // J. /healthz returns 503 (ok: false) if a configured deployment is missing
    await db
      .delete(schema.deploymentIndexerState)
      .where(eq(schema.deploymentIndexerState.deployment, 'gen-a'));

    const missingDepRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(missingDepRes.statusCode).toBe(503);
    expect(missingDepRes.json<{ ok: boolean; deployments: Record<string, { ok: boolean }> }>()).toMatchObject({
      ok: false,
      deployments: {
        'gen-a': { ok: false, freshnessState: 'stale', indexedBlock: 0, headBlock: 0 },
        v4: { ok: true, freshnessState: 'live', indexedBlock: 205, headBlock: 205 },
      },
    });

    await app.close();
  });
});
