import { describe, expect, it } from 'vitest';
import { getAddress } from 'viem';
import {
  addDecimals,
  bucketTimestamp1m,
  buildCandlesFromSwaps,
  compareDecimals,
  computeSwapPriceQuote,
  formatDecimalFromBigInt,
  mergeCandle,
  multiplyDecimals,
  rebuildCandlesForBuckets,
  type CandleSwapInput,
} from '../candles.js';

const TOKEN_A = getAddress('0x111111111111111111111111111111111111901d');
const TOKEN_B = getAddress('0x222222222222222222222222222222222222901d');

describe('1m OHLCV candle builder and exact decimal math', () => {
  it('floors timestamps to exact 60s UTC buckets', () => {
    expect(bucketTimestamp1m(1_700_000_000)).toBe(1_699_999_980);
    expect(bucketTimestamp1m(1_700_000_040)).toBe(1_700_000_040);
    expect(bucketTimestamp1m(1_700_000_099)).toBe(1_700_000_040);
    expect(() => bucketTimestamp1m(-1)).toThrow(RangeError);
  });

  it('splits a 500-block multi-minute range across separate 1m buckets using each swap timestamp', () => {
    const swaps: CandleSwapInput[] = [
      // Minute 1700000040 (block 100..250)
      {
        tokenAddress: TOKEN_A,
        blockNumber: 100n,
        blockTimestamp: 1_700_000_045,
        logIndex: 3,
        priceUsd: '0.0010',
        volumeQuote: '1.5',
        volumeUsd: '37.5',
      },
      {
        tokenAddress: TOKEN_A,
        blockNumber: 250n,
        blockTimestamp: 1_700_000_098,
        logIndex: 1,
        priceUsd: '0.0015',
        volumeQuote: '2.0',
        volumeUsd: '50',
      },
      // Minute 1700000100 (block 400..599 — same batch, later minute)
      {
        tokenAddress: TOKEN_A,
        blockNumber: 400n,
        blockTimestamp: 1_700_000_102,
        logIndex: 0,
        priceUsd: '0.0012',
        volumeQuote: '0.5',
        volumeUsd: '12.5',
      },
    ];

    const candles = buildCandlesFromSwaps(swaps);
    expect(candles).toHaveLength(2);
    expect(candles[0]).toEqual({
      tokenAddress: TOKEN_A,
      bucket: 1_700_000_040,
      open: '0.001',
      high: '0.0015',
      low: '0.001',
      close: '0.0015',
      volumeQuote: '3.5',
      volumeUsd: '87.5',
      trades: 2,
      lastBlockNumber: 250n,
    });
    expect(candles[1]).toEqual({
      tokenAddress: TOKEN_A,
      bucket: 1_700_000_100,
      open: '0.0012',
      high: '0.0012',
      low: '0.0012',
      close: '0.0012',
      volumeQuote: '0.5',
      volumeUsd: '12.5',
      trades: 1,
      lastBlockNumber: 400n,
    });
  });

  it('sorts out-of-order swaps within a bucket by (blockNumber, logIndex) for open and close', () => {
    const swaps: CandleSwapInput[] = [
      {
        tokenAddress: TOKEN_B,
        blockNumber: 52n,
        blockTimestamp: 1_700_000_080,
        logIndex: 1,
        priceUsd: '0.25',
        volumeQuote: '1',
        volumeUsd: '25',
      },
      {
        tokenAddress: TOKEN_B,
        blockNumber: 50n,
        blockTimestamp: 1_700_000_050,
        logIndex: 8,
        priceUsd: '0.40',
        volumeQuote: '2',
        volumeUsd: '50',
      },
      {
        tokenAddress: TOKEN_B,
        blockNumber: 50n,
        blockTimestamp: 1_700_000_050,
        logIndex: 2,
        priceUsd: '0.10',
        volumeQuote: '3',
        volumeUsd: '75',
      },
    ];

    const [candle] = buildCandlesFromSwaps(swaps);
    expect(candle?.open).toBe('0.1'); // block 50, logIndex 2
    expect(candle?.high).toBe('0.4');
    expect(candle?.low).toBe('0.1');
    expect(candle?.close).toBe('0.25'); // block 52, logIndex 1
    expect(candle?.trades).toBe(3);
    expect(candle?.lastBlockNumber).toBe(52n);
  });

  it('maintains exact 18-decimal precision without floating-point drift', () => {
    expect(addDecimals('0.1', '0.2')).toBe('0.3');
    expect(addDecimals('100000000.000000000000000001', '0.000000000000000002')).toBe(
      '100000000.000000000000000003',
    );
    expect(compareDecimals('0.000000000000000009', '0.000000000000000010')).toBe(-1);
    expect(multiplyDecimals('0.000025', '1000000000')).toBe('25000');
    expect(formatDecimalFromBigInt(1_500_000_000_000_000_001n, 18)).toBe('1.500000000000000001');

    // Verify sqrtPriceX96 exact conversion for both tokenIsCurrency0=true and false
    const q96 = 1n << 96n;
    const priceToken0 = computeSwapPriceQuote({
      sqrtPriceX96: q96,
      amountToken: 10n ** 18n,
      amountQuote: 10n ** 18n,
      tokenIsCurrency0: true,
      quoteDecimals: 18,
    });
    expect(priceToken0).toBe('1');

    // If quote is currency0 (HYPE 18d) and token is currency1 (18d), sqrt(token/quote) = 100 -> price = 0.0001 HYPE
    const priceToken1 = computeSwapPriceQuote({
      sqrtPriceX96: q96 * 100n,
      amountToken: 10_000n * 10n ** 18n,
      amountQuote: 10n ** 18n,
      tokenIsCurrency0: false,
      quoteDecimals: 18,
    });
    expect(priceToken1).toBe('0.0001');
  });

  it('merges sequential bucket candles and rebuilds buckets cleanly after reorg truncation', () => {
    const first = buildCandlesFromSwaps([
      {
        tokenAddress: TOKEN_A,
        blockNumber: 10n,
        blockTimestamp: 1_700_000_045,
        logIndex: 0,
        priceUsd: '1.0',
        volumeQuote: '0.1',
        volumeUsd: '2.5',
      },
    ])[0]!;
    const second = buildCandlesFromSwaps([
      {
        tokenAddress: TOKEN_A,
        blockNumber: 11n,
        blockTimestamp: 1_700_000_055,
        logIndex: 1,
        priceUsd: '1.8',
        volumeQuote: '0.2',
        volumeUsd: '5.0',
      },
    ])[0]!;

    const merged = mergeCandle(first, second);
    expect(merged.open).toBe('1');
    expect(merged.high).toBe('1.8');
    expect(merged.low).toBe('1');
    expect(merged.close).toBe('1.8');
    expect(merged.volumeQuote).toBe('0.3');
    expect(merged.volumeUsd).toBe('7.5');
    expect(merged.trades).toBe(2);
    expect(merged.lastBlockNumber).toBe(11n);

    // Reorg drops block 11 swap, leaving only block 10 swap
    const rebuilt = rebuildCandlesForBuckets([
      {
        tokenAddress: TOKEN_A,
        blockNumber: 10n,
        blockTimestamp: 1_700_000_045,
        logIndex: 0,
        priceUsd: '1.0',
        volumeQuote: '0.1',
        volumeUsd: '2.5',
      },
    ]);
    expect(rebuilt).toEqual([first]);
  });
});
