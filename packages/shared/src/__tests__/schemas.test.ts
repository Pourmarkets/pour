import { describe, expect, it } from 'vitest';
import {
  ArenaLeaderboardSchema,
  Candle1mSchema,
  CanonicalStatsSchema,
  CursorPageQuerySchema,
  CursorPageSchema,
  TokenFilterSchema,
  TokenSortSchema,
  TokenSummarySchema,
  UnclaimedXVaultSchema,
  createCursorPageSchema,
} from '../schemas.js';

describe('POUR canonical Zod API & KPI schemas', () => {
  const tokenAddr = '0x100000000000000000000000000000000000901d';
  const zeroAddr = '0x0000000000000000000000000000000000000000';
  const bytes32 = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

  it('validates CanonicalStatsSchema and rejects missing or malformed KPI fields', () => {
    const valid = {
      dailyPotUsd: '14250.75',
      dailyPotHype: '250000000000000000000',
      totalUnclaimedXUsd: '9820.10',
      totalDividendsPaidUsd: '51200.00',
      totalPourBurned: '1250000.5',
      totalLaunches: 42,
      totalVolume24hUsd: '310450.25',
      freshnessState: 'live',
      indexedBlock: 12_345_678,
    };

    expect(CanonicalStatsSchema.parse(valid)).toEqual(valid);
    expect(() => CanonicalStatsSchema.parse({ ...valid, totalLaunches: -1 })).toThrow();
    expect(() => CanonicalStatsSchema.parse({ ...valid, freshnessState: 'offline' })).toThrow();
    expect(() => CanonicalStatsSchema.parse({ ...valid, dailyPotUsd: 'not-a-number' })).toThrow();
  });

  it('validates TokenFilterSchema, TokenSortSchema, and rejects unknown values', () => {
    const validFilters = ['all', 'gold', 'silver', 'spacex', 'nvda', 'tsla', 'khype', 'kntq', 'x-claimable', 'cto'] as const;
    for (const filter of validFilters) {
      expect(TokenFilterSchema.parse(filter)).toBe(filter);
    }
    expect(() => TokenFilterSchema.parse('doge')).toThrow();

    expect(TokenSortSchema.parse('trending')).toBe('trending');
    expect(() => TokenSortSchema.parse('randomSort')).toThrow();
  });

  it('validates cursor pagination schemas and rejects malformed cursors or out-of-bounds limits', () => {
    expect(CursorPageQuerySchema.parse({ cursor: '100_0xabc', limit: '25' })).toEqual({
      cursor: '100_0xabc',
      limit: 25,
    });
    expect(CursorPageQuerySchema.parse({})).toEqual({ limit: 24 });

    expect(() => CursorPageQuerySchema.parse({ cursor: '', limit: 20 })).toThrow();
    expect(() => CursorPageQuerySchema.parse({ cursor: 'bad cursor; DROP', limit: 20 })).toThrow();
    expect(() => CursorPageQuerySchema.parse({ limit: 0 })).toThrow();
    expect(() => CursorPageQuerySchema.parse({ limit: 101 })).toThrow();

    const page = CursorPageSchema.parse({ nextCursor: 'next_123', hasMore: true, limit: 24 });
    expect(page.hasMore).toBe(true);
    expect(() => CursorPageSchema.parse({ nextCursor: 'invalid spaces', hasMore: true, limit: 24 })).toThrow();
  });

  it('validates TokenSummarySchema, Candle1mSchema, ArenaLeaderboardSchema, and UnclaimedXVaultSchema', () => {
    const tokenSummary = {
      address: tokenAddr,
      poolId: bytes32,
      name: 'Gold Bullion',
      symbol: 'GOLD',
      creator: '0x2000000000000000000000000000000000000002',
      quoteAsset: zeroAddr,
      vaultMode: 0,
      dividendRewardAsset: '0x11265018bF2d5a99fb71EFaE73aD670203C1dF44',
      xHandleHash: bytes32,
      xHandle: null,
      isCto: false,
      ctoOriginAddress: null,
      totalFeeBps: 200,
      feeLocked: false,
      antiSniperEnabled: true,
      launchedAt: 1_700_000_000,
      priceUsd: '0.00125',
      marketCapUsd: '1250000',
      volume24hUsd: '85000',
      totalDividendsUsd: '1420',
      imageUrl: `/v1/tokens/${tokenAddr}/image`,
    };
    expect(TokenSummarySchema.parse(tokenSummary)).toEqual(tokenSummary);
    expect(TokenSummarySchema.parse({ ...tokenSummary, vaultMode: 5 }).vaultMode).toBe(5);
    expect(() => TokenSummarySchema.parse({ ...tokenSummary, vaultMode: 6 })).toThrow();

    // Reject inline base64 images inside SSR/list summary payloads (including leading whitespace bypasses)
    expect(() =>
      TokenSummarySchema.parse({
        ...tokenSummary,
        imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
      }),
    ).toThrow();
    expect(() =>
      TokenSummarySchema.parse({
        ...tokenSummary,
        imageUrl: '   Data:text/html,<script>alert(1)</script>',
      }),
    ).toThrow();
    expect(() =>
      TokenSummarySchema.parse({
        ...tokenSummary,
        imageUrl: '   ',
      }),
    ).toThrow();
    expect(
      TokenSummarySchema.parse({
        ...tokenSummary,
        imageUrl: `  /v1/tokens/${tokenAddr}/image  `,
      }).imageUrl,
    ).toBe(`/v1/tokens/${tokenAddr}/image`);

    const pagedTokens = createCursorPageSchema(TokenSummarySchema).parse({
      items: [tokenSummary],
      nextCursor: null,
      hasMore: false,
      limit: 24,
    });
    expect(pagedTokens.items).toHaveLength(1);

    expect(
      Candle1mSchema.parse({
        bucket: 1_700_000_040,
        open: '1.0',
        high: '1.2',
        low: '0.9',
        close: '1.1',
        volumeQuote: '50',
        volumeUsd: '2500',
        trades: 12,
      }).trades,
    ).toBe(12);

    expect(
      ArenaLeaderboardSchema.parse({
        epoch: 19675,
        epochEnd: 1_700_092_800,
        challengeWindowEnd: 1_700_093_700,
        potHype: '100000000000000000000',
        potUsd: '4500.00',
        finalized: false,
        leadingToken: tokenAddr,
        leadingTokenScore: '40000000000000000000',
        tokens: [],
        referrers: [],
      }).epoch,
    ).toBe(19675);

    expect(
      UnclaimedXVaultSchema.parse({
        handleHash: bytes32,
        xHandle: 'pourmarkets',
        boundWallet: null,
        boundXUserId: null,
        token: tokenAddr,
        tokenSymbol: 'GOLD',
        quoteAsset: zeroAddr,
        unclaimedAmount: '5000000000000000000',
        unclaimedUsd: '225.00',
        firstAccruedAt: 1_700_000_000,
        expiresAt: 1_705_184_000,
        expired: false,
      }).xHandle,
    ).toBe('pourmarkets');
  });
});
