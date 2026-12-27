import { describe, expect, it } from 'vitest';
import {
  DAILY_ARENA_ABI,
  ELYSIUM_INDEXER_DEFAULTS,
  ELYSIUM_ADDRESSES,
  LAUNCH_FACTORY_ABI,
  LAUNCH_HOOK_ABI,
  MIN_BUYER_THRESHOLD,
  POOL_MANAGER_ABI,
  SOCIAL_FEE_VAULT_ABI,
} from '@pour/shared';
import {
  type Hex,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  keccak256,
  parseAbiParameters,
  toBytes,
  zeroAddress,
} from 'viem';
import { type IndexerConfig, loadIndexerConfig } from '../config.js';
import type { RawRpcLog } from '../decoder.js';
import {
  ElysiumIndexer,
  type IndexerRpcClient,
  MAX_ERROR_BACKOFF_MS,
  type RpcBlockHeader,
  classifyFreshness,
  isLogLimitError,
} from '../ingest.js';
import { InMemoryIndexerStore } from '../store.js';

const FACTORY = getAddress('0x1000000000000000000000000000000000000001');
const HOOK = getAddress('0x20000000000000000000000000000000000020CC');
const DIV_VAULT = getAddress('0x3000000000000000000000000000000000000003');
const SOCIAL_VAULT = getAddress('0x4000000000000000000000000000000000000004');
const REFERRAL_VAULT = getAddress('0x5000000000000000000000000000000000000005');
const ARENA = getAddress('0x6000000000000000000000000000000000000006');
const POUR_VAULT = getAddress('0x7000000000000000000000000000000000000007');
const POOL_MGR = ELYSIUM_ADDRESSES.PoolManager;

const TOKEN = getAddress('0x999999999999999999999999999999999999901d');
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const BUYER = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const POOL_ID = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' as Hex;
const HANDLE_HASH = keccak256(toBytes('kol_alpha'));

function makeConfig(overrides: Record<string, string> = {}): IndexerConfig {
  return loadIndexerConfig({
    NODE_ENV: 'test',
    CHAIN_ID: '99901',
    ELYSIUM_RPC_URL: 'https://rpc.keyed.invalid/v1/key',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    LAUNCH_FACTORY_ADDRESS: FACTORY,
    LAUNCH_HOOK_ADDRESS: HOOK,
    HARD_ASSET_DIVIDEND_VAULT_ADDRESS: DIV_VAULT,
    SOCIAL_FEE_VAULT_ADDRESS: SOCIAL_VAULT,
    REFERRAL_VAULT_ADDRESS: REFERRAL_VAULT,
    DAILY_ARENA_ADDRESS: ARENA,
    POUR_BUYBACK_VAULT_ADDRESS: POUR_VAULT,
    POOL_MANAGER_ADDRESS: POOL_MGR,
    START_BLOCK: '100',
    ...overrides,
  });
}

function hashFor(label: string): Hex {
  return keccak256(toBytes(label));
}

function encodePoolRegisteredLog(blockNumber: bigint, txHash: Hex, logIndex: number): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_HOOK_ABI,
    eventName: 'PoolRegistered',
    args: { poolId: POOL_ID, token: TOKEN, quoteAsset: zeroAddress },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(parseAbiParameters('address creator, uint16 totalFeeBps, uint8 vaultMode'), [
    CREATOR,
    200,
    2,
  ]);
  return { address: HOOK, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeTokenLaunchedLog(blockNumber: bigint, txHash: Hex, logIndex: number): RawRpcLog {
  const topics = encodeEventTopics({
    abi: LAUNCH_FACTORY_ABI,
    eventName: 'TokenLaunched',
    args: { token: TOKEN, poolId: POOL_ID, creator: CREATOR },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters('address quoteAsset, uint8 vaultMode, address ctoOriginAddress, uint256 devTokensOut'),
    [zeroAddress, 2, zeroAddress, 0n],
  );
  return { address: FACTORY, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodePoolSwapLog(
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
  sqrtPriceX96: bigint,
  amount0: bigint,
  amount1: bigint,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: POOL_MANAGER_ABI,
    eventName: 'Swap',
    args: { id: POOL_ID, sender: BUYER },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters('int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee'),
    [amount0, amount1, sqrtPriceX96, 10n ** 20n, 0, 0],
  );
  return { address: POOL_MGR, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeSocialCreditLog(blockNumber: bigint, txHash: Hex, logIndex: number, amount: bigint): RawRpcLog {
  const topics = encodeEventTopics({
    abi: SOCIAL_FEE_VAULT_ABI,
    eventName: 'SocialFeeCredited',
    args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(parseAbiParameters('uint256 amount'), [amount]);
  return { address: SOCIAL_VAULT, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

function encodeHypeSwapRecordedLog(
  blockNumber: bigint,
  txHash: Hex,
  logIndex: number,
  epoch: bigint,
  buyVol: bigint,
  protocolFee: bigint,
  potContribution: bigint,
): RawRpcLog {
  const topics = encodeEventTopics({
    abi: DAILY_ARENA_ABI,
    eventName: 'HypeSwapRecorded',
    args: { epoch, token: TOKEN, buyer: BUYER },
  }).filter((t): t is Hex => typeof t === 'string');
  const data = encodeAbiParameters(
    parseAbiParameters(
      'address referrer, uint256 buyHypeVolume, uint256 protocolFeeHype, uint256 potContributionHype, bool isCtoDayOne',
    ),
    [zeroAddress, buyVol, protocolFee, potContribution, false],
  );
  return { address: ARENA, topics, data, blockNumber, transactionHash: txHash, logIndex };
}

describe('ElysiumIndexer (~100 ms blocks adaptive ingester & reorg rollback)', () => {
  it('classifies freshness thresholds (30 / 150 / 600) and detects -32005 log-limit errors', () => {
    expect(classifyFreshness(0n)).toBe('live');
    expect(classifyFreshness(30n)).toBe('live');
    expect(classifyFreshness(31n)).toBe('syncing');
    expect(classifyFreshness(150n)).toBe('syncing');
    expect(classifyFreshness(151n)).toBe('delayed');
    expect(classifyFreshness(600n)).toBe('delayed');
    expect(classifyFreshness(601n)).toBe('stale');

    expect(isLogLimitError({ code: -32005, message: 'limit exceeded' })).toBe(true);
    expect(isLogLimitError(new Error('RPC error -32005: query returned more than 10000 results'))).toBe(true);
    expect(isLogLimitError(new Error('block range is too wide'))).toBe(true);
    expect(isLogLimitError(new Error('invalid block range'))).toBe(false);
    expect(isLogLimitError(new Error('HTTP 400 bad request'))).toBe(false);
  });

  it('halves batchSize on -32005 10k-log cap errors and recovers cleanly after consecutive successes', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '500' });
    const store = new InMemoryIndexerStore();
    const queriedRanges: Array<[bigint, bigint]> = [];

    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(2000n);
      },
      getLogs({ fromBlock, toBlock }) { return new Promise((resolve) => { resolve((() => {
        queriedRanges.push([fromBlock, toBlock]);
        const span = toBlock - fromBlock + 1n;
        if (fromBlock === 100n && span > 125n) {
          const err = Object.assign(new Error('query returned more than 10000 results'), { code: -32005 });
          throw err;
        }
        return [];
      })()); }); },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor(`canon-${blockNumber}`),
          parentHash: hashFor(`canon-${blockNumber - 1n}`),
          timestamp: 1_700_000_000 + Number(blockNumber - 100n),
        });
      },
    };

    const indexer = new ElysiumIndexer({
      config,
      rpc,
      store,
      retryOptions: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2 },
    });

    // Cycle 1: 500 -> -32005 -> 250 -> -32005 -> 125 -> succeeds (100..224)
    const res1 = await indexer.syncOnce();
    expect(res1.status).toBe('synced');
    expect(res1.fromBlock).toBe(100n);
    expect(res1.toBlock).toBe(224n);
    expect(queriedRanges).toEqual([
      [100n, 599n],
      [100n, 349n],
      [100n, 224n],
    ]);
    expect(indexer.currentBatchSize).toBe(125n);

    // Cycle 2: 2nd consecutive success doubles 125 -> 250
    const res2 = await indexer.syncOnce();
    expect(res2.fromBlock).toBe(225n);
    expect(res2.toBlock).toBe(349n);
    expect(indexer.currentBatchSize).toBe(250n);

    // Cycle 3 & 4: recovers back to 500
    await indexer.syncOnce();
    await indexer.syncOnce();
    expect(indexer.currentBatchSize).toBe(500n);
  });

  it('hydrates per-block timestamps across multi-minute batches with concurrency <= 3 and splits 1m candles', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '500' });
    const store = new InMemoryIndexerStore();

    const tMin1 = 1_700_000_045; // bucket 1_700_000_040
    const tMin2 = 1_700_000_115; // bucket 1_700_000_100 (70s later inside same 500-block batch!)
    const tx1 = hashFor('tx-launch');
    const tx2 = hashFor('tx-swap-min1');
    const tx3 = hashFor('tx-swap-min2');
    const q96 = 1n << 96n;

    const fetchedBlocks: bigint[] = [];
    let activeFetches = 0;
    let maxConcurrentFetches = 0;

    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(599n);
      },
      getLogs() {
        return Promise.resolve([
          encodePoolRegisteredLog(100n, tx1, 0),
          encodeTokenLaunchedLog(100n, tx1, 1),
          encodePoolSwapLog(120n, tx2, 0, q96, -1_000_000_000_000_000_000n, 1_000_000_000_000_000_000n),
          encodePoolSwapLog(550n, tx3, 0, q96 * 2n, -1_000_000_000_000_000_000n, 500_000_000_000_000_000n),
        ]);
      },
      async getBlock({ blockNumber }) {
        activeFetches += 1;
        maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
        fetchedBlocks.push(blockNumber);
        await new Promise((resolve) => setTimeout(resolve, 10));
        activeFetches -= 1;

        let timestamp = tMin1;
        if (blockNumber >= 500n) {
          timestamp = tMin2;
        }
        return {
          number: blockNumber,
          hash: hashFor(`b-${blockNumber}`),
          parentHash: hashFor(`b-${blockNumber - 1n}`),
          timestamp,
        };
      },
    };

    const indexer = new ElysiumIndexer({ config, rpc, store });
    const res = await indexer.syncOnce();
    expect(res.status).toBe('synced');
    expect(res.eventsProcessed).toBe(4);

    // Only fetched unique log blocks (100, 120, 550) + batch boundary (599) = 4 blocks instead of 500!
    expect(fetchedBlocks.sort((a, b) => Number(a - b))).toEqual([100n, 120n, 550n, 599n]);
    expect(maxConcurrentFetches).toBeLessThanOrEqual(3);

    // Two distinct 1m candles created from exact per-block timestamps
    expect(store.candles.size).toBe(2);
    expect(store.candles.get(`${TOKEN}:1700000040`)?.trades).toBe(1);
    expect(store.candles.get(`${TOKEN}:1700000100`)?.trades).toBe(1);

    // Confirmations=50 => finalizedBlock = 599 - 50 = 549
    const state = await store.getState();
    expect(state?.finalizedBlock).toBe(549n);
    expect(state?.freshnessState).toBe('live');
    expect((await store.getBlock(120n))?.finalized).toBe(true);
    expect((await store.getBlock(550n))?.finalized).toBe(false);
  });

  it('detects deep reorgs via parentHash mismatch, rolls back to common ancestor, and replays with zero double-counting', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '500' });
    const store = new InMemoryIndexerStore();
    const baseTs = 1_700_000_040;
    const epoch = BigInt(Math.floor(baseTs / 86_400));

    let reorged = false;
    let currentHead = 102n;

    const forkA: Record<number, RpcBlockHeader> = {
      99: { number: 99n, hash: hashFor('b-99'), parentHash: hashFor('b-98'), timestamp: baseTs - 1 },
      100: { number: 100n, hash: hashFor('b-100'), parentHash: hashFor('b-99'), timestamp: baseTs },
      101: { number: 101n, hash: hashFor('forkA-101'), parentHash: hashFor('b-100'), timestamp: baseTs + 2 },
      102: { number: 102n, hash: hashFor('forkA-102'), parentHash: hashFor('forkA-101'), timestamp: baseTs + 4 },
    };

    const forkB: Record<number, RpcBlockHeader> = {
      ...forkA,
      101: { number: 101n, hash: hashFor('forkB-101'), parentHash: hashFor('b-100'), timestamp: baseTs + 2 },
      102: { number: 102n, hash: hashFor('forkB-102'), parentHash: hashFor('forkB-101'), timestamp: baseTs + 4 },
      103: { number: 103n, hash: hashFor('forkB-103'), parentHash: hashFor('forkB-102'), timestamp: baseTs + 6 },
    };

    const q96 = 1n << 96n;
    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(currentHead);
      },
      getBlock({ blockNumber }) { return new Promise((resolve) => { resolve((() => {
        const table = reorged ? forkB : forkA;
        const header = table[Number(blockNumber)];
        if (!header) throw new Error(`Missing mock block ${blockNumber}`);
        return header;
      })()); }); },
      getLogs({ fromBlock, toBlock }) { return new Promise((resolve) => { resolve((() => {
        const allLogs: RawRpcLog[] = !reorged
          ? [
              encodePoolRegisteredLog(100n, hashFor('tx-100'), 0),
              encodePoolSwapLog(101n, hashFor('txA-101'), 0, q96, -(10n ** 18n), 10n ** 18n),
              encodeSocialCreditLog(101n, hashFor('txA-101'), 1, 500n),
              encodeHypeSwapRecordedLog(102n, hashFor('txA-102'), 0, epoch, MIN_BUYER_THRESHOLD, 100n, 50n),
            ]
          : [
              encodePoolRegisteredLog(100n, hashFor('tx-100'), 0),
              encodePoolSwapLog(101n, hashFor('txB-101'), 0, q96 * 2n, -(10n ** 18n), 5n * 10n ** 17n),
              encodeSocialCreditLog(101n, hashFor('txB-101'), 1, 900n),
              encodeHypeSwapRecordedLog(103n, hashFor('txB-103'), 0, epoch, MIN_BUYER_THRESHOLD, 250n, 80n),
            ];
        return allLogs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
      })()); }); },
    };

    const indexer = new ElysiumIndexer({ config, rpc, store });

    // Index Fork A (100..102)
    await indexer.syncOnce();
    expect(store.swaps.size).toBe(1);
    expect(store.xVaultBalances.get(`${HANDLE_HASH}:${TOKEN}:${zeroAddress}`)?.unclaimedAmount).toBe('500');
    expect(store.dailyArenaEpochs.get(epoch.toString())?.potHype).toBe('50');

    // Chain reorgs at block 101 onto Fork B (head advances to 103)
    reorged = true;
    currentHead = 103n;
    const reorgResult = await indexer.syncOnce();
    expect(reorgResult.status).toBe('reorged');
    expect(reorgResult.reorgedFromBlock).toBe(101n);

    // State reflects ONLY canonical Fork B (100 + Fork B 101..103), ZERO orphaned Fork A data or double counting!
    expect((await store.getState())?.lastIndexedBlock).toBe(103n);
    expect(store.swaps.size).toBe(1);
    expect([...store.swaps.values()][0]?.txHash).toBe(hashFor('txB-101'));
    expect(store.xVaultBalances.get(`${HANDLE_HASH}:${TOKEN}:${zeroAddress}`)?.unclaimedAmount).toBe('900');
    expect(store.dailyArenaEpochs.get(epoch.toString())?.potHype).toBe('80');
    expect(store.dailyArenaEntries.get(`${epoch.toString()}:token:${TOKEN}`)?.feesHype).toBe('250');

    // Duplicate replay at head is an idle no-op
    const idleResult = await indexer.syncOnce();
    expect(idleResult.status).toBe('idle');
    expect(store.swaps.size).toBe(1);
  });

  it('tracks live/syncing/delayed/stale freshness when trailing behind head and stops cleanly', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '50', INDEXER_POLL_INTERVAL_MS: '100' });
    const store = new InMemoryIndexerStore();

    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(1_000n);
      },
      getLogs() {
        return Promise.resolve([]);
      },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor(`h-${blockNumber}`),
          parentHash: hashFor(`h-${blockNumber - 1n}`),
          timestamp: 1_700_000_000 + Number(blockNumber),
        });
      },
    };

    const indexer = new ElysiumIndexer({ config, rpc, store });
    const first = await indexer.syncOnce(); // indexes 100..149 against head 1000 => lag 851 => stale
    expect(first.toBlock).toBe(149n);
    expect((await store.getState())?.freshnessState).toBe('stale');

    await indexer.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await indexer.stop();

    const finalState = await store.getState();
    expect(finalState?.lastIndexedBlock).toBe(1_000n);
    expect(finalState?.freshnessState).toBe('live');
    expect(ELYSIUM_INDEXER_DEFAULTS.confirmations).toBe(50);
  });

  it('detects same-height tip reorgs, log.blockHash mismatches, and missing-storedPrev parentHash mismatches (C2)', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '500' });
    const store = new InMemoryIndexerStore();
    const baseTs = 1_700_000_000;

    // Case 1: Same-height tip reorg at block 101 (head remains 101, hash flips from A-101 to B-101)
    let tipFork: 'A' | 'B' = 'A';
    const rpcSameHeight: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(101n);
      },
      getBlock({ blockNumber }) { return new Promise((resolve) => { resolve((() => {
        const prefix = blockNumber === 101n ? tipFork : 'A';
        return {
          number: blockNumber,
          hash: hashFor(`${prefix}-${blockNumber}`),
          parentHash: hashFor(`A-${blockNumber - 1n}`),
          timestamp: baseTs + Number(blockNumber),
        };
      })()); }); },
      getLogs({ fromBlock, toBlock }) { return new Promise((resolve) => { resolve((() => {
        if (tipFork === 'B' && fromBlock <= 101n && toBlock >= 101n) {
          return [encodeSocialCreditLog(101n, hashFor('txB-tip'), 0, 777n)];
        }
        return [];
      })()); }); },
    };

    const indexer = new ElysiumIndexer({ config, rpc: rpcSameHeight, store });
    await indexer.syncOnce();
    expect((await store.getState())?.lastIndexedHash).toBe(hashFor('A-101'));

    tipFork = 'B';
    const resSameHeight = await indexer.syncOnce();
    expect(resSameHeight.status).toBe('reorged');
    expect(resSameHeight.reorgedFromBlock).toBe(101n);
    expect((await store.getState())?.lastIndexedHash).toBe(hashFor('B-101'));
    expect(store.xVaultBalances.get(`${HANDLE_HASH}:${TOKEN}:${zeroAddress}`)?.unclaimedAmount).toBe('777');

    // Case 2: Missing storedPrev row falls back to state.lastIndexedHash
    store.blocks.delete(101n);
    const rpcMissingPrev: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(102n);
      },
      getBlock({ blockNumber }) { return new Promise((resolve) => { resolve((() => {
        if (blockNumber >= 101n) {
          return {
            number: blockNumber,
            hash: hashFor(`C-${blockNumber}`),
            parentHash: blockNumber === 101n ? hashFor('A-100') : hashFor(`C-${blockNumber - 1n}`),
            timestamp: baseTs + Number(blockNumber),
          };
        }
        return {
          number: blockNumber,
          hash: hashFor(`A-${blockNumber}`),
          parentHash: hashFor(`A-${blockNumber - 1n}`),
          timestamp: baseTs + Number(blockNumber),
        };
      })()); }); },
      getLogs() {
        return Promise.resolve([]);
      },
    };
    const indexerMissingPrev = new ElysiumIndexer({ config, rpc: rpcMissingPrev, store });
    const resMissingPrev = await indexerMissingPrev.syncOnce();
    expect(resMissingPrev.status).toBe('reorged');
    expect((await store.getState())?.lastIndexedHash).toBe(hashFor('C-102'));

    // Case 3: Mid-poll log.blockHash mismatch forces retry before decoding stale fork log
    const store3 = new InMemoryIndexerStore();
    let getLogsAttempts = 0;
    const rpcLogMismatch: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(100n);
      },
      getLogs() { return new Promise((resolve) => { resolve((() => {
        getLogsAttempts += 1;
        return [
          {
            ...encodeSocialCreditLog(100n, hashFor('tx-stale'), 0, getLogsAttempts === 1 ? 111n : 222n),
            blockHash: getLogsAttempts === 1 ? hashFor('stale-100') : hashFor('canon-100'),
          },
        ];
      })()); }); },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor('canon-100'),
          parentHash: hashFor('canon-99'),
          timestamp: baseTs,
        });
      },
    };
    const indexerLogMismatch = new ElysiumIndexer({ config, rpc: rpcLogMismatch, store: store3 });
    await indexerLogMismatch.syncOnce();
    expect(getLogsAttempts).toBe(2);
    expect(store3.xVaultBalances.get(`${HANDLE_HASH}:${TOKEN}:${zeroAddress}`)?.unclaimedAmount).toBe('222');
  });

  it('halves on actual queried span (not batchSize) when head is close, and throws cleanly at span <= 1n (I4)', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '500' });
    const store = new InMemoryIndexerStore();
    const queriedSpans: Array<[bigint, bigint]> = [];

    const rpcShortHead: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(109n); // Only 10 blocks ahead despite batchSize=500
      },
      getLogs({ fromBlock, toBlock }) { return new Promise((resolve) => { resolve((() => {
        queriedSpans.push([fromBlock, toBlock]);
        if (toBlock - fromBlock + 1n > 5n) {
          throw Object.assign(new Error('query returned more than 10000 results'), { code: -32005 });
        }
        return [];
      })()); }); },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor(`h-${blockNumber}`),
          parentHash: hashFor(`h-${blockNumber - 1n}`),
          timestamp: 1_700_000_000 + Number(blockNumber),
        });
      },
    };

    const indexer = new ElysiumIndexer({
      config,
      rpc: rpcShortHead,
      store,
      retryOptions: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2 },
    });
    const res = await indexer.syncOnce();
    expect(res.toBlock).toBe(104n);
    // Must halve 10 -> 5 immediately (2 queries, NOT 7 wasted [100..109] retries!)
    expect(queriedSpans).toEqual([
      [100n, 109n],
      [100n, 104n],
    ]);
    expect(indexer.currentBatchSize).toBe(5n);

    // Single-block -32005 must NOT loop indefinitely; throws cleanly with block context
    const rpcSingleFail: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(100n);
      },
      getLogs() {
        return Promise.reject(Object.assign(new Error('query returned more than 10000 results'), { code: -32005 }));
      },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor(`h-${blockNumber}`),
          parentHash: hashFor(`h-${blockNumber - 1n}`),
          timestamp: 1_700_000_000,
        });
      },
    };
    const indexerSingleFail = new ElysiumIndexer({
      config,
      rpc: rpcSingleFail,
      store: new InMemoryIndexerStore(),
      retryOptions: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2 },
    });
    await expect(indexerSingleFail.syncOnce()).rejects.toThrow(/single block 100/i);
  });

  it('applies capped exponential backoff on consecutive tick errors and resets after recovery', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_POLL_INTERVAL_MS: '5000' });
    let shouldFail = true;
    const errors: unknown[] = [];

    const rpc: IndexerRpcClient = {
      getBlockNumber() { return new Promise((resolve) => { resolve((() => {
        if (shouldFail) {
          throw new Error('upstream unavailable');
        }
        return 99n;
      })()); }); },
      getLogs() {
        return Promise.resolve([]);
      },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor(`h-${blockNumber}`),
          parentHash: hashFor(`h-${blockNumber - 1n}`),
          timestamp: 1_700_000_000,
        });
      },
    };

    const indexer = new ElysiumIndexer({
      config,
      rpc,
      store: new InMemoryIndexerStore(),
      retryOptions: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      onError: (err) => errors.push(err),
    });

    expect(indexer.currentPollDelayMs).toBe(5_000);
    await indexer.start(); // tick 1 fails -> consecutiveErrors = 1 -> 10_000ms
    expect(errors).toHaveLength(1);
    expect(indexer.currentPollDelayMs).toBe(10_000);
    await indexer.stop();

    await indexer.start(); // tick 2 fails -> consecutiveErrors = 2 -> capped at 15_000ms
    expect(errors).toHaveLength(2);
    expect(indexer.currentPollDelayMs).toBe(MAX_ERROR_BACKOFF_MS);
    await indexer.stop();

    shouldFail = false;
    await indexer.start(); // recovers -> resets backoff back to pollIntervalMs
    expect(indexer.currentPollDelayMs).toBe(5_000);
    await indexer.stop();
  });

  it('throttles price refreshes to 10s and merges partial snapshots without erasing cached quote USD prices (BK-H1)', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '500' });
    const store = new InMemoryIndexerStore();
    let head = 100n;
    let nowMs = 1_700_000_000_000;
    let priceReads = 0;

    const rpc: IndexerRpcClient = {
      getBlockNumber: () => Promise.resolve(head),
      getLogs: () => Promise.resolve([]),
      getBlock: ({ blockNumber }) =>
        Promise.resolve({
          number: blockNumber,
          hash: hashFor(`p-${blockNumber}`),
          parentHash: hashFor(`p-${blockNumber - 1n}`),
          timestamp: Math.floor(nowMs / 1000),
        }),
    };

    const indexer = new ElysiumIndexer({
      config,
      rpc,
      store,
      nowMs: () => nowMs,
      readQuoteUsdPrices: () => {
        priceReads += 1;
        if (priceReads === 1) {
          return Promise.resolve({
            hypeUsdPrice: '60',
            asOf: Math.floor(nowMs / 1000),
            quoteUsdPrices: {
              [zeroAddress]: '60',
              [ELYSIUM_ADDRESSES.WHYPE]: '60',
              [ELYSIUM_ADDRESSES.USDC]: '1',
              [ELYSIUM_ADDRESSES.UBTC]: '90000',
              [ELYSIUM_ADDRESSES.KHYPE]: '61',
            },
          });
        }
        // Partial refresh: UBTC missing due to transient sub-call failure
        return Promise.resolve({
          hypeUsdPrice: '62',
          asOf: Math.floor(nowMs / 1000),
          quoteUsdPrices: {
            [zeroAddress]: '62',
            [ELYSIUM_ADDRESSES.WHYPE]: '62',
            [ELYSIUM_ADDRESSES.USDC]: '1',
            [ELYSIUM_ADDRESSES.KHYPE]: '63',
          },
        });
      },
    });

    // Cycle 1: initial price load
    await indexer.syncOnce();
    expect(priceReads).toBe(1);

    // Cycle 2 (head moved, only 3s elapsed): throttled, no extra price RPC call
    head = 101n;
    nowMs += 3_000;
    await indexer.syncOnce();
    expect(priceReads).toBe(1);

    // Cycle 3 (10s elapsed): partial refresh updates HYPE/kHYPE and preserves cached UBTC!
    head = 102n;
    nowMs += 7_000;
    await indexer.syncOnce();
    expect(priceReads).toBe(2);

    const state = await store.getState();
    expect(state?.hypeUsdPrice).toBe('62');
    const cachedMap = JSON.parse(state?.quoteUsdPricesJson ?? '{}') as Record<string, string>;
    expect(cachedMap[ELYSIUM_ADDRESSES.KHYPE]).toBe('63');
    expect(cachedMap[ELYSIUM_ADDRESSES.UBTC]).toBe('90000');
  });

  it('halves getLogs batchSize on -32017 and limit errors (floor 50 blocks) and retries on the next tick', async () => {
    expect(isLogLimitError(Object.assign(new Error('range limit'), { code: -32017 }))).toBe(true);
    expect(isLogLimitError(new Error('Request is being rate limited'))).toBe(true);
    expect(isLogLimitError({ status: 429, message: 'Too Many Requests' })).toBe(true);

    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '200' });
    const store = new InMemoryIndexerStore();
    const queriedRanges: Array<[bigint, bigint]> = [];
    let failCount = 0;

    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(500n);
      },
      getLogs({ fromBlock, toBlock }) {
        queriedRanges.push([fromBlock, toBlock]);
        // Fail first 3 ticks with -32017 so batchSize halves 200 -> 100 -> 50 -> stays floored at 50
        if (failCount < 3) {
          failCount += 1;
          return Promise.reject(
            Object.assign(new Error('getLogs query range exceeds limit'), { code: -32017 }),
          );
        }
        return Promise.resolve([]);
      },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor(`b-${blockNumber}`),
          parentHash: hashFor(`b-${blockNumber - 1n}`),
          timestamp: 1_700_000_000 + Number(blockNumber - 100n),
        });
      },
    };

    const indexer = new ElysiumIndexer({
      config,
      rpc,
      store,
      retryOptions: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 2 },
    });

    // Tick 1: 200 blocks -> -32017 -> halves to 100 and defers retry to next tick (only 1 getLogs call!)
    await expect(indexer.syncOnce()).rejects.toThrow(/limit/i);
    expect(queriedRanges).toEqual([[100n, 299n]]);
    expect(indexer.currentBatchSize).toBe(100n);

    // Tick 2: 100 blocks -> -32017 -> halves to 50 and defers to next tick
    await expect(indexer.syncOnce()).rejects.toThrow(/limit/i);
    expect(queriedRanges).toEqual([
      [100n, 299n],
      [100n, 199n],
    ]);
    expect(indexer.currentBatchSize).toBe(50n);

    // Tick 3: 50 blocks -> -32017 -> floor remains 50 blocks, defers to next tick
    await expect(indexer.syncOnce()).rejects.toThrow(/limit/i);
    expect(queriedRanges).toEqual([
      [100n, 299n],
      [100n, 199n],
      [100n, 149n],
    ]);
    expect(indexer.currentBatchSize).toBe(50n);

    // Tick 4: succeeds with 50-block range [100..149]
    const res = await indexer.syncOnce();
    expect(res.status).toBe('synced');
    expect(res.fromBlock).toBe(100n);
    expect(res.toBlock).toBe(149n);
  });

  it('narrows isLogLimitError to rate/log/block/response limit phrases and avoids collapsing batchSize to 50 on a single 429 at head', async () => {
    expect(isLogLimitError(new Error('execution reverted: gas limit exceeded'))).toBe(false);
    expect(isLogLimitError(new Error('payload size limit reached'))).toBe(false);
    expect(isLogLimitError(new Error('rate limit exceeded'))).toBe(true);
    expect(isLogLimitError(new Error('block range limit exceeded'))).toBe(true);
    expect(isLogLimitError(new Error('response size limit exceeded'))).toBe(true);

    const config = makeConfig({ START_BLOCK: '100', INDEXER_BATCH_SIZE: '1000' });
    const store = new InMemoryIndexerStore();
    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(104n); // span = 5 blocks (< batchSize = 1000)
      },
      getLogs() {
        return Promise.reject(Object.assign(new Error('Too Many Requests'), { status: 429 }));
      },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: hashFor(`b-${blockNumber}`),
          parentHash: hashFor(`b-${blockNumber - 1n}`),
          timestamp: 1_700_000_000 + Number(blockNumber - 100n),
        });
      },
    };

    const indexer = new ElysiumIndexer({
      config,
      rpc,
      store,
      retryOptions: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 2 },
    });

    await expect(indexer.syncOnce()).rejects.toThrow(/Too Many Requests/i);
    // Halves batchSize (1000 -> 500) rather than collapsing straight to 50 from small head span!
    expect(indexer.currentBatchSize).toBe(500n);
  });

  it('walks sparse stored indexed_blocks across large gaps in handleReorg instead of decrementing 1-by-1', async () => {
    const config = makeConfig({ START_BLOCK: '100', INDEXER_REORG_DEPTH: '5' });
    const store = new InMemoryIndexerStore();

    // Seed sparse stored blocks separated by 2000-block gaps (>> reorgDepth = 5)
    for (const [blockNumber, tag] of [
      [100n, 'canon-100'],
      [2100n, 'canon-2100'],
      [4100n, 'orphan-4100'],
    ] as const) {
      await store.applyBatch({
        chainId: 99901,
        headBlock: blockNumber,
        finalizedBlock: 100n,
        freshnessState: 'live',
        blocks: [
          {
            blockNumber,
            blockHash: hashFor(tag),
            parentHash: hashFor(`parent-${blockNumber}`),
            timestamp: 1_700_000_000 + Number(blockNumber),
          },
        ],
        events: [],
        tokenMetadata: new Map(),
        quoteUsdPrices: new Map(),
      });
    }

    const queriedBlocks: bigint[] = [];
    const rpc: IndexerRpcClient = {
      getBlockNumber: () => Promise.resolve(4100n),
      getLogs: () => Promise.resolve([]),
      getBlock({ blockNumber }) {
        queriedBlocks.push(blockNumber);
        const canonicalHash =
          blockNumber === 4100n ? hashFor('new-canon-4100') : hashFor(`canon-${blockNumber}`);
        return Promise.resolve({
          number: blockNumber,
          hash: canonicalHash,
          parentHash: hashFor(`parent-${blockNumber}`),
          timestamp: 1_700_000_000 + Number(blockNumber),
        });
      },
    };

    const indexer = new ElysiumIndexer({
      config,
      rpc,
      store,
      retryOptions: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 2 },
    });

    const resumeFrom = await indexer.handleReorg(4100n);
    expect(resumeFrom).toBe(2101n);
    expect(queriedBlocks).toEqual([4100n, 2100n]);
    expect(await store.getBlock(4100n)).toBeNull();
    expect(await store.getBlock(2100n)).not.toBeNull();
  });
});
