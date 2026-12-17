import fs from 'node:fs';
import path from 'node:path';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as homePageModule from '@/app/page';
import { Providers } from '@/components/Providers';
import { ArenaView } from '@/components/arena/ArenaView';
import { LiveStatusPill, MarketsDirectory } from '@/components/markets/MarketsDirectory';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import { installFixtureApiMock } from './fixtures/mockApi';
import { PREVIEW_TOKENS } from './fixtures/previewData';

vi.mock('next/navigation', () => ({
  usePathname: () => '/markets',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const wagmiMock = vi.hoisted(() => ({
  address: '0x8888000000000000000000000000000000000001' as `0x${string}` | undefined,
  isConnected: true,
  chainId: 99901,
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiMock.address,
      isConnected: wagmiMock.isConnected,
      chainId: wagmiMock.chainId,
    }),
    useChainId: () => wagmiMock.chainId,
    useBlockNumber: () => ({ data: 12_480_512n }),
    useReadContract: () => ({ data: undefined, refetch: vi.fn() }),
    useReadContracts: () => ({ data: undefined, isPending: false, refetch: vi.fn() }),
    useWriteContract: () => ({ writeContractAsync: vi.fn(), data: undefined, isPending: false }),
    useWaitForTransactionReceipt: () => ({ isLoading: false, isSuccess: false }),
  };
});

function renderWithProviders(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<Providers queryClient={qc}>{ui}</Providers>);
}

const ORIGINAL_APP_LIVE = process.env.NEXT_PUBLIC_APP_LIVE;

beforeEach(() => {
  process.env.NEXT_PUBLIC_APP_LIVE = 'true';
});

afterEach(() => {
  if (ORIGINAL_APP_LIVE === undefined) delete process.env.NEXT_PUBLIC_APP_LIVE;
  else process.env.NEXT_PUBLIC_APP_LIVE = ORIGINAL_APP_LIVE;
});

describe('Part 5: homepage caching, markets unavailable retry, and FreshnessPill', () => {
  it('sets short ISR revalidate (<= 30s) on homepage so / never ships 1-year s-maxage', () => {
    const rev = (homePageModule as { revalidate?: number }).revalidate;
    expect(typeof rev).toBe('number');
    expect(rev).toBeGreaterThan(0);
    expect(rev).toBeLessThanOrEqual(30);
  });

  it('replaces "Offline · refreshing every 15s" with a clear unavailable state and Retry button', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../components/markets/MarketsDirectory.tsx'),
      'utf8',
    );
    expect(src).not.toContain('Offline · refreshing every 15s');

    const onRetry = vi.fn();
    render(<LiveStatusPill status="closed" onRetry={onRetry} />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/Live feed unavailable/i);
    expect(status).not.toHaveTextContent(/refreshing every 15s/i);

    const retryBtn = screen.getByRole('button', { name: /Retry/i });
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders FreshnessPill with block height on /markets, /arena, /portfolio, and token page header', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      // 1. /markets
      const m = renderWithProviders(<MarketsDirectory />);
      await waitFor(() => {
        const pill = m.container.querySelector('[data-freshness="live"]');
        expect(pill).not.toBeNull();
        expect(pill).toHaveTextContent('#12,480,512');
      });
      m.unmount();

      // 2. /arena
      const a = renderWithProviders(<ArenaView />);
      await waitFor(() => {
        const pill = a.container.querySelector('[data-freshness="live"]');
        expect(pill).not.toBeNull();
        expect(pill).toHaveTextContent('#12,480,512');
      });
      a.unmount();

      // 3. /portfolio
      const p = renderWithProviders(<PortfolioView />);
      await waitFor(() => {
        const pill = p.container.querySelector('[data-freshness="live"]');
        expect(pill).not.toBeNull();
        expect(pill).toHaveTextContent('#12,480,512');
      });
      p.unmount();

      // 4. Token page header
      const t = renderWithProviders(<TokenDetailView address={PREVIEW_TOKENS[0]!.address} />);
      await waitFor(() => {
        const header = t.container.querySelector('header.pour-th');
        expect(header).not.toBeNull();
        const pill = header!.querySelector('[data-freshness="live"]');
        expect(pill).not.toBeNull();
        expect(pill).toHaveTextContent('#12,480,512');
      });
      t.unmount();
    } finally {
      restoreApi();
    }
  });
});
