import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import * as schema from '@pour/indexer/schema';
import {
  ALPHA_VAULT_EMERGENCY_EXIT_SECONDS,
  ALPHA_VAULT_KPI_MIN_TRADES,
  ALPHA_VAULT_KPI_MIN_TVL_KNTQ,
  ALPHA_VAULT_NAV_PRECISION,
  ALPHA_VAULT_VIRTUAL_ASSETS,
  ALPHA_VAULT_VIRTUAL_SHARES,
  alphaVaultDetailResponseSchema,
  alphaVaultListResponseSchema,
  alphaVaultUserResponseSchema,
  alphaVaultWsEventSchema,
  computeVaultCapacityRemaining,
} from '@pour/shared';
import { eq } from 'drizzle-orm';
import { drizzle, type PgliteQueryResultHKT } from 'drizzle-orm/pglite';
import { type Hex, getAddress, zeroAddress } from 'viem';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocketClient from 'ws';
import { buildApiApp } from '../app.js';
import { HOT_ROUTE_CACHE_CONTROL } from '../cache.js';
import { loadApiConfig } from '../config.js';
import { createRealtimeBroadcaster } from '../realtime.js';
import { InMemoryApiRepository, PostgresApiRepository } from '../store.js';

const require = createRequire(import.meta.url);
const { pushSchema } = require('drizzle-kit/api') as typeof import('drizzle-kit/api');

const E18 = 10n ** 18n;
const DAY_SEC = 86_400;

const VAULT_FACTORY = getAddress('0x9000000000000000000000000000000000000088');
const MANAGER_AI = getAddress('0x1111111111111111111111111111111111111111');
const MANAGER_HUMAN = getAddress('0x2222222222222222222222222222222222222222');
const MANAGER_FEE_ONLY = getAddress('0x3333333333333333333333333333333333333333');
const OPERATOR_AI = getAddress('0x4444444444444444444444444444444444444444');
const ALICE = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');

const VAULT_AI_QUAL = getAddress('0xa000000000000000000000000000000000000001');
const VAULT_AI_SYBIL = getAddress('0xa000000000000000000000000000000000000002');
const VAULT_HUMAN_QUAL = getAddress('0xa000000000000000000000000000000000000003');
const VAULT_HUMAN_LOW_TRADES = getAddress('0xa000000000000000000000000000000000000004');
const VAULT_V5_AI = getAddress('0xa000000000000000000000000000000000000005');
const UNKNOWN_VAULT = getAddress('0x000000000000000000000000000000000000dead');

const TOKEN_A = getAddress('0x000000000000000000000000000000000001901d');
const TOKEN_UNKNOWN = getAddress('0x000000000000000000000000000000000002901d');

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

function serializeIndexedEvent(event: Record<string, unknown>): string {
  return JSON.stringify(event, (_key, value: unknown) =>
    typeof value === 'bigint' ? { __bigint: value.toString() } : value,
  );
}

describe('loadApiConfig pourAlphaVaultFactory wiring', () => {
  it('parses optional POUR_ALPHA_VAULT_FACTORY_ADDRESS and normalizes unset/zeroAddress to null', () => {
    const cfgDefault = createTestConfig();
    expect(cfgDefault.contracts.pourAlphaVaultFactory).toBeNull();
    expect(cfgDefault.deployments[0]?.contracts.pourAlphaVaultFactory).toBeNull();

    const cfgZero = createTestConfig({ POUR_ALPHA_VAULT_FACTORY_ADDRESS: zeroAddress });
    expect(cfgZero.contracts.pourAlphaVaultFactory).toBeNull();
    expect(cfgZero.deployments[0]?.contracts.pourAlphaVaultFactory).toBeNull();

    const cfgSet = createTestConfig({
      POUR_ALPHA_VAULT_FACTORY_ADDRESS: VAULT_FACTORY.toLowerCase(),
    });
    expect(cfgSet.contracts.pourAlphaVaultFactory).toBe(VAULT_FACTORY);
    expect(cfgSet.deployments[0]?.contracts.pourAlphaVaultFactory).toBe(VAULT_FACTORY);
  });

  it('reads pourAlphaVaultFactory from POUR_DEPLOYMENTS_JSON default deployment', () => {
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
          pourAlphaVaultFactory: VAULT_FACTORY.toLowerCase(),
        },
      },
    ]);
    const cfg = createTestConfig({ POUR_DEPLOYMENTS_JSON: deploymentsJson });
    expect(cfg.contracts.pourAlphaVaultFactory).toBe(VAULT_FACTORY);
    expect(cfg.deployments[0]?.contracts.pourAlphaVaultFactory).toBe(VAULT_FACTORY);
  });
});

describe('/v1/vaults REST routes & realtime WebSocket against PGlite PostgreSQL', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: PostgresApiRepository<PgliteQueryResultHKT>;

  let currentNow = 1_766_000_000;

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    const { apply } = await pushSchema(schema, drizzle(pg));
    await apply();
    repo = new PostgresApiRepository(db, {
      hypeUsdPrice: '25',
      now: () => currentNow,
    });
  });

  afterAll(async () => {
    await pg.close();
  });

  beforeEach(async () => {
    currentNow = 1_766_000_000;
    await pg.exec(`
      TRUNCATE TABLE
        indexer_state, deployment_indexer_state, indexed_blocks, tokens, swaps, candles_1m,
        dividend_conversions, filler_fills, x_vault_balances, daily_arena_epochs,
        daily_arena_entries, token_images, token_metadata, premined_salts, indexed_events,
        predict_markets, predict_bets, predict_checkpoints, predict_claims,
        alpha_vaults, alpha_vault_positions, alpha_vault_trades, alpha_vault_requests, alpha_vault_snapshots
      RESTART IDENTITY;
    `);
  });

  async function seedBaseStateAndToken(indexedBlock = 500n): Promise<void> {
    await db.insert(schema.indexerState).values({
      id: 1,
      chainId: 99901,
      lastIndexedBlock: indexedBlock,
      lastIndexedHash: b32(Number(indexedBlock)),
      finalizedBlock: indexedBlock - 10n,
      headBlock: indexedBlock,
      freshnessState: 'live',
      totalPourBurned: '0',
      totalLaunches: 1,
      updatedAt: currentNow,
    });

    await db.insert(schema.tokens).values({
      address: TOKEN_A,
      deployment: 'v4',
      poolId: b32(1),
      name: 'Gold Rush',
      symbol: 'GOLD',
      creator: CREATOR,
      quoteAsset: zeroAddress,
      vaultMode: 0,
      dividendRewardAsset: zeroAddress,
      xHandleHash: b32(0),
      totalFeeBps: 200,
      tokenIsCurrency0: true,
      launchedAt: currentNow - 10 * DAY_SEC,
      launchBlock: 100n,
      launchTxHash: b32(100),
      currentTick: 0,
      priceQuote: '0.001',
      priceUsd: '0.025',
      marketCapUsd: '25000000',
      hasImage: false,
    });
  }

  async function seedLeaderboardVaults(): Promise<void> {
    await seedBaseStateAndToken();

    // 1. AI Qualified Vault (v4): TVL = 6,000 + 2,000 = 8,000 KNTQ (>= 5,000), trades = 15 (>= 10)
    //    navPerShare = 1.32e18 -> roiBps = +3200
    //    baseline snapshot at now - 8d has nav = 1.10e18 -> roi7dBps = ((1.32 - 1.10) / 1.10) * 10000 = +2000
    //    maxDrawdownBps = 350
    // 2. AI Sybil Vault (v4): TVL = 1 KNTQ (< 5,000), trades = 50 (>= 10)
    //    navPerShare = 6.00e18 (+500% ROI!) -> MUST BE EXCLUDED from kpi.ai
    // 3. Human Qualified Vault (v4): TVL = 10,000 KNTQ (>= 5,000), trades = 12 (>= 10)
    //    created 3 days ago (< 7d), initial snapshot = 1.00e18, current nav = 0.90e18 -> roi7dBps = -1000
    //    maxDrawdownBps = 1200
    // 4. Human Low-Trade Vault (v4): TVL = 10,000 KNTQ (>= 5,000), trades = 5 (< 10)
    //    navPerShare = 4.00e18 (+300% ROI!) -> MUST BE EXCLUDED from kpi.human
    // 5. AI Qualified Vault (v5): TVL = 6,000 KNTQ (>= 5,000), trades = 20 (>= 10)
    //    navPerShare = 1.10e18, initial snapshot 2d ago = 1.00e18 -> roi7dBps = +1000
    //    maxDrawdownBps = 100
    await db.insert(schema.alphaVaults).values([
      {
        deployment: 'v4',
        address: VAULT_AI_QUAL,
        name: 'Quant AI Prime',
        manager: MANAGER_AI,
        operator: OPERATOR_AI,
        isAiAgent: true,
        managerSeedKntq: (1_000n * E18).toString(),
        maxTokenWeightBps: 2500,
        dailyDrawdownLimitBps: 1000,
        minTokenAgeSec: 300,
        tradingKntq: (6_000n * E18).toString(),
        totalOpenCostBasisKntq: (2_000n * E18).toString(),
        totalShares: (6_000n * E18).toString(),
        managerShares: (1_000n * E18).toString(),
        navPerShare: (132n * 10n ** 16n).toString(),
        highWaterMarkNavPerShare: (130n * 10n ** 16n).toString(),
        epochId: 4,
        tradeCount: 15,
        openPositionsCount: 2,
        operatorPaused: false,
        pendingDepositsKntq: (250n * E18).toString(),
        pendingRedeemShares: (100n * E18).toString(),
        managerFeeClaimable: (40n * E18).toString(),
        peakNavPerShare: (135n * 10n ** 16n).toString(),
        maxDrawdownBps: 350,
        createdBlock: 100n,
        createdAt: currentNow - 10 * DAY_SEC,
        updatedBlock: 450n,
        updatedAt: currentNow - 60,
      },
      {
        deployment: 'v4',
        address: VAULT_AI_SYBIL,
        name: 'Sybil 1-KNTQ Moonshot',
        manager: MANAGER_AI,
        operator: OPERATOR_AI,
        isAiAgent: true,
        managerSeedKntq: (1n * E18).toString(),
        maxTokenWeightBps: 5000,
        dailyDrawdownLimitBps: 2000,
        minTokenAgeSec: 60,
        tradingKntq: (1n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        totalShares: (1n * E18).toString(),
        managerShares: (1n * E18).toString(),
        navPerShare: (6n * E18).toString(),
        highWaterMarkNavPerShare: (6n * E18).toString(),
        epochId: 2,
        tradeCount: 50,
        openPositionsCount: 0,
        operatorPaused: false,
        pendingDepositsKntq: '0',
        pendingRedeemShares: '0',
        managerFeeClaimable: '0',
        peakNavPerShare: (6n * E18).toString(),
        maxDrawdownBps: 0,
        createdBlock: 110n,
        createdAt: currentNow - 4 * DAY_SEC,
        updatedBlock: 460n,
        updatedAt: currentNow - 50,
      },
      {
        deployment: 'v4',
        address: VAULT_HUMAN_QUAL,
        name: 'Discretionary Desk',
        manager: MANAGER_HUMAN,
        operator: MANAGER_HUMAN,
        isAiAgent: false,
        managerSeedKntq: (2_000n * E18).toString(),
        maxTokenWeightBps: 3000,
        dailyDrawdownLimitBps: 1500,
        minTokenAgeSec: 600,
        tradingKntq: (10_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        totalShares: (10_000n * E18).toString(),
        managerShares: (2_000n * E18).toString(),
        navPerShare: (90n * 10n ** 16n).toString(),
        highWaterMarkNavPerShare: E18.toString(),
        epochId: 3,
        tradeCount: 12,
        openPositionsCount: 0,
        operatorPaused: false,
        pendingDepositsKntq: '0',
        pendingRedeemShares: '0',
        managerFeeClaimable: '0',
        peakNavPerShare: E18.toString(),
        maxDrawdownBps: 1200,
        createdBlock: 120n,
        createdAt: currentNow - 3 * DAY_SEC,
        updatedBlock: 470n,
        updatedAt: currentNow - 40,
      },
      {
        deployment: 'v4',
        address: VAULT_HUMAN_LOW_TRADES,
        name: 'Whale Few Trades',
        manager: MANAGER_HUMAN,
        operator: MANAGER_HUMAN,
        isAiAgent: false,
        managerSeedKntq: (2_000n * E18).toString(),
        maxTokenWeightBps: 3000,
        dailyDrawdownLimitBps: 1500,
        minTokenAgeSec: 600,
        tradingKntq: (10_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        totalShares: (10_000n * E18).toString(),
        managerShares: (2_000n * E18).toString(),
        navPerShare: (4n * E18).toString(),
        highWaterMarkNavPerShare: (4n * E18).toString(),
        epochId: 1,
        tradeCount: 5,
        openPositionsCount: 0,
        operatorPaused: false,
        pendingDepositsKntq: '0',
        pendingRedeemShares: '0',
        managerFeeClaimable: '0',
        peakNavPerShare: (4n * E18).toString(),
        maxDrawdownBps: 50,
        createdBlock: 130n,
        createdAt: currentNow - 2 * DAY_SEC,
        updatedBlock: 480n,
        updatedAt: currentNow - 30,
      },
      {
        deployment: 'v5',
        address: VAULT_V5_AI,
        name: 'V5 Momentum Bot',
        manager: MANAGER_AI,
        operator: OPERATOR_AI,
        isAiAgent: true,
        managerSeedKntq: (1_000n * E18).toString(),
        maxTokenWeightBps: 2000,
        dailyDrawdownLimitBps: 1000,
        minTokenAgeSec: 300,
        tradingKntq: (6_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        totalShares: (6_000n * E18).toString(),
        managerShares: (1_000n * E18).toString(),
        navPerShare: (110n * 10n ** 16n).toString(),
        highWaterMarkNavPerShare: (110n * 10n ** 16n).toString(),
        epochId: 2,
        tradeCount: 20,
        openPositionsCount: 0,
        operatorPaused: false,
        pendingDepositsKntq: '0',
        pendingRedeemShares: '0',
        managerFeeClaimable: '0',
        peakNavPerShare: (110n * 10n ** 16n).toString(),
        maxDrawdownBps: 100,
        createdBlock: 140n,
        createdAt: currentNow - 2 * DAY_SEC,
        updatedBlock: 490n,
        updatedAt: currentNow - 20,
      },
    ]);

    // Snapshots for VAULT_AI_QUAL:
    // - 10 days ago: 1.00
    // - 8 days ago (latest <= now - 7d): 1.10  <-- 7d baseline!
    // - 30 snapshots within the last 7 days (to verify sparkline downsampling to <= 24 points)
    const aiSnapshots: schema.NewAlphaVaultSnapshotRow[] = [
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: 100n,
        logIndex: 0,
        epochId: 0,
        navPerShare: E18.toString(),
        tradingKntq: (1_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (1_000n * E18).toString(),
        timestamp: currentNow - 10 * DAY_SEC,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: 150n,
        logIndex: 0,
        epochId: 1,
        navPerShare: (110n * 10n ** 16n).toString(),
        tradingKntq: (5_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (5_000n * E18).toString(),
        timestamp: currentNow - 8 * DAY_SEC,
      },
    ];
    for (let i = 0; i < 30; i += 1) {
      const nav = 110n * 10n ** 16n + BigInt(i) * (7_500_000_000_000_000n);
      const navVal = i === 29 ? 132n * 10n ** 16n : nav;
      aiSnapshots.push({
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: BigInt(200 + i),
        logIndex: 0,
        epochId: 2,
        navPerShare: navVal.toString(),
        tradingKntq: (6_000n * E18).toString(),
        totalOpenCostBasisKntq: (2_000n * E18).toString(),
        tvlKntq: (8_000n * E18).toString(),
        timestamp: currentNow - 6 * DAY_SEC + i * 14_400,
      });
    }

    await db.insert(schema.alphaVaultSnapshots).values([
      ...aiSnapshots,
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_SYBIL,
        blockNumber: 110n,
        logIndex: 0,
        epochId: 0,
        navPerShare: E18.toString(),
        tradingKntq: (1n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (1n * E18).toString(),
        timestamp: currentNow - 4 * DAY_SEC,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_SYBIL,
        blockNumber: 460n,
        logIndex: 0,
        epochId: 2,
        navPerShare: (6n * E18).toString(),
        tradingKntq: (1n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (1n * E18).toString(),
        timestamp: currentNow - 50,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_HUMAN_QUAL,
        blockNumber: 120n,
        logIndex: 0,
        epochId: 0,
        navPerShare: E18.toString(),
        tradingKntq: (10_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (10_000n * E18).toString(),
        timestamp: currentNow - 3 * DAY_SEC,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_HUMAN_QUAL,
        blockNumber: 470n,
        logIndex: 0,
        epochId: 3,
        navPerShare: (90n * 10n ** 16n).toString(),
        tradingKntq: (10_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (10_000n * E18).toString(),
        timestamp: currentNow - 40,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_HUMAN_LOW_TRADES,
        blockNumber: 130n,
        logIndex: 0,
        epochId: 0,
        navPerShare: E18.toString(),
        tradingKntq: (10_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (10_000n * E18).toString(),
        timestamp: currentNow - 2 * DAY_SEC,
      },
      {
        deployment: 'v5',
        vaultAddress: VAULT_V5_AI,
        blockNumber: 140n,
        logIndex: 0,
        epochId: 0,
        navPerShare: E18.toString(),
        tradingKntq: (6_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (6_000n * E18).toString(),
        timestamp: currentNow - 2 * DAY_SEC,
      },
    ]);
  }

  it('GET /v1/vaults filters type=all|ai|human, sorts roi|tvl|drawdown, enforces strict Humans vs AI KPI eligibility, and sets Cache-Control', async () => {
    await seedLeaderboardVaults();

    const { app } = buildApiApp({ config: createTestConfig(), repo });
    await app.ready();

    try {
      const allRes = await app.inject({ method: 'GET', url: '/v1/vaults' });
      expect(allRes.statusCode).toBe(200);
      expect(allRes.headers['cache-control']).toBe(HOT_ROUTE_CACHE_CONTROL);
      const allBody = alphaVaultListResponseSchema.parse(allRes.json());

      expect(allBody.total).toBe(5);
      expect(allBody.vaults).toHaveLength(5);

      // Default sort = roi (roi7dBps DESC):
      // SYBIL (+50000), LOW_TRADES (+30000), AI_QUAL (+2000), V5_AI (+1000), HUMAN_QUAL (-1000)
      expect(allBody.vaults.map((v) => v.address)).toEqual([
        VAULT_AI_SYBIL,
        VAULT_HUMAN_LOW_TRADES,
        VAULT_AI_QUAL,
        VAULT_V5_AI,
        VAULT_HUMAN_QUAL,
      ]);

      // Verify derived metrics on VAULT_AI_QUAL
      const aiQual = allBody.vaults.find((v) => v.address === VAULT_AI_QUAL)!;
      expect(aiQual.tvlKntq).toBe((8_000n * E18).toString());
      expect(aiQual.roiBps).toBe(3200);
      expect(aiQual.roi7dBps).toBe(2000);
      expect(aiQual.capacityFillBps).toBe(
        computeVaultCapacityRemaining(6_000n * E18, 6_000n * E18, 1_000n * E18).fillBps,
      );
      expect(aiQual.sparkline.length).toBeLessThanOrEqual(24);
      expect(aiQual.sparkline.length).toBe(24);
      expect(aiQual.sparkline[aiQual.sparkline.length - 1]).toBe(1.32);

      // STRICT Humans vs AI KPI filtering:
      // - 1-KNTQ sybil vault (+500% ROI) MUST BE EXCLUDED from kpi.ai
      // - 10,000-KNTQ 5-trade vault (+300% ROI) MUST BE EXCLUDED from kpi.human
      // - Qualified AI = VAULT_AI_QUAL (8,000 KNTQ, 15 trades, +2000 bps) + VAULT_V5_AI (6,000 KNTQ, 20 trades, +1000 bps)
      //   => qualifiedCount=2, avgRoi7dBps=1500, totalTvlKntq=14,000 KNTQ, totalTrades=35
      // - Qualified Human = VAULT_HUMAN_QUAL (10,000 KNTQ, 12 trades, -1000 bps)
      //   => qualifiedCount=1, avgRoi7dBps=-1000, totalTvlKntq=10,000 KNTQ, totalTrades=12
      const expectedGlobalKpi = {
        minTvlKntq: ALPHA_VAULT_KPI_MIN_TVL_KNTQ.toString(),
        minTrades: ALPHA_VAULT_KPI_MIN_TRADES,
        ai: {
          qualifiedCount: 2,
          avgRoi7dBps: 1500,
          totalTvlKntq: (14_000n * E18).toString(),
          totalTrades: 35,
        },
        human: {
          qualifiedCount: 1,
          avgRoi7dBps: -1000,
          totalTvlKntq: (10_000n * E18).toString(),
          totalTrades: 12,
        },
      };
      expect(allBody.kpi).toEqual(expectedGlobalKpi);

      // Switching tabs (type=ai / type=human) & paginating MUST keep headline KPI consistent!
      const aiOnlyRes = await app.inject({ method: 'GET', url: '/v1/vaults?type=ai&limit=2&offset=1' });
      expect(aiOnlyRes.statusCode).toBe(200);
      const aiOnly = alphaVaultListResponseSchema.parse(aiOnlyRes.json());
      expect(aiOnly.total).toBe(3);
      expect(aiOnly.vaults.map((v) => v.address)).toEqual([VAULT_AI_QUAL, VAULT_V5_AI]);
      expect(aiOnly.kpi).toEqual(expectedGlobalKpi);

      const humanOnlyRes = await app.inject({ method: 'GET', url: '/v1/vaults?type=human' });
      expect(humanOnlyRes.statusCode).toBe(200);
      const humanOnly = alphaVaultListResponseSchema.parse(humanOnlyRes.json());
      expect(humanOnly.total).toBe(2);
      expect(humanOnly.vaults.map((v) => v.address)).toEqual([VAULT_HUMAN_LOW_TRADES, VAULT_HUMAN_QUAL]);
      expect(humanOnly.kpi).toEqual(expectedGlobalKpi);

      // Sort by TVL DESC, tie-break roi7dBps DESC
      const byTvlRes = await app.inject({ method: 'GET', url: '/v1/vaults?sort=tvl' });
      const byTvl = alphaVaultListResponseSchema.parse(byTvlRes.json());
      expect(byTvl.vaults.map((v) => v.address)).toEqual([
        VAULT_HUMAN_LOW_TRADES, // 10k TVL, +30000 bps
        VAULT_HUMAN_QUAL, // 10k TVL, -1000 bps
        VAULT_AI_QUAL, // 8k TVL
        VAULT_V5_AI, // 6k TVL
        VAULT_AI_SYBIL, // 1 TVL
      ]);

      // Sort by maxDrawdownBps ASC, tie-break roi7dBps DESC
      const byDdRes = await app.inject({ method: 'GET', url: '/v1/vaults?sort=drawdown' });
      const byDd = alphaVaultListResponseSchema.parse(byDdRes.json());
      expect(byDd.vaults.map((v) => v.address)).toEqual([
        VAULT_AI_SYBIL, // 0 bps
        VAULT_HUMAN_LOW_TRADES, // 50 bps
        VAULT_V5_AI, // 100 bps
        VAULT_AI_QUAL, // 350 bps
        VAULT_HUMAN_QUAL, // 1200 bps
      ]);

      // Filter by deployment
      const v4Res = await app.inject({ method: 'GET', url: '/v1/vaults?deployment=v4' });
      const v4Body = alphaVaultListResponseSchema.parse(v4Res.json());
      expect(v4Body.total).toBe(4);
      expect(v4Body.vaults.every((v) => v.deployment === 'v4')).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('GET /v1/vaults/:address returns detail with enriched positions, ordered trades & chronological snapshots, 400 on bad address, and 404 on unknown vault', async () => {
    await seedLeaderboardVaults();

    await db.insert(schema.alphaVaultPositions).values([
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        token: TOKEN_A,
        tokenBalance: (50_000n * E18).toString(),
        costBasisKntq: (1_500n * E18).toString(),
        updatedBlock: 440n,
        updatedAt: currentNow - 120,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        token: TOKEN_UNKNOWN,
        tokenBalance: (10_000n * E18).toString(),
        costBasisKntq: (500n * E18).toString(),
        updatedBlock: 445n,
        updatedAt: currentNow - 90,
      },
    ]);

    await db.insert(schema.alphaVaultTrades).values([
      {
        deployment: 'v4',
        txHash: b32(901),
        logIndex: 1,
        vaultAddress: VAULT_AI_QUAL,
        caller: OPERATOR_AI,
        token: TOKEN_A,
        isBuy: true,
        amountIn: (1_500n * E18).toString(),
        amountOut: (50_000n * E18).toString(),
        tradingKntqAfter: (6_500n * E18).toString(),
        openPositionsCount: 1,
        blockNumber: 440n,
        timestamp: currentNow - 120,
      },
      {
        deployment: 'v4',
        txHash: b32(901),
        logIndex: 5,
        vaultAddress: VAULT_AI_QUAL,
        caller: OPERATOR_AI,
        token: TOKEN_UNKNOWN,
        isBuy: true,
        amountIn: (500n * E18).toString(),
        amountOut: (10_000n * E18).toString(),
        tradingKntqAfter: (6_000n * E18).toString(),
        openPositionsCount: 2,
        blockNumber: 440n,
        timestamp: currentNow - 120,
      },
      {
        deployment: 'v4',
        txHash: b32(902),
        logIndex: 0,
        vaultAddress: VAULT_AI_QUAL,
        caller: OPERATOR_AI,
        token: TOKEN_A,
        isBuy: false,
        amountIn: (5_000n * E18).toString(),
        amountOut: (200n * E18).toString(),
        tradingKntqAfter: (6_200n * E18).toString(),
        openPositionsCount: 2,
        blockNumber: 446n,
        timestamp: currentNow - 80,
      },
    ]);

    const { app } = buildApiApp({ config: createTestConfig(), repo });
    await app.ready();

    try {
      // Invalid address -> 400
      const badRes = await app.inject({ method: 'GET', url: '/v1/vaults/not-an-address' });
      expect(badRes.statusCode).toBe(400);

      // Unknown vault -> 404
      const missingRes = await app.inject({ method: 'GET', url: `/v1/vaults/${UNKNOWN_VAULT}` });
      expect(missingRes.statusCode).toBe(404);

      // Valid lowercase address -> 200
      const res = await app.inject({ method: 'GET', url: `/v1/vaults/${VAULT_AI_QUAL.toLowerCase()}` });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe(HOT_ROUTE_CACHE_CONTROL);

      const body = alphaVaultDetailResponseSchema.parse(res.json());
      expect(body.vault.address).toBe(VAULT_AI_QUAL);
      expect(body.pendingDepositsKntq).toBe((250n * E18).toString());
      expect(body.pendingRedeemShares).toBe((100n * E18).toString());

      // Positions enriched with token metadata + exact weightBps (TVL = 8,000 KNTQ)
      expect(body.positions).toHaveLength(2);
      const posKnown = body.positions.find((p) => p.token === TOKEN_A)!;
      expect(posKnown).toMatchObject({
        token: TOKEN_A,
        symbol: 'GOLD',
        name: 'Gold Rush',
        weightBps: 1875, // 1500 / 8000 = 18.75%
      });
      const posFallback = body.positions.find((p) => p.token === TOKEN_UNKNOWN)!;
      expect(posFallback).toMatchObject({
        token: TOKEN_UNKNOWN,
        symbol: 'TOKEN',
        name: 'Unknown',
        weightBps: 625, // 500 / 8000 = 6.25%
      });

      // Trades ordered by blockNumber DESC, logIndex DESC, with token symbol enrichment
      expect(body.trades.map((t) => [t.blockNumber, t.symbol, t.isBuy])).toEqual([
        [446, 'GOLD', false],
        [440, 'TOKEN', true],
        [440, 'GOLD', true],
      ]);

      // Snapshots ordered chronologically (ASC)
      expect(body.snapshots.length).toBe(32);
      for (let i = 1; i < body.snapshots.length; i += 1) {
        expect(body.snapshots[i]!.blockNumber).toBeGreaterThanOrEqual(body.snapshots[i - 1]!.blockNumber);
      }
      expect(body.snapshots[0]!.blockNumber).toBe(100);
      expect(body.snapshots[body.snapshots.length - 1]!.blockNumber).toBe(229);
    } finally {
      await app.close();
    }
  });

  it('GET /v1/vaults/user/:account returns user shares, estimatedKntqValue, claimables, managerFeeClaimable without request row, and 48h emergencyExitReady threshold', async () => {
    await seedLeaderboardVaults();

    // Seed a manager-only vault where MANAGER_FEE_ONLY has NO alpha_vault_requests row, only managerFeeClaimable > 0
    await db.insert(schema.alphaVaults).values({
      deployment: 'v4',
      address: getAddress('0xa000000000000000000000000000000000000006'),
      name: 'Fee Only Vault',
      manager: MANAGER_FEE_ONLY,
      operator: MANAGER_FEE_ONLY,
      isAiAgent: false,
      managerSeedKntq: (500n * E18).toString(),
      maxTokenWeightBps: 2500,
      dailyDrawdownLimitBps: 1000,
      minTokenAgeSec: 300,
      tradingKntq: (500n * E18).toString(),
      totalOpenCostBasisKntq: '0',
      totalShares: (500n * E18).toString(),
      managerShares: '0',
      navPerShare: ALPHA_VAULT_NAV_PRECISION.toString(),
      highWaterMarkNavPerShare: ALPHA_VAULT_NAV_PRECISION.toString(),
      epochId: 1,
      tradeCount: 2,
      openPositionsCount: 0,
      operatorPaused: false,
      pendingDepositsKntq: '0',
      pendingRedeemShares: '0',
      managerFeeClaimable: (75n * E18).toString(),
      peakNavPerShare: ALPHA_VAULT_NAV_PRECISION.toString(),
      maxDrawdownBps: 0,
      createdBlock: 150n,
      createdAt: currentNow - DAY_SEC,
      updatedBlock: 450n,
      updatedAt: currentNow - 10,
    });

    const redeemRequestedAt = currentNow - ALPHA_VAULT_EMERGENCY_EXIT_SECONDS + 10; // 10s BEFORE 48h!
    await db.insert(schema.alphaVaultRequests).values({
      deployment: 'v4',
      vaultAddress: VAULT_AI_QUAL,
      account: ALICE,
      shares: (1_000n * E18).toString(),
      shareUnlockAt: currentNow - 3600,
      pendingDepositKntq: (200n * E18).toString(),
      depositQueueOrder: 0n,
      pendingRedeemShares: (500n * E18).toString(),
      redeemRequestedAt,
      redeemQueueOrder: 0n,
      claimableRedeemKntq: (150n * E18).toString(),
      updatedBlock: 450n,
      updatedAt: currentNow - 100,
    });

    // TVL of VAULT_AI_QUAL = 6,000 + 2,000 = 8,000 KNTQ; totalShares = 6,000
    const expectedEstimated =
      ((1_000n * E18 + 500n * E18) * (8_000n * E18 + ALPHA_VAULT_VIRTUAL_ASSETS)) /
      (6_000n * E18 + ALPHA_VAULT_VIRTUAL_SHARES);

    const { app } = buildApiApp({ config: createTestConfig(), repo, now: () => currentNow });
    await app.ready();

    try {
      // Invalid account -> 400
      const badRes = await app.inject({ method: 'GET', url: '/v1/vaults/user/not-an-address' });
      expect(badRes.statusCode).toBe(400);

      // Before 48h -> emergencyExitReady MUST be false
      const beforeRes = await app.inject({ method: 'GET', url: `/v1/vaults/user/${ALICE.toLowerCase()}` });
      expect(beforeRes.statusCode).toBe(200);
      expect(beforeRes.headers['cache-control']).toBe(HOT_ROUTE_CACHE_CONTROL);
      const beforeBody = alphaVaultUserResponseSchema.parse(beforeRes.json());
      expect(beforeBody.account).toBe(ALICE);
      expect(beforeBody.positions).toHaveLength(1);
      expect(beforeBody.positions[0]).toMatchObject({
        vaultAddress: VAULT_AI_QUAL,
        vaultName: 'Quant AI Prime',
        isAiAgent: true,
        shares: (1_000n * E18).toString(),
        estimatedKntqValue: expectedEstimated.toString(),
        pendingDepositKntq: (200n * E18).toString(),
        pendingRedeemShares: (500n * E18).toString(),
        redeemRequestedAt,
        claimableRedeemKntq: (150n * E18).toString(),
        managerFeeClaimable: '0',
        emergencyExitAt: redeemRequestedAt + ALPHA_VAULT_EMERGENCY_EXIT_SECONDS,
        emergencyExitReady: false,
      });
      expect(beforeBody.totalClaimableKntq).toBe((150n * E18).toString());
      expect(beforeBody.totalEstimatedKntq).toBe(expectedEstimated.toString());

      // Advance clock to exact 48h threshold -> emergencyExitReady MUST flip to true!
      currentNow = redeemRequestedAt + ALPHA_VAULT_EMERGENCY_EXIT_SECONDS;
      const atThresholdRes = await app.inject({ method: 'GET', url: `/v1/vaults/user/${ALICE}` });
      expect(atThresholdRes.statusCode).toBe(200);
      const atThresholdBody = alphaVaultUserResponseSchema.parse(atThresholdRes.json());
      expect(atThresholdBody.positions[0]?.emergencyExitReady).toBe(true);

      // Manager with 0 shares and no request row still sees managerFeeClaimable > 0
      const mgrRes = await app.inject({ method: 'GET', url: `/v1/vaults/user/${MANAGER_FEE_ONLY}` });
      expect(mgrRes.statusCode).toBe(200);
      const mgrBody = alphaVaultUserResponseSchema.parse(mgrRes.json());
      expect(mgrBody.positions).toHaveLength(1);
      expect(mgrBody.positions[0]).toMatchObject({
        vaultAddress: getAddress('0xa000000000000000000000000000000000000006'),
        shares: '0',
        estimatedKntqValue: '0',
        claimableRedeemKntq: '0',
        managerFeeClaimable: (75n * E18).toString(),
        redeemRequestedAt: 0,
        emergencyExitAt: 0,
        emergencyExitReady: false,
      });
      expect(mgrBody.totalClaimableKntq).toBe((75n * E18).toString());
    } finally {
      await app.close();
    }
  });

  it('realtime WebSocket broadcasts vault_trade, vault_settled, and vault_paused to vaults and vault:<address> ONLY when indexedBlock advances', async () => {
    await seedLeaderboardVaults();

    const listVaultEventsSpy = vi.spyOn(repo, 'listRecentAlphaVaultEvents');
    const { app, wsHub } = buildApiApp({ config: createTestConfig(), repo });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;
    const broadcaster = createRealtimeBroadcaster({ repo, wsHub, pollIntervalMs: 0 });

    const wsGlobal = new WebSocketClient(wsUrl);
    const wsVault1 = new WebSocketClient(wsUrl);
    const wsOther = new WebSocketClient(wsUrl);

    await Promise.all([
      new Promise<void>((res) => wsGlobal.once('open', () => res())),
      new Promise<void>((res) => wsVault1.once('open', () => res())),
      new Promise<void>((res) => wsOther.once('open', () => res())),
    ]);

    const qGlobal = createMessageQueue(wsGlobal);
    const qVault1 = createMessageQueue(wsVault1);
    const qOther = createMessageQueue(wsOther);

    try {
      // Invalid vault channel is rejected
      wsGlobal.send(JSON.stringify({ type: 'subscribe', channel: 'vault:not-an-address' }));
      expect(await qGlobal.next()).toMatchObject({ type: 'error', code: 'INVALID_MESSAGE' });

      // Subscribe global "vaults", lowercased "vault:<VAULT_AI_QUAL>" (normalizes to checksum!), and unrelated vault
      wsGlobal.send(JSON.stringify({ type: 'subscribe', channel: 'vaults' }));
      expect(await qGlobal.next()).toEqual({ type: 'subscribed', channel: 'vaults' });

      wsVault1.send(JSON.stringify({ type: 'subscribe', channel: `vault:${VAULT_AI_QUAL.toLowerCase()}` }));
      expect(await qVault1.next()).toEqual({ type: 'subscribed', channel: `vault:${VAULT_AI_QUAL}` });

      wsOther.send(JSON.stringify({ type: 'subscribe', channel: `vault:${VAULT_HUMAN_QUAL}` }));
      expect(await qOther.next()).toEqual({ type: 'subscribed', channel: `vault:${VAULT_HUMAN_QUAL}` });

      // Poll 1: baseline seed at indexedBlock = 500 -> emits nothing
      await broadcaster.pollOnce();
      expect(listVaultEventsSpy).toHaveBeenCalledTimes(1);
      expect(qGlobal.drain()).toEqual([]);
      expect(qVault1.drain()).toEqual([]);

      // Poll 2: indexedBlock STILL 500 -> zero idle DB polling and zero broadcasts!
      await broadcaster.pollOnce();
      expect(listVaultEventsSpy).toHaveBeenCalledTimes(1);
      expect(qGlobal.drain()).toEqual([]);

      // Insert trade, EpochSettled, and OperatorPausedByDrawdown at block 501, then advance indexedBlock -> 501
      await db.insert(schema.alphaVaultTrades).values({
        deployment: 'v4',
        txHash: b32(801),
        logIndex: 0,
        vaultAddress: VAULT_AI_QUAL,
        caller: OPERATOR_AI,
        token: TOKEN_A,
        isBuy: true,
        amountIn: (100n * E18).toString(),
        amountOut: (5_000n * E18).toString(),
        tradingKntqAfter: (5_900n * E18).toString(),
        openPositionsCount: 2,
        blockNumber: 501n,
        timestamp: currentNow + 1,
      });

      await db.insert(schema.indexedEvents).values([
        {
          id: `${b32(802)}:1`,
          deployment: 'v4',
          blockNumber: 501n,
          blockTimestamp: currentNow + 1,
          txHash: b32(802),
          logIndex: 1,
          kind: 'EpochSettled',
          alphaVaultAddress: VAULT_AI_QUAL,
          payloadJson: serializeIndexedEvent({
            id: `${b32(802)}:1`,
            kind: 'EpochSettled',
            blockNumber: 501n,
            blockTimestamp: currentNow + 1,
            txHash: b32(802),
            logIndex: 1,
            address: VAULT_AI_QUAL,
            args: {
              epochId: 5n,
              navPerShare: 134n * 10n ** 16n,
              highWaterMarkNavPerShare: 133n * 10n ** 16n,
              tradingKntq: 6_100n * E18,
              totalShares: 6_000n * E18,
              managerFeeKntq: 15n * E18,
              burnFeeKntq: 5n * E18,
              depositsFilledKntq: 250n * E18,
              redemptionsFilledKntq: 100n * E18,
            },
          }),
        },
        {
          id: `${b32(803)}:2`,
          deployment: 'v4',
          blockNumber: 501n,
          blockTimestamp: currentNow + 1,
          txHash: b32(803),
          logIndex: 2,
          kind: 'OperatorPausedByDrawdown',
          alphaVaultAddress: VAULT_AI_QUAL,
          payloadJson: serializeIndexedEvent({
            id: `${b32(803)}:2`,
            kind: 'OperatorPausedByDrawdown',
            blockNumber: 501n,
            blockTimestamp: currentNow + 1,
            txHash: b32(803),
            logIndex: 2,
            address: VAULT_AI_QUAL,
            args: {
              dayStartEquityKntq: 8_000n * E18,
              currentBookEquityKntq: 7_000n * E18,
              dailyDrawdownLimitBps: 1000,
            },
          }),
        },
      ]);

      await db
        .update(schema.indexerState)
        .set({ lastIndexedBlock: 501n, headBlock: 501n, updatedAt: currentNow + 1 })
        .where(eq(schema.indexerState.id, 1));

      // Poll 3: indexedBlock advanced -> polls once and broadcasts all 3 event types!
      await broadcaster.pollOnce();
      expect(listVaultEventsSpy).toHaveBeenCalledTimes(2);

      const globalFrames = [await qGlobal.next(), await qGlobal.next(), await qGlobal.next()];
      expect(globalFrames.map((f) => [f.type, f.channel])).toEqual([
        ['vault_trade', 'vaults'],
        ['vault_settled', 'vaults'],
        ['vault_paused', 'vaults'],
      ]);
      for (const frame of globalFrames) {
        const parsed = alphaVaultWsEventSchema.parse(frame.data);
        expect(parsed.vaultAddress).toBe(VAULT_AI_QUAL);
        expect(parsed.blockNumber).toBe(501);
      }

      const vault1Frames = [await qVault1.next(), await qVault1.next(), await qVault1.next()];
      expect(vault1Frames.map((f) => [f.type, f.channel])).toEqual([
        ['vault_trade', `vault:${VAULT_AI_QUAL}`],
        ['vault_settled', `vault:${VAULT_AI_QUAL}`],
        ['vault_paused', `vault:${VAULT_AI_QUAL}`],
      ]);

      // Unrelated vault subscriber receives nothing
      expect(qOther.drain()).toEqual([]);

      // Poll 4: indexedBlock still 501 -> zero extra DB polls & zero duplicate broadcasts
      await broadcaster.pollOnce();
      expect(listVaultEventsSpy).toHaveBeenCalledTimes(2);
      expect(qGlobal.drain()).toEqual([]);
      expect(qVault1.drain()).toEqual([]);
    } finally {
      wsGlobal.close();
      wsVault1.close();
      wsOther.close();
      await app.close();
    }
  });

  it('matches InMemoryApiRepository parity for listAlphaVaults, getAlphaVaultDetail, getAlphaVaultUserPositions, and listRecentAlphaVaultEvents', async () => {
    const memRepo = new InMemoryApiRepository({ hypeUsdPrice: '25', now: () => currentNow });
    memRepo.seedToken({
      address: TOKEN_A,
      poolId: b32(1),
      name: 'Gold Rush',
      symbol: 'GOLD',
    });
    memRepo.alphaVaultsMap.set(`v4:${VAULT_AI_QUAL.toLowerCase()}`, {
      deployment: 'v4',
      address: VAULT_AI_QUAL,
      name: 'Quant AI Prime',
      manager: MANAGER_AI,
      operator: OPERATOR_AI,
      isAiAgent: true,
      managerSeedKntq: (1_000n * E18).toString(),
      maxTokenWeightBps: 2500,
      dailyDrawdownLimitBps: 1000,
      minTokenAgeSec: 300,
      tradingKntq: (6_000n * E18).toString(),
      totalOpenCostBasisKntq: '0',
      totalShares: (6_000n * E18).toString(),
      managerShares: (1_000n * E18).toString(),
      navPerShare: (120n * 10n ** 16n).toString(),
      highWaterMarkNavPerShare: (120n * 10n ** 16n).toString(),
      epochId: 1,
      tradeCount: 12,
      openPositionsCount: 0,
      operatorPaused: false,
      pendingDepositsKntq: '0',
      pendingRedeemShares: '0',
      managerFeeClaimable: (25n * E18).toString(),
      peakNavPerShare: (120n * 10n ** 16n).toString(),
      maxDrawdownBps: 0,
      createdBlock: 100n,
      createdAt: currentNow - 2 * DAY_SEC,
      updatedBlock: 200n,
      updatedAt: currentNow - 10,
    });
    memRepo.alphaVaultSnapshotsList.push(
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: 100n,
        logIndex: 0,
        epochId: 0,
        navPerShare: E18.toString(),
        tradingKntq: (1_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (1_000n * E18).toString(),
        timestamp: currentNow - 2 * DAY_SEC,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: 150n,
        logIndex: 0,
        epochId: 1,
        navPerShare: '1234560000000000000',
        tradingKntq: (6_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (6_000n * E18).toString(),
        timestamp: currentNow - DAY_SEC,
      },
    );

    const list = await memRepo.listAlphaVaults({ type: 'all', sort: 'roi', limit: 50, offset: 0 });
    const parsedList = alphaVaultListResponseSchema.parse(list);
    expect(parsedList.kpi.ai.qualifiedCount).toBe(1);
    expect(parsedList.vaults[0]?.sparkline).toEqual([1, 1.2346]);

    const detail = await memRepo.getAlphaVaultDetail(VAULT_AI_QUAL);
    expect(detail).not.toBeNull();
    expect(alphaVaultDetailResponseSchema.parse(detail)).toMatchObject({
      vault: { address: VAULT_AI_QUAL, roi7dBps: 2000 },
    });

    const user = await memRepo.getAlphaVaultUserPositions(MANAGER_AI);
    expect(alphaVaultUserResponseSchema.parse(user).totalClaimableKntq).toBe((25n * E18).toString());

    const events = await memRepo.listRecentAlphaVaultEvents(0, 50);
    expect(events).toEqual([]);
  });

  it('rewinds cursor without querying or broadcasting on indexedBlock rollback (505 -> 500) and resumes on subsequent advance (500 -> 502)', async () => {
    await seedLeaderboardVaults();
    await db
      .update(schema.indexerState)
      .set({ lastIndexedBlock: 505n, headBlock: 505n, updatedAt: currentNow })
      .where(eq(schema.indexerState.id, 1));

    const listVaultEventsSpy = vi.spyOn(repo, 'listRecentAlphaVaultEvents');
    const { app, wsHub } = buildApiApp({ config: createTestConfig(), repo });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;
    const broadcaster = createRealtimeBroadcaster({ repo, wsHub, pollIntervalMs: 0 });

    const wsGlobal = new WebSocketClient(wsUrl);
    await new Promise<void>((res) => wsGlobal.once('open', () => res()));
    const qGlobal = createMessageQueue(wsGlobal);

    try {
      wsGlobal.send(JSON.stringify({ type: 'subscribe', channel: 'vaults' }));
      expect(await qGlobal.next()).toEqual({ type: 'subscribed', channel: 'vaults' });

      // Poll 1: seed baseline at block 505
      await broadcaster.pollOnce();
      expect(listVaultEventsSpy).toHaveBeenCalledTimes(1);
      expect(qGlobal.drain()).toEqual([]);

      // Simulate reorg rollback: indexedBlock drops 505 -> 500 while an older block-499 trade exists
      await db.insert(schema.alphaVaultTrades).values({
        deployment: 'v4',
        txHash: b32(950),
        logIndex: 0,
        vaultAddress: VAULT_AI_QUAL,
        caller: OPERATOR_AI,
        token: TOKEN_A,
        isBuy: true,
        amountIn: (50n * E18).toString(),
        amountOut: (1_000n * E18).toString(),
        tradingKntqAfter: (5_950n * E18).toString(),
        openPositionsCount: 1,
        blockNumber: 499n,
        timestamp: currentNow - 5,
      });
      await db
        .update(schema.indexerState)
        .set({ lastIndexedBlock: 500n, headBlock: 500n, updatedAt: currentNow + 1 })
        .where(eq(schema.indexerState.id, 1));

      // Poll 2: rollback MUST NOT query or broadcast historical events!
      await broadcaster.pollOnce();
      expect(listVaultEventsSpy).toHaveBeenCalledTimes(1);
      expect(qGlobal.drain()).toEqual([]);

      // Re-index advances 500 -> 502 with a new trade at block 502
      await db.insert(schema.alphaVaultTrades).values({
        deployment: 'v4',
        txHash: b32(952),
        logIndex: 0,
        vaultAddress: VAULT_AI_QUAL,
        caller: OPERATOR_AI,
        token: TOKEN_A,
        isBuy: false,
        amountIn: (500n * E18).toString(),
        amountOut: (60n * E18).toString(),
        tradingKntqAfter: (6_010n * E18).toString(),
        openPositionsCount: 1,
        blockNumber: 502n,
        timestamp: currentNow + 2,
      });
      await db
        .update(schema.indexerState)
        .set({ lastIndexedBlock: 502n, headBlock: 502n, updatedAt: currentNow + 2 })
        .where(eq(schema.indexerState.id, 1));

      // Poll 3: cleanly picks up block 502 event (> rewound block 500)
      await broadcaster.pollOnce();
      expect(listVaultEventsSpy).toHaveBeenCalledTimes(2);
      const frame = await qGlobal.next();
      expect(frame.type).toBe('vault_trade');
      expect(alphaVaultWsEventSchema.parse(frame.data)).toMatchObject({
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: 502,
      });
      expect(qGlobal.drain()).toEqual([]);
    } finally {
      wsGlobal.close();
      await app.close();
    }
  });

  it('listRecentAlphaVaultEvents returns the newest limit events in chronological order without tail starvation on both Postgres and InMemory repos', async () => {
    await seedLeaderboardVaults();

    const tradeSeeds: schema.NewAlphaVaultTradeRow[] = [];
    for (let i = 1; i <= 5; i += 1) {
      tradeSeeds.push({
        deployment: 'v4',
        txHash: b32(1000 + i),
        logIndex: 0,
        vaultAddress: VAULT_AI_QUAL,
        caller: OPERATOR_AI,
        token: TOKEN_A,
        isBuy: true,
        amountIn: (10n * E18).toString(),
        amountOut: (100n * E18).toString(),
        tradingKntqAfter: (5_000n * E18).toString(),
        openPositionsCount: 1,
        blockNumber: BigInt(600 + i),
        timestamp: currentNow + i,
      });
    }
    await db.insert(schema.alphaVaultTrades).values(tradeSeeds);

    // Asking for limit=3 since block 600 MUST return newest 3 (blocks 603, 604, 605) in chronological order (NOT 601, 602, 603!)
    const pgEvents = await repo.listRecentAlphaVaultEvents(600, 3);
    expect(pgEvents.map((e) => e.blockNumber)).toEqual([603, 604, 605]);

    const memRepo = new InMemoryApiRepository({ hypeUsdPrice: '25', now: () => currentNow });
    for (const seed of tradeSeeds) {
      memRepo.alphaVaultTradesList.push(seed);
    }
    memRepo.alphaVaultIndexedEventsList.push({
      id: `${b32(1099)}:1`,
      deployment: 'v4',
      blockNumber: 606n,
      blockTimestamp: currentNow + 6,
      txHash: b32(1099),
      logIndex: 1,
      kind: 'OperatorPausedByDrawdown',
      tokenAddress: null,
      handleHash: null,
      epoch: null,
      rolloverEpoch: null,
      predictMarketId: null,
      alphaVaultAddress: VAULT_AI_QUAL,
      payloadJson: serializeIndexedEvent({
        id: `${b32(1099)}:1`,
        kind: 'OperatorPausedByDrawdown',
        blockNumber: 606n,
        blockTimestamp: currentNow + 6,
        txHash: b32(1099),
        logIndex: 1,
        address: VAULT_AI_QUAL,
        args: {
          dayStartEquityKntq: 8_000n * E18,
          currentBookEquityKntq: 7_000n * E18,
          dailyDrawdownLimitBps: 1000,
        },
      }),
    });

    const memEvents = await memRepo.listRecentAlphaVaultEvents(600, 3);
    expect(memEvents.map((e) => [e.blockNumber, e.event.type])).toEqual([
      [604, 'vault_trade'],
      [605, 'vault_trade'],
      [606, 'vault_paused'],
    ]);
  });

  it('getAlphaVaultDetail computes accurate roi7dBps from <= cutoff7d baseline even when >200 newer snapshots exist, and guards emergencyExitAt when pendingRedeemShares is 0', async () => {
    await seedBaseStateAndToken();

    await db.insert(schema.alphaVaults).values({
      deployment: 'v4',
      address: VAULT_AI_QUAL,
      name: 'High Freq Vault',
      manager: MANAGER_AI,
      operator: OPERATOR_AI,
      isAiAgent: true,
      managerSeedKntq: (1_000n * E18).toString(),
      maxTokenWeightBps: 2500,
      dailyDrawdownLimitBps: 1000,
      minTokenAgeSec: 300,
      tradingKntq: (6_000n * E18).toString(),
      totalOpenCostBasisKntq: '0',
      totalShares: (6_000n * E18).toString(),
      managerShares: (1_000n * E18).toString(),
      navPerShare: (132n * 10n ** 16n).toString(),
      highWaterMarkNavPerShare: (132n * 10n ** 16n).toString(),
      epochId: 10,
      tradeCount: 215,
      openPositionsCount: 0,
      operatorPaused: false,
      pendingDepositsKntq: '0',
      pendingRedeemShares: '0',
      managerFeeClaimable: '0',
      peakNavPerShare: (132n * 10n ** 16n).toString(),
      maxDrawdownBps: 0,
      createdBlock: 100n,
      createdAt: currentNow - 10 * DAY_SEC,
      updatedBlock: 500n,
      updatedAt: currentNow - 10,
    });

    // 1 baseline snapshot at now - 8d (nav = 1.10) + 210 newer snapshots within last 7d (latest = 1.32)
    // Exact expected roi7dBps = ((1.32 - 1.10) / 1.10) * 10000 = +2000 bps
    const snaps: schema.NewAlphaVaultSnapshotRow[] = [
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: 100n,
        logIndex: 0,
        epochId: 0,
        navPerShare: E18.toString(),
        tradingKntq: (1_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (1_000n * E18).toString(),
        timestamp: currentNow - 10 * DAY_SEC,
      },
      {
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: 150n,
        logIndex: 0,
        epochId: 1,
        navPerShare: (110n * 10n ** 16n).toString(),
        tradingKntq: (5_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (5_000n * E18).toString(),
        timestamp: currentNow - 8 * DAY_SEC,
      },
    ];
    for (let i = 0; i < 210; i += 1) {
      const navVal = i === 209 ? 132n * 10n ** 16n : 120n * 10n ** 16n;
      snaps.push({
        deployment: 'v4',
        vaultAddress: VAULT_AI_QUAL,
        blockNumber: BigInt(200 + i),
        logIndex: 0,
        epochId: 2,
        navPerShare: navVal.toString(),
        tradingKntq: (6_000n * E18).toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: (6_000n * E18).toString(),
        timestamp: currentNow - 5 * DAY_SEC + i * 1_000,
      });
    }
    await db.insert(schema.alphaVaultSnapshots).values(snaps);

    // Also test stale redeemRequestedAt with pendingRedeemShares === '0' -> emergencyExitAt must be 0
    await db.insert(schema.alphaVaultRequests).values({
      deployment: 'v4',
      vaultAddress: VAULT_AI_QUAL,
      account: ALICE,
      shares: (100n * E18).toString(),
      shareUnlockAt: currentNow - 100,
      pendingDepositKntq: '0',
      depositQueueOrder: null,
      pendingRedeemShares: '0',
      redeemRequestedAt: currentNow - ALPHA_VAULT_EMERGENCY_EXIT_SECONDS - 100,
      redeemQueueOrder: null,
      claimableRedeemKntq: '0',
      updatedBlock: 400n,
      updatedAt: currentNow - 100,
    });

    const detail = await repo.getAlphaVaultDetail(VAULT_AI_QUAL);
    expect(detail).not.toBeNull();
    expect(detail!.snapshots).toHaveLength(200);
    expect(detail!.snapshots[0]!.blockNumber).toBe(210);
    expect(detail!.snapshots[199]!.blockNumber).toBe(409);
    expect(detail!.vault.roi7dBps).toBe(2000);

    const list = await repo.listAlphaVaults({ type: 'all', sort: 'roi', limit: 50, offset: 0 });
    expect(list.vaults[0]?.roi7dBps).toBe(2000);

    const user = await repo.getAlphaVaultUserPositions(ALICE);
    expect(user.positions[0]?.emergencyExitAt).toBe(0);
    expect(user.positions[0]?.emergencyExitReady).toBe(false);
  });
});
