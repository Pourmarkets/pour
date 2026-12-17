import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/app/page';
import { Providers } from '@/components/Providers';
import { PouringNowSection } from '@/components/home/PouringNowSection';
import { MarketTokenRow } from '@/components/markets/MarketTokenRow';

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(SRC_ROOT, '..', '..', '..');
const FORBIDDEN_FIXTURE_TOKENS = ['AURE', 'ORBIT', 'JENSN', 'KMINT', 'SLVRX'] as const;
const FORBIDDEN_PRICE_FALLBACK_IDENTIFIERS = [
  'DEFAULT_HYPE_USD_FALLBACK',
  'deriveHypeUsdPrice',
  'FALLBACK_QUOTE_USD',
  'QUOTE_USD_PRICES_JSON',
] as const;

function collectProductionFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__') continue;
    const fullPath = path.join(dir, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      collectProductionFiles(fullPath, acc);
    } else if (st.isFile() && /\.(ts|tsx|js|jsx|mjs|cjs|css)$/.test(entry)) {
      acc.push(fullPath);
    }
  }
  return acc;
}

describe('Zero fabricated data guard (C1)', () => {
  const prevAppLive = process.env.NEXT_PUBLIC_APP_LIVE;
  const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevAppLive === undefined) delete process.env.NEXT_PUBLIC_APP_LIVE;
    else process.env.NEXT_PUBLIC_APP_LIVE = prevAppLive;
    if (prevApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = prevApiUrl;
  });

  it('has deleted src/lib/previewData.ts and has zero fixture token names anywhere outside __tests__', () => {
    expect(existsSync(path.join(SRC_ROOT, 'lib', 'previewData.ts'))).toBe(false);

    const files = collectProductionFiles(SRC_ROOT);
    expect(files.length).toBeGreaterThan(20);

    const violations: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const rel = path.relative(SRC_ROOT, file);
      if (text.includes('previewData')) {
        violations.push(`${rel}: references previewData`);
      }
      for (const token of FORBIDDEN_FIXTURE_TOKENS) {
        if (new RegExp(`\\b${token}\\b`).test(text)) {
          violations.push(`${rel}: contains forbidden fixture token ${token}`);
        }
      }
      if (text.includes('0.0041')) {
        violations.push(`${rel}: contains fabricated claim amount 0.0041`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('shows explainer only on / when NEXT_PUBLIC_APP_LIVE=false (no market table, no Arena pot, no ticker, no fake claim, visible Example label)', () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'false';
    delete process.env.NEXT_PUBLIC_API_URL;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <Providers queryClient={qc}>
        <HomePage />
      </Providers>,
    );

    expect(screen.getByRole('heading', { level: 1, name: /Memes with something real inside\./i })).toBeInTheDocument();
    expect(screen.getByTestId('steps-example-badge')).toHaveTextContent('Example');

    // No live market table, Arena pot, ticker, fabricated claim, or unbacked Live badge
    expect(container.querySelector('#pouring')).toBeNull();
    expect(container.querySelector('#arena')).toBeNull();
    expect(screen.queryByTestId('pouring-now-list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-arena-pot')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Latest activity')).not.toBeInTheDocument();
    expect(screen.queryByText(/0\.0041/)).not.toBeInTheDocument();
    expect(screen.queryByText(/185(\.0)?\s*HYPE/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    for (const token of FORBIDDEN_FIXTURE_TOKENS) {
      expect(container.textContent).not.toContain(token);
    }
  });

  it('shows error states instead of fabricated data on / when NEXT_PUBLIC_APP_LIVE=true and API fails', async () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.test';

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('network down'));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <Providers queryClient={qc}>
        <HomePage />
      </Providers>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('pouring-now-error')).toHaveTextContent(
        'Live data is unavailable right now.',
      );
      expect(screen.getByTestId('home-arena-error')).toHaveTextContent(
        'Live data is unavailable right now.',
      );
    });

    expect(screen.queryByTestId('home-arena-pot')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Latest activity')).not.toBeInTheDocument();
    for (const token of FORBIDDEN_FIXTURE_TOKENS) {
      expect(container.textContent).not.toContain(token);
    }
  });

  it('shows honest empty states on / when NEXT_PUBLIC_APP_LIVE=true and API returns zero launches', async () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.test';

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => { return new Promise((resolve) => { resolve((() => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === '/v1/tokens') {
        return new Response(
          JSON.stringify({ items: [], nextCursor: null, hasMore: false, limit: 5 }),
          { status: 200 },
        );
      }
      if (url.pathname === '/v1/stats') {
        return new Response(
          JSON.stringify({
            dailyPotUsd: '0.00',
            dailyPotHype: '0',
            totalUnclaimedXUsd: '0.00',
            totalDividendsPaidUsd: '0.00',
            totalPourBurned: '0.00',
            totalLaunches: 0,
            totalVolume24hUsd: '0.00',
            freshnessState: 'live',
            indexedBlock: 1,
          }),
          { status: 200 },
        );
      }
      if (url.pathname === '/v1/arena/current') {
        const nowSec = Math.floor(Date.now() / 1000);
        return new Response(
          JSON.stringify({
            epoch: 20432,
            epochEnd: nowSec + 43_200,
            challengeWindowEnd: nowSec + 44_100,
            potHype: '0',
            potUsd: '0.00',
            finalized: false,
            leadingToken: null,
            leadingTokenScore: '0',
            tokens: [],
            referrers: [],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    })()); }); });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={qc}>
        <HomePage />
      </Providers>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('pouring-now-empty')).toHaveTextContent(
        'No tokens have launched yet.',
      );
      expect(screen.getByTestId('home-arena-empty')).toHaveTextContent(
        'No Arena pot has accrued yet today.',
      );
    });
    expect(screen.queryByLabelText('Latest activity')).not.toBeInTheDocument();
  });

  it('never fabricates 24h percentage change or sparklines in MarketTokenRow when live data is absent', () => {
    const { container } = render(
      <MarketTokenRow
        token={{
          address: '0xcEba8C74FB35707Ee087680Ab9852156F6a4901D',
          poolId: '0xc65f042087d4f70c2d67d4c0c67a42b4f44fccdbbb822e1891267cdc3fd03cda',
          name: 'Real Fork Token',
          symbol: 'RFT',
          creator: '0xBf1B9A181403C1A8D61696fbe702e07ed6C6DD33',
          quoteAsset: '0x0000000000000000000000000000000000000000',
          vaultMode: 0,
          dividendRewardAsset: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65',
          xHandleHash: '0x0000000000000000000000000000000000000000000000000000000000000000',
          xHandle: null,
          isCto: false,
          ctoOriginAddress: null,
          totalFeeBps: 200,
          feeLocked: false,
          antiSniperEnabled: false,
          launchedAt: 1797413311,
          priceUsd: '0',
          marketCapUsd: '0',
          volume24hUsd: '0',
          totalDividendsUsd: '0',
          imageUrl: null,
        }}
        nowSeconds={1797413400}
      />,
    );

    expect(container.textContent).toContain('—');
    expect(container.textContent).not.toMatch(/[+-]\d+\.\d+%/);
    expect(container.querySelector('svg polyline')).toBeNull();
  });

  it('has zero hardcoded USD fallback tables or helpers outside tests across the repo (H1)', () => {
    const roots = [
      path.join(REPO_ROOT, 'apps', 'web', 'src'),
      path.join(REPO_ROOT, 'services', 'api', 'src'),
      path.join(REPO_ROOT, 'services', 'indexer', 'src'),
      path.join(REPO_ROOT, 'packages', 'shared', 'src'),
    ];
    const violations: string[] = [];
    for (const root of roots) {
      for (const file of collectProductionFiles(root)) {
        const text = readFileSync(file, 'utf8');
        const rel = path.relative(REPO_ROOT, file);
        for (const forbidden of FORBIDDEN_PRICE_FALLBACK_IDENTIFIERS) {
          if (text.includes(forbidden)) {
            violations.push(`${rel}: contains forbidden ${forbidden}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('renders live HYPE/USD age when fresh and "—" when unknown or stale in PouringNowSection (H1)', async () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.test';

    const nowSec = Math.floor(Date.now() / 1000);
    const sampleHypeToken = {
      address: '0xcEba8C74FB35707Ee087680Ab9852156F6a4901D',
      poolId: '0xc65f042087d4f70c2d67d4c0c67a42b4f44fccdbbb822e1891267cdc3fd03cda',
      name: 'Live Price Token',
      symbol: 'LPT',
      creator: '0xBf1B9A181403C1A8D61696fbe702e07ed6C6DD33',
      quoteAsset: '0x0000000000000000000000000000000000000000',
      vaultMode: 0,
      dividendRewardAsset: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65',
      xHandleHash: '0x0000000000000000000000000000000000000000000000000000000000000000',
      xHandle: null,
      isCto: false,
      ctoOriginAddress: null,
      totalFeeBps: 200,
      feeLocked: false,
      antiSniperEnabled: false,
      launchedAt: nowSec - 60,
      priceUsd: '0.0025',
      marketCapUsd: '2500000.00',
      volume24hUsd: '45000.00',
      totalDividendsUsd: '900.00',
      imageUrl: null,
    };

    const mockFetchForStats = (hypeUsdPrice: string | null, hypeUsdAsOf: number | null) =>
      vi.spyOn(globalThis, 'fetch').mockImplementation((input) => { return new Promise((resolve) => { resolve((() => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        );
        if (url.pathname === '/v1/tokens') {
          return new Response(
            JSON.stringify({ items: [sampleHypeToken], nextCursor: null, hasMore: false, limit: 5 }),
            { status: 200 },
          );
        }
        if (url.pathname === '/v1/stats') {
          return new Response(
            JSON.stringify({
              dailyPotUsd: '0.00',
              dailyPotHype: '0',
              totalUnclaimedXUsd: '0.00',
              totalDividendsPaidUsd: '900.00',
              totalPourBurned: '0.00',
              totalLaunches: 1,
              totalVolume24hUsd: '45000.00',
              hypeUsdPrice,
              hypeUsdAsOf,
              freshnessState: 'live',
              indexedBlock: 10,
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      })()); }); });

    // 1. Fresh price -> displays live HYPE/USD + age and formatted token market cap
    mockFetchForStats('61.65', nowSec - 12);
    const qcFresh = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const freshRender = render(
      <Providers queryClient={qcFresh}>
        <PouringNowSection />
      </Providers>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('live-hype-price')).toHaveTextContent(/HYPE \$61\.65 · updated \d+s ago/);
    });
    expect(freshRender.container.textContent).toContain('$2.50M');
    freshRender.unmount();
    vi.restoreAllMocks();

    // 2. Stale (>2 min) price -> displays HYPE — and hides HYPE-backed USD columns behind —
    mockFetchForStats('61.65', nowSec - 300);
    const qcStale = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const staleRender = render(
      <Providers queryClient={qcStale}>
        <PouringNowSection />
      </Providers>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('live-hype-price')).toHaveTextContent('HYPE —');
    });
    expect(staleRender.container.textContent).not.toContain('$2.50M');
    expect(staleRender.container.textContent).not.toContain('$45.0K');
    staleRender.unmount();
  });
});
