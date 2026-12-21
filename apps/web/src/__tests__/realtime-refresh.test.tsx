// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { getAddress, zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAIN_REFRESH_THROTTLE_MS,
  invalidateOnChainQueries,
  isOnChainQueryKey,
  useBlockChainRefresh,
} from '@/hooks/useChainRefresh';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { formatWalletError } from '@/lib/walletError';
import type { WsLike } from '@/lib/ws';

let mockBlockNumber: bigint | undefined = 100n;
const useBlockNumberSpy = vi.fn((_args?: unknown) => ({ data: mockBlockNumber }));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useBlockNumber: (args?: unknown) => {
      useBlockNumberSpy(args);
      return { data: mockBlockNumber };
    },
  };
});

class FakeWs implements WsLike {
  static instances: FakeWs[] = [];
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  readonly sent: Array<Record<string, unknown>> = [];

  constructor(public readonly url: string) {
    FakeWs.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  emitMessage(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

const TOKEN_A = getAddress('0x000000000000000000000000000000000001901d');
const HOLDER = getAddress('0x3333333333333333333333333333333333333333');
const USDC = getAddress('0x4444444444444444444444444444444444444444');

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('Block-driven chain refresh and dividend/claim WS topics (M2)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    FakeWs.instances = [];
    mockBlockNumber = 100n;
    useBlockNumberSpy.mockClear();
    process.env = {
      ...originalEnv,
      NEXT_PUBLIC_APP_LIVE: 'true',
      NEXT_PUBLIC_CHAIN_ID: '99901',
    };
    delete process.env.NEXT_PUBLIC_API_URL;
    delete process.env.NEXT_PUBLIC_WS_URL;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    process.env = { ...originalEnv };
  });

  it('classifies wagmi/on-chain query keys separately from indexer and blockNumber keys', () => {
    expect(isOnChainQueryKey(['readContract', { functionName: 'getAccountPortfolio' }])).toBe(true);
    expect(isOnChainQueryKey(['readContracts', { contracts: [] }])).toBe(true);
    expect(isOnChainQueryKey(['balance', { address: HOLDER }])).toBe(true);
    expect(isOnChainQueryKey(['zap-quote', TOKEN_A])).toBe(false);
    expect(isOnChainQueryKey(['blockNumber', { chainId: 99901 }])).toBe(false);
    expect(isOnChainQueryKey(pourQueryKeys.stats())).toBe(false);
    expect(isOnChainQueryKey(pourQueryKeys.claimsAll())).toBe(false);
  });

  it('runs block-driven invalidation without NEXT_PUBLIC_API_URL and throttles bursts to ~2s', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const onChainFetch = vi.fn(() => Promise.resolve('onchain-ok'));
    const indexerFetch = vi.fn(() => Promise.resolve('indexer-ok'));

    function Harness() {
      useBlockChainRefresh({ enabled: true });
      useQuery({
        queryKey: ['readContract', { functionName: 'getAccountPortfolio' }],
        queryFn: onChainFetch,
      });
      useQuery({
        queryKey: pourQueryKeys.stats(),
        queryFn: indexerFetch,
      });
      return null;
    }

    const view = render(<Harness />, { wrapper: makeWrapper(client) });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onChainFetch).toHaveBeenCalledTimes(1);
    expect(indexerFetch).toHaveBeenCalledTimes(1);

    // Block 101 arrives after initial seed -> invalidates active on-chain query immediately
    mockBlockNumber = 101n;
    view.rerender(<Harness />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(onChainFetch).toHaveBeenCalledTimes(2);
    expect(indexerFetch).toHaveBeenCalledTimes(1);

    // Rapid burst blocks 102 and 103 within 500ms -> throttled, coalesced into 1 trailing refresh
    vi.advanceTimersByTime(500);
    mockBlockNumber = 102n;
    view.rerender(<Harness />);
    vi.advanceTimersByTime(500);
    mockBlockNumber = 103n;
    view.rerender(<Harness />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(onChainFetch).toHaveBeenCalledTimes(2);

    // Advance past remaining throttle window -> trailing invalidation fires once
    await act(async () => {
      vi.advanceTimersByTime(CHAIN_REFRESH_THROTTLE_MS);
      await Promise.resolve();
    });
    expect(onChainFetch).toHaveBeenCalledTimes(3);
    expect(indexerFetch).toHaveBeenCalledTimes(1);
  });

  it('invalidates the expected indexer and on-chain query keys on dividend and claim WS messages', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');

    function StreamHarness() {
      useLiveStream({
        wsUrl: 'ws://127.0.0.1:4001/ws',
        subscribeArena: false,
        subscribeDividends: true,
        subscribeClaims: true,
        WebSocketImpl: FakeWs,
      });
      return null;
    }

    render(<StreamHarness />, { wrapper: makeWrapper(client) });
    await waitFor(() => expect(FakeWs.instances).toHaveLength(1));
    const ws = FakeWs.instances[0]!;
    act(() => {
      ws.emitOpen();
    });

    expect(ws.sent).toEqual(
      expect.arrayContaining([
        { type: 'subscribe', channel: 'dividend' },
        { type: 'subscribe', channel: 'claim' },
      ]),
    );

    invalidateSpy.mockClear();

    act(() => {
      ws.emitMessage({
        type: 'dividend',
        channel: 'dividend',
        data: {
          id: 'div-10',
          token: TOKEN_A,
          blockNumber: 120,
          blockTimestamp: 1_765_401_000,
          quoteAsset: zeroAddress,
          rewardAsset: USDC,
          quoteSpent: '1000000000000000000',
          rewardReceived: '64000000',
          amountUsd: '64.00',
          viaFiller: false,
          isEmergency: false,
          txHash: `0x${'ab'.repeat(32)}`,
        },
      });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: pourQueryKeys.tokenDetail(TOKEN_A),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: pourQueryKeys.tokensAll(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: pourQueryKeys.stats(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'active', predicate: expect.any(Function) }),
    );

    invalidateSpy.mockClear();

    act(() => {
      ws.emitMessage({
        type: 'claim',
        channel: 'claim',
        data: {
          id: 'claim-10',
          kind: 'dividend',
          account: HOLDER,
          token: TOKEN_A,
          asset: USDC,
          amount: '15000000',
          blockNumber: 121,
          blockTimestamp: 1_765_401_005,
          txHash: `0x${'cd'.repeat(32)}`,
        },
      });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: pourQueryKeys.claimsAll(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: pourQueryKeys.tokenDetail(TOKEN_A),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: pourQueryKeys.stats(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'active', predicate: expect.any(Function) }),
    );
  });

  it('skips on-chain queries marked meta.skipBlockRefresh during block invalidation while refreshing live balances', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const liveBalanceFetch = vi.fn(() => Promise.resolve('live-bal'));
    const staticConfigFetch = vi.fn(() => Promise.resolve('static-cfg'));

    function Harness() {
      useQuery({
        queryKey: ['balance', { address: HOLDER }],
        queryFn: liveBalanceFetch,
      });
      useQuery({
        queryKey: ['readContracts', { scope: 'launch-registry' }],
        queryFn: staticConfigFetch,
        meta: { skipBlockRefresh: true },
      });
      return null;
    }

    render(<Harness />, { wrapper: makeWrapper(client) });
    await waitFor(() => {
      expect(liveBalanceFetch).toHaveBeenCalledTimes(1);
      expect(staticConfigFetch).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await invalidateOnChainQueries(client);
    });

    await waitFor(() => {
      expect(liveBalanceFetch).toHaveBeenCalledTimes(2);
    });
    expect(staticConfigFetch).toHaveBeenCalledTimes(1);
  });

  it('formats EIP-1474 -32005 rate-limit errors with an actionable RPC message', () => {
    const rpcErr = Object.assign(new Error('Request exceeds defined limit.'), {
      shortMessage: 'Request exceeds defined limit.',
      cause: { code: -32005, message: 'Request exceeds defined limit.' },
    });
    expect(formatWalletError(rpcErr, 'Launch transaction failed.')).toBe(
      'The network is busy. Wait a moment and try again.',
    );
  });
});
