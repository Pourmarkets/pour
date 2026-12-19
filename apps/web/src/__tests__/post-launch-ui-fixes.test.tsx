import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { type ReactElement, useCallback, useState } from 'react';
import {
  type Address,
  encodeAbiParameters,
  getAddress,
  parseEther,
  zeroAddress,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketTokenRow } from '@/components/markets/MarketTokenRow';
import { Providers } from '@/components/Providers';
import { ClaimableDividendBox } from '@/components/token/ClaimableDividendBox';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { patchTokenTradeInCache, pourQueryKeys } from '@/hooks/useLiveStream';
import { resetLiveFeedForTests } from '@/lib/liveFeed';
import type { TokenDividendItem, TokenSummary } from '@/lib/schemas';

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  balanceWei: 0n as bigint | undefined,
  allowanceWei: 0n as bigint | undefined,
  refetchBalance: vi.fn().mockResolvedValue({ data: 0n }),
  refetchAllowance: vi.fn().mockResolvedValue({ data: 0n }),
  writeContractAsync: vi.fn(),
  receiptByHash: new Map<string, { isLoading: boolean; isSuccess: boolean }>(),
  publicClientCall: vi.fn(),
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
    usePublicClient: () => ({ call: wagmiMock.publicClientCall }),
    useReadContract: (config?: { functionName?: string; query?: { enabled?: boolean } }) => {
      if (config?.query?.enabled === false) {
        return {
          data: undefined,
          isLoading: false,
          refetch:
            config.functionName === 'allowance'
              ? wagmiMock.refetchAllowance
              : wagmiMock.refetchBalance,
        };
      }
      if (config?.functionName === 'balanceOf') {
        return {
          data: wagmiMock.balanceWei,
          isLoading: false,
          refetch: wagmiMock.refetchBalance,
        };
      }
      if (config?.functionName === 'allowance') {
        return {
          data: wagmiMock.allowanceWei,
          isLoading: false,
          refetch: wagmiMock.refetchAllowance,
        };
      }
      return { data: undefined, isLoading: false, refetch: vi.fn() };
    },
    useReadContracts: () => ({ data: undefined, isLoading: false, refetch: vi.fn() }),
    useWriteContract: function useMockWriteContract() {
      const [data, setData] = useState<`0x${string}` | undefined>(undefined);
      const [isPending, setIsPending] = useState(false);
      const writeContractAsync = useCallback(async (params: unknown) => {
        setIsPending(true);
        try {
          const hash = (await wagmiMock.writeContractAsync(params)) as `0x${string}`;
          setData(hash);
          return hash;
        } finally {
          setIsPending(false);
        }
      }, []);
      const reset = useCallback(() => {
        setData(undefined);
      }, []);
      return {
        writeContractAsync,
        data,
        isPending,
        error: null,
        reset,
      };
    },
    useWaitForTransactionReceipt: ({ hash }: { hash?: `0x${string}` }) => {
      if (!hash) return { data: undefined, isLoading: false, isSuccess: false };
      const match = wagmiMock.receiptByHash.get(hash);
      return {
        data: undefined,
        isLoading: match?.isLoading ?? false,
        isSuccess: match?.isSuccess ?? false,
      };
    },
    useConnect: () => ({
      connectors: [{ id: 'injected', name: 'Injected', type: 'injected' }],
      connect: vi.fn(),
      connectAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({ disconnect: vi.fn() }),
    useSwitchChain: () => ({
      switchChain: vi.fn(),
      switchChainAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
  };
});

const TEST_TOKEN: TokenSummary = {
  address: getAddress('0x100000000000000000000000000000000000901d'),
  poolId: `0x${'11'.repeat(32)}`,
  name: 'Test Wink',
  symbol: 'WINK',
  creator: getAddress('0x8888000000000000000000000000000000000001'),
  quoteAsset: zeroAddress,
  vaultMode: 0,
  dividendRewardAsset: getAddress('0x0000000000000000000000000000000000000002'),
  xHandleHash: `0x${'00'.repeat(32)}`,
  xHandle: null,
  isCto: false,
  ctoOriginAddress: null,
  totalFeeBps: 100,
  feeLocked: false,
  antiSniperEnabled: false,
  launchedAt: 1_790_000_000,
  priceUsd: '0.000002802568298238',
  marketCapUsd: '2802.57',
  volume24hUsd: '13.20',
  totalDividendsUsd: '0',
  imageUrl: null,
};

const CONTRACT_ENV_KEYS = [
  'NEXT_PUBLIC_APP_LIVE',
  'NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS',
  'NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS',
  'NEXT_PUBLIC_ZAP_ROUTER_ADDRESS',
  'NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS',
  'NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS',
  'NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS',
  'NEXT_PUBLIC_DAILY_ARENA_ADDRESS',
  'NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS',
  'NEXT_PUBLIC_POUR_LENS_ADDRESS',
] as const;

let envBackup = new Map<string, string | undefined>();

function renderWithQueryClient(ui: ReactElement, queryClient?: QueryClient) {
  const qc =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return {
    qc,
    ...render(<Providers queryClient={qc}>{ui}</Providers>),
  };
}

beforeEach(() => {
  envBackup = new Map(CONTRACT_ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.NEXT_PUBLIC_APP_LIVE = 'true';
  process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
  process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
  process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
  process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
  process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
  process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
  process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
  process.env.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS = '0x1111000000000000000000000000000000000008';
  process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000009';

  wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
  wagmiMock.isConnected = true;
  wagmiMock.chainId = 99901;
  wagmiMock.balanceWei = 0n;
  wagmiMock.allowanceWei = 0n;
  wagmiMock.refetchBalance.mockReset().mockResolvedValue({ data: 0n });
  wagmiMock.refetchAllowance.mockReset().mockResolvedValue({ data: 0n });
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.receiptByHash.clear();
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({
    data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('0.099')]),
  });
});

afterEach(() => {
  for (const [k, v] of envBackup.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('Part 1 — ZapTradePanel reset after swap, readable sell amounts, and zero-balance state', () => {
  it('trims 25/50/75/100% display while submitting the exact 18-decimal balance on 100% sell, then resets after confirmation', async () => {
    const exactBalance = 2336984726925827183862649n;
    const sellTxHash = `0x${'aa'.repeat(32)}` as `0x${string}`;
    wagmiMock.balanceWei = exactBalance;
    wagmiMock.allowanceWei = exactBalance;
    wagmiMock.writeContractAsync.mockResolvedValueOnce(sellTxHash);
    wagmiMock.receiptByHash.set(sellTxHash, { isLoading: true, isSuccess: false });

    const { rerender, qc } = renderWithQueryClient(<ZapTradePanel token={TEST_TOKEN} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
    const sellInput = screen.getByLabelText('You sell ($WINK)') as HTMLInputElement;

    fireEvent.click(screen.getByRole('button', { name: '25%' }));
    expect(sellInput.value).not.toMatch(/\.\d{5,}$/);
    expect(sellInput.value).toBe('584246.18');

    fireEvent.click(screen.getByRole('button', { name: '100%' }));
    // Never renders raw 18-decimal string
    expect(sellInput.value).toBe('2336984.72');
    expect(sellInput.value).not.toBe('2336984.726925827183862649');

    await waitFor(() => {
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/0\.099 HYPE/i);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Sell $WINK' }));

    await waitFor(() => {
      expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
    });

    const sellCall = wagmiMock.writeContractAsync.mock.calls[0]?.[0] as {
      functionName: string;
      args: [unknown, bigint, bigint, Address, boolean, number, bigint];
    };
    expect(sellCall.functionName).toBe('sellExactMeme');
    // Exact full on-chain balance bigint is sent underneath
    expect(sellCall.args[1]).toBe(exactBalance);

    // Confirm sell & drop balance to 0
    wagmiMock.receiptByHash.set(sellTxHash, { isLoading: false, isSuccess: true });
    wagmiMock.balanceWei = 0n;
    wagmiMock.allowanceWei = 0n;

    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel token={TEST_TOKEN} />
      </Providers>,
    );

    await waitFor(() => {
      expect((screen.getByLabelText('You sell ($WINK)') as HTMLInputElement).value).toBe('');
    });
    expect(wagmiMock.refetchBalance).toHaveBeenCalled();
    expect(wagmiMock.refetchAllowance).toHaveBeenCalled();
    expect(screen.queryByTestId('zap-quote-error')).not.toBeInTheDocument();
    expect(screen.queryByText(/0\.099 HYPE/i)).not.toBeInTheDocument();
  });

  it('clears the buy input and old quote after a confirmed buy', async () => {
    const buyTxHash = `0x${'bb'.repeat(32)}` as `0x${string}`;
    wagmiMock.publicClientCall.mockResolvedValue({
      data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('2336984')]),
    });
    wagmiMock.writeContractAsync.mockResolvedValueOnce(buyTxHash);
    wagmiMock.receiptByHash.set(buyTxHash, { isLoading: true, isSuccess: false });

    const { rerender, qc } = renderWithQueryClient(<ZapTradePanel token={TEST_TOKEN} />);

    const buyInput = screen.getByLabelText('You pay (HYPE)') as HTMLInputElement;
    fireEvent.change(buyInput, { target: { value: '0.1' } });

    await waitFor(() => {
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/2,336,984/);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Buy $WINK' }));
    await waitFor(() => {
      expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
    });

    wagmiMock.receiptByHash.set(buyTxHash, { isLoading: false, isSuccess: true });
    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel token={TEST_TOKEN} />
      </Providers>,
    );

    await waitFor(() => {
      expect((screen.getByLabelText('You pay (HYPE)') as HTMLInputElement).value).toBe('');
    });
    expect(wagmiMock.refetchBalance).toHaveBeenCalled();
    expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/^~0 \$WINK$/);
  });

  it('disables Sell with a clear message and never shows Quote unavailable when balance is 0', () => {
    wagmiMock.balanceWei = 0n;
    wagmiMock.allowanceWei = 0n;
    wagmiMock.publicClientCall.mockRejectedValue(new Error('insufficient balance'));

    renderWithQueryClient(<ZapTradePanel token={TEST_TOKEN} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));

    expect(screen.getByText(/You have no \$WINK to sell/i)).toBeInTheDocument();
    expect(screen.queryByTestId('zap-quote-error')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sell $WINK' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '100%' })).toBeDisabled();
  });
});

describe('Part 2 — Approve button visibility and allowance refetch', () => {
  it('hides Approve when balance is 0, amount is 0, allowance is loading, or allowance already covers amount', () => {
    // 1. Balance is 0, even if user types an amount -> Approve stays hidden
    wagmiMock.balanceWei = 0n;
    wagmiMock.allowanceWei = 0n;
    const { rerender, qc } = renderWithQueryClient(<ZapTradePanel token={TEST_TOKEN} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
    fireEvent.change(screen.getByLabelText('You sell ($WINK)'), { target: { value: '100' } });
    expect(screen.queryByRole('button', { name: /Approve \$WINK/i })).not.toBeInTheDocument();

    // 2. Balance > 0, amount > 0, allowance still loading (undefined) -> Approve stays hidden
    wagmiMock.balanceWei = parseEther('1000');
    wagmiMock.allowanceWei = undefined;
    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel token={TEST_TOKEN} />
      </Providers>,
    );
    expect(screen.queryByRole('button', { name: /Approve \$WINK/i })).not.toBeInTheDocument();

    // 3. Allowance loaded and covers amount -> Approve stays hidden
    wagmiMock.allowanceWei = parseEther('100');
    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel token={TEST_TOKEN} />
      </Providers>,
    );
    expect(screen.queryByRole('button', { name: /Approve \$WINK/i })).not.toBeInTheDocument();

    // 4. Amount cleared to 0 while allowance is 0 -> Approve stays hidden
    wagmiMock.allowanceWei = 0n;
    fireEvent.change(screen.getByLabelText('You sell ($WINK)'), { target: { value: '' } });
    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel token={TEST_TOKEN} />
      </Providers>,
    );
    expect(screen.queryByRole('button', { name: /Approve \$WINK/i })).not.toBeInTheDocument();
  });

  it('shows Approve only when amount > 0 and allowance < amount, refetches on approve and swap, and never reappears after full sell', async () => {
    const balance = parseEther('500');
    const approveHash = `0x${'cc'.repeat(32)}` as `0x${string}`;
    const sellHash = `0x${'dd'.repeat(32)}` as `0x${string}`;
    wagmiMock.balanceWei = balance;
    wagmiMock.allowanceWei = 0n;
    wagmiMock.writeContractAsync
      .mockResolvedValueOnce(approveHash)
      .mockResolvedValueOnce(sellHash);
    wagmiMock.receiptByHash.set(approveHash, { isLoading: true, isSuccess: false });
    wagmiMock.receiptByHash.set(sellHash, { isLoading: true, isSuccess: false });

    const { rerender, qc } = renderWithQueryClient(<ZapTradePanel token={TEST_TOKEN} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
    fireEvent.click(screen.getByRole('button', { name: '100%' }));

    // Needs approval -> Approve button visible
    const approveBtn = screen.getByRole('button', { name: 'Approve $WINK' });
    expect(approveBtn).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sell $WINK' })).toBeDisabled();

    fireEvent.click(approveBtn);
    await waitFor(() => {
      expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
    });

    // Confirm approve -> refetches allowance and hides Approve once allowance covers amount
    wagmiMock.receiptByHash.set(approveHash, { isLoading: false, isSuccess: true });
    wagmiMock.allowanceWei = balance;
    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel token={TEST_TOKEN} />
      </Providers>,
    );

    await waitFor(() => {
      expect(wagmiMock.refetchAllowance).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('button', { name: /Approve \$WINK/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sell $WINK' })).toBeEnabled();

    // Execute full sell and confirm -> allowance drops to 0, balance drops to 0
    await waitFor(() => {
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/0\.099 HYPE/i);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sell $WINK' }));
    await waitFor(() => {
      expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(2);
    });

    wagmiMock.receiptByHash.set(sellHash, { isLoading: false, isSuccess: true });
    wagmiMock.balanceWei = 0n;
    wagmiMock.allowanceWei = 0n;
    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel token={TEST_TOKEN} />
      </Providers>,
    );

    await waitFor(() => {
      expect(wagmiMock.refetchAllowance).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByRole('button', { name: /Approve \$WINK/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Approval confirmed!')).not.toBeInTheDocument();
  });
});

describe('Part 3 — Unified 24h change across /markets row and token page', () => {
  it('renders identical -0.5% on MarketTokenRow and TokenDetailView on first load, after reload, after a live trade, and — when untraded', async () => {
    resetLiveFeedForTests();
    const tokenWithRef: TokenSummary = {
      ...TEST_TOKEN,
      priceUsd: '0.000002802568298238',
      price24hRefUsd: '0.000002816045041602',
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/candles')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              token: tokenWithRef,
              candles: [
                {
                  bucket: 1_790_000_060,
                  open: '0.000002816045041602',
                  high: '0.000002816045041602',
                  low: '0.000002816045041602',
                  close: '0.000002816045041602',
                  volumeQuote: '0.1',
                  volumeUsd: '6.63',
                  trades: 1,
                },
                {
                  bucket: 1_790_000_120,
                  open: '0.000002802568298238',
                  high: '0.000002802568298238',
                  low: '0.000002802568298238',
                  close: '0.000002802568298238',
                  volumeQuote: '0.099',
                  volumeUsd: '6.56',
                  trades: 1,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/v1/stats')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              dailyPotUsd: '0.01',
              dailyPotHype: '218900000000000',
              totalUnclaimedXUsd: '0',
              totalDividendsPaidUsd: '0',
              totalPourBurned: '0',
              totalLaunches: 1,
              totalVolume24hUsd: '13.20',
              hypeUsdPrice: '66.28',
              hypeUsdAsOf: Math.floor(Date.now() / 1000),
              freshnessState: 'live',
              indexedBlock: 27_460_000,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            token: tokenWithRef,
            recentSwaps: [],
            recentConversions: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as typeof fetch;

    const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
    process.env.NEXT_PUBLIC_API_URL = 'https://api.example.test';
    try {
      // 1. MarketTokenRow (first load, no livePatch) -> -0.5%
      const { unmount: unmountRow } = renderWithQueryClient(
        <MarketTokenRow token={tokenWithRef} nowSeconds={1_790_000_200} />,
      );
      expect(screen.getByText('-0.5%')).toBeInTheDocument();
      unmountRow();

      // 2. TokenDetailView -> -0.5% today (exact same number)
      const { unmount: unmountDetail } = renderWithQueryClient(
        <TokenDetailView address={tokenWithRef.address} />,
      );
      await waitFor(() => {
        expect(screen.getByText('-0.5% today')).toBeInTheDocument();
      });
      unmountDetail();

      // 3. After a live WebSocket trade patches cache -> still computed from the same reference price (not +0.0% or drifting delta)
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const listKey = pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 24 });
      qc.setQueryData(listKey, {
        data: { items: [tokenWithRef], nextCursor: null, hasMore: false, limit: 24 },
        isPreview: false,
      });
      patchTokenTradeInCache(qc, {
        token: getAddress(tokenWithRef.address),
        isBuy: true,
        amountQuote: '100000000000000000',
        priceQuote: '0.0000000467',
        priceUsd: '0.000003097649545762', // +10.0% vs 0.000002816045041602
        volumeUsd: '6.63',
        blockTimestamp: 1_790_000_220,
        txHash: `0x${'ef'.repeat(32)}`,
      });
      const updatedToken = qc.getQueryData<{ data: { items: TokenSummary[] } }>(listKey)?.data
        .items[0];
      expect(updatedToken).toBeDefined();
      const { unmount: unmountLiveRow } = renderWithQueryClient(
        <MarketTokenRow token={updatedToken!} nowSeconds={1_790_000_220} />,
        qc,
      );
      expect(screen.getByText('+10.0%')).toBeInTheDocument();
      unmountLiveRow();

      // 4. Reload (fresh liveFeed state) with same updatedToken -> still +10.0%
      resetLiveFeedForTests();
      const { unmount: unmountReloadRow } = renderWithQueryClient(
        <MarketTokenRow token={updatedToken!} nowSeconds={1_790_000_240} />,
      );
      expect(screen.getByText('+10.0%')).toBeInTheDocument();
      unmountReloadRow();

      // 5. Untraded token (price24hRefUsd = null) -> both MarketTokenRow and TokenDetailView show —
      const untraded: TokenSummary = {
        ...TEST_TOKEN,
        priceUsd: '0',
        price24hRefUsd: null,
      };
      const { unmount: unmountUntradedRow } = renderWithQueryClient(
        <MarketTokenRow token={untraded} nowSeconds={1_790_000_240} />,
      );
      expect(screen.getByText('—')).toBeInTheDocument();
      unmountUntradedRow();

      globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/candles')) {
          return Promise.resolve(
            new Response(JSON.stringify({ token: untraded, candles: [] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        if (url.includes('/v1/stats')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                dailyPotUsd: '0',
                dailyPotHype: '0',
                totalUnclaimedXUsd: '0',
                totalDividendsPaidUsd: '0',
                totalPourBurned: '0',
                totalLaunches: 1,
                totalVolume24hUsd: '0',
                hypeUsdPrice: '66.28',
                hypeUsdAsOf: Math.floor(Date.now() / 1000),
                freshnessState: 'live',
                indexedBlock: 27_460_000,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ token: untraded, recentSwaps: [], recentConversions: [] }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }) as typeof fetch;

      renderWithQueryClient(<TokenDetailView address={untraded.address} />);
      await waitFor(() => {
        expect(screen.getByTestId('token-change-24h')).toHaveTextContent(/^—$/);
      });
    } finally {
      globalThis.fetch = origFetch;
      if (prevApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
      else process.env.NEXT_PUBLIC_API_URL = prevApiUrl;
    }
  });
});

describe('Part 4 — Dividend box copy without active stream and no em-dash inside sentences', () => {
  it('shows plain no-drip copy when no stream is active, real time left during a 6h stream, and finished-stream copy after 6h', () => {
    const kntqToken: TokenSummary = {
      ...TEST_TOKEN,
      dividendRewardAsset: ELYSIUM_ADDRESSES.KNTQ,
    };

    // 1. No conversions yet -> plain no-drip sentence, zero "— left", zero "— KNTQ"
    wagmiMock.isConnected = false;
    wagmiMock.address = undefined;
    const { rerender, qc } = renderWithQueryClient(
      <ClaimableDividendBox token={kntqToken} recentConversions={[]} />,
    );
    expect(
      screen.getByText(
        'No drip yet. The first one starts once trading fees reach the conversion amount.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/— left/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Next drip is streaming/i)).not.toBeInTheDocument();
    expect(screen.queryByText('— KNTQ')).not.toBeInTheDocument();

    // 2. Active stream (started 1h ago -> 5h 0m left)
    const nowSec = Math.floor(Date.now() / 1000);
    const activeConversion: TokenDividendItem = {
      id: 'conv-1',
      blockNumber: 1000,
      blockTimestamp: nowSec - 3600,
      quoteAsset: zeroAddress,
      rewardAsset: ELYSIUM_ADDRESSES.KNTQ,
      quoteSpent: parseEther('0.1').toString(),
      rewardReceived: parseEther('5').toString(),
      amountUsd: '6.60',
      viaFiller: false,
      isEmergency: false,
      txHash: `0x${'12'.repeat(32)}`,
    };
    rerender(
      <Providers queryClient={qc}>
        <ClaimableDividendBox token={kntqToken} recentConversions={[activeConversion]} />
      </Providers>,
    );
    expect(
      screen.getByText(/Paid to holders so far in KNTQ\. Next drip is streaming, 5h 0m left\./i),
    ).toBeInTheDocument();

    // 3. Past conversion finished streaming (>6h ago) -> does not wrap modulo 6h or show "— left"
    const finishedConversion: TokenDividendItem = {
      ...activeConversion,
      id: 'conv-old',
      blockTimestamp: nowSec - 8 * 3600,
    };
    rerender(
      <Providers queryClient={qc}>
        <ClaimableDividendBox token={kntqToken} recentConversions={[finishedConversion]} />
      </Providers>,
    );
    expect(
      screen.getByText(
        'Paid to holders so far in KNTQ. Next drip starts once trading fees reach the conversion amount.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/— left/i)).not.toBeInTheDocument();
  });

  it('never prints an em-dash inside any sentence across production web source files', () => {
    const srcRoot = path.resolve(process.cwd(), 'src');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__') continue;
          walk(full);
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
          lines.forEach((line, idx) => {
            const trimmed = line.trim();
            if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
              return;
            }
            // Catch em-dash used inside prose sentences (space-emdash-space followed by sentence text ending in .) or "— <UNIT>"
            if (/\s—\s[a-z0-9]/i.test(line) && !trimmed.includes('Expired — Sweepable') && !trimmed.includes('POUR — ')) {
              offenders.push(`${path.relative(srcRoot, full)}:${idx + 1}: ${trimmed}`);
            }
            if (/[`'"]—\s+(HYPE|\$\{)/i.test(line)) {
              offenders.push(`${path.relative(srcRoot, full)}:${idx + 1}: ${trimmed}`);
            }
          });
        }
      }
    };
    walk(srcRoot);
    expect(offenders).toEqual([]);
  });
});
