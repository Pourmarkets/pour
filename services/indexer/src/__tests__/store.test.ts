import { describe, expect, it } from 'vitest';
import { ELYSIUM_ADDRESSES, MIN_BUYER_THRESHOLD } from '@pour/shared';
import { type Address, type Hex, getAddress, keccak256, toBytes, zeroAddress, zeroHash } from 'viem';
import { type DecodedPourEvent } from '../decoder.js';
import { InMemoryIndexerStore, type IndexerBatchInput } from '../store.js';

const FACTORY = getAddress('0x1000000000000000000000000000000000000001');
const HOOK = getAddress('0x20000000000000000000000000000000000020CC');
const POOL_MGR = ELYSIUM_ADDRESSES.PoolManager;
const SOCIAL = getAddress('0x4000000000000000000000000000000000000004');
const DIV_VAULT = getAddress('0x3000000000000000000000000000000000000003');
const ARENA = getAddress('0x6000000000000000000000000000000000000006');
const POUR_VAULT = getAddress('0x7000000000000000000000000000000000000007');

const TOKEN = getAddress('0x999999999999999999999999999999999999901d');
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const BUYER_1 = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const REFERRER = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
const POOL_ID = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' as Hex;
const HANDLE_HASH = keccak256(toBytes('kol_alpha'));

function blockHash(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

function txHash(n: number): Hex {
  return `0x${(n + 10_000).toString(16).padStart(64, '0')}` as Hex;
}

const QUOTE_PRICES = new Map<Address, string>([
  [zeroAddress, '25'],
  [ELYSIUM_ADDRESSES.USDC, '1'],
]);

describe('IndexerStore determinism, idempotency, and reorg rollback', () => {
  it('applies launches, swaps, candles, social vaults, dividends, and arena entries idempotently', async () => {
    const store = new InMemoryIndexerStore();
    const t0 = 1_700_000_040;
    const epoch = BigInt(Math.floor(t0 / 86_400));

    const events: DecodedPourEvent[] = [
      {
        id: `${txHash(1)}:0`,
        kind: 'PoolRegistered',
        blockNumber: 100n,
        blockTimestamp: t0,
        txHash: txHash(1),
        logIndex: 0,
        address: HOOK,
        args: {
          poolId: POOL_ID,
          token: TOKEN,
          quoteAsset: zeroAddress,
          creator: CREATOR,
          totalFeeBps: 200,
          vaultMode: 2,
        },
      },
      {
        id: `${txHash(1)}:1`,
        kind: 'TokenLaunched',
        blockNumber: 100n,
        blockTimestamp: t0,
        txHash: txHash(1),
        logIndex: 1,
        address: FACTORY,
        args: {
          token: TOKEN,
          poolId: POOL_ID,
          creator: CREATOR,
          quoteAsset: zeroAddress,
          vaultMode: 2,
          ctoOriginAddress: zeroAddress,
          devTokensOut: 0n,
        },
      },
      {
        id: `${txHash(2)}:0`,
        kind: 'SwapFeeRouted',
        blockNumber: 101n,
        blockTimestamp: t0 + 5,
        txHash: txHash(2),
        logIndex: 0,
        address: HOOK,
        args: {
          poolId: POOL_ID,
          quoteAsset: zeroAddress,
          totalFee: 20_000_000_000_000_000n,
          protocolFee: 4_000_000_000_000_000n,
          sniperExcess: 0n,
          creatorFee: 16_000_000_000_000_000n,
          referrer: REFERRER,
        },
      },
      {
        id: `${txHash(2)}:1`,
        kind: 'PoolSwap',
        blockNumber: 101n,
        blockTimestamp: t0 + 5,
        txHash: txHash(2),
        logIndex: 1,
        address: POOL_MGR,
        args: {
          id: POOL_ID,
          sender: CREATOR,
          amount0: -(1_000_000_000_000_000_000n - 20_000_000_000_000_000n),
          amount1: 1_000_000n * 10n ** 18n,
          sqrtPriceX96: (1n << 96n) * 1000n,
          liquidity: 10n ** 24n,
          tick: 0,
          fee: 0,
        },
      },
      {
        id: `${txHash(2)}:2`,
        kind: 'HypeSwapRecorded',
        blockNumber: 101n,
        blockTimestamp: t0 + 5,
        txHash: txHash(2),
        logIndex: 2,
        address: ARENA,
        args: {
          epoch,
          token: TOKEN,
          buyer: BUYER_1,
          referrer: REFERRER,
          buyHypeVolume: MIN_BUYER_THRESHOLD,
          protocolFeeHype: 4_000_000_000_000_000n,
          potContributionHype: 600_000_000_000_000n,
          isCtoDayOne: false,
        },
      },
      {
        id: `${txHash(2)}:3`,
        kind: 'SocialFeeCredited',
        blockNumber: 101n,
        blockTimestamp: t0 + 5,
        txHash: txHash(2),
        logIndex: 3,
        address: SOCIAL,
        args: {
          token: TOKEN,
          handleHash: HANDLE_HASH,
          quoteAsset: zeroAddress,
          amount: 8_000_000_000_000_000n,
        },
      },
    ];

    const batch: IndexerBatchInput = {
      chainId: 99901,
      headBlock: 101n,
      finalizedBlock: 51n,
      freshnessState: 'live',
      blocks: [
        { blockNumber: 100n, blockHash: blockHash(100), parentHash: blockHash(99), timestamp: t0 },
        { blockNumber: 101n, blockHash: blockHash(101), parentHash: blockHash(100), timestamp: t0 + 5 },
      ],
      events,
      tokenMetadata: new Map([
        [
          POOL_ID,
          {
            poolId: POOL_ID,
            name: 'Gold Rush',
            symbol: 'GLDR',
            dividendRewardAsset: ELYSIUM_ADDRESSES.USDC,
            xHandleHash: HANDLE_HASH,
            antiSniperEnabled: false,
          },
        ],
      ]),
      quoteUsdPrices: QUOTE_PRICES,
    };

    await store.applyBatch(batch);
    // Replay exact same batch — must be 100% idempotent
    await store.applyBatch(batch);

    expect(store.tokens.size).toBe(1);
    expect(store.swaps.size).toBe(1);
    expect(store.candles.size).toBe(1);

    const swap = [...store.swaps.values()][0]!;
    expect(swap.trader).toBe(BUYER_1);
    expect(swap.referrer).toBe(REFERRER);
    expect(swap.isBuy).toBe(true);
    expect(swap.amountQuote).toBe('1000000000000000000'); // gross 1.0 HYPE (0.98 pool + 0.02 fee)
    expect(Number(swap.volumeUsd)).toBeCloseTo(25, 6);
    expect(swap.referrerFee).toBe('1000000000000000'); // 10/40 of 4e15 = 1e15

    const vaultKey = `${HANDLE_HASH}:${TOKEN}:${zeroAddress}`;
    const vault = store.xVaultBalances.get(vaultKey);
    expect(vault?.unclaimedAmount).toBe('8000000000000000');

    const arenaEpoch = store.dailyArenaEpochs.get(epoch.toString());
    expect(arenaEpoch?.potHype).toBe('600000000000000');

    const arenaToken = store.dailyArenaEntries.get(`${epoch.toString()}:token:${TOKEN}`);
    expect(arenaToken?.uniqueParticipants).toBe(1);
    expect(arenaToken?.feesHype).toBe('4000000000000000');
  });

  it('handles huge uint256 PotFunded epochs (2^200 and 25000) and rollbackFromBlock(0n) without overflow', async () => {
    const store = new InMemoryIndexerStore();
    const hugeEpoch = 2n ** 200n;
    const t0 = 1_700_000_000;

    await store.applyBatch({
      chainId: 99901,
      headBlock: 0n,
      finalizedBlock: 0n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 0n, blockHash: blockHash(1), parentHash: zeroHash, timestamp: t0 }],
      events: [
        {
          id: `${txHash(1)}:0`,
          kind: 'PotFunded',
          blockNumber: 0n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 0,
          address: ARENA,
          args: { epoch: hugeEpoch, funder: CREATOR, amount: 1n },
        },
        {
          id: `${txHash(1)}:1`,
          kind: 'PotFunded',
          blockNumber: 0n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 1,
          address: ARENA,
          args: { epoch: 25_000n, funder: CREATOR, amount: 1n },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const hugeRow = store.dailyArenaEpochs.get(hugeEpoch.toString());
    expect(hugeRow?.potHype).toBe('1');
    expect(hugeRow?.challengeWindowEnd).toBe(((hugeEpoch + 1n) * 86_400n + 900n).toString());
    expect(store.dailyArenaEpochs.get('25000')?.potHype).toBe('1');

    await store.rollbackFromBlock(0n);
    expect(await store.getState()).toBeNull();
    expect(store.dailyArenaEpochs.size).toBe(0);
    expect(store.blocks.size).toBe(0);
  });

  it('atomically rolls back swaps, candles, xVaults, arena entries/rollovers, dividends, and burns on reorg', async () => {
    const store = new InMemoryIndexerStore();
    const t0 = 1_700_000_040;
    const epoch = Math.floor(t0 / 86_400);
    const nextEpoch = epoch + 1;

    await store.applyBatch({
      chainId: 99901,
      headBlock: 100n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 100n, blockHash: blockHash(100), parentHash: blockHash(99), timestamp: t0 }],
      events: [
        {
          id: `${txHash(1)}:0`,
          kind: 'PoolRegistered',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 0,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            token: TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 2,
          },
        },
        {
          id: `${txHash(1)}:1`,
          kind: 'SocialFeeCredited',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 1,
          address: SOCIAL,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 500n },
        },
        {
          id: `${txHash(1)}:2`,
          kind: 'HypeSwapRecorded',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 2,
          address: ARENA,
          args: {
            epoch: BigInt(epoch),
            token: TOKEN,
            buyer: BUYER_1,
            referrer: zeroAddress,
            buyHypeVolume: 100_000_000_000_000_000n, // below 0.25 threshold
            protocolFeeHype: 100n,
            potContributionHype: 1000n,
            isCtoDayOne: false,
          },
        },
        {
          id: `${txHash(1)}:3`,
          kind: 'PoolSwap',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 3,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: BUYER_1,
            amount0: -1_000_000_000_000_000_000n,
            amount1: 1_000_000_000_000_000_000n,
            sqrtPriceX96: 1n << 96n,
            liquidity: 10n ** 20n,
            tick: 0,
            fee: 0,
          },
        },
      ],
      tokenMetadata: new Map([
        [POOL_ID, { poolId: POOL_ID, name: 'Gold Rush', symbol: 'GLDR', xHandleHash: HANDLE_HASH }],
      ]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    // Block 101 adds claim + threshold crossing + epoch finalization rollover + dividend + pour burn
    const tNextEpoch = nextEpoch * 86_400 + 950;
    await store.applyBatch({
      chainId: 99901,
      headBlock: 101n,
      finalizedBlock: 51n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 101n, blockHash: blockHash(101), parentHash: blockHash(100), timestamp: tNextEpoch }],
      events: [
        {
          id: `${txHash(2)}:0`,
          kind: 'PoolSwap',
          blockNumber: 101n,
          blockTimestamp: t0 + 10, // same candle bucket as block 100
          txHash: txHash(2),
          logIndex: 0,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: BUYER_1,
            amount0: -2_000_000_000_000_000_000n,
            amount1: 1_000_000_000_000_000_000n,
            sqrtPriceX96: (1n << 96n) * 2n,
            liquidity: 10n ** 20n,
            tick: 100,
            fee: 0,
          },
        },
        {
          id: `${txHash(2)}:1`,
          kind: 'HandleBound',
          blockNumber: 101n,
          blockTimestamp: tNextEpoch,
          txHash: txHash(2),
          logIndex: 1,
          address: SOCIAL,
          args: { handleHash: HANDLE_HASH, xUserId: 999n, wallet: CREATOR },
        },
        {
          id: `${txHash(2)}:2`,
          kind: 'SocialFeeClaimed',
          blockNumber: 101n,
          blockTimestamp: tNextEpoch,
          txHash: txHash(2),
          logIndex: 2,
          address: SOCIAL,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, recipient: CREATOR, amount: 500n },
        },
        {
          id: `${txHash(2)}:3`,
          kind: 'HypeSwapRecorded',
          blockNumber: 101n,
          blockTimestamp: tNextEpoch,
          txHash: txHash(2),
          logIndex: 3,
          address: ARENA,
          args: {
            epoch: BigInt(epoch),
            token: TOKEN,
            buyer: BUYER_1,
            referrer: zeroAddress,
            buyHypeVolume: 200_000_000_000_000_000n, // pushes BUYER_1 to 0.30 >= 0.25
            protocolFeeHype: 200n,
            potContributionHype: 500n,
            isCtoDayOne: false,
          },
        },
        {
          id: `${txHash(2)}:4`,
          kind: 'EpochFinalized',
          blockNumber: 101n,
          blockTimestamp: tNextEpoch,
          txHash: txHash(2),
          logIndex: 4,
          address: ARENA,
          args: {
            epoch: BigInt(epoch),
            winningToken: TOKEN,
            buybackAmount: 300n,
            referrerTotalAwarded: 0n,
            surplusRolledOver: 1200n,
          },
        },
        {
          id: `${txHash(2)}:5`,
          kind: 'DividendsDistributed',
          blockNumber: 101n,
          blockTimestamp: tNextEpoch,
          txHash: txHash(2),
          logIndex: 5,
          address: DIV_VAULT,
          args: {
            token: TOKEN,
            quoteAsset: zeroAddress,
            rewardAsset: ELYSIUM_ADDRESSES.USDC,
            quoteClip: 1_000_000_000_000_000_000n,
            rewardDistributed: 25_000_000n,
            accRewardPerShare: 10n ** 36n,
            isEmergency: false,
          },
        },
        {
          id: `${txHash(2)}:6`,
          kind: 'PourBuybackBurned',
          blockNumber: 101n,
          blockTimestamp: tNextEpoch,
          txHash: txHash(2),
          logIndex: 6,
          address: POUR_VAULT,
          args: {
            pourToken: TOKEN,
            poolId: POOL_ID,
            hypeSpent: 100n,
            pourBurned: 7_777n,
          },
        },
        {
          id: `${txHash(2)}:7`,
          kind: 'PoolFeeLowered',
          blockNumber: 101n,
          blockTimestamp: tNextEpoch,
          txHash: txHash(2),
          logIndex: 7,
          address: HOOK,
          args: { poolId: POOL_ID, previousFeeBps: 200, newFeeBps: 100 },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    // Verify block 101 state before rollback
    expect(store.candles.get(`${TOKEN}:${Math.floor(t0 / 60) * 60}`)?.trades).toBe(2);
    expect(store.dailyArenaEpochs.get(String(nextEpoch))?.potHype).toBe('1200');
    expect(store.tokens.get(TOKEN)?.totalFeeBps).toBe(100);
    expect(store.state?.totalPourBurned).toBe(7_777n);

    // Rollback block 101
    await store.rollbackFromBlock(101n);

    expect(store.state?.lastIndexedBlock).toBe(100n);
    expect(store.state?.lastIndexedHash).toBe(blockHash(100));
    expect(store.state?.totalPourBurned).toBe(0n);
    expect(store.swaps.size).toBe(1);
    expect(store.dividendConversions.size).toBe(0);

    // Candle restored to single block 100 swap
    const restoredCandle = store.candles.get(`${TOKEN}:${Math.floor(t0 / 60) * 60}`);
    expect(restoredCandle?.trades).toBe(1);
    expect(restoredCandle?.lastBlockNumber).toBe(100n);

    // Token restored to block 100 state
    const token = store.tokens.get(TOKEN);
    expect(token?.totalFeeBps).toBe(200);
    expect(token?.totalDividendsUsd).toBe('0');

    // X-vault restored: boundWallet cleared, unclaimed = 500, claimed = 0
    const vault = store.xVaultBalances.get(`${HANDLE_HASH}:${TOKEN}:${zeroAddress}`);
    expect(vault?.unclaimedAmount).toBe('500');
    expect(vault?.claimedAmount).toBe('0');
    expect(vault?.boundWallet).toBeNull();

    // Arena restored: epoch not finalized, unique buyers back to 0 (0.10 < 0.25), rollover epoch cleared
    const arenaEpoch = store.dailyArenaEpochs.get(String(epoch));
    expect(arenaEpoch?.finalized).toBe(false);
    expect(arenaEpoch?.potHype).toBe('1000');
    expect(store.dailyArenaEntries.get(`${epoch}:token:${TOKEN}`)?.uniqueParticipants).toBe(0);
    expect(store.dailyArenaEpochs.get(String(nextEpoch))).toBeUndefined();
    expect(zeroHash).toBeDefined();
  });

  it('evaluates DevBuyBypassUpdated, chronological PoolFeeLowered, and pre-PoolRegistered DividendTokenRegistered in order (C4)', async () => {
    const store = new InMemoryIndexerStore();
    const t0 = 1_700_000_000;
    const reward = ELYSIUM_ADDRESSES.USDC;

    await store.applyBatch({
      chainId: 99901,
      headBlock: 101n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      blocks: [
        { blockNumber: 100n, blockHash: blockHash(100), parentHash: blockHash(99), timestamp: t0 },
        { blockNumber: 101n, blockHash: blockHash(101), parentHash: blockHash(100), timestamp: t0 + 10 },
      ],
      events: [
        // LaunchFactory emits DividendTokenRegistered BEFORE PoolRegistered, then DevBuyBypassUpdated(true) -> Swap -> false
        {
          id: `${txHash(1)}:0`,
          kind: 'DividendTokenRegistered',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 0,
          address: DIV_VAULT,
          args: { token: TOKEN, quoteAsset: zeroAddress, rewardAsset: reward },
        },
        {
          id: `${txHash(1)}:1`,
          kind: 'PoolRegistered',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 1,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            token: TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 300,
            vaultMode: 0,
          },
        },
        {
          id: `${txHash(1)}:2`,
          kind: 'DevBuyBypassUpdated',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 2,
          address: HOOK,
          args: { poolId: POOL_ID, active: true },
        },
        {
          id: `${txHash(1)}:3`,
          kind: 'SwapFeeDeferred',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 3,
          address: HOOK,
          args: { poolId: POOL_ID, quoteAsset: zeroAddress, totalFee: 30_000_000_000_000_000n, referrer: zeroAddress },
        },
        {
          id: `${txHash(1)}:4`,
          kind: 'PoolSwap',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 4,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: CREATOR,
            amount0: -970_000_000_000_000_000n,
            amount1: 10_000_000n * 10n ** 18n,
            sqrtPriceX96: 1n << 96n,
            liquidity: 10n ** 22n,
            tick: 0,
            fee: 0,
          },
        },
        {
          id: `${txHash(1)}:5`,
          kind: 'DevBuyBypassUpdated',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 5,
          address: HOOK,
          args: { poolId: POOL_ID, active: false },
        },
        // Block 101 lowers fee from 300 -> 100 AFTER block 100's swap!
        {
          id: `${txHash(2)}:0`,
          kind: 'PoolFeeLowered',
          blockNumber: 101n,
          blockTimestamp: t0 + 10,
          txHash: txHash(2),
          logIndex: 0,
          address: HOOK,
          args: { poolId: POOL_ID, previousFeeBps: 300, newFeeBps: 100 },
        },
      ],
      tokenMetadata: new Map([
        [POOL_ID, { poolId: POOL_ID, name: 'Bypass Token', symbol: 'BYP', antiSniperEnabled: true }],
      ]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const token = store.tokens.get(TOKEN);
    expect(token?.dividendRewardAsset).toBe(reward);
    expect(token?.totalFeeBps).toBe(100);

    const devBuySwap = store.swaps.get(`${txHash(1)}:4`);
    expect(devBuySwap?.effectiveFeeBps).toBe(300); // NOT 9900 (devBuyBypass=true) and NOT 100 (block 101 PoolFeeLowered)!
  });

  it('frames multi-swap transactions so internal buybacks never steal a user swap fee, and shifts 5-slot TopReferrerProposed ranks (I2, I3)', async () => {
    const store = new InMemoryIndexerStore();
    const t0 = 1_700_000_000;
    const epoch = BigInt(Math.floor(t0 / 86_400));
    const ref2 = getAddress('0xdddddddddddddddddddddddddddddddddddddddd');

    await store.applyBatch({
      chainId: 99901,
      headBlock: 100n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 100n, blockHash: blockHash(100), parentHash: blockHash(99), timestamp: t0 }],
      events: [
        {
          id: `${txHash(1)}:0`,
          kind: 'PoolRegistered',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 0,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            token: TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 3,
          },
        },
        // Tx 2: zero-fee internal buyback PoolSwap (0) + TokenBuybackBurned (1), then user PoolSwap (4) with SwapFeeRouted (3) + HypeSwapRecorded (2)
        {
          id: `${txHash(2)}:0`,
          kind: 'PoolSwap',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(2),
          logIndex: 0,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: HOOK,
            amount0: -100_000_000_000_000_000n,
            amount1: 500n * 10n ** 18n,
            sqrtPriceX96: 1n << 96n,
            liquidity: 10n ** 22n,
            tick: 0,
            fee: 0,
          },
        },
        {
          id: `${txHash(2)}:1`,
          kind: 'TokenBuybackBurned',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(2),
          logIndex: 1,
          address: HOOK,
          args: {
            token: TOKEN,
            quoteAsset: zeroAddress,
            quoteSpent: 100_000_000_000_000_000n,
            tokenBurned: 500n * 10n ** 18n,
          },
        },
        {
          id: `${txHash(2)}:2`,
          kind: 'HypeSwapRecorded',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(2),
          logIndex: 2,
          address: ARENA,
          args: {
            epoch,
            token: TOKEN,
            buyer: BUYER_1,
            referrer: REFERRER,
            buyHypeVolume: 1_000_000_000_000_000_000n,
            protocolFeeHype: 4_000_000_000_000_000n,
            potContributionHype: 600_000_000_000_000n,
            isCtoDayOne: false,
          },
        },
        {
          id: `${txHash(2)}:3`,
          kind: 'SwapFeeRouted',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(2),
          logIndex: 3,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            quoteAsset: zeroAddress,
            totalFee: 20_000_000_000_000_000n,
            protocolFee: 4_000_000_000_000_000n,
            sniperExcess: 0n,
            creatorFee: 16_000_000_000_000_000n,
            referrer: REFERRER,
          },
        },
        {
          id: `${txHash(2)}:4`,
          kind: 'PoolSwap',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(2),
          logIndex: 4,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: CREATOR,
            amount0: -980_000_000_000_000_000n,
            amount1: 4_000n * 10n ** 18n,
            sqrtPriceX96: 1n << 96n,
            liquidity: 10n ** 22n,
            tick: 1,
            fee: 0,
          },
        },
        // TopReferrerProposed: REFERRER proposed at rank 0, then ref2 beats it and shifts REFERRER down to rank 1
        {
          id: `${txHash(3)}:0`,
          kind: 'TopReferrerProposed',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(3),
          logIndex: 0,
          address: ARENA,
          args: { epoch, referrer: REFERRER, score: 1000n, rank: 0n, proposer: CREATOR },
        },
        {
          id: `${txHash(3)}:1`,
          kind: 'TopReferrerProposed',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(3),
          logIndex: 1,
          address: ARENA,
          args: { epoch, referrer: ref2, score: 2000n, rank: 0n, proposer: CREATOR },
        },
      ],
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'Framed', symbol: 'FRM' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const internalSwap = store.swaps.get(`${txHash(2)}:0`);
    const userSwap = store.swaps.get(`${txHash(2)}:4`);
    expect(internalSwap?.protocolFee).toBe('0');
    expect(internalSwap?.referrer).toBeNull();
    expect(internalSwap?.trader).toBe(HOOK);

    expect(userSwap?.protocolFee).toBe('4000000000000000');
    expect(userSwap?.referrer).toBe(REFERRER);
    expect(userSwap?.trader).toBe(BUYER_1);

    // ref2 took rank 0 and shifted REFERRER cleanly to rank 1 (no duplicate rank 0!)
    expect(store.dailyArenaEntries.get(`${epoch.toString()}:referrer:${ref2}`)?.proposedRank).toBe(0);
    expect(store.dailyArenaEntries.get(`${epoch.toString()}:referrer:${REFERRER}`)?.proposedRank).toBe(1);
  });

  it('resets firstAccruedAt and expiresAt on ExpiredSocialFeeSwept so the next tranche gets a fresh 60-day window (H11)', async () => {
    const store = new InMemoryIndexerStore();
    const t0 = 1_700_000_000;
    const tSweep = t0 + 60 * 86_400;
    const tTranche2 = tSweep + 5 * 86_400;

    await store.applyBatch({
      chainId: 99901,
      headBlock: 102n,
      finalizedBlock: 100n,
      freshnessState: 'live',
      blocks: [
        { blockNumber: 100n, blockHash: blockHash(100), parentHash: blockHash(99), timestamp: t0 },
        { blockNumber: 101n, blockHash: blockHash(101), parentHash: blockHash(100), timestamp: tSweep },
        { blockNumber: 102n, blockHash: blockHash(102), parentHash: blockHash(101), timestamp: tTranche2 },
      ],
      events: [
        {
          id: `${txHash(1)}:0`,
          kind: 'SocialFeeCredited',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 0,
          address: SOCIAL,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 1_000n },
        },
        {
          id: `${txHash(2)}:0`,
          kind: 'ExpiredSocialFeeSwept',
          blockNumber: 101n,
          blockTimestamp: tSweep,
          txHash: txHash(2),
          logIndex: 0,
          address: SOCIAL,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 1_000n },
        },
        {
          id: `${txHash(3)}:0`,
          kind: 'SocialFeeCredited',
          blockNumber: 102n,
          blockTimestamp: tTranche2,
          txHash: txHash(3),
          logIndex: 0,
          address: SOCIAL,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 2_500n },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const row = store.xVaultBalances.get(`${HANDLE_HASH}:${TOKEN}:${zeroAddress}`);
    expect(row?.unclaimedAmount).toBe('2500');
    expect(row?.expiredBurnedAmount).toBe('1000');
    expect(row?.firstAccruedAt).toBe(tTranche2);
    expect(row?.expiresAt).toBe(tTranche2 + 60 * 86_400);
  });

  it('preserves existing xHandle across x_vault_balances rewrites and computes initial PoolInitialized spot price (BK-M7, BK-L1)', async () => {
    const store = new InMemoryIndexerStore();
    const t0 = 1_700_000_040;
    const q96 = 1n << 96n;
    // TOKEN > zeroAddress => tokenIsCurrency0 = false => priceQuote = Q192 / sqrtPriceX96^2
    // Choose sqrtPriceX96 = 100 * 2^96 => priceQuote = 1 / 10,000 = 0.0001 HYPE per token
    const initSqrtPrice = q96 * 100n;

    await store.applyBatch({
      chainId: 99901,
      headBlock: 100n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 100n, blockHash: blockHash(100), parentHash: blockHash(99), timestamp: t0 }],
      events: [
        {
          id: `${txHash(1)}:0`,
          kind: 'PoolRegistered',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 0,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            token: TOKEN,
            quoteAsset: zeroAddress,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 1,
          },
        },
        {
          id: `${txHash(1)}:1`,
          kind: 'PoolInitialized',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 1,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            currency0: zeroAddress,
            currency1: TOKEN,
            fee: 0,
            tickSpacing: 200,
            hooks: HOOK,
            sqrtPriceX96: initSqrtPrice,
            tick: 92108,
          },
        },
        {
          id: `${txHash(1)}:2`,
          kind: 'SocialFeeCredited',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 2,
          address: SOCIAL,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 1_000n },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    // BK-L1: initial spot price & market cap are populated immediately on PoolInitialized with zero swaps
    const token = store.tokens.get(TOKEN)!;
    expect(token.priceQuote).toBe('0.0001');
    expect(token.priceUsd).toBe('0.0025'); // 0.0001 HYPE * $25
    expect(token.marketCapUsd).toBe('2500000'); // 0.0025 * 1e9 FIXED_SUPPLY

    // Simulate resolved plaintext xHandle stored on x_vault_balances before a subsequent social event arrives
    const vaultKey = `${HANDLE_HASH}:${TOKEN}:${zeroAddress}`;
    store.xVaultBalances.get(vaultKey)!.xHandle = 'kol_alpha';

    await store.applyBatch({
      chainId: 99901,
      headBlock: 101n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      blocks: [{ blockNumber: 101n, blockHash: blockHash(101), parentHash: blockHash(100), timestamp: t0 + 10 }],
      events: [
        {
          id: `${txHash(2)}:0`,
          kind: 'SocialFeeCredited',
          blockNumber: 101n,
          blockTimestamp: t0 + 10,
          txHash: txHash(2),
          logIndex: 0,
          address: SOCIAL,
          args: { token: TOKEN, handleHash: HANDLE_HASH, quoteAsset: zeroAddress, amount: 2_000n },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    // BK-M7: existing xHandle survives rewrite and rollback!
    expect(store.xVaultBalances.get(vaultKey)?.unclaimedAmount).toBe('3000');
    expect(store.xVaultBalances.get(vaultKey)?.xHandle).toBe('kol_alpha');

    await store.rollbackFromBlock(101n);
    expect(store.xVaultBalances.get(vaultKey)?.unclaimedAmount).toBe('1000');
    expect(store.xVaultBalances.get(vaultKey)?.xHandle).toBe('kol_alpha');
  });

  it('reduces AssetSwapRecorded and ArenaAssetConverted into daily_arena_entries & potHype, attributes buyer on direct non-HYPE swaps, and preserves PoolInitialized price on swap rollback', async () => {
    const store = new InMemoryIndexerStore();
    const t0 = 1_750_000_000;
    const epoch = BigInt(Math.floor(t0 / 86_400));
    const usdc = ELYSIUM_ADDRESSES.USDC;
    const router = getAddress('0x0000000000000000000000000000000000001234');
    const initSqrtPrice = (1n << 96n) * 100n;

    // Block 100: launch USDC-quoted token with PoolInitialized
    await store.applyBatch({
      chainId: 99901,
      headBlock: 100n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      hypeUsdPrice: '25',
      blocks: [{ blockNumber: 100n, blockHash: blockHash(100), parentHash: blockHash(99), timestamp: t0 }],
      events: [
        {
          id: `${txHash(1)}:0`,
          kind: 'PoolRegistered',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 0,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            token: TOKEN,
            quoteAsset: usdc,
            creator: CREATOR,
            totalFeeBps: 200,
            vaultMode: 0,
          },
        },
        {
          id: `${txHash(1)}:1`,
          kind: 'PoolInitialized',
          blockNumber: 100n,
          blockTimestamp: t0,
          txHash: txHash(1),
          logIndex: 1,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            currency0: usdc,
            currency1: TOKEN,
            fee: 0,
            tickSpacing: 200,
            hooks: HOOK,
            sqrtPriceX96: initSqrtPrice,
            tick: 0,
          },
        },
      ],
      tokenMetadata: new Map([[POOL_ID, { poolId: POOL_ID, name: 'Content Coin', symbol: 'CONTENT' }]]),
      quoteUsdPrices: QUOTE_PRICES,
    });

    const initialPriceQuote = store.tokens.get(TOKEN)!.priceQuote;
    expect(initialPriceQuote).not.toBe('0');

    // Block 101: 16 qualifying buyers swap USDC-quoted token (before any ArenaAssetConverted lands!)
    const buyers = Array.from({ length: 16 }, (_, idx) =>
      getAddress(`0x${(idx + 1).toString(16).padStart(40, '0')}`),
    );
    const refAddr = getAddress('0x6666666666666666666666666666666666666666');
    const swapEvents: DecodedPourEvent[] = [];
    for (let idx = 0; idx < buyers.length; idx += 1) {
      const b = buyers[idx]!;
      const tx = txHash(10 + idx);
      const baseLog = idx * 3;
      swapEvents.push(
        {
          id: `${tx}:${baseLog}`,
          kind: 'SwapFeeRouted',
          blockNumber: 101n,
          blockTimestamp: t0 + 10 + idx,
          txHash: tx,
          logIndex: baseLog,
          address: HOOK,
          args: {
            poolId: POOL_ID,
            quoteAsset: usdc,
            totalFee: 6_250_000n,
            protocolFee: 1_562_500n, // 1.5625 USDC (6 decimals) x 16 = 25 USDC
            sniperExcess: 0n,
            creatorFee: 4_687_500n,
            referrer: refAddr,
          },
        },
        {
          id: `${tx}:${baseLog + 1}`,
          kind: 'AssetSwapRecorded',
          blockNumber: 101n,
          blockTimestamp: t0 + 10 + idx,
          txHash: tx,
          logIndex: baseLog + 1,
          address: ARENA,
          args: {
            epoch,
            asset: usdc,
            token: TOKEN,
            buyer: b,
            referrer: refAddr,
            buyQuoteVolume: 1_000_000_000n, // 1000 USDC
            buyHypeVolume: MIN_BUYER_THRESHOLD, // qualifies buyer
            protocolFeeAsset: 1_562_500n, // 1.5625 USDC x 16 = 25 USDC
            potContributionAsset: 312_500n, // 0.3125 USDC x 16 = 5 USDC
            isCtoDayOne: false,
          },
        },
        {
          id: `${tx}:${baseLog + 2}`,
          kind: 'PoolSwap',
          blockNumber: 101n,
          blockTimestamp: t0 + 10 + idx,
          txHash: tx,
          logIndex: baseLog + 2,
          address: POOL_MGR,
          args: {
            id: POOL_ID,
            sender: router,
            amount0: -980_000_000n,
            amount1: 10_000n * 10n ** 18n,
            sqrtPriceX96: initSqrtPrice * 2n,
            liquidity: 10n ** 22n,
            tick: 100,
            fee: 0,
          },
        },
      );
    }

    await store.applyBatch({
      chainId: 99901,
      headBlock: 101n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      hypeUsdPrice: '25',
      blocks: [{ blockNumber: 101n, blockHash: blockHash(101), parentHash: blockHash(100), timestamp: t0 + 20 }],
      events: swapEvents,
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    // Direct non-HYPE swap attributed trader from AssetSwapRecorded.buyer (not PoolManager router sender!)
    expect(store.swaps.get(`${txHash(10)}:2`)?.trader).toBe(buyers[0]);
    expect(store.swaps.get(`${txHash(10)}:2`)?.referrer).toBe(refAddr);

    // Pre-conversion: potHype is still 0, but daily_arena_entries ALREADY exist with estimated HYPE fees (25 USDC / $25 = 1 HYPE)!
    expect(store.dailyArenaEpochs.get(String(epoch))?.potHype).toBe('0');
    const preTokenEntry = store.dailyArenaEntries.get(`${epoch}:token:${TOKEN}`);
    const preRefEntry = store.dailyArenaEntries.get(`${epoch}:referrer:${refAddr}`);
    expect(preTokenEntry?.uniqueParticipants).toBe(16);
    expect(preTokenEntry?.feesHype).toBe('1000000000000000000'); // 25 USDC / $25 = 1 HYPE
    expect(preTokenEntry?.score).toBe('4000000000000000000'); // 1 HYPE * sqrt(16)
    expect(preRefEntry?.uniqueParticipants).toBe(16);
    expect(preRefEntry?.feesHype).toBe('1000000000000000000');

    // Block 102: ArenaAssetConverted lands (5 USDC pot converted -> 0.25 HYPE, i.e., 20 USDC/HYPE realized rate!)
    await store.applyBatch({
      chainId: 99901,
      headBlock: 102n,
      finalizedBlock: 50n,
      freshnessState: 'live',
      hypeUsdPrice: '25',
      blocks: [{ blockNumber: 102n, blockHash: blockHash(102), parentHash: blockHash(101), timestamp: t0 + 30 }],
      events: [
        {
          id: `${txHash(20)}:0`,
          kind: 'ArenaAssetConverted',
          blockNumber: 102n,
          blockTimestamp: t0 + 30,
          txHash: txHash(20),
          logIndex: 0,
          address: ARENA,
          args: {
            epoch,
            asset: usdc,
            assetIn: 5_000_000n, // 5 USDC
            hypeOut: 250_000_000_000_000_000n, // 0.25 HYPE
            minHypeOut: 200_000_000_000_000_000n,
            isEmergency: false,
          },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: QUOTE_PRICES,
    });

    // Post-conversion: potHype += 0.25 HYPE and effective fees match exact on-chain formula: 25 USDC * 0.25 / 5 = 1.25 HYPE
    expect(store.dailyArenaEpochs.get(String(epoch))?.potHype).toBe('250000000000000000');
    const postTokenEntry = store.dailyArenaEntries.get(`${epoch}:token:${TOKEN}`);
    const postRefEntry = store.dailyArenaEntries.get(`${epoch}:referrer:${refAddr}`);
    expect(postTokenEntry?.feesHype).toBe('1250000000000000000');
    expect(postRefEntry?.feesHype).toBe('1250000000000000000');
    expect(store.dailyArenaEpochs.get(String(epoch))?.leadingToken).toBe(TOKEN);

    // Roll back swaps & conversion to block 100: priceQuote must fall back to PoolInitialized sqrtPriceX96, NOT '0'!
    await store.rollbackFromBlock(101n);
    expect(store.swaps.size).toBe(0);
    expect(store.tokens.get(TOKEN)?.priceQuote).toBe(initialPriceQuote);
    expect(store.tokens.get(TOKEN)?.priceUsd).not.toBe('0');
    expect(store.tokens.get(TOKEN)?.marketCapUsd).not.toBe('0');
  });
});
