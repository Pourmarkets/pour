import { describe, expect, it } from 'vitest';
import {
  DAILY_ARENA_ABI,
  ELYSIUM_ADDRESSES,
  LAUNCH_HOOK_ABI,
  MEME_TOKEN_ABI,
  MULTICALL3_ABI,
  POOL_MANAGER_ABI,
  SOCIAL_FEE_VAULT_ABI,
  computeEffectiveFeeBps,
  computeTokenScore,
} from '@pour/shared';
import {
  type Hex,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  getAddress,
  keccak256,
  parseAbiParameters,
  toBytes,
  zeroAddress,
} from 'viem';
import { loadIndexerConfig } from '../config.js';
import { createIndexerDb } from '../db/client.js';
import * as schema from '../db/schema.js';
import type { RawRpcLog } from '../decoder.js';
import { ElysiumIndexer, type IndexerRpcClient } from '../ingest.js';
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
const FOREIGN_POOL_ID = '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' as Hex;
const HANDLE_HASH = keccak256(toBytes('founder_x'));

function h(label: string): Hex {
  return keccak256(toBytes(label));
}

function makeConfig() {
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
  });
}

describe('Indexer edge invariants & schema contract', () => {
  it('hydrates token metadata via Multicall3, ignores foreign V4 swaps, and tracks sniper + CTO boost fees', async () => {
    const config = makeConfig();
    const store = new InMemoryIndexerStore();
    const launchTs = 1_700_000_000;
    const swapTs = launchTs + 450; // half-way through 900s anti-sniper decay
    const epoch = BigInt(Math.floor(swapTs / 86_400));

    const logsByBlock = new Map<bigint, RawRpcLog[]>([
      [
        100n,
        [
          {
            address: HOOK,
            topics: encodeEventTopics({
              abi: LAUNCH_HOOK_ABI,
              eventName: 'PoolRegistered',
              args: { poolId: POOL_ID, token: TOKEN, quoteAsset: zeroAddress },
            }).filter((t): t is Hex => typeof t === 'string'),
            data: encodeAbiParameters(parseAbiParameters('address creator, uint16 totalFeeBps, uint8 vaultMode'), [
              CREATOR,
              200,
              2,
            ]),
            blockNumber: 100n,
            transactionHash: h('tx-launch'),
            logIndex: 0,
          },
        ],
      ],
      [
        101n,
        [
          // Foreign non-POUR V4 swap that must be ignored cleanly
          {
            address: POOL_MGR,
            topics: encodeEventTopics({
              abi: POOL_MANAGER_ABI,
              eventName: 'Swap',
              args: { id: FOREIGN_POOL_ID, sender: BUYER },
            }).filter((t): t is Hex => typeof t === 'string'),
            data: encodeAbiParameters(
              parseAbiParameters('int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee'),
              [-1000n, 1000n, 1n << 96n, 10n ** 18n, 0, 0],
            ),
            blockNumber: 101n,
            transactionHash: h('tx-foreign'),
            logIndex: 0,
          },
          // POUR swap with sniper excess + deferred fee + HypeSwapRecorded
          {
            address: HOOK,
            topics: encodeEventTopics({
              abi: LAUNCH_HOOK_ABI,
              eventName: 'SwapFeeDeferred',
              args: { poolId: POOL_ID, quoteAsset: zeroAddress },
            }).filter((t): t is Hex => typeof t === 'string'),
            data: encodeAbiParameters(parseAbiParameters('uint256 totalFee, address referrer'), [
              50_500_000_000_000_000n,
              zeroAddress,
            ]),
            blockNumber: 101n,
            transactionHash: h('tx-sniper'),
            logIndex: 1,
          },
          {
            address: POOL_MGR,
            topics: encodeEventTopics({
              abi: POOL_MANAGER_ABI,
              eventName: 'Swap',
              args: { id: POOL_ID, sender: BUYER },
            }).filter((t): t is Hex => typeof t === 'string'),
            data: encodeAbiParameters(
              parseAbiParameters('int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee'),
              [-(10n ** 17n), 500_000_000_000_000_000_000n, 1n << 96n, 10n ** 20n, 0, 0],
            ),
            blockNumber: 101n,
            transactionHash: h('tx-sniper'),
            logIndex: 2,
          },
          {
            address: ARENA,
            topics: encodeEventTopics({
              abi: DAILY_ARENA_ABI,
              eventName: 'HypeSwapRecorded',
              args: { epoch, token: TOKEN, buyer: BUYER },
            }).filter((t): t is Hex => typeof t === 'string'),
            data: encodeAbiParameters(
              parseAbiParameters(
                'address referrer, uint256 buyHypeVolume, uint256 protocolFeeHype, uint256 potContributionHype, bool isCtoDayOne',
              ),
              [zeroAddress, 150_000_000_000_000_000n, 1000n, 500n, true],
            ),
            blockNumber: 101n,
            transactionHash: h('tx-sniper'),
            logIndex: 3,
          },
        ],
      ],
    ]);

    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(101n);
      },
      getLogs({ fromBlock, toBlock }) { return new Promise((resolve) => { resolve((() => {
        const out: RawRpcLog[] = [];
        for (const [b, logs] of logsByBlock.entries()) {
          if (b >= fromBlock && b <= toBlock) out.push(...logs);
        }
        return out;
      })()); }); },
      getBlock({ blockNumber }) {
        return Promise.resolve({
          number: blockNumber,
          hash: h(`b-${blockNumber}`),
          parentHash: h(`b-${blockNumber - 1n}`),
          timestamp: blockNumber === 100n ? launchTs : swapTs,
        });
      },
      call({ data }) { return new Promise((resolve) => { resolve((() => {
        const decoded = decodeFunctionData({ abi: MULTICALL3_ABI, data });
        if (decoded.functionName !== 'aggregate3') throw new Error('Unexpected multicall');
        const results = decoded.args[0].map((entry) => {
          const target = getAddress(entry.target);
          if (target === HOOK) {
            return {
              success: true,
              returnData: encodeFunctionResult({
                abi: LAUNCH_HOOK_ABI,
                functionName: 'poolConfigs',
                result: [
                  TOKEN,
                  zeroAddress,
                  CREATOR,
                  launchTs,
                  200,
                  false,
                  true,
                  true,
                  false,
                  2,
                  ELYSIUM_ADDRESSES.USDC,
                  HANDLE_HASH,
                ],
              }),
            };
          }
          const fn = decodeFunctionData({ abi: MEME_TOKEN_ABI, data: entry.callData });
          return {
            success: true,
            returnData: encodeFunctionResult({
              abi: MEME_TOKEN_ABI,
              functionName: fn.functionName === 'name' ? 'name' : 'symbol',
              result: fn.functionName === 'name' ? 'Elysium Gold' : 'EGOLD',
            }),
          };
        });
        return {
          data: encodeFunctionResult({
            abi: MULTICALL3_ABI,
            functionName: 'aggregate3',
            result: results,
          }),
        };
      })()); }); },
    };

    const indexer = new ElysiumIndexer({ config, rpc, store });
    const res = await indexer.syncOnce();
    expect(res.eventsProcessed).toBe(4); // Foreign V4 swap pre-filtered before header hydration
    expect(store.events.size).toBe(4); // Foreign V4 swap filtered from store & swaps

    const token = store.tokens.get(TOKEN);
    expect(token?.name).toBe('Elysium Gold');
    expect(token?.symbol).toBe('EGOLD');
    expect(token?.antiSniperEnabled).toBe(true);
    expect(token?.isCto).toBe(true);
    expect(token?.dividendRewardAsset).toBe(ELYSIUM_ADDRESSES.USDC);
    expect(token?.xHandleHash).toBe(HANDLE_HASH);

    expect(store.swaps.size).toBe(1);
    const swap = [...store.swaps.values()][0]!;
    const expectedBps = Number(
      computeEffectiveFeeBps({
        baseFeeBps: 200n,
        antiSniperEnabled: true,
        isBuyingMeme: true,
        launchedAt: BigInt(launchTs),
        timestamp: BigInt(swapTs),
      }),
    );
    expect(swap.effectiveFeeBps).toBe(expectedBps);
    expect(expectedBps).toBe(5050);

    // Buyer below 0.25 threshold => score = 0; CTO boost recorded
    const arenaEntry = store.dailyArenaEntries.get(`${epoch.toString()}:token:${TOKEN}`);
    expect(arenaEntry?.isCtoBoost).toBe(true);
    expect(arenaEntry?.uniqueParticipants).toBe(0);
    expect(arenaEntry?.score).toBe('0');
    expect(
      computeTokenScore({ epochTokenFees: 1000n, uniqueBuyers: 0n, isCtoDayOne: true }),
    ).toBe(0n);
  });

  it('recovers cleanly across empty-block gaps and head-shrink reorgs without orphaned blocks', async () => {
    const config = makeConfig();
    const store = new InMemoryIndexerStore();
    const baseTs = 1_700_000_000;

    let phase: 'forkA' | 'reorgShrink' = 'forkA';
    const rpc: IndexerRpcClient = {
      getBlockNumber() {
        return Promise.resolve(phase === 'forkA' ? 105n : 103n);
      },
      getLogs({ fromBlock, toBlock }) { return new Promise((resolve) => { resolve((() => {
        if (phase === 'reorgShrink' && fromBlock <= 102n && toBlock >= 102n) {
          return [
            {
              address: SOCIAL_VAULT,
              topics: encodeEventTopics({
                abi: SOCIAL_FEE_VAULT_ABI,
                eventName: 'SocialFeeCredited',
                args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress },
              }).filter((t): t is Hex => typeof t === 'string'),
              data: encodeAbiParameters(parseAbiParameters('uint256 amount'), [333n]),
              blockNumber: 102n,
              transactionHash: h('tx-canon-102'),
              logIndex: 0,
            },
          ];
        }
        return [];
      })()); }); },
      getBlock({ blockNumber }) { return new Promise((resolve) => { resolve((() => {
        const prefix = phase === 'reorgShrink' && blockNumber >= 101n ? 'B' : 'A';
        return {
          number: blockNumber,
          hash: h(`${prefix}-${blockNumber}`),
          parentHash: h(`${prefix === 'B' && blockNumber === 101n ? 'A' : prefix}-${blockNumber - 1n}`),
          timestamp: baseTs + Number(blockNumber),
        };
      })()); }); },
    };

    const indexer = new ElysiumIndexer({ config, rpc, store });
    // Batch [100, 105] is empty, so only blocks 100 and 105 exist in indexed_blocks
    await indexer.syncOnce();
    expect((await store.getState())?.lastIndexedBlock).toBe(105n);
    expect(await store.getBlock(102n)).toBeNull();

    // Head shrinks to 103 and chain forked at 101! Must step past missing 104..101 back to 100, rollback 101n, and index 101..103!
    phase = 'reorgShrink';
    const res = await indexer.syncOnce();
    expect(res.status).toBe('reorged');
    expect(res.reorgedFromBlock).toBe(101n);
    expect((await store.getState())?.lastIndexedBlock).toBe(103n);
    expect(await store.getBlock(105n)).toBeNull();
    expect(store.xVaultBalances.get(`${HANDLE_HASH}:${TOKEN}:${zeroAddress}`)?.unclaimedAmount).toBe('333');
  });

  it('exposes all 11 Drizzle tables and creates/closes DB client cleanly', async () => {
    expect(schema.indexerState).toBeDefined();
    expect(schema.indexedBlocks).toBeDefined();
    expect(schema.tokens).toBeDefined();
    expect(schema.swaps).toBeDefined();
    expect(schema.candles1m).toBeDefined();
    expect(schema.dividendConversions).toBeDefined();
    expect(schema.xVaultBalances).toBeDefined();
    expect(schema.dailyArenaEpochs).toBeDefined();
    expect(schema.dailyArenaEntries).toBeDefined();
    expect(schema.tokenImages).toBeDefined();
    expect(schema.preminedSalts).toBeDefined();
    expect(schema.indexedEvents).toBeDefined();

    const dbHandle = createIndexerDb('postgres://pour:pour@localhost:5432/pour');
    expect(dbHandle.db).toBeDefined();
    await dbHandle.close();
  });
});
