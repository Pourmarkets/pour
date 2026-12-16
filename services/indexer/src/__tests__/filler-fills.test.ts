import { ELYSIUM_ADDRESSES, HARD_ASSET_FILLER_ABI } from '@pour/shared';
import { type Address, type Hex, encodeEventTopics, encodeAbiParameters, zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { type DecoderContracts, decodePourLog, getWatchedAddresses } from '../decoder.js';
import { InMemoryIndexerStore } from '../store.js';

const FILLER_ADDR: Address = '0x1111111111111111111111111111111111111111';
const CONTRACTS: DecoderContracts = {
  launchFactory: '0x2222222222222222222222222222222222222222',
  launchHook: '0x3333333333333333333333333333333333333333',
  dividendVault: '0x4444444444444444444444444444444444444444',
  socialFeeVault: '0x5555555555555555555555555555555555555555',
  referralVault: '0x6666666666666666666666666666666666666666',
  dailyArena: '0x7777777777777777777777777777777777777777',
  pourBuybackVault: '0x8888888888888888888888888888888888888888',
  poolManager: ELYSIUM_ADDRESSES.PoolManager,
  hardAssetFiller: FILLER_ADDR,
};

const h = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;

describe('HardAssetFiller.Filled indexing', () => {
  it('watches hardAssetFiller when configured and decodes Filled events', () => {
    const watched = getWatchedAddresses(CONTRACTS);
    expect(watched).toContain(FILLER_ADDR);

    const topics = encodeEventTopics({
      abi: HARD_ASSET_FILLER_ABI,
      eventName: 'Filled',
      args: {
        quoteAsset: zeroAddress,
        rewardAsset: ELYSIUM_ADDRESSES.EQTSLA,
      },
    }) as Hex[];
    const data = encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }],
      [1_000_000_000_000_000_000n, 16_964_882n],
    );

    const decoded = decodePourLog(
      {
        address: FILLER_ADDR,
        topics,
        data,
        blockNumber: 100n,
        blockHash: h(100),
        transactionHash: h(1),
        logIndex: 4,
      },
      CONTRACTS,
      1_750_000_000,
    );

    expect(decoded).not.toBeNull();
    expect(decoded?.kind).toBe('FillerFilled');
    if (decoded?.kind === 'FillerFilled') {
      expect(decoded.args.quoteAsset).toBe(zeroAddress);
      expect(decoded.args.rewardAsset).toBe(ELYSIUM_ADDRESSES.EQTSLA);
      expect(decoded.args.quoteIn).toBe(1_000_000_000_000_000_000n);
      expect(decoded.args.rewardOut).toBe(16_964_882n);
    }
  });

  it('persists filler fills, marks paired dividend conversions as viaFiller, and rolls back on reorg', async () => {
    const store = new InMemoryIndexerStore();
    const token: Address = '0x999999999999999999999999999999999999901d';

    await store.applyBatch({
      chainId: 99901,
      headBlock: 101n,
      finalizedBlock: 99n,
      freshnessState: 'live',
      blocks: [
        { blockNumber: 100n, blockHash: h(100), parentHash: h(99), timestamp: 1_750_000_000 },
        { blockNumber: 101n, blockHash: h(101), parentHash: h(100), timestamp: 1_750_000_010 },
      ],
      events: [
        {
          id: `${h(1)}:1`,
          kind: 'FillerFilled',
          blockNumber: 100n,
          blockTimestamp: 1_750_000_000,
          txHash: h(1),
          logIndex: 1,
          address: FILLER_ADDR,
          args: {
            quoteAsset: zeroAddress,
            rewardAsset: ELYSIUM_ADDRESSES.UBTC,
            quoteIn: 2_000_000_000_000_000_000n,
            rewardOut: 277_000n,
          },
        },
        {
          id: `${h(1)}:2`,
          kind: 'DividendsDistributed',
          blockNumber: 100n,
          blockTimestamp: 1_750_000_000,
          txHash: h(1),
          logIndex: 2,
          address: CONTRACTS.dividendVault,
          args: {
            token,
            quoteAsset: zeroAddress,
            rewardAsset: ELYSIUM_ADDRESSES.UBTC,
            quoteClip: 2_000_000_000_000_000_000n,
            rewardDistributed: 277_000n,
            accRewardPerShare: 100n,
            isEmergency: false,
          },
        },
        {
          id: `${h(2)}:0`,
          kind: 'FillerFilled',
          blockNumber: 101n,
          blockTimestamp: 1_750_000_010,
          txHash: h(2),
          logIndex: 0,
          address: FILLER_ADDR,
          args: {
            quoteAsset: ELYSIUM_ADDRESSES.USDC,
            rewardAsset: ELYSIUM_ADDRESSES.UBTC,
            quoteIn: 10_000_000n,
            rewardOut: 22_000n,
          },
        },
      ],
      tokenMetadata: new Map(),
      quoteUsdPrices: new Map([[zeroAddress, '62']]),
    });

    expect(store.fillerFills.size).toBe(2);
    expect(store.dividendConversions.get(`${h(1)}:2`)?.viaFiller).toBe(true);

    await store.rollbackFromBlock(101n);
    expect(store.fillerFills.size).toBe(1);
    expect(store.fillerFills.has(`${h(1)}:1`)).toBe(true);
    expect(store.fillerFills.has(`${h(2)}:0`)).toBe(false);
  });
});
