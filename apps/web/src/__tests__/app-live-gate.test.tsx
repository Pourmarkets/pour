import { QueryClient } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ArenaPage from '@/app/arena/page';
import ClaimPage from '@/app/claim/page';
import CtoPage from '@/app/cto/page';
import DocsPage from '@/app/docs/page';
import LaunchPage from '@/app/launch/page';
import MarketsPage from '@/app/markets/page';
import HomePage from '@/app/page';
import PortfolioPage from '@/app/portfolio/page';
import TokenDetailPage from '@/app/token/[address]/page';
import { Providers } from '@/components/Providers';
import { Navbar } from '@/components/layout/Navbar';

const rpcSpies = vi.hoisted(() => ({
  useBalance: vi.fn((_args?: unknown) => ({ data: undefined })),
  useReadContract: vi.fn((_args?: unknown) => ({ data: undefined, isLoading: false })),
  useReadContracts: vi.fn((_args?: unknown) => ({ data: undefined, isLoading: false })),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: undefined,
      isConnected: false,
      chainId: 99901,
      connector: undefined,
    }),
    useBalance: (args: unknown) => rpcSpies.useBalance(args),
    useChainId: () => 99901,
    useConnect: () => ({
      connectors: [],
      connect: vi.fn(),
      connectAsync: vi.fn(),
      reset: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({ disconnect: vi.fn(), disconnectAsync: vi.fn() }),
    useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
    useReadContract: (args: unknown) => rpcSpies.useReadContract(args),
    useReadContracts: (args: unknown) => rpcSpies.useReadContracts(args),
    useBlock: () => ({ data: undefined }),
    usePublicClient: () => undefined,
    useWalletClient: () => ({ data: undefined }),
    useWriteContract: () => ({ writeContractAsync: vi.fn(), isPending: false }),
  };
});

function renderWithProviders(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false } },
  });
  return render(<Providers queryClient={qc}>{ui}</Providers>);
}

describe('NEXT_PUBLIC_APP_LIVE pre-launch gate', () => {
  const originalFlag = process.env.NEXT_PUBLIC_APP_LIVE;

  beforeEach(() => {
    rpcSpies.useBalance.mockClear();
    rpcSpies.useReadContract.mockClear();
    rpcSpies.useReadContracts.mockClear();
  });

  afterEach(() => {
    if (originalFlag === undefined) {
      delete process.env.NEXT_PUBLIC_APP_LIVE;
    } else {
      process.env.NEXT_PUBLIC_APP_LIVE = originalFlag;
    }
  });

  it('shows home and docs normally when NEXT_PUBLIC_APP_LIVE=false with zero contract reads', () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'false';

    const home = renderWithProviders(<HomePage />);
    expect(screen.getByRole('heading', { level: 1, name: /memes with something real inside/i })).toBeInTheDocument();
    expect(screen.queryByTestId('opening-soon-gate')).not.toBeInTheDocument();
    home.unmount();

    const docs = renderWithProviders(<DocsPage />);
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByTestId('opening-soon-gate')).not.toBeInTheDocument();
    docs.unmount();

    expect(rpcSpies.useReadContract).not.toHaveBeenCalled();
    expect(rpcSpies.useReadContracts).not.toHaveBeenCalled();
  });

  it('renders Opening soon on launch, markets, token, arena, claim, portfolio, and cto when NEXT_PUBLIC_APP_LIVE=false', async () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'false';

    const syncPages = [
      <LaunchPage key="launch" />,
      <MarketsPage key="markets" />,
      <ArenaPage key="arena" />,
      <ClaimPage key="claim" />,
      <PortfolioPage key="portfolio" />,
      <CtoPage key="cto" />,
    ];

    for (const page of syncPages) {
      const rendered = renderWithProviders(page);
      expect(screen.getByTestId('opening-soon-gate')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /opening soon/i })).toBeInTheDocument();
      rendered.unmount();
    }

    const tokenEl = await TokenDetailPage({
      params: Promise.resolve({ address: '0x111111111111111111111111111111111111901d' }),
    });
    const renderedToken = renderWithProviders(tokenEl);
    expect(screen.getByTestId('opening-soon-gate')).toBeInTheDocument();
    renderedToken.unmount();

    expect(rpcSpies.useReadContract).not.toHaveBeenCalled();
    expect(rpcSpies.useReadContracts).not.toHaveBeenCalled();
  });

  it('gates Navbar wallet actions when NEXT_PUBLIC_APP_LIVE=false and enables Connect wallet when true', () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'false';
    const gated = renderWithProviders(<Navbar />);
    expect(screen.getByTestId('wallet-opening-soon')).toHaveTextContent(/opening soon/i);
    expect(screen.queryByRole('button', { name: /connect wallet/i })).not.toBeInTheDocument();
    for (const call of rpcSpies.useBalance.mock.calls) {
      const arg = call[0] as { query?: { enabled?: boolean } } | undefined;
      expect(arg?.query?.enabled).toBe(false);
    }
    gated.unmount();

    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    const live = renderWithProviders(<Navbar />);
    expect(screen.getByRole('button', { name: /connect wallet/i })).toBeInTheDocument();
    expect(screen.queryByTestId('wallet-opening-soon')).not.toBeInTheDocument();
    live.unmount();
  });

  it('renders live launch and markets pages when NEXT_PUBLIC_APP_LIVE=true', () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';

    const launch = renderWithProviders(<LaunchPage />);
    expect(screen.queryByTestId('opening-soon-gate')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /launch a token/i })).toBeInTheDocument();
    launch.unmount();

    const markets = renderWithProviders(<MarketsPage />);
    expect(screen.queryByTestId('opening-soon-gate')).not.toBeInTheDocument();
    markets.unmount();
  });
});
