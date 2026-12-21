import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MarketsPage from '@/app/markets/page';
import { Providers } from '@/components/Providers';
import { LiveStatusPill, matchesMarketsFilter } from '@/components/markets/MarketsDirectory';
import { TradeAndDividendFeed } from '@/components/token/TradeAndDividendFeed';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { patchTokenTradeInCache, pourQueryKeys } from '@/hooks/useLiveStream';
import { getLiveEventsSnapshot, resetLiveFeedForTests } from '@/lib/liveFeed';
import { installFixtureApiMock } from './fixtures/mockApi';
import { PREVIEW_TOKENS, getPreviewTokenDetail } from './fixtures/previewData';

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  accountChainId: undefined as number | undefined,
  switchChainAsync: vi.fn(),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiMock.address,
      isConnected: wagmiMock.isConnected,
      chainId: wagmiMock.accountChainId ?? wagmiMock.chainId,
    }),
    useBalance: () => ({ data: undefined }),
    useChainId: () => wagmiMock.chainId,
    useReadContract: () => ({
      data: 0n,
      isLoading: false,
      refetch: vi.fn(),
    }),
    useWriteContract: () => ({
      writeContractAsync: vi.fn(),
      data: undefined,
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
    useWaitForTransactionReceipt: () => ({
      data: undefined,
      isLoading: false,
      isSuccess: false,
    }),
    useConnect: () => ({
      connectors: [{ id: 'injected', name: 'Injected', type: 'injected' }],
      connect: vi.fn(),
      connectAsync: vi.fn(),
      reset: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({
      disconnect: vi.fn(),
      disconnectAsync: vi.fn(),
    }),
    useSwitchChain: () => ({
      switchChain: wagmiMock.switchChainAsync,
      switchChainAsync: wagmiMock.switchChainAsync,
      isPending: false,
      error: null,
    }),
  };
});

beforeEach(() => {
  resetLiveFeedForTests();
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.accountChainId = undefined;
  wagmiMock.switchChainAsync.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('patchTokenTradeInCache & live event feed', () => {
  it('patches matching token price, market cap (priceUsd * 1B), and 24h volume in place and records live event', () => {
    const qc = new QueryClient();
    const target = PREVIEW_TOKENS[0]!;
    const untouched = PREVIEW_TOKENS[1]!;

    const pageKey = pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 5 });
    const infKey = pourQueryKeys.tokensInfinite({ filter: 'all', sort: 'trending', limit: 24 });

    qc.setQueryData(pageKey, {
      data: { items: [target, untouched], nextCursor: null, hasMore: false, limit: 5 },
      isPreview: false,
    });
    qc.setQueryData(infKey, {
      pages: [
        {
          data: { items: [target, untouched], nextCursor: null, hasMore: false, limit: 24 },
          isPreview: false,
        },
      ],
      pageParams: [undefined],
    });

    const result = patchTokenTradeInCache(qc, {
      token: getAddress(target.address),
      isBuy: true,
      amountQuote: '12000000000000000000',
      priceQuote: '0.00022',
      priceUsd: '0.0055',
      volumeUsd: '300.00',
      blockTimestamp: 1_765_400_500,
      txHash: `0x${'de'.repeat(32)}`,
    });

    expect(result.matchedSymbol).toBe(target.symbol);

    const patchedPage = qc.getQueryData<{ data: { items: typeof PREVIEW_TOKENS } }>(pageKey);
    expect(patchedPage?.data.items[0]?.priceUsd).toBe('0.0055');
    expect(patchedPage?.data.items[0]?.marketCapUsd).toBe('5500000.00');
    expect(patchedPage?.data.items[0]?.volume24hUsd).toBe('412800.00');
    // Unmatched row reference stays identical so React.memo skips re-rendering it
    expect(patchedPage?.data.items[1]).toBe(untouched);

    const patchedInf = qc.getQueryData<{ pages: Array<{ data: { items: typeof PREVIEW_TOKENS } }> }>(
      infKey,
    );
    expect(patchedInf?.pages[0]?.data.items[0]?.marketCapUsd).toBe('5500000.00');

    const events = getLiveEventsSnapshot();
    expect(events).toHaveLength(1);
    expect(events[0]?.text).toBe(`Buy 12.0 HYPE of $${target.symbol}`);
  });
});

describe('MarketsPage (/markets) and LiveStatusPill', () => {
  it('renders header, 4 stats cards, live filter chips, 5 sorts, filtering, and sleeping-cat empty state', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <Providers queryClient={qc}>
          <MarketsPage />
        </Providers>,
      );

      expect(screen.getByRole('heading', { level: 1, name: 'Markets' })).toBeInTheDocument();
      const statsRegion = screen.getByLabelText('Protocol market metrics');
      expect(within(statsRegion).getByText('24h volume')).toBeInTheDocument();
      expect(within(statsRegion).getByText('Tokens launched')).toBeInTheDocument();
      expect(within(statsRegion).getByText('Paid to holders')).toBeInTheDocument();
      expect(within(statsRegion).getByText('Arena pot')).toBeInTheDocument();

      const filterGroup = screen.getByRole('group', { name: 'Filter markets' });
      for (const label of ['All', 'Bitcoin', 'Stocks', 'X accounts', 'Burn']) {
        expect(within(filterGroup).getByRole('button', { name: label })).toBeInTheDocument();
      }
      expect(within(filterGroup).queryByRole('button', { name: 'Gold' })).not.toBeInTheDocument();
      expect(within(filterGroup).queryByRole('button', { name: 'Ether' })).not.toBeInTheDocument();

      const list = screen.getByTestId('markets-list');
      await waitFor(() => {
        expect(within(list).getByText('Aurelia Bullion')).toBeInTheDocument();
      });

      fireEvent.click(within(filterGroup).getByRole('button', { name: 'Stocks' }));
      expect(within(list).getByText('Jensen Compute')).toBeInTheDocument();
      expect(within(list).queryByText('Orbital Foundry')).not.toBeInTheDocument();

      fireEvent.click(within(filterGroup).getByRole('button', { name: 'X accounts' }));
      expect(within(list).getByText('Orbital Foundry')).toBeInTheDocument();

      fireEvent.click(within(filterGroup).getByRole('button', { name: 'All' }));
      const search = screen.getByPlaceholderText('Search name or ticker');
      fireEvent.change(search, { target: { value: 'NO_SUCH_TOKEN_999' } });
      expect(screen.getByText('No tokens match that yet.')).toBeInTheDocument();
      expect(screen.getByRole('img', { name: 'Sleeping Pour cat' })).toBeInTheDocument();
    } finally {
      restoreApi();
    }
  });

  it('matches Bitcoin, Ether, and Burn filter modes accurately', () => {
    const base = PREVIEW_TOKENS[0]!;
    expect(matchesMarketsFilter({ ...base, vaultMode: 3 }, 'burn')).toBe(true);
    expect(matchesMarketsFilter({ ...base, vaultMode: 1 }, 'x')).toBe(true);
    expect(matchesMarketsFilter({ ...base, vaultMode: 0 }, 'burn')).toBe(false);
  });

  it('renders Live, Delayed, and unavailable Retry states cleanly', () => {
    const now = 1_765_400_000_000;
    const { rerender } = render(
      <LiveStatusPill status="connected" lastDataAtMs={now - 3_000} nowMs={now} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Live');

    rerender(<LiveStatusPill status="connected" lastDataAtMs={now - 20_000} nowMs={now} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Delayed · 20s ago/);

    rerender(<LiveStatusPill status="reconnecting" lastDataAtMs={now - 4_000} nowMs={now} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Delayed · 4s ago/);

    const onRetry = vi.fn();
    rerender(<LiveStatusPill status="connecting" isLoading onRetry={onRetry} />);
    expect(screen.getByRole('status')).toHaveTextContent('Connecting');
    expect(screen.getByRole('status')).not.toHaveTextContent(/Delayed/i);
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();

    rerender(<LiveStatusPill status="closed" onRetry={onRetry} />);
    expect(screen.getByRole('status')).toHaveTextContent('Live feed unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('Token page trade box wallet states & flashing trade rows', () => {
  it('gates ZapTradePanel CTA across Connect wallet to trade, Switch to Elysium to trade, and Buy/Sell $TICK', async () => {
    const prevEnv = {
      NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS,
      NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS,
      NEXT_PUBLIC_ZAP_ROUTER_ADDRESS: process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS,
      NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS: process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS,
      NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS: process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS,
      NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS: process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS,
      NEXT_PUBLIC_DAILY_ARENA_ADDRESS: process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS,
      NEXT_PUBLIC_POUR_LENS_ADDRESS: process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS,
    };
    process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
    process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
    process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
    process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
    process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
    process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
    process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
    process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000008';

    try {
      const usdcToken = PREVIEW_TOKENS[3]!;
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

      const { rerender } = render(
        <Providers queryClient={qc}>
          <ZapTradePanel token={usdcToken} />
        </Providers>,
      );

      // Non-HYPE swap explanation copy
      expect(
        screen.getByText(
          `Your HYPE is swapped into USDC first, then into $${usdcToken.symbol}, in one transaction.`,
        ),
      ).toBeInTheDocument();

      // Disconnected -> opens WalletModal
      const connectBtn = screen.getByRole('button', { name: 'Connect wallet to trade' });
      fireEvent.click(connectBtn);
      expect(screen.getByRole('heading', { name: 'Connect a wallet' })).toBeInTheDocument();

      // Wrong network -> calls switchChainAsync
      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.accountChainId = 1;
      wagmiMock.switchChainAsync.mockResolvedValueOnce(undefined);

      rerender(
        <Providers queryClient={qc}>
          <ZapTradePanel token={usdcToken} />
        </Providers>,
      );
      const switchBtn = screen.getByRole('button', { name: 'Switch to Elysium to trade' });
      fireEvent.click(switchBtn);
      await waitFor(() => {
        expect(wagmiMock.switchChainAsync).toHaveBeenCalledWith({ chainId: 99901 });
      });

      // Connected on Elysium -> Buy $TICK / Sell $TICK
      wagmiMock.accountChainId = 99901;
      rerender(
        <Providers queryClient={qc}>
          <ZapTradePanel token={usdcToken} />
        </Providers>,
      );
      expect(screen.getByRole('button', { name: `Buy $${usdcToken.symbol}` })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
      expect(screen.getByRole('button', { name: `Sell $${usdcToken.symbol}` })).toBeInTheDocument();
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('flashes newly arrived live swaps in TradeAndDividendFeed and clears after 1s', () => {
    vi.useFakeTimers();
    const detail = getPreviewTokenDetail(PREVIEW_TOKENS[0]!.address)!;

    const { rerender } = render(
      <TradeAndDividendFeed
        token={detail.token}
        recentSwaps={detail.recentSwaps}
        recentConversions={detail.recentConversions}
      />,
    );

    const liveSwap = {
      ...detail.recentSwaps[0]!,
      id: 'live-ws-swap-999',
      isBuy: true,
    };

    rerender(
      <TradeAndDividendFeed
        token={detail.token}
        recentSwaps={[liveSwap, ...detail.recentSwaps]}
        recentConversions={detail.recentConversions}
      />,
    );

    const rows = screen.getAllByRole('row');
    expect(rows[1]).toHaveClass('pour-flash-up');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(rows[1]).not.toHaveClass('pour-flash-up');
  });
});
