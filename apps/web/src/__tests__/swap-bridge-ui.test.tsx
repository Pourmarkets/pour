import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { SwapBridgeTerminal } from '@/components/swap/SwapBridgeTerminal';

const navMock = vi.hoisted(() => ({
  params: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => navMock.params,
  usePathname: () => '/swap',
}));

const wagmiState = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  balanceValue: 10_000_000_000_000_000_000n,
  readContractsResults: [] as Array<{ status: string; result: unknown }>,
  simulateContract: vi.fn(),
  writeContractAsync: vi.fn(),
  sendTransactionAsync: vi.fn(),
  switchChainAsync: vi.fn(),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiState.address,
      isConnected: wagmiState.isConnected,
      chainId: wagmiState.chainId,
      connector: { id: 'io.metamask', name: 'MetaMask', type: 'injected' },
    }),
    useChainId: () => wagmiState.chainId,
    useBalance: () => ({
      data: wagmiState.isConnected
        ? { value: wagmiState.balanceValue, decimals: 18, symbol: 'HYPE' }
        : undefined,
      refetch: vi.fn().mockResolvedValue(undefined),
    }),
    useReadContract: () => ({
      data: 500_000_000n,
      refetch: vi.fn().mockResolvedValue(undefined),
    }),
    useReadContracts: () => ({
      data: wagmiState.readContractsResults,
      refetch: vi.fn().mockResolvedValue(undefined),
    }),
    usePublicClient: () => ({
      simulateContract: wagmiState.simulateContract,
      getTransactionReceipt: vi.fn().mockResolvedValue(null),
    }),
    useWriteContract: () => ({
      writeContractAsync: wagmiState.writeContractAsync,
      data: undefined,
      isPending: false,
      reset: vi.fn(),
    }),
    useSendTransaction: () => ({
      sendTransactionAsync: wagmiState.sendTransactionAsync,
      isPending: false,
    }),
    useSwitchChain: () => ({
      switchChainAsync: wagmiState.switchChainAsync,
      isPending: false,
    }),
    useConnect: () => ({
      connectors: [],
      connectAsync: vi.fn(),
      reset: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({
      disconnect: vi.fn(),
      disconnectAsync: vi.fn(),
    }),
    useWaitForTransactionReceipt: () => ({
      data: undefined,
      isLoading: false,
      isSuccess: false,
      isError: false,
      error: null,
    }),
  };
});

const apiMocks = vi.hoisted(() => ({
  fetchStats: vi.fn(),
  requestBridgeQuote: vi.fn(),
  fetchBridgeStatus: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    fetchStats: () => apiMocks.fetchStats(),
  };
});

vi.mock('@/lib/bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/bridge')>();
  return {
    ...actual,
    requestBridgeQuote: (...args: unknown[]) => apiMocks.requestBridgeQuote(...args),
    fetchBridgeStatus: (...args: unknown[]) => apiMocks.fetchBridgeStatus(...args),
  };
});

describe('SwapBridgeTerminal UI', () => {
  beforeEach(() => {
    navMock.params = new URLSearchParams();
    wagmiState.address = '0xfe4E75816551d9ca1635036385d55B11BE583fC2';
    wagmiState.isConnected = true;
    wagmiState.chainId = 99901;
    wagmiState.balanceValue = 10_000_000_000_000_000_000n;
    wagmiState.readContractsResults = [
      { status: 'success', result: 250_000_000_000_000_000_000n },
      { status: 'success', result: 100_000_000n },
      { status: 'success', result: 0n },
      { status: 'success', result: 0n },
      { status: 'success', result: 5_000_000_000_000_000_000n },
      { status: 'success', result: 0n },
      { status: 'success', result: 0n },
      { status: 'success', result: 0n },
      { status: 'success', result: 0n },
    ];
    wagmiState.simulateContract.mockReset().mockResolvedValue({
      result: [182_450_000_000_000_000_000n, 95_000n],
    });
    wagmiState.writeContractAsync.mockReset().mockResolvedValue('0x' + 'aa'.repeat(32));
    wagmiState.sendTransactionAsync.mockReset().mockResolvedValue('0x' + 'bb'.repeat(32));
    wagmiState.switchChainAsync.mockReset().mockResolvedValue(undefined);
    apiMocks.fetchStats.mockReset().mockResolvedValue({
      data: {
        hypeUsdPrice: '68.50',
        quoteUsdPrices: {
          [ELYSIUM_ADDRESSES.KNTQ.toLowerCase()]: '0.18',
          [ELYSIUM_ADDRESSES.USDC.toLowerCase()]: '1.00',
        },
      },
      isPreview: false,
    });
    apiMocks.requestBridgeQuote.mockReset();
    apiMocks.fetchBridgeStatus.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('quotes default HYPE -> KNTQ via V4Quoter, flips tokens, and executes 2-hop stock route selection', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={queryClient}>
        <SwapBridgeTerminal />
      </Providers>,
    );

    expect(screen.getByTestId('swap-route-pill')).toHaveTextContent('HYPE -> KNTQ');
    await waitFor(() => {
      expect(screen.getByTestId('swap-estimated-out')).toHaveTextContent('182.45');
    });
    expect(screen.getByTestId('swap-min-out')).toHaveTextContent('180.6255 KNTQ');

    // Submit native HYPE -> KNTQ swap directly through UniversalRouter
    fireEvent.click(screen.getByTestId('swap-submit-btn'));
    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: ELYSIUM_ADDRESSES.UniversalRouter,
          functionName: 'execute',
          value: 500_000_000_000_000_000n,
          chainId: 99901,
        }),
      );
    });

    // Open token picker for input and pick stock token wNVDAx -> 2-hop route via HYPE
    fireEvent.click(screen.getByTestId('swap-select-in'));
    const searchInput = screen.getByLabelText('Search Elysium tokens');
    fireEvent.change(searchInput, { target: { value: 'NVDA' } });
    fireEvent.click(screen.getByTestId('swap-token-option-wNVDAx'));

    expect(screen.getByTestId('swap-route-pill')).toHaveTextContent('wNVDAx -> HYPE -> KNTQ');
    expect(screen.getByTestId('swap-route-pill')).toHaveTextContent('V4 2-Hop');
  });

  it('switches to Bridge tab, fetches a cross-chain quote, executes deposit step, and displays live delivery tracker', async () => {
    const reqId = '0x' + 'cc'.repeat(32);
    apiMocks.requestBridgeQuote.mockResolvedValue({
      requestId: reqId,
      originChainId: 8453,
      destinationChainId: 99901,
      originCurrency: zeroAddress,
      destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
      amountIn: '50000000000000000',
      amountInFormatted: '0.05',
      amountInUsd: '78.66',
      amountOut: '1137371902073553937',
      amountOutFormatted: '1.1373',
      amountOutMin: '1125998183052818397',
      amountOutUsd: '78.52',
      gasFeeUsd: '0.02',
      relayerFeeUsd: '0.14',
      priceImpactPct: '-0.18',
      timeEstimateSec: 1,
      steps: [
        {
          id: 'deposit',
          kind: 'transaction',
          action: 'Confirm bridge deposit',
          description: 'Send ETH on Base',
          requestId: reqId,
          tx: {
            to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
            data: '0x1234',
            value: '50000000000000000',
            chainId: 8453,
          },
        },
      ],
    });
    apiMocks.fetchBridgeStatus.mockResolvedValue({
      requestId: reqId,
      status: 'success',
      inTxHashes: ['0x' + 'bb'.repeat(32)],
      txHashes: ['0x' + 'dd'.repeat(32)],
      originChainId: 8453,
      destinationChainId: 99901,
      details: null,
    });

    // Put wallet on Base (8453) so Bridge executes directly
    wagmiState.chainId = 8453;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={queryClient}>
        <SwapBridgeTerminal />
      </Providers>,
    );

    fireEvent.click(screen.getByTestId('terminal-tab-bridge'));
    expect(screen.getByTestId('bridge-panel')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByTestId('bridge-estimated-out')).toHaveTextContent('1.1373');
    });

    fireEvent.click(screen.getByTestId('bridge-submit-btn'));
    await waitFor(() => {
      expect(wagmiState.sendTransactionAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          to: '0xa5F565650890fBA1824Ee0F21EbBbF660a179934',
          data: '0x1234',
          value: 50000000000000000n,
          chainId: 8453,
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('bridge-delivery-tracker')).toHaveTextContent(
        'Arrived on Elysium as HYPE!',
      );
    });
  });
});
