import { vi } from 'vitest';
import type { TokenFilter, TokenSort } from '@/lib/schemas';
import {
  getPreviewArenaLeaderboard,
  getPreviewSaltStats,
  getPreviewStats,
  getPreviewTokenCandles,
  getPreviewTokenDetail,
  listPreviewTokens,
  listPreviewUnclaimedXVaults,
} from './previewData';

export const TEST_API_URL = 'https://api.pourmarkets.test';

/**
 * Installs a mocked `globalThis.fetch` serving test-only fixtures from `./previewData`
 * and points `NEXT_PUBLIC_API_URL` at `TEST_API_URL`. Returns a cleanup function.
 */
export function installFixtureApiMock(): () => void {
  const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = TEST_API_URL;

  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => { return new Promise((resolve) => { resolve((() => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl);
    const { pathname, searchParams } = url;

    if (pathname === '/v1/stats') {
      const nowSec = Math.floor(Date.now() / 1000);
      return new Response(
        JSON.stringify({
          ...getPreviewStats(),
          hypeUsdPrice: '61.65',
          hypeUsdAsOf: nowSec - 5,
        }),
        { status: 200 },
      );
    }

    if (pathname === '/v1/tokens') {
      const page = listPreviewTokens({
        cursor: searchParams.get('cursor') ?? undefined,
        limit: searchParams.has('limit') ? Number(searchParams.get('limit')) : undefined,
        filter: (searchParams.get('filter') as TokenFilter | null) ?? undefined,
        sort: (searchParams.get('sort') as TokenSort | null) ?? undefined,
        q: searchParams.get('q') ?? undefined,
      });
      return new Response(JSON.stringify(page), { status: 200 });
    }

    const candlesMatch = /^\/v1\/tokens\/(0x[a-fA-F0-9]{40})\/candles$/.exec(pathname);
    if (candlesMatch) {
      const candles = getPreviewTokenCandles(candlesMatch[1]!, {
        from: searchParams.has('from') ? Number(searchParams.get('from')) : undefined,
        to: searchParams.has('to') ? Number(searchParams.get('to')) : undefined,
        limit: searchParams.has('limit') ? Number(searchParams.get('limit')) : undefined,
      });
      if (!candles) {
        return new Response(
          JSON.stringify({ error: { code: 'TOKEN_NOT_FOUND', message: 'Token not found' } }),
          { status: 404 },
        );
      }
      return new Response(JSON.stringify(candles), { status: 200 });
    }

    const detailMatch = /^\/v1\/tokens\/(0x[a-fA-F0-9]{40})$/.exec(pathname);
    if (detailMatch) {
      const detail = getPreviewTokenDetail(detailMatch[1]!);
      if (!detail) {
        return new Response(
          JSON.stringify({ error: { code: 'TOKEN_NOT_FOUND', message: 'Token not found' } }),
          { status: 404 },
        );
      }
      return new Response(JSON.stringify(detail), { status: 200 });
    }

    if (pathname === '/v1/arena/current') {
      const nowSec = Math.floor(Date.now() / 1000);
      const base = getPreviewArenaLeaderboard();
      const epochEnd = nowSec + 43_200;
      return new Response(
        JSON.stringify({
          ...base,
          epochEnd,
          challengeWindowEnd: epochEnd + 900,
        }),
        { status: 200 },
      );
    }

    const arenaEpochMatch = /^\/v1\/arena\/(\d+)$/.exec(pathname);
    if (arenaEpochMatch) {
      return new Response(
        JSON.stringify(getPreviewArenaLeaderboard(Number(arenaEpochMatch[1]))),
        { status: 200 },
      );
    }

    if (pathname === '/v1/social/unclaimed') {
      const nowSec = Math.floor(Date.now() / 1000);
      const page = listPreviewUnclaimedXVaults({
        cursor: searchParams.get('cursor') ?? undefined,
        limit: searchParams.has('limit') ? Number(searchParams.get('limit')) : undefined,
        q: searchParams.get('q') ?? undefined,
        includeExpired: searchParams.get('includeExpired') === 'true',
        sort: (searchParams.get('sort') as 'amount' | 'expiring' | null) ?? undefined,
      });
      const rebasedItems = page.items.map((item) =>
        item.expired
          ? item
          : {
              ...item,
              expiresAt: nowSec + Math.max(86_400, item.expiresAt - 1_765_382_400),
            },
      );
      return new Response(JSON.stringify({ ...page, items: rebasedItems }), { status: 200 });
    }

    if (pathname === '/v1/salts/stats') {
      return new Response(JSON.stringify(getPreviewSaltStats()), { status: 200 });
    }

    return new Response(
      JSON.stringify({ error: { code: 'NOT_FOUND', message: `Unhandled test route: ${pathname}` } }),
      { status: 404 },
    );
  })()); }); });

  return () => {
    spy.mockRestore();
    if (prevApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_API_URL;
    } else {
      process.env.NEXT_PUBLIC_API_URL = prevApiUrl;
    }
  };
}
