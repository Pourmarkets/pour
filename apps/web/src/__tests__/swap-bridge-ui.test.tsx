import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { Navbar } from '@/components/layout/Navbar';
import { SwapBridgeTerminal } from '@/components/swap/SwapBridgeTerminal';
import { switchOrAddBridgeChain } from '@/lib/bridge';

const navMock = vi.hoisted(() => ({
  pathname: '/swap',
  params: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => navMock.params,
  usePathname: () => navMock.pathname,
}));

const wagmiState = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  balanceValue: 10_000_000_000_000_000_000n as bigint | undefined,
  balanceLoaded: true,
  readContractsResults: [] as Array<{ status: string; result: unknown }> | undefined,
  allowanceFetching: false,
  allowanceResults: undefined as Array<{ status: string; result: unknown }> | undefined,
  simulateContract: vi.fn(),
  writeContractAsync: vi.fn(),
  writeCallIndex: 0,
  swapTxHash: undefined as `0x${string}` | undefined,
  swapReceiptSuccess: false,
  approvalReceiptError: false,
  sendTransactionAsync: vi.fn(),
  switchChainAsync: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
}));

vi.mock('@/lib/wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/wagmi')>();
  return {
    ...actual,
    getSharedPublicClient: () => ({
      waitForTransactionReceipt: wagmiState.waitForTransactionReceipt,
    }),
  };
});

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
      data:
        wagmiState.isConnected && wagmiState.balanceLoaded && wagmiState.balanceValue !== undefined
          ? { value: wagmiState.balanceValue, decimals: 18, symbol: 'HYPE' }
          : undefined,
      refetch: vi.fn().mockResolvedValue(undefined),
    }),
    useReadContract: () => ({
      data: wagmiState.balanceLoaded ? 500_000_000n : undefined,
      refetch: vi.fn().mockResolvedValue(undefined),
    }),
    useReadContracts: (args?: { contracts?: readonly unknown[] }) => {
      const len = args?.contracts?.length ?? 0;
      if (len === 2) {
        return {
          data: wagmiState.allowanceResults,
          isFetching: wagmiState.allowanceFetching,
          refetch: vi.fn().mockResolvedValue(undefined),
        };
      }
      return {
        data: wagmiState.readContractsResults,
        isFetching: false,
        refetch: vi.fn().mockResolvedValue(undefined),
      };
    },
    usePublicClient: () => ({
      simulateContract: wagmiState.simulateContract,
    }),
    useWriteContract: () => {
      const idx = wagmiState.writeCallIndex;
      wagmiState.writeCallIndex += 1;
      return {
        writeContractAsync: wagmiState.writeContractAsync,
        data: idx % 2 === 0 ? wagmiState.swapTxHash : undefined,
        isPending: false,
        reset: vi.fn(),
      };
    },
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
    useWaitForTransactionReceipt: (args?: { hash?: `0x${string}` }) => ({
      data:
        args?.hash && wagmiState.swapReceiptSuccess
          ? { transactionHash: args.hash, status: 'success', logs: [] }
          : undefined,
      isLoading: false,
      isSuccess: Boolean(args?.hash && wagmiState.swapReceiptSuccess),
      isError: Boolean(args?.hash && wagmiState.approvalReceiptError),
      error: wagmiState.approvalReceiptError ? new Error('Approval reverted on-chain.') : null,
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

describe('SwapBridgeTerminal UI & Brutal Audit Regressions', () => {
  beforeEach(() => {
    navMock.pathname = '/swap';
    navMock.params = new URLSearchParams();
    wagmiState.address = '0xfe4E75816551d9ca1635036385d55B11BE583fC2';
    wagmiState.isConnected = true;
    wagmiState.chainId = 99901;
    wagmiState.balanceValue = 10_000_000_000_000_000_000n;
    wagmiState.balanceLoaded = true;
    wagmiState.allowanceFetching = false;
    wagmiState.allowanceResults = [
      { status: 'success', result: 0n },
      { status: 'success', result: [0n, 0, 0] },
    ];
    wagmiState.writeCallIndex = 0;
    wagmiState.swapTxHash = undefined;
    wagmiState.swapReceiptSuccess = false;
    wagmiState.approvalReceiptError = false;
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
    wagmiState.waitForTransactionReceipt.mockReset().mockResolvedValue({ status: 'success' });
    apiMocks.fetchStats.mockReset().mockResolvedValue({
      data: {
        hypeUsdPrice: '68.50',
        quoteUsdPrices: {
          // EIP-55 checksummed keys matching live /v1/stats
          [ELYSIUM_ADDRESSES.KNTQ]: '0.18',
          [ELYSIUM_ADDRESSES.USDC]: '1.00',
          [ELYSIUM_ADDRESSES.WNVDAX]: '140.00',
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

  it('quotes HYPE -> KNTQ via V4Quoter with EIP-55 USD price impact, executes swap, and does not infinite-loop on receipt', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <Providers queryClient={queryClient}>
        <SwapBridgeTerminal />
      </Providers>,
    );

    expect(screen.getByTestId('swap-route-pill')).toHaveTextContent('HYPE -> KNTQ');
    await waitFor(() => {
      expect(screen.getByTestId('swap-estimated-out')).toHaveTextContent('182.45');
    });
    expect(screen.getByTestId('swap-min-out')).toHaveTextContent('180.6255 KNTQ');
    expect(screen.getByTestId('swap-price-impact')).toBeInTheDocument();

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

    // Simulate receipt confirmation and prove V4Quoter does NOT enter an infinite refetch loop (C1)
    const callsBeforeReceipt = wagmiState.simulateContract.mock.calls.length;
    wagmiState.swapTxHash = ('0x' + 'aa'.repeat(32)) as `0x${string}`;
    wagmiState.swapReceiptSuccess = true;
    rerender(
      <Providers queryClient={queryClient}>
        <SwapBridgeTerminal />
      </Providers>,
    );
    await waitFor(() => {
      expect(wagmiState.simulateContract.mock.calls.length).toBe(callsBeforeReceipt + 1);
    });
    // Wait briefly and confirm no runaway infinite refetch loop
    await new Promise((r) => setTimeout(r, 80));
    expect(wagmiState.simulateContract.mock.calls.length).toBe(callsBeforeReceipt + 1);
  });

  it('blocks swap while ERC-20 allowance is fetching (no stale leak) and rejects scientific notation paste', async () => {
    wagmiState.allowanceFetching = true;
    wagmiState.allowanceResults = undefined;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={queryClient}>
        <SwapBridgeTerminal />
      </Providers>,
    );

    // Reject scientific notation paste ("1e-5" must NOT become "15")
    const input = screen.getByLabelText('Swap input amount') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1e-5' } });
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '0.5' } });

    // Pick wNVDAx -> 2-hop route + Checking allowance disabled state while fetching
    fireEvent.click(screen.getByTestId('swap-select-in'));
    const searchInput = screen.getByLabelText('Search Elysium tokens');
    fireEvent.change(searchInput, { target: { value: 'NVDA' } });
    fireEvent.click(screen.getByTestId('swap-token-option-wNVDAx'));

    expect(screen.getByTestId('swap-route-pill')).toHaveTextContent('wNVDAx -> HYPE -> KNTQ');
    await waitFor(() => {
      expect(screen.getByTestId('swap-submit-btn')).toHaveTextContent('Checking allowance');
      expect(screen.getByTestId('swap-submit-btn')).toBeDisabled();
    });
  });

  it('does not falsely lock Swap CTA as Insufficient balance while balance query has not loaded', async () => {
    wagmiState.balanceLoaded = false;
    wagmiState.balanceValue = undefined;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={queryClient}>
        <SwapBridgeTerminal />
      </Providers>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('swap-estimated-out')).toHaveTextContent('182.45');
    });
    expect(screen.getByTestId('swap-submit-btn')).not.toHaveTextContent('Insufficient');
  });

  it('waits for Step 1 ERC-20 approve receipt BEFORE sending Step 2 bridge deposit and renders failure alert cleanly', async () => {
    const reqId = '0x' + 'cc'.repeat(32);
    const approveHash = ('0x' + '11'.repeat(32)) as `0x${string}`;
    const depositHash = ('0x' + '22'.repeat(32)) as `0x${string}`;
    const order: string[] = [];

    wagmiState.sendTransactionAsync
      .mockImplementationOnce(() => {
        order.push('send-approve');
        return Promise.resolve(approveHash);
      })
      .mockImplementationOnce(() => {
        order.push('send-deposit');
        return Promise.resolve(depositHash);
      });
    wagmiState.waitForTransactionReceipt.mockImplementationOnce(() => {
      order.push('wait-approve-receipt');
      return Promise.resolve({ status: 'success' });
    });

    apiMocks.requestBridgeQuote.mockResolvedValue({
      requestId: reqId,
      originChainId: 8453,
      destinationChainId: 99901,
      originCurrency: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
      amountIn: '50000000',
      amountInFormatted: '50',
      amountInUsd: '50.00',
      amountOut: '730000000000000000',
      amountOutFormatted: '0.73',
      amountOutMin: '720000000000000000',
      amountOutUsd: '49.85',
      gasFeeUsd: '0.02',
      relayerFeeUsd: '0.13',
      priceImpactPct: '-0.18',
      timeEstimateSec: 1,
      steps: [
        {
          id: 'approve',
          kind: 'transaction',
          action: 'Approve USDC',
          description: 'Approve USDC',
          tx: {
            to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
            data: '0x095ea7b3',
            value: '0',
            chainId: 8453,
          },
        },
        {
          id: 'deposit',
          kind: 'transaction',
          action: 'Deposit USDC',
          description: 'Bridge USDC',
          requestId: reqId,
          tx: {
            to: '0x4cD00E387622C35bDDB9b4c962C136462338BC31',
            data: '0xe8017952',
            value: '0',
            chainId: 8453,
          },
        },
      ],
    });
    apiMocks.fetchBridgeStatus.mockResolvedValue({
      requestId: reqId,
      status: 'refund',
      inTxHashes: [depositHash],
      txHashes: [],
      originChainId: 8453,
      destinationChainId: 99901,
      details: 'Slippage exceeded during fill',
    });

    wagmiState.chainId = 8453;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={queryClient}>
        <SwapBridgeTerminal />
      </Providers>,
    );

    fireEvent.click(screen.getByTestId('terminal-tab-bridge'));
    fireEvent.click(screen.getByTestId('bridge-origin-token-USDC'));

    await waitFor(() => {
      expect(screen.getByTestId('bridge-estimated-out')).toHaveTextContent('0.73');
    });

    fireEvent.click(screen.getByTestId('bridge-submit-btn'));
    await waitFor(() => {
      expect(order).toEqual(['send-approve', 'wait-approve-receipt', 'send-deposit']);
    });

    await waitFor(() => {
      const tracker = screen.getByTestId('bridge-delivery-tracker');
      expect(tracker).toHaveAttribute('role', 'alert');
      expect(tracker).toHaveTextContent('Bridge refunded');
      expect(tracker).toHaveTextContent('Slippage exceeded during fill');
    });
  });

  it('Navbar shows Base + ETH (not hardcoded Elysium/HYPE) when connected to Base on /swap', () => {
    navMock.pathname = '/swap';
    wagmiState.isConnected = true;
    wagmiState.address = '0x000000000000000000000000000000000000901d';
    wagmiState.chainId = 8453;
    wagmiState.balanceValue = 1_500_000_000_000_000_000n;

    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    // No wrong-network button when on Base at /swap
    expect(screen.queryByRole('button', { name: 'Wrong network' })).toBeNull();

    const accountBtn = screen.getByRole('button', { name: /0x0000…901d/i });
    fireEvent.click(accountBtn);
    const menu = screen.getByRole('menu', { name: 'Wallet' });
    expect(menu).toHaveTextContent('Base');
    expect(menu).toHaveTextContent('1.50 ETH');
  });

  it('switchOrAddBridgeChain does not call wallet_addEthereumChain after user rejection (4001), but adds Base on 4902', async () => {
    const providerRequest = vi.fn().mockResolvedValue(null);
    const activeConnector = { getProvider: () => Promise.resolve({ request: providerRequest }) };

    // 4001 user rejection -> immediate return, NO wallet_addEthereumChain
    const rejectedErr = Object.assign(new Error('User rejected request'), { code: 4001 });
    const msg = await switchOrAddBridgeChain({
      chainId: 8453,
      switchChainAsync: vi.fn().mockRejectedValueOnce(rejectedErr),
      activeConnector,
    });
    expect(msg).toBe('Network switch cancelled in your wallet.');
    expect(providerRequest).not.toHaveBeenCalled();

    // 4902 missing chain -> calls wallet_addEthereumChain for Base (8453)
    const missingErr = Object.assign(new Error('Unrecognized chain ID'), { code: 4902 });
    const added = await switchOrAddBridgeChain({
      chainId: 8453,
      switchChainAsync: vi.fn().mockRejectedValueOnce(missingErr),
      activeConnector,
    });
    expect(added).toBeNull();
    expect(providerRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'wallet_addEthereumChain',
        params: [expect.objectContaining({ chainId: '0x2105', chainName: 'Base' })],
      }),
    );
  });
});
