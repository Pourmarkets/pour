import {
  ArenaLeaderboardSchema,
  Candle1mSchema,
  CanonicalStatsSchema,
  TokenSummarySchema,
  UnclaimedXVaultSchema,
  computeArenaPayouts,
  hasVanitySuffix,
} from '@pour/shared';
import { getAddress, zeroAddress } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { ApiClientError, createApiClient } from '@/lib/api';
import {
  PREVIEW_TOKENS,
  getPreviewArenaLeaderboard,
  getPreviewSaltStats,
  getPreviewStats,
  getPreviewTokenCandles,
  getPreviewTokenDetail,
  listPreviewTokens,
  listPreviewUnclaimedXVaults,
} from './fixtures/previewData';

const VALID_CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const VALID_RECIPIENT = getAddress('0x6666666666666666666666666666666666666666');

describe('Zod-validated previewData fixtures and query parity', () => {
  it('validates all preview stats, tokens, candles, arena, and X vaults against @pour/shared schemas with zero data: URIs', () => {
    const stats = CanonicalStatsSchema.parse(getPreviewStats());
    expect(stats.totalLaunches).toBeGreaterThanOrEqual(PREVIEW_TOKENS.length);

    expect(PREVIEW_TOKENS.length).toBeGreaterThanOrEqual(8);
    for (const rawToken of PREVIEW_TOKENS) {
      const token = TokenSummarySchema.parse(rawToken);
      expect(hasVanitySuffix(getAddress(token.address))).toBe(true);
      expect(token.imageUrl).toBeNull();

      const detail = getPreviewTokenDetail(token.address);
      expect(detail).not.toBeNull();
      expect(detail?.recentSwaps.length).toBeGreaterThan(0);
      expect(detail?.recentConversions.length).toBeGreaterThan(0);

      const candleResult = getPreviewTokenCandles(token.address, { limit: 60 });
      expect(candleResult).not.toBeNull();
      expect(candleResult?.candles.length).toBeGreaterThanOrEqual(12);
      for (const c of candleResult?.candles ?? []) {
        const parsed = Candle1mSchema.parse(c);
        expect(Number(parsed.high)).toBeGreaterThanOrEqual(Number(parsed.open));
        expect(Number(parsed.high)).toBeGreaterThanOrEqual(Number(parsed.close));
        expect(Number(parsed.low)).toBeLessThanOrEqual(Number(parsed.open));
        expect(Number(parsed.low)).toBeLessThanOrEqual(Number(parsed.close));
      }
    }

    const arena = ArenaLeaderboardSchema.parse(getPreviewArenaLeaderboard());
    expect(arena.tokens.length).toBeGreaterThan(0);
    expect(arena.referrers.length).toBeGreaterThan(0);

    // Verify DailyArena 50% / 20% wash-cap math parity
    const leader = arena.tokens[0]!;
    const payouts = computeArenaPayouts({
      epochPot: BigInt(arena.potHype),
      winningTokenFees: BigInt(leader.feesHype),
      topReferrers: arena.referrers.map((r) => ({
        referrer: r.referrer as `0x${string}`,
        epochRefFees: BigInt(r.feesHype),
      })),
    });
    expect(leader.projectedBuybackHype).toBe(payouts.buybackAmount.toString());
    expect(arena.referrers.map((r) => r.projectedPrizeHype)).toEqual(
      payouts.referrerAwards.map((a) => a.award.toString()),
    );

    const vaults = listPreviewUnclaimedXVaults({ limit: 50, includeExpired: true });
    expect(vaults.items.length).toBeGreaterThan(0);
    for (const v of vaults.items) {
      UnclaimedXVaultSchema.parse(v);
    }

    expect(getPreviewSaltStats().suffix).toBe('901d');
  });

  it('supports all 9 discovery filters, all 5 sorts, search q, and duplicate-free cursor pagination', () => {
    const populatedFilters = [
      'all',
      'gold',
      'spacex',
      'nvda',
      'tsla',
      'khype',
      'x-claimable',
      'cto',
    ] as const;

    for (const filter of populatedFilters) {
      const page = listPreviewTokens({ filter });
      expect(page.items.length, `expected preview tokens for filter "${filter}"`).toBeGreaterThan(0);
    }
    // Silver has no deployed bytecode on Elysium 99901 yet; filter remains valid and returns empty cleanly.
    expect(listPreviewTokens({ filter: 'silver' }).items).toEqual([]);
    // KNTQ filter is valid and returns an array cleanly.
    expect(Array.isArray(listPreviewTokens({ filter: 'kntq' }).items)).toBe(true);

    // Cursor pagination walks all tokens without duplicates or skips across all 5 sorts
    const sorts = ['trending', 'volume24h', 'newest', 'marketCap', 'dividends'] as const;
    for (const sort of sorts) {
      const collected: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i += 1) {
        const page = listPreviewTokens({ sort, limit: 3, cursor });
        for (const item of page.items) {
          collected.push(item.address);
        }
        if (!page.hasMore) {
          expect(page.nextCursor).toBeNull();
          break;
        }
        expect(page.nextCursor).not.toBeNull();
        cursor = page.nextCursor ?? undefined;
      }
      expect(collected).toHaveLength(PREVIEW_TOKENS.length);
      expect(new Set(collected).size).toBe(PREVIEW_TOKENS.length);
    }

    // Search strips leading @ and matches handle/symbol/name/address
    const byHandle = listPreviewTokens({ q: '@sample_creator' });
    expect(byHandle.items.length).toBeGreaterThan(0);
    expect(byHandle.items.some((t) => t.xHandle === 'sample_creator')).toBe(true);
  });
});

describe('createApiClient REST error handling (zero fixture fallback)', () => {
  it('throws ApiClientError(503, API_UNAVAILABLE) for read endpoints when apiUrl is unset', async () => {
    const fetchMock = vi.fn();
    const api = createApiClient({ apiUrl: null, fetchImpl: fetchMock as unknown as typeof fetch });

    const expected = {
      status: 503,
      code: 'API_UNAVAILABLE',
      message: 'Live data is unavailable right now.',
    };
    const firstAddr = PREVIEW_TOKENS[0]!.address as `0x${string}`;

    await expect(api.fetchStats()).rejects.toMatchObject(expected);
    await expect(api.fetchTokens({ filter: 'gold', sort: 'marketCap', limit: 10 })).rejects.toMatchObject(
      expected,
    );
    await expect(api.fetchTokenDetail(firstAddr)).rejects.toMatchObject(expected);
    await expect(api.fetchTokenCandles(firstAddr, { limit: 20 })).rejects.toMatchObject(expected);
    await expect(api.fetchArenaLeaderboard()).rejects.toMatchObject(expected);
    await expect(api.fetchUnclaimedXVaults({ limit: 10 })).rejects.toMatchObject(expected);
    await expect(api.fetchSaltStats()).rejects.toMatchObject(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects live-only mutations explicitly when apiUrl is unset', async () => {
    const api = createApiClient({ apiUrl: null });

    await expect(api.startSocialOAuth(VALID_RECIPIENT)).rejects.toBeInstanceOf(ApiClientError);
    await expect(
      api.requestClaimAttestation({
        state: 'a'.repeat(32),
        code: 'oauth-code',
        recipient: VALID_RECIPIENT,
        token: PREVIEW_TOKENS[0]!.address as `0x${string}`,
        quoteAsset: '0x0000000000000000000000000000000000000000',
      }),
    ).rejects.toMatchObject({ status: 503, code: 'API_UNAVAILABLE' });
    await expect(api.reserveVanitySalt(VALID_CREATOR)).rejects.toMatchObject({
      status: 503,
      code: 'API_UNAVAILABLE',
    });
    await expect(
      api.uploadTokenImage({
        tokenAddress: PREVIEW_TOKENS[0]!.address as `0x${string}`,
        file: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        signature: `0x${'11'.repeat(65)}`,
        timestamp: 1_765_382_400,
      }),
    ).rejects.toMatchObject({ status: 503, code: 'API_UNAVAILABLE' });
  });

  it('validates live responses, throws ApiClientError on network failure, returns null on 404 detail, and maps HTTP errors', async () => {
    const liveStats = getPreviewStats();
    const tokenAddr = PREVIEW_TOKENS[0]!.address as `0x${string}`;

    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => { return new Promise((resolve) => { resolve((() => {
      const url = String(input);
      if (url.endsWith('/v1/stats')) {
        return new Response(JSON.stringify(liveStats), { status: 200 });
      }
      if (url.includes(`/v1/tokens/${tokenAddr}`) && !url.includes('/image') && !url.includes('/candles')) {
        return new Response(
          JSON.stringify({ error: { code: 'TOKEN_NOT_FOUND', message: 'Not found' } }),
          { status: 404 },
        );
      }
      if (url.endsWith('/v1/salts/reserve')) {
        expect(init?.method).toBe('POST');
        return new Response(
          JSON.stringify({ error: { code: 'SALT_SIGNER_UNAVAILABLE', message: 'Signer disabled' } }),
          { status: 503 },
        );
      }
      if (url.endsWith(`/v1/tokens/${tokenAddr}/image`)) {
        expect(init?.method).toBe('PUT');
        const headers = new Headers(init?.headers);
        expect(headers.get('x-pour-signature')).toBe(`0x${'22'.repeat(65)}`);
        expect(headers.get('x-pour-timestamp')).toBe('1765382400');
        return new Response(
          JSON.stringify({
            token: tokenAddr,
            imageUrl: `/v1/tokens/${tokenAddr}/image?v=abcdef123456`,
            mimeType: 'image/png',
            sha256: 'a'.repeat(64),
            byteSize: 67,
          }),
          { status: 200 },
        );
      }
      throw new TypeError('network down');
    })()); }); });

    const api = createApiClient({
      apiUrl: 'https://api.pourmarkets.xyz',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // Live 200 response
    const statsRes = await api.fetchStats();
    expect(statsRes.isPreview).toBe(false);
    expect(statsRes.data).toEqual(liveStats);

    // 404 on detail returns { data: null, isPreview: false }
    const missingDetail = await api.fetchTokenDetail(tokenAddr);
    expect(missingDetail).toEqual({ data: null, isPreview: false });

    // Network failure throws ApiClientError instead of silently returning fixtures
    await expect(api.fetchTokens({ filter: 'spacex' })).rejects.toMatchObject({
      status: 503,
      code: 'NETWORK_ERROR',
      message: 'Live data is unavailable right now.',
    });

    // API error JSON maps to ApiClientError
    await expect(api.reserveVanitySalt(VALID_CREATOR)).rejects.toMatchObject({
      status: 503,
      code: 'SALT_SIGNER_UNAVAILABLE',
      message: 'Signer disabled',
    });

    // Rejects zeroAddress before network call
    await expect(api.reserveVanitySalt(zeroAddress)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_ADDRESS',
    });

    // Upload token image sends PUT with EIP-191 headers and validates response
    const upload = await api.uploadTokenImage({
      tokenAddress: tokenAddr,
      file: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
      signature: `0x${'22'.repeat(65)}`,
      timestamp: 1_765_382_400,
    });
    expect(upload.mimeType).toBe('image/png');
    expect(upload.imageUrl).toContain('/image?v=');

    // Invalid JSON from live 200 endpoint throws structured ApiClientError
    const badJsonApi = createApiClient({
      apiUrl: 'https://api.pourmarkets.xyz',
      fetchImpl: vi.fn(() => Promise.resolve(new Response('<html>bad</html>', { status: 200 }))) as unknown as typeof fetch,
    });
    await expect(badJsonApi.fetchStats()).rejects.toMatchObject({
      status: 502,
      code: 'INVALID_API_RESPONSE',
    });
  });
});
