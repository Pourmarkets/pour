import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import {
  DAILY_ARENA_ABI,
  ELYSIUM_ADDRESSES,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  LAUNCH_FACTORY_ABI,
  LAUNCH_HOOK_ABI,
  MIN_BUYER_THRESHOLD,
  POOL_MANAGER_ABI,
} from '@pour/shared';
import { eq } from 'drizzle-orm';
import { type PgliteQueryResultHKT, drizzle } from 'drizzle-orm/pglite';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  parseAbiParameters,
  zeroAddress,
} from 'viem';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadIndexerConfig } from '../config.js';
import * as schema from '../db/schema.js';
import type { RawRpcLog } from '../decoder.js';
import {
  type CtoSecurityEvent,
  ElysiumIndexer,
  type IndexerRpcClient,
  type RpcBlockHeader,
} from '../ingest.js';
import { PostgresIndexerStore } from '../store.js';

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

const POOL_MGR = ELYSIUM_ADDRESSES.PoolManager;
const WINK_TOKEN = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa901d');
const V4_TOKEN = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb901d');
const WINK_POOL = `0x${'a1'.repeat(32)}` as Hex;
const V4_POOL = `0x${'b2'.repeat(32)}` as Hex;
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const TRADER_1 = getAddress('0x7777777777777777777777777777777777770001');
const TRADER_2 = getAddress('0x7777777777777777777777777777777777770002');
const REFERRER = getAddress('0x6666666666666666666666666666666666660001');
const CTO_LEAD = getAddress('0x5555555555555555555555555555555555550001');

function h(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function encodePoolRegistered(
  hook: Address,
  poolId: Hex,
  token: Address,
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'PoolRegistered',
    args: { poolId, token, quoteAsset: zeroAddress },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(parseAbiParameters('address creator, uint16 totalFeeBps, uint8 vaultMode'), [
    CREATOR,
    200,
    0,
  ]);
  return { address: hook, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeTokenLaunched(
  factory: Address,
  token: Address,
  poolId: Hex,
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_FACTORY_ABI,
    eventName: 'TokenLaunched',
    args: { token, poolId, creator: CREATOR },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters('address quoteAsset, uint8 vaultMode, address ctoOriginAddress, uint256 devTokensOut'),
    [zeroAddress, 0, zeroAddress, 0n],
  );
  return { address: factory, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeSwap(
  poolId: Hex,
  sender: Address,
  amount0: bigint,
  amount1: bigint,
  sqrtPriceX96: bigint,
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: POOL_MANAGER_ABI,
    eventName: 'Swap',
    args: { id: poolId, sender },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters('int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee'),
    [amount0, amount1, sqrtPriceX96, 10n ** 21n, 0, 0],
  );
  return { address: POOL_MGR, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeArenaSwap(
  arena: Address,
  epoch: bigint,
  token: Address,
  buyer: Address,
  potContributionHype: bigint,
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: DAILY_ARENA_ABI,
    eventName: 'HypeSwapRecorded',
    args: { epoch, token, buyer },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters(
      'address referrer, uint256 buyHypeVolume, uint256 protocolFeeHype, uint256 potContributionHype, bool isCtoDayOne',
    ),
    [REFERRER, MIN_BUYER_THRESHOLD, 10n ** 16n, potContributionHype, false],
  );
  return { address: arena, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeDividendDistributed(
  vault: Address,
  token: Address,
  quoteClip: bigint,
  rewardDistributed: bigint,
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    eventName: 'DividendsDistributed',
    args: { token, quoteAsset: zeroAddress, rewardAsset: ELYSIUM_ADDRESSES.XAUT0 },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters('uint256 quoteClip, uint256 rewardDistributed, uint256 accRewardPerShare, bool isEmergency'),
    [quoteClip, rewardDistributed, 10n ** 18n, false],
  );
  return { address: vault, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeCtoProposed(
  hook: Address,
  poolId: Hex,
  token: Address,
  executableAt: number,
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'CtoTakeoverProposed',
    args: { poolId, token, previousCreator: CREATOR },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters('address proposedLead, uint40 executableAt, (address account, uint16 bps)[] proposedSplits'),
    [CTO_LEAD, executableAt, [{ account: CTO_LEAD, bps: 10_000 }]],
  );
  return { address: hook, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

describe('Multi-deployment indexer (gen-a + v4) against real PostgreSQL (PGlite)', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let store: PostgresIndexerStore<PgliteQueryResultHKT>;

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema });
    const { apply } = await pushSchema(schema, drizzle(pg));
    await apply();
    store = new PostgresIndexerStore(db);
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

  it('indexes gen-a ($WINK) and v4 concurrently without PoolManager or arena collisions and isolates rollbacks & CTO alerts', async () => {
    const t0 = 1_790_000_040;
    const epoch = BigInt(Math.floor(t0 / 86_400));

    const config = loadIndexerConfig({
      NODE_ENV: 'test',
      CHAIN_ID: '99901',
      ELYSIUM_RPC_URL: 'https://rpc.keyed.invalid/v1/key',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      HYPE_USD_PRICE: '25',
      INDEXER_BATCH_SIZE: '10',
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
          startBlock: '100',
          isDefault: true,
          supportsCto: true,
          supportsMultiAssetArena: true,
          contracts: V4_CONTRACTS,
        },
      ]),
    });

    const blocks = new Map<bigint, RpcBlockHeader>([
      [100n, { number: 100n, hash: h(100), parentHash: h(99), timestamp: t0 }],
      [101n, { number: 101n, hash: h(101), parentHash: h(100), timestamp: t0 + 10 }],
      [102n, { number: 102n, hash: h(102), parentHash: h(101), timestamp: t0 + 20 }],
    ]);

    const allLogs: RawRpcLog[] = [
      // Block 100: launch $WINK on gen-a and $V4T on v4
      encodePoolRegistered(GEN_A_CONTRACTS.launchHook, WINK_POOL, WINK_TOKEN, 100n, h(1001), 0),
      encodeTokenLaunched(GEN_A_CONTRACTS.launchFactory, WINK_TOKEN, WINK_POOL, 100n, h(1001), 1),
      encodePoolRegistered(V4_CONTRACTS.launchHook, V4_POOL, V4_TOKEN, 100n, h(1002), 2),
      encodeTokenLaunched(V4_CONTRACTS.launchFactory, V4_TOKEN, V4_POOL, 100n, h(1002), 3),
      // Block 101: swaps on shared PoolManager + arena events in the SAME epoch + dividend conversion for $WINK
      encodeSwap(WINK_POOL, TRADER_1, -(2n * 10n ** 18n), 1000n * 10n ** 18n, 1n << 96n, 101n, h(1003), 0),
      encodeArenaSwap(GEN_A_CONTRACTS.dailyArena, epoch, WINK_TOKEN, TRADER_1, 3n * 10n ** 17n, 101n, h(1003), 1),
      encodeDividendDistributed(
        GEN_A_CONTRACTS.dividendVault,
        WINK_TOKEN,
        4n * 10n ** 17n,
        5n * 10n ** 15n,
        101n,
        h(1003),
        2,
      ),
      encodeSwap(V4_POOL, TRADER_2, -(5n * 10n ** 18n), 2500n * 10n ** 18n, 1n << 96n, 101n, h(1004), 3),
      encodeArenaSwap(V4_CONTRACTS.dailyArena, epoch, V4_TOKEN, TRADER_2, 7n * 10n ** 17n, 101n, h(1004), 4),
      // Block 102: CTO proposal emitted on both hooks — only v4 (supportsCto: true) should alert
      encodeCtoProposed(GEN_A_CONTRACTS.launchHook, WINK_POOL, WINK_TOKEN, t0 + 172_800, 102n, h(1005), 0),
      encodeCtoProposed(V4_CONTRACTS.launchHook, V4_POOL, V4_TOKEN, t0 + 172_800, 102n, h(1006), 1),
    ];

    const rpc: IndexerRpcClient = {
      getBlockNumber: () => Promise.resolve(102n),
      getLogs({ fromBlock, toBlock, address }) {
        const watched = address ? new Set(address.map((a) => getAddress(a))) : null;
        return Promise.resolve(
          allLogs
            .filter(
              (l) =>
                l.blockNumber >= fromBlock &&
                l.blockNumber <= toBlock &&
                (!watched || watched.has(getAddress(l.address))),
            )
            .map((l) => ({ ...l, blockHash: blocks.get(l.blockNumber)!.hash })),
        );
      },
      getBlock: ({ blockNumber }) => Promise.resolve(blocks.get(blockNumber)!),
    };

    const alerts: CtoSecurityEvent[] = [];
    const genADep = config.deployments.find((d) => d.id === 'gen-a')!;
    const v4Dep = config.deployments.find((d) => d.id === 'v4')!;

    const genAIndexer = new ElysiumIndexer({
      config,
      deployment: genADep,
      rpc,
      store,
      readQuoteUsdPrices: () => Promise.resolve(null),
      onCtoSecurityEvent: (ev) => {
        alerts.push(ev);
      },
    });
    const v4Indexer = new ElysiumIndexer({
      config,
      deployment: v4Dep,
      rpc,
      store,
      readQuoteUsdPrices: () => Promise.resolve(null),
      onCtoSecurityEvent: (ev) => {
        alerts.push(ev);
      },
    });

    // Run both deployments to head
    await genAIndexer.syncToHead();
    await v4Indexer.syncToHead();

    // Verify both tokens exist with distinct deployments
    const tokenRows = await db.select().from(schema.tokens);
    expect(tokenRows).toHaveLength(2);
    expect(tokenRows.find((r) => getAddress(r.address) === WINK_TOKEN)?.deployment).toBe('gen-a');
    expect(tokenRows.find((r) => getAddress(r.address) === V4_TOKEN)?.deployment).toBe('v4');

    // Verify shared PoolManager swaps stayed strictly isolated per deployment
    const swapRows = await db.select().from(schema.swaps);
    expect(swapRows).toHaveLength(2);
    expect(swapRows.find((s) => getAddress(s.tokenAddress) === WINK_TOKEN)?.deployment).toBe('gen-a');
    expect(swapRows.find((s) => getAddress(s.tokenAddress) === V4_TOKEN)?.deployment).toBe('v4');

    // Verify daily_arena_epochs stores both deployments for the same UTC epoch without PK collision
    const arenaEpochRows = await db.select().from(schema.dailyArenaEpochs);
    expect(arenaEpochRows).toHaveLength(2);
    expect(arenaEpochRows.find((r) => r.deployment === 'gen-a')?.potHype).toBe((3n * 10n ** 17n).toString());
    expect(arenaEpochRows.find((r) => r.deployment === 'v4')?.potHype).toBe((7n * 10n ** 17n).toString());

    // Verify deployment_indexer_state tracks each deployment cursor independently
    const genACursor = await store.getCursor('gen-a');
    const v4Cursor = await store.getCursor('v4');
    expect(genACursor?.lastIndexedBlock).toBe(102n);
    expect(v4Cursor?.lastIndexedBlock).toBe(102n);

    // Aggregate indexer_state reflects both launches
    const aggState = await store.getState();
    expect(aggState?.totalLaunches).toBe(2);
    expect(aggState?.lastIndexedBlock).toBe(102n);

    // CTO security alert fired ONLY for v4 (supportsCto: true), NOT for gen-a (supportsCto: false)
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.tokenAddress).toBe(V4_TOKEN);

    // Per-deployment rollback of gen-a from block 101 must NOT touch v4 tokens, swaps, arena, or cursor
    await store.rollbackFromBlock(101n, 'gen-a');
    expect((await store.getCursor('gen-a'))?.lastIndexedBlock).toBe(100n);
    expect((await store.getCursor('v4'))?.lastIndexedBlock).toBe(102n);
    expect((await store.getState())?.lastIndexedBlock).toBe(100n); // min across deployments

    const remainingSwaps = await db.select().from(schema.swaps);
    expect(remainingSwaps).toHaveLength(1);
    expect(remainingSwaps[0]?.deployment).toBe('v4');
    expect(getAddress(remainingSwaps[0]!.tokenAddress)).toBe(V4_TOKEN);

    const remainingV4Arena = await db
      .select()
      .from(schema.dailyArenaEpochs)
      .where(eq(schema.dailyArenaEpochs.deployment, 'v4'));
    expect(remainingV4Arena).toHaveLength(1);
    expect(remainingV4Arena[0]?.potHype).toBe((7n * 10n ** 17n).toString());
  });
});
