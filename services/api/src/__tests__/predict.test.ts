import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import * as schema from '@pour/indexer/schema';
import {
  PREDICT_MARKET_KIND,
  PREDICT_OUTCOME,
  PREDICT_SIDE,
  PredictBetRowSchema,
  PredictCheckpointRowSchema,
  PredictMarketSummarySchema,
  PredictUserPositionSchema,
} from '@pour/shared';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteQueryResultHKT } from 'drizzle-orm/pglite';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocketClient from 'ws';
import { buildApiApp } from '../app.js';
import { HOT_ROUTE_CACHE_CONTROL } from '../cache.js';
import { loadApiConfig } from '../config.js';
import { createRealtimeBroadcaster } from '../realtime.js';
import { InMemoryApiRepository, PostgresApiRepository } from '../store.js';
import { createWsHub } from '../ws.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const PARTNER = getAddress('0x7777777777777777777777777777777777777777');
const ALICE = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const BOB = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const CHALLENGER = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');
const PREDICT_ADDR = getAddress('0x9999999999999999999999999999999999999999');

function tokAddr(n: number): Address {
  return getAddress(`0x${n.toString(16).padStart(36, '0')}901d`);
}

function b32(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function createTestConfig(overrides: Record<string, string | undefined> = {}) {
  return loadApiConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    RPC_URL: 'https://rpc.keyed.provider.invalid/v1/key',
    CORS_ORIGINS: 'http://localhost:3000',
    LAUNCH_FACTORY_ADDRESS: '0x1111111111111111111111111111111111111111',
    LAUNCH_HOOK_ADDRESS: '0x5555555555555555555555555555555555555555',
    SOCIAL_FEE_VAULT_ADDRESS: '0x2222222222222222222222222222222222222222',
    MEME_TOKEN_IMPLEMENTATION_ADDRESS: '0x3333333333333333333333333333333333333333',
    ...overrides,
  });
}

function createMessageQueue(ws: WebSocketClient) {
  const queue: Array<Record<string, unknown>> = [];
  const waiters: Array<(msg: Record<string, unknown>) => void> = [];

  ws.on('message', (data) => {
    const parsed = JSON.parse(data.toString()) as Record<string, unknown>;
    const waiter = waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      queue.push(parsed);
    }
  });

  return {
    next(timeoutMs = 3_000): Promise<Record<string, unknown>> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for WebSocket frame after ${timeoutMs}ms`));
        }, timeoutMs);
        waiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
    drain(): Array<Record<string, unknown>> {
      return queue.splice(0, queue.length);
    },
  };
}

describe('loadApiConfig pourPredict wiring', () => {
  it('parses optional POUR_PREDICT_ADDRESS and normalizes unset/zeroAddress to null', () => {
    const cfgDefault = createTestConfig();
    expect(cfgDefault.contracts.pourPredict).toBeNull();
    expect(cfgDefault.deployments[0]?.contracts.pourPredict).toBeNull();

    const cfgZero = createTestConfig({ POUR_PREDICT_ADDRESS: zeroAddress });
    expect(cfgZero.contracts.pourPredict).toBeNull();
    expect(cfgZero.deployments[0]?.contracts.pourPredict).toBeNull();

    const cfgSet = createTestConfig({ POUR_PREDICT_ADDRESS: PREDICT_ADDR.toLowerCase() });
    expect(cfgSet.contracts.pourPredict).toBe(PREDICT_ADDR);
    expect(cfgSet.deployments[0]?.contracts.pourPredict).toBe(PREDICT_ADDR);
  });

  it('reads pourPredict from POUR_DEPLOYMENTS_JSON default deployment', () => {
    const deploymentsJson = JSON.stringify([
      {
        id: 'v4',
        startBlock: 100,
        isDefault: true,
        supportsCto: true,
        contracts: {
          launchFactory: '0x1111111111111111111111111111111111111111',
          launchHook: '0x5555555555555555555555555555555555555555',
          zapRouter: '0x6666666666666666666666666666666666666666',
          dividendVault: '0x7777777777777777777777777777777777777777',
          socialFeeVault: '0x2222222222222222222222222222222222222222',
          referralVault: '0x3333333333333333333333333333333333333333',
          dailyArena: '0x4444444444444444444444444444444444444444',
          pourPredict: PREDICT_ADDR,
        },
      },
    ]);
    const cfg = createTestConfig({ POUR_DEPLOYMENTS_JSON: deploymentsJson });
    expect(cfg.contracts.pourPredict).toBe(PREDICT_ADDR);
    expect(cfg.deployments[0]?.contracts.pourPredict).toBe(PREDICT_ADDR);
  });
});

describe('/v1/predict REST routes & realtime WebSocket against PGlite PostgreSQL', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: PostgresApiRepository<PgliteQueryResultHKT>;

  const now = 1_765_500_000;
  const token1 = tokAddr(1);
  const token2 = tokAddr(2);
  const token3 = tokAddr(3);

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    const { apply } = await pushSchema(schema, drizzle(pg));
    await apply();
    repo = new PostgresApiRepository(db, {
      hypeUsdPrice: '25',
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
        daily_arena_entries, token_images, token_metadata, premined_salts, indexed_events,
        predict_markets, predict_bets, predict_checkpoints, predict_claims
      RESTART IDENTITY;
    `);
  });

  async function seedBaseTokensAndState(indexedBlock = 500n): Promise<void> {
    await db.insert(schema.indexerState).values({
      id: 1,
      chainId: 99901,
      lastIndexedBlock: indexedBlock,
      lastIndexedHash: b32(Number(indexedBlock)),
      finalizedBlock: indexedBlock - 10n,
      headBlock: indexedBlock,
      freshnessState: 'live',
      totalPourBurned: '0',
      totalLaunches: 3,
      updatedAt: now,
    });

    await db.insert(schema.tokens).values([
      {
        address: token1,
        deployment: 'v4',
        poolId: b32(1),
        name: 'Alpha Coin',
        symbol: 'ALPH',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: zeroAddress,
        xHandleHash: b32(0),
        totalFeeBps: 200,
        tokenIsCurrency0: true,
        launchedAt: now - 3600,
        launchBlock: 100n,
        launchTxHash: b32(100),
        currentTick: -12000,
        priceQuote: '0.0004',
        priceUsd: '0.01',
        marketCapUsd: '10000000',
        hasImage: true,
      },
      {
        address: token2,
        deployment: 'v4',
        poolId: b32(2),
        name: 'Beta Coin',
        symbol: 'BETA',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: zeroAddress,
        xHandleHash: b32(0),
        totalFeeBps: 200,
        tokenIsCurrency0: false,
        launchedAt: now - 3000,
        launchBlock: 110n,
        launchTxHash: b32(110),
        currentTick: 8400,
        priceQuote: '0.0008',
        priceUsd: '0.02',
        marketCapUsd: '20000000',
        hasImage: false,
      },
      {
        address: token3,
        deployment: 'v5',
        poolId: b32(3),
        name: 'Gamma Coin',
        symbol: 'GAMA',
        creator: CREATOR,
        quoteAsset: zeroAddress,
        vaultMode: 0,
        dividendRewardAsset: zeroAddress,
        xHandleHash: b32(0),
        totalFeeBps: 200,
        tokenIsCurrency0: true,
        launchedAt: now - 2000,
        launchBlock: 120n,
        launchTxHash: b32(120),
        currentTick: 1500,
        priceQuote: '0.0012',
        priceUsd: '0.03',
        marketCapUsd: '30000000',
        hasImage: false,
      },
    ]);

    await db.insert(schema.tokenImages).values({
      tokenAddress: token1,
      mimeType: 'image/png',
      sha256: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      byteSize: 128,
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      updatedAt: now - 100,
    });
  }

  it('GET /v1/predict/markets filters by token/kind/status/deployment, enriches token metadata, and sets Cache-Control', async () => {
    await seedBaseTokensAndState();

    await db.insert(schema.predictMarkets).values([
      {
        id: 'v4:1',
        deployment: 'v4',
        marketId: 1n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token1,
        tokenB: null,
        poolIdA: b32(1),
        poolIdB: null,
        tokenAIsCurrency0: true,
        tokenBIsCurrency0: false,
        startTickA: -18000,
        startTickB: 0,
        targetTick: -11069,
        targetTickOffset: 6931,
        startAt: now - 1000,
        betCloseAt: now + 3600,
        resolveAt: now + 7200,
        feeBps: 300,
        maxTotalPotKntq: (10_000n * 10n ** 18n).toString(),
        yesPoolKntq: (600n * 10n ** 18n).toString(),
        noPoolKntq: (400n * 10n ** 18n).toString(),
        distributablePotKntq: '0',
        burnFeeKntq: '0',
        partnerFeeKntq: '0',
        partnerRecipient: PARTNER,
        hitCount: 2,
        lastHitAt: now - 120,
        milestoneHit: false,
        outcome: PREDICT_OUTCOME.UNRESOLVED,
        createdBlock: 200n,
        resolvedBlock: null,
        updatedAt: now - 120,
      },
      {
        id: 'v4:2',
        deployment: 'v4',
        marketId: 2n,
        kind: PREDICT_MARKET_KIND.DEATHMATCH,
        tokenA: token1,
        tokenB: token2,
        poolIdA: b32(1),
        poolIdB: b32(2),
        tokenAIsCurrency0: true,
        tokenBIsCurrency0: false,
        startTickA: -12000,
        startTickB: 8000,
        targetTick: 0,
        targetTickOffset: 0,
        startAt: now - 2000,
        betCloseAt: now - 1000,
        resolveAt: now - 100,
        feeBps: 300,
        maxTotalPotKntq: (5_000n * 10n ** 18n).toString(),
        yesPoolKntq: (1_000n * 10n ** 18n).toString(),
        noPoolKntq: (1_000n * 10n ** 18n).toString(),
        distributablePotKntq: (1_940n * 10n ** 18n).toString(),
        burnFeeKntq: (30n * 10n ** 18n).toString(),
        partnerFeeKntq: (30n * 10n ** 18n).toString(),
        partnerRecipient: PARTNER,
        startSamplesCount: 3,
        lastStartSampleAt: now - 1900,
        startLocked: true,
        endSamplesCount: 3,
        lastEndSampleAt: now - 100,
        endLocked: true,
        endTickA: -10000,
        endTickB: 8400,
        outcome: PREDICT_OUTCOME.YES,
        createdBlock: 190n,
        resolvedBlock: 450n,
        updatedAt: now - 100,
      },
      {
        id: 'v5:1',
        deployment: 'v5',
        marketId: 1n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token3,
        tokenB: null,
        poolIdA: b32(3),
        poolIdB: null,
        tokenAIsCurrency0: true,
        tokenBIsCurrency0: false,
        startTickA: 1000,
        startTickB: 0,
        targetTick: 5055,
        targetTickOffset: 4055,
        startAt: now - 500,
        betCloseAt: now + 1800,
        resolveAt: now + 3600,
        feeBps: 300,
        maxTotalPotKntq: (2_000n * 10n ** 18n).toString(),
        yesPoolKntq: (100n * 10n ** 18n).toString(),
        noPoolKntq: '0',
        distributablePotKntq: '0',
        burnFeeKntq: '0',
        partnerFeeKntq: '0',
        partnerRecipient: PARTNER,
        outcome: PREDICT_OUTCOME.UNRESOLVED,
        createdBlock: 250n,
        resolvedBlock: null,
        updatedAt: now - 500,
      },
    ]);

    await db.insert(schema.predictBets).values([
      {
        id: `${b32(301)}:0`,
        deployment: 'v4',
        marketKey: 'v4:1',
        marketId: 1n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (600n * 10n ** 18n).toString(),
        blockNumber: 210n,
        blockTimestamp: now - 900,
        txHash: b32(301),
        logIndex: 0,
      },
      {
        id: `${b32(302)}:0`,
        deployment: 'v4',
        marketKey: 'v4:1',
        marketId: 1n,
        bettor: BOB,
        side: PREDICT_SIDE.NO,
        amountKntq: (400n * 10n ** 18n).toString(),
        blockNumber: 211n,
        blockTimestamp: now - 880,
        txHash: b32(302),
        logIndex: 0,
      },
    ]);

    const { app } = buildApiApp({ config: createTestConfig(), repo });
    await app.ready();

    try {
      const allRes = await app.inject({ method: 'GET', url: '/v1/predict/markets' });
      expect(allRes.statusCode).toBe(200);
      expect(allRes.headers['cache-control']).toBe(HOT_ROUTE_CACHE_CONTROL);
      const allBody = allRes.json() as { markets: Array<Record<string, unknown>> };
      expect(allBody.markets).toHaveLength(3);
      for (const market of allBody.markets) {
        expect(() => PredictMarketSummarySchema.parse(market)).not.toThrow();
      }

      const v4Milestone = allBody.markets.find((m) => m.deployment === 'v4' && m.marketId === '1')!;
      expect(v4Milestone).toMatchObject({
        marketId: '1',
        deployment: 'v4',
        kind: 'milestone',
        outcome: 'unresolved',
        tokenA: token1,
        tokenASymbol: 'ALPH',
        tokenAName: 'Alpha Coin',
        tokenAImageUrl: `/v1/tokens/${token1}/image?v=abcdef123456`,
        tokenACurrentTick: -12000,
        tokenAPriceUsd: '0.01',
        tokenAMarketCapUsd: '10000000',
        tokenB: null,
        tokenBSymbol: null,
        tokenBName: null,
        tokenBImageUrl: null,
        tokenBCurrentTick: null,
        tokenBPriceUsd: null,
        tokenBMarketCapUsd: null,
        bettorCount: 2,
      });

      const v4Deathmatch = allBody.markets.find((m) => m.deployment === 'v4' && m.marketId === '2')!;
      expect(v4Deathmatch).toMatchObject({
        marketId: '2',
        kind: 'deathmatch',
        outcome: 'yes',
        tokenASymbol: 'ALPH',
        tokenBSymbol: 'BETA',
        tokenBName: 'Beta Coin',
        tokenBCurrentTick: 8400,
        tokenBPriceUsd: '0.02',
        tokenBMarketCapUsd: '20000000',
        startTickA: -12000,
        startTickB: 8000,
        endTickA: -10000,
        endTickB: 8400,
        startSampleCount: 3,
        endSampleCount: 3,
      });

      // Filter by token matching tokenB
      const byTokenB = await app.inject({ method: 'GET', url: `/v1/predict/markets?token=${token2.toLowerCase()}` });
      expect(byTokenB.statusCode).toBe(200);
      expect((byTokenB.json() as { markets: Array<{ marketId: string }> }).markets.map((m) => m.marketId)).toEqual([
        '2',
      ]);

      // Filter by kind + status + deployment
      const filtered = await app.inject({
        method: 'GET',
        url: '/v1/predict/markets?kind=milestone&status=active&deployment=v4&limit=10',
      });
      expect(filtered.statusCode).toBe(200);
      expect((filtered.json() as { markets: Array<{ marketId: string; deployment: string }> }).markets).toEqual([
        expect.objectContaining({ marketId: '1', deployment: 'v4' }),
      ]);

      // Filter resolved
      const resolvedOnly = await app.inject({ method: 'GET', url: '/v1/predict/markets?status=resolved' });
      expect(resolvedOnly.statusCode).toBe(200);
      expect((resolvedOnly.json() as { markets: Array<{ marketId: string }> }).markets.map((m) => m.marketId)).toEqual([
        '2',
      ]);
    } finally {
      await app.close();
    }
  });

  it('GET /v1/predict/markets/:marketId returns market detail, ordered recentBets & checkpoints, supports deployment:id, and 404s when missing', async () => {
    await seedBaseTokensAndState();

    await db.insert(schema.predictMarkets).values([
      {
        id: 'v4:7',
        deployment: 'v4',
        marketId: 7n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token1,
        tokenB: null,
        poolIdA: b32(1),
        poolIdB: null,
        tokenAIsCurrency0: true,
        tokenBIsCurrency0: false,
        startTickA: -18000,
        startTickB: 0,
        targetTick: -11069,
        targetTickOffset: 6931,
        startAt: now - 1000,
        betCloseAt: now + 3600,
        resolveAt: now + 7200,
        feeBps: 300,
        maxTotalPotKntq: (10_000n * 10n ** 18n).toString(),
        yesPoolKntq: (300n * 10n ** 18n).toString(),
        noPoolKntq: (200n * 10n ** 18n).toString(),
        partnerRecipient: PARTNER,
        hitCount: 1,
        lastHitAt: now - 100,
        milestoneHit: false,
        outcome: PREDICT_OUTCOME.UNRESOLVED,
        createdBlock: 200n,
        resolvedBlock: null,
        updatedAt: now - 100,
      },
      {
        id: 'v5:7',
        deployment: 'v5',
        marketId: 7n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token3,
        tokenB: null,
        poolIdA: b32(3),
        poolIdB: null,
        tokenAIsCurrency0: true,
        tokenBIsCurrency0: false,
        startTickA: 1000,
        startTickB: 0,
        targetTick: 5055,
        targetTickOffset: 4055,
        startAt: now - 500,
        betCloseAt: now + 1800,
        resolveAt: now + 3600,
        feeBps: 300,
        maxTotalPotKntq: (2_000n * 10n ** 18n).toString(),
        yesPoolKntq: '0',
        noPoolKntq: '0',
        partnerRecipient: PARTNER,
        outcome: PREDICT_OUTCOME.UNRESOLVED,
        createdBlock: 250n,
        resolvedBlock: null,
        updatedAt: now - 500,
      },
    ]);

    await db.insert(schema.predictBets).values([
      {
        id: `${b32(401)}:1`,
        deployment: 'v4',
        marketKey: 'v4:7',
        marketId: 7n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (100n * 10n ** 18n).toString(),
        blockNumber: 210n,
        blockTimestamp: now - 900,
        txHash: b32(401),
        logIndex: 1,
      },
      {
        id: `${b32(401)}:5`,
        deployment: 'v4',
        marketKey: 'v4:7',
        marketId: 7n,
        bettor: BOB,
        side: PREDICT_SIDE.NO,
        amountKntq: (200n * 10n ** 18n).toString(),
        blockNumber: 210n,
        blockTimestamp: now - 900,
        txHash: b32(401),
        logIndex: 5,
      },
      {
        id: `${b32(402)}:0`,
        deployment: 'v4',
        marketKey: 'v4:7',
        marketId: 7n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (200n * 10n ** 18n).toString(),
        blockNumber: 212n,
        blockTimestamp: now - 850,
        txHash: b32(402),
        logIndex: 0,
      },
    ]);

    await db.insert(schema.predictCheckpoints).values([
      {
        id: `${b32(501)}:0`,
        deployment: 'v4',
        marketKey: 'v4:7',
        marketId: 7n,
        eventKind: 'hit',
        hitCount: 1,
        tickA: -11000,
        tickB: null,
        locked: false,
        actor: null,
        blockNumber: 220n,
        blockTimestamp: now - 400,
        txHash: b32(501),
        logIndex: 0,
      },
      {
        id: `${b32(502)}:0`,
        deployment: 'v4',
        marketKey: 'v4:7',
        marketId: 7n,
        eventKind: 'reset',
        hitCount: 0,
        tickA: -13000,
        tickB: null,
        locked: false,
        actor: CHALLENGER,
        blockNumber: 225n,
        blockTimestamp: now - 300,
        txHash: b32(502),
        logIndex: 0,
      },
      {
        id: `${b32(503)}:0`,
        deployment: 'v4',
        marketKey: 'v4:7',
        marketId: 7n,
        eventKind: 'hit',
        hitCount: 1,
        tickA: -10900,
        tickB: null,
        locked: false,
        actor: null,
        blockNumber: 230n,
        blockTimestamp: now - 100,
        txHash: b32(503),
        logIndex: 0,
      },
    ]);

    const { app } = buildApiApp({ config: createTestConfig(), repo });
    await app.ready();

    try {
      // Numeric ID resolves against default deployment (v4)
      const res = await app.inject({ method: 'GET', url: '/v1/predict/markets/7' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe(HOT_ROUTE_CACHE_CONTROL);
      const body = res.json() as {
        market: Record<string, unknown>;
        recentBets: Array<Record<string, unknown>>;
        checkpoints: Array<Record<string, unknown>>;
      };

      expect(() => PredictMarketSummarySchema.parse(body.market)).not.toThrow();
      expect(body.market.deployment).toBe('v4');
      expect(body.market.tokenASymbol).toBe('ALPH');

      // recentBets DESC by (blockNumber, logIndex)
      expect(body.recentBets).toHaveLength(3);
      for (const bet of body.recentBets) {
        expect(() => PredictBetRowSchema.parse(bet)).not.toThrow();
      }
      expect(body.recentBets.map((b) => [b.blockNumber, b.logIndex])).toEqual([
        [212, 0],
        [210, 5],
        [210, 1],
      ]);

      // checkpoints ASC by (blockNumber, logIndex) with mapped kinds
      expect(body.checkpoints).toHaveLength(3);
      for (const cp of body.checkpoints) {
        expect(() => PredictCheckpointRowSchema.parse(cp)).not.toThrow();
      }
      expect(body.checkpoints.map((c) => [c.blockNumber, c.kind, c.actor])).toEqual([
        [220, 'milestone_hit', null],
        [225, 'milestone_reset', CHALLENGER],
        [230, 'milestone_hit', null],
      ]);

      // Explicit deployment:marketId key resolves v5:7
      const v5Res = await app.inject({ method: 'GET', url: '/v1/predict/markets/v5:7' });
      expect(v5Res.statusCode).toBe(200);
      expect((v5Res.json() as { market: { deployment: string; tokenASymbol: string } }).market).toMatchObject({
        deployment: 'v5',
        tokenASymbol: 'GAMA',
      });

      // Numeric ID with ?deployment=v5 resolves v5:7
      const v5QueryRes = await app.inject({ method: 'GET', url: '/v1/predict/markets/7?deployment=v5' });
      expect(v5QueryRes.statusCode).toBe(200);
      expect((v5QueryRes.json() as { market: { deployment: string } }).market.deployment).toBe('v5');

      // Conflicting ?deployment param with qualified key returns 400
      const conflictRes = await app.inject({ method: 'GET', url: '/v1/predict/markets/v4:7?deployment=v5' });
      expect(conflictRes.statusCode).toBe(400);

      // Missing market returns 404
      const missingRes = await app.inject({ method: 'GET', url: '/v1/predict/markets/999' });
      expect(missingRes.statusCode).toBe(404);

      // Malformed ID returns 400
      const badRes = await app.inject({ method: 'GET', url: '/v1/predict/markets/not-valid' });
      expect(badRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('GET /v1/predict/user/:account computes exact BigInt claimableKntq across YES/NO/REFUND/UNRESOLVED and reads predictClaims.payoutKntq without double-counting multi-bet users', async () => {
    await seedBaseTokensAndState();

    // 5 markets testing every settlement & claim branch for ALICE
    // Market 1 (YES, unclaimed): ALICE staked 300e18 YES (across 2 bets: 100e18 + 200e18) out of 700e18 YES pool, distributablePot = 970e18
    // Expected claimable = (300e18 * 970e18) / 700e18 = 415714285714285714285n
    const m1YesPool = 700n * 10n ** 18n;
    const m1DistPot = 970n * 10n ** 18n;
    const expectedM1Claimable = ((300n * 10n ** 18n) * m1DistPot) / m1YesPool;

    // Market 2 (NO, unclaimed): ALICE staked 250e18 NO + 50e18 YES; noPool = 500e18, distributablePot = 1455e18
    // Expected claimable = (250e18 * 1455e18) / 500e18 = 727500000000000000000n
    const m2NoPool = 500n * 10n ** 18n;
    const m2DistPot = 1_455n * 10n ** 18n;
    const expectedM2Claimable = ((250n * 10n ** 18n) * m2DistPot) / m2NoPool;

    // Market 3 (REFUND, unclaimed): ALICE staked 120e18 YES + 80e18 NO -> claimable = 200e18
    const expectedM3Claimable = 200n * 10n ** 18n;

    // Market 4 (UNRESOLVED): ALICE staked 100e18 YES -> claimable = 0
    // Market 5 (YES, CLAIMED, multi-bet!): ALICE placed 2 YES bets (100e18 + 150e18).
    // Both predict_bets rows have claimedPayoutKntq = 485e18 (mirroring Task 3 store),
    // and predict_claims has ONE row with payoutKntq = 485e18.
    // API MUST return claimedPayoutKntq = 485e18 (NOT 970e18!) and claimableKntq = '0'.
    const m5ClaimedPayout = 485n * 10n ** 18n;

    await db.insert(schema.predictMarkets).values([
      {
        id: 'v4:1',
        deployment: 'v4',
        marketId: 1n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token1,
        poolIdA: b32(1),
        startAt: now - 2000,
        betCloseAt: now - 1000,
        resolveAt: now - 500,
        yesPoolKntq: m1YesPool.toString(),
        noPoolKntq: (300n * 10n ** 18n).toString(),
        distributablePotKntq: m1DistPot.toString(),
        partnerRecipient: PARTNER,
        outcome: PREDICT_OUTCOME.YES,
        createdBlock: 100n,
        resolvedBlock: 300n,
        updatedAt: now - 500,
      },
      {
        id: 'v4:2',
        deployment: 'v4',
        marketId: 2n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token1,
        poolIdA: b32(1),
        startAt: now - 2000,
        betCloseAt: now - 1000,
        resolveAt: now - 400,
        yesPoolKntq: (1_000n * 10n ** 18n).toString(),
        noPoolKntq: m2NoPool.toString(),
        distributablePotKntq: m2DistPot.toString(),
        partnerRecipient: PARTNER,
        outcome: PREDICT_OUTCOME.NO,
        createdBlock: 101n,
        resolvedBlock: 301n,
        updatedAt: now - 400,
      },
      {
        id: 'v4:3',
        deployment: 'v4',
        marketId: 3n,
        kind: PREDICT_MARKET_KIND.DEATHMATCH,
        tokenA: token1,
        tokenB: token2,
        poolIdA: b32(1),
        poolIdB: b32(2),
        startAt: now - 2000,
        betCloseAt: now - 1000,
        resolveAt: now - 300,
        yesPoolKntq: (120n * 10n ** 18n).toString(),
        noPoolKntq: (80n * 10n ** 18n).toString(),
        distributablePotKntq: (200n * 10n ** 18n).toString(),
        partnerRecipient: PARTNER,
        outcome: PREDICT_OUTCOME.REFUND,
        createdBlock: 102n,
        resolvedBlock: 302n,
        updatedAt: now - 300,
      },
      {
        id: 'v4:4',
        deployment: 'v4',
        marketId: 4n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token1,
        poolIdA: b32(1),
        startAt: now - 500,
        betCloseAt: now + 3600,
        resolveAt: now + 7200,
        yesPoolKntq: (100n * 10n ** 18n).toString(),
        noPoolKntq: (100n * 10n ** 18n).toString(),
        distributablePotKntq: '0',
        partnerRecipient: PARTNER,
        outcome: PREDICT_OUTCOME.UNRESOLVED,
        createdBlock: 103n,
        resolvedBlock: null,
        updatedAt: now - 500,
      },
      {
        id: 'v4:5',
        deployment: 'v4',
        marketId: 5n,
        kind: PREDICT_MARKET_KIND.MILESTONE,
        tokenA: token1,
        poolIdA: b32(1),
        startAt: now - 3000,
        betCloseAt: now - 2000,
        resolveAt: now - 1500,
        yesPoolKntq: (250n * 10n ** 18n).toString(),
        noPoolKntq: (250n * 10n ** 18n).toString(),
        distributablePotKntq: m5ClaimedPayout.toString(),
        partnerRecipient: PARTNER,
        outcome: PREDICT_OUTCOME.YES,
        createdBlock: 90n,
        resolvedBlock: 250n,
        updatedAt: now - 1500,
      },
    ]);

    await db.insert(schema.predictBets).values([
      // Market 1 (2 YES bets by ALICE)
      {
        id: `${b32(601)}:0`,
        deployment: 'v4',
        marketKey: 'v4:1',
        marketId: 1n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (100n * 10n ** 18n).toString(),
        blockNumber: 110n,
        blockTimestamp: now - 1800,
        txHash: b32(601),
        logIndex: 0,
      },
      {
        id: `${b32(602)}:0`,
        deployment: 'v4',
        marketKey: 'v4:1',
        marketId: 1n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (200n * 10n ** 18n).toString(),
        blockNumber: 111n,
        blockTimestamp: now - 1790,
        txHash: b32(602),
        logIndex: 0,
      },
      // Market 2 (YES + NO by ALICE)
      {
        id: `${b32(603)}:0`,
        deployment: 'v4',
        marketKey: 'v4:2',
        marketId: 2n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (50n * 10n ** 18n).toString(),
        blockNumber: 112n,
        blockTimestamp: now - 1780,
        txHash: b32(603),
        logIndex: 0,
      },
      {
        id: `${b32(604)}:0`,
        deployment: 'v4',
        marketKey: 'v4:2',
        marketId: 2n,
        bettor: ALICE,
        side: PREDICT_SIDE.NO,
        amountKntq: (250n * 10n ** 18n).toString(),
        blockNumber: 113n,
        blockTimestamp: now - 1770,
        txHash: b32(604),
        logIndex: 0,
      },
      // Market 3 (REFUND: YES + NO by ALICE)
      {
        id: `${b32(605)}:0`,
        deployment: 'v4',
        marketKey: 'v4:3',
        marketId: 3n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (120n * 10n ** 18n).toString(),
        blockNumber: 114n,
        blockTimestamp: now - 1760,
        txHash: b32(605),
        logIndex: 0,
      },
      {
        id: `${b32(606)}:0`,
        deployment: 'v4',
        marketKey: 'v4:3',
        marketId: 3n,
        bettor: ALICE,
        side: PREDICT_SIDE.NO,
        amountKntq: (80n * 10n ** 18n).toString(),
        blockNumber: 115n,
        blockTimestamp: now - 1750,
        txHash: b32(606),
        logIndex: 0,
      },
      // Market 4 (UNRESOLVED)
      {
        id: `${b32(607)}:0`,
        deployment: 'v4',
        marketKey: 'v4:4',
        marketId: 4n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (100n * 10n ** 18n).toString(),
        blockNumber: 116n,
        blockTimestamp: now - 400,
        txHash: b32(607),
        logIndex: 0,
      },
      // Market 5 (CLAIMED, 2 bets both carrying claimedPayoutKntq = m5ClaimedPayout to verify no double-count!)
      {
        id: `${b32(608)}:0`,
        deployment: 'v4',
        marketKey: 'v4:5',
        marketId: 5n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (100n * 10n ** 18n).toString(),
        blockNumber: 95n,
        blockTimestamp: now - 2500,
        txHash: b32(608),
        logIndex: 0,
        claimed: true,
        claimedPayoutKntq: m5ClaimedPayout.toString(),
        claimedBlock: 260n,
      },
      {
        id: `${b32(609)}:0`,
        deployment: 'v4',
        marketKey: 'v4:5',
        marketId: 5n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (150n * 10n ** 18n).toString(),
        blockNumber: 96n,
        blockTimestamp: now - 2490,
        txHash: b32(609),
        logIndex: 0,
        claimed: true,
        claimedPayoutKntq: m5ClaimedPayout.toString(),
        claimedBlock: 260n,
      },
    ]);

    await db.insert(schema.predictClaims).values({
      id: `v4:5:${ALICE.toLowerCase()}`,
      deployment: 'v4',
      marketKey: 'v4:5',
      marketId: 5n,
      claimer: ALICE,
      payoutKntq: m5ClaimedPayout.toString(),
      blockNumber: 260n,
      blockTimestamp: now - 1400,
      txHash: b32(610),
      logIndex: 0,
    });

    const { app } = buildApiApp({ config: createTestConfig(), repo });
    await app.ready();

    try {
      const badAddr = await app.inject({ method: 'GET', url: '/v1/predict/user/not-an-address' });
      expect(badAddr.statusCode).toBe(400);

      const res = await app.inject({ method: 'GET', url: `/v1/predict/user/${ALICE.toLowerCase()}` });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { positions: Array<Record<string, unknown>> };
      expect(body.positions).toHaveLength(5);

      for (const pos of body.positions) {
        expect(() => PredictUserPositionSchema.parse(pos)).not.toThrow();
      }

      const byMarket = new Map(body.positions.map((p) => [p.marketId as string, p]));

      expect(byMarket.get('1')).toMatchObject({
        marketId: '1',
        user: ALICE,
        yesStakeKntq: (300n * 10n ** 18n).toString(),
        noStakeKntq: '0',
        claimableKntq: expectedM1Claimable.toString(),
        claimed: false,
        claimedKntq: '0',
        claimedPayoutKntq: '0',
        outcome: 'yes',
      });

      expect(byMarket.get('2')).toMatchObject({
        marketId: '2',
        yesStakeKntq: (50n * 10n ** 18n).toString(),
        noStakeKntq: (250n * 10n ** 18n).toString(),
        claimableKntq: expectedM2Claimable.toString(),
        claimed: false,
        outcome: 'no',
      });

      expect(byMarket.get('3')).toMatchObject({
        marketId: '3',
        yesStakeKntq: (120n * 10n ** 18n).toString(),
        noStakeKntq: (80n * 10n ** 18n).toString(),
        claimableKntq: expectedM3Claimable.toString(),
        claimed: false,
        outcome: 'refund',
      });

      expect(byMarket.get('4')).toMatchObject({
        marketId: '4',
        yesStakeKntq: (100n * 10n ** 18n).toString(),
        noStakeKntq: '0',
        claimableKntq: '0',
        claimed: false,
        outcome: 'unresolved',
      });

      expect(byMarket.get('5')).toMatchObject({
        marketId: '5',
        yesStakeKntq: (250n * 10n ** 18n).toString(),
        noStakeKntq: '0',
        claimableKntq: '0',
        claimed: true,
        claimedKntq: m5ClaimedPayout.toString(),
        claimedPayoutKntq: m5ClaimedPayout.toString(),
        outcome: 'yes',
      });
    } finally {
      await app.close();
    }
  });

  it('realtime WebSocket broadcasts predict_bet, predict_checkpoint, and predict_resolved ONLY when indexedBlock advances', async () => {
    await seedBaseTokensAndState(500n);

    await db.insert(schema.predictMarkets).values({
      id: 'v4:1',
      deployment: 'v4',
      marketId: 1n,
      kind: PREDICT_MARKET_KIND.MILESTONE,
      tokenA: token1,
      poolIdA: b32(1),
      startAt: now - 1000,
      betCloseAt: now + 3600,
      resolveAt: now + 7200,
      yesPoolKntq: (100n * 10n ** 18n).toString(),
      noPoolKntq: (100n * 10n ** 18n).toString(),
      partnerRecipient: PARTNER,
      outcome: PREDICT_OUTCOME.UNRESOLVED,
      createdBlock: 200n,
      resolvedBlock: null,
      updatedAt: now - 1000,
    });

    const listPredictSpy = vi.spyOn(repo, 'listRecentPredictEvents');
    const { app, wsHub } = buildApiApp({ config: createTestConfig(), repo });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;
    const broadcaster = createRealtimeBroadcaster({ repo, wsHub, pollIntervalMs: 0 });

    const wsGlobal = new WebSocketClient(wsUrl);
    const wsMarket1 = new WebSocketClient(wsUrl);
    const wsMarket2 = new WebSocketClient(wsUrl);

    await Promise.all([
      new Promise<void>((res) => wsGlobal.once('open', () => res())),
      new Promise<void>((res) => wsMarket1.once('open', () => res())),
      new Promise<void>((res) => wsMarket2.once('open', () => res())),
    ]);

    const qGlobal = createMessageQueue(wsGlobal);
    const qMarket1 = createMessageQueue(wsMarket1);
    const qMarket2 = createMessageQueue(wsMarket2);

    try {
      // Invalid predict channel is rejected
      wsGlobal.send(JSON.stringify({ type: 'subscribe', channel: 'predict:not-valid!' }));
      expect(await qGlobal.next()).toMatchObject({ type: 'error', code: 'INVALID_MESSAGE' });

      // Subscribe global 'predict', numeric 'predict:1', qualified 'predict:v4:1', and unrelated 'predict:2'
      wsGlobal.send(JSON.stringify({ type: 'subscribe', channel: 'predict' }));
      expect(await qGlobal.next()).toEqual({ type: 'subscribed', channel: 'predict' });

      wsMarket1.send(JSON.stringify({ type: 'subscribe', channel: 'predict:1' }));
      expect(await qMarket1.next()).toEqual({ type: 'subscribed', channel: 'predict:1' });

      wsMarket2.send(JSON.stringify({ type: 'subscribe', channel: 'predict:2' }));
      expect(await qMarket2.next()).toEqual({ type: 'subscribed', channel: 'predict:2' });

      // Poll 1: baseline seed at indexedBlock = 500 (no historical events broadcast)
      await broadcaster.pollOnce();
      expect(listPredictSpy).toHaveBeenCalledTimes(1);
      expect(qGlobal.drain()).toEqual([]);

      // Poll 2: indexedBlock STILL 500 -> zero idle DB polling!
      await broadcaster.pollOnce();
      expect(listPredictSpy).toHaveBeenCalledTimes(1);

      // Insert new bet, new checkpoint, and resolve market 1, then advance indexedBlock -> 501
      await db.insert(schema.predictBets).values({
        id: `${b32(701)}:0`,
        deployment: 'v4',
        marketKey: 'v4:1',
        marketId: 1n,
        bettor: ALICE,
        side: PREDICT_SIDE.YES,
        amountKntq: (50n * 10n ** 18n).toString(),
        blockNumber: 501n,
        blockTimestamp: now + 1,
        txHash: b32(701),
        logIndex: 0,
      });

      await db.insert(schema.predictCheckpoints).values({
        id: `${b32(702)}:1`,
        deployment: 'v4',
        marketKey: 'v4:1',
        marketId: 1n,
        eventKind: 'hit',
        hitCount: 3,
        tickA: -10900,
        tickB: null,
        locked: true,
        actor: null,
        blockNumber: 501n,
        blockTimestamp: now + 1,
        txHash: b32(702),
        logIndex: 1,
      });

      await db
        .update(schema.predictMarkets)
        .set({
          yesPoolKntq: (150n * 10n ** 18n).toString(),
          distributablePotKntq: (2425n * 10n ** 17n).toString(),
          burnFeeKntq: (375n * 10n ** 16n).toString(),
          partnerFeeKntq: (375n * 10n ** 16n).toString(),
          outcome: PREDICT_OUTCOME.YES,
          resolvedBlock: 501n,
          updatedAt: now + 1,
        })
        .where(eq(schema.predictMarkets.id, 'v4:1'));

      await db
        .update(schema.indexerState)
        .set({ lastIndexedBlock: 501n, headBlock: 501n, updatedAt: now + 1 })
        .where(eq(schema.indexerState.id, 1));

      // Poll 3: indexedBlock advanced -> polls once and broadcasts all 3 event types!
      await broadcaster.pollOnce();
      expect(listPredictSpy).toHaveBeenCalledTimes(2);

      const globalFrames = [await qGlobal.next(), await qGlobal.next(), await qGlobal.next()];
      expect(globalFrames.map((f) => [f.type, f.channel])).toEqual([
        ['predict_bet', 'predict'],
        ['predict_checkpoint', 'predict'],
        ['predict_resolved', 'predict'],
      ]);
      expect(globalFrames[0]?.data).toMatchObject({
        marketId: '1',
        marketKey: 'v4:1',
        bettor: ALICE,
        side: 'yes',
        amountKntq: (50n * 10n ** 18n).toString(),
        yesPoolKntq: (150n * 10n ** 18n).toString(),
      });
      expect(globalFrames[1]?.data).toMatchObject({
        marketId: '1',
        kind: 'milestone_hit',
        sampleCount: 3,
        locked: true,
      });
      expect(globalFrames[2]?.data).toMatchObject({
        marketId: '1',
        outcome: 'yes',
        resolvedBlock: 501,
      });

      const market1Frames = [await qMarket1.next(), await qMarket1.next(), await qMarket1.next()];
      expect(market1Frames.map((f) => [f.type, f.channel])).toEqual([
        ['predict_bet', 'predict:1'],
        ['predict_checkpoint', 'predict:1'],
        ['predict_resolved', 'predict:1'],
      ]);

      // Unrelated subscriber on predict:2 received nothing
      expect(qMarket2.drain()).toEqual([]);

      // Poll 4: indexedBlock still 501 -> no extra DB poll and no duplicate broadcasts
      await broadcaster.pollOnce();
      expect(listPredictSpy).toHaveBeenCalledTimes(2);
      expect(qGlobal.drain()).toEqual([]);
    } finally {
      wsGlobal.close();
      wsMarket1.close();
      wsMarket2.close();
      await app.close();
    }
  });

  it('isolates non-default deployment broadcasts to predict:<deployment>:<id> and matches InMemoryApiRepository parity', async () => {
    const memRepo = new InMemoryApiRepository({ hypeUsdPrice: '25', now: () => now });
    memRepo.seedToken({
      address: token1,
      poolId: b32(1),
      name: 'Alpha Coin',
      symbol: 'ALPH',
      currentTick: -12000,
      priceQuote: '0.0004',
      priceUsd: '0.01',
      marketCapUsd: '10000000',
    });
    memRepo.predictMarketsMap.set('v5:1', {
      id: 'v5:1',
      deployment: 'v5',
      marketId: 1n,
      kind: PREDICT_MARKET_KIND.MILESTONE,
      tokenA: token1,
      tokenB: null,
      poolIdA: b32(1),
      poolIdB: null,
      tokenAIsCurrency0: true,
      tokenBIsCurrency0: false,
      startTickA: -18000,
      startTickB: 0,
      targetTick: -11069,
      targetTickOffset: 6931,
      startAt: now - 500,
      betCloseAt: now + 1000,
      resolveAt: now + 2000,
      feeBps: 300,
      maxTotalPotKntq: (5_000n * 10n ** 18n).toString(),
      yesPoolKntq: (100n * 10n ** 18n).toString(),
      noPoolKntq: (100n * 10n ** 18n).toString(),
      distributablePotKntq: (194n * 10n ** 18n).toString(),
      burnFeeKntq: (3n * 10n ** 18n).toString(),
      partnerFeeKntq: (3n * 10n ** 18n).toString(),
      partnerRecipient: PARTNER,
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
      outcome: PREDICT_OUTCOME.YES,
      createdBlock: 200n,
      resolvedBlock: 250n,
      updatedAt: now - 10,
    });
    memRepo.predictBetsMap.set(`${b32(801)}:0`, {
      id: `${b32(801)}:0`,
      deployment: 'v5',
      marketKey: 'v5:1',
      marketId: 1n,
      bettor: BOB,
      side: PREDICT_SIDE.NO,
      amountKntq: (100n * 10n ** 18n).toString(),
      blockNumber: 210n,
      blockTimestamp: now - 300,
      txHash: b32(801),
      logIndex: 0,
      claimed: false,
      claimedPayoutKntq: '0',
      claimedBlock: null,
    });

    const markets = await memRepo.listPredictMarkets({ limit: 10 });
    expect(markets).toHaveLength(1);
    expect(markets[0]).toMatchObject({
      marketId: '1',
      deployment: 'v5',
      tokenASymbol: 'ALPH',
      tokenACurrentTick: -12000,
      bettorCount: 1,
    });

    // Losing NO bettor on YES market gets claimableKntq = '0'
    const bobPositions = await memRepo.listUserPredictPositions(BOB);
    expect(bobPositions).toHaveLength(1);
    expect(bobPositions[0]).toMatchObject({
      marketKey: 'v5:1',
      noStakeKntq: (100n * 10n ** 18n).toString(),
      claimableKntq: '0',
      claimed: false,
      outcome: 'yes',
    });

    // WS isolation: v5:1 broadcasts to 'predict' and 'predict:v5:1', NOT numeric 'predict:1' (default v4)
    const hub = createWsHub({ defaultDeploymentId: 'v4' });
    const { app } = buildApiApp({ config: createTestConfig(), repo: memRepo, wsHub: hub });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;
    const wsDefaultNum = new WebSocketClient(wsUrl);
    const wsV5Qual = new WebSocketClient(wsUrl);

    await Promise.all([
      new Promise<void>((res) => wsDefaultNum.once('open', () => res())),
      new Promise<void>((res) => wsV5Qual.once('open', () => res())),
    ]);
    const qDefaultNum = createMessageQueue(wsDefaultNum);
    const qV5Qual = createMessageQueue(wsV5Qual);

    try {
      wsDefaultNum.send(JSON.stringify({ type: 'subscribe', channel: 'predict:1' }));
      expect(await qDefaultNum.next()).toEqual({ type: 'subscribed', channel: 'predict:1' });

      wsV5Qual.send(JSON.stringify({ type: 'subscribe', channel: 'predict:v5:1' }));
      expect(await qV5Qual.next()).toEqual({ type: 'subscribed', channel: 'predict:v5:1' });

      const recent = await memRepo.listRecentPredictEvents(10);
      hub.broadcastPredictBet(recent.bets[0]!);
      hub.broadcastPredictResolved(recent.resolutions[0]!);

      expect(await qV5Qual.next()).toMatchObject({ type: 'predict_bet', channel: 'predict:v5:1' });
      expect(await qV5Qual.next()).toMatchObject({ type: 'predict_resolved', channel: 'predict:v5:1' });
      expect(qDefaultNum.drain()).toEqual([]);
    } finally {
      wsDefaultNum.close();
      wsV5Qual.close();
      await app.close();
    }
  });
});
