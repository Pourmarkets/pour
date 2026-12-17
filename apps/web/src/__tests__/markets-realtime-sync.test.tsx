import { QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveStatusPill, MarketsDirectory } from '@/components/markets/MarketsDirectory';
import { Providers } from '@/components/Providers';
import { resetLiveFeedForTests } from '@/lib/liveFeed';
import type { WsLike } from '@/lib/ws';
import { PREVIEW_TOKENS, getPreviewStats } from './fixtures/previewData';

class ControlledWebSocket implements WsLike {
  static instances: ControlledWebSocket[] = [];
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  readonly sent: string[] = [];

  constructor(public readonly url: string) {
    ControlledWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitDrop(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }
}

const ORIGINAL_ENV = {
  APP_LIVE: process.env.NEXT_PUBLIC_APP_LIVE,
  API_URL: process.env.NEXT_PUBLIC_API_URL,
  WS_URL: process.env.NEXT_PUBLIC_WS_URL,
};

describe('Task 34 Part 1: /markets realtime sync, honest Delayed badge, and reconnect refetch', () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    ControlledWebSocket.instances = [];
    resetLiveFeedForTests();
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.example.test';
    process.env.NEXT_PUBLIC_WS_URL = 'wss://api.example.test';
    globalThis.WebSocket = ControlledWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    globalThis.WebSocket = originalWebSocket;
    globalThis.fetch = originalFetch;
    if (ORIGINAL_ENV.APP_LIVE === undefined) delete process.env.NEXT_PUBLIC_APP_LIVE;
    else process.env.NEXT_PUBLIC_APP_LIVE = ORIGINAL_ENV.APP_LIVE;
    if (ORIGINAL_ENV.API_URL === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = ORIGINAL_ENV.API_URL;
    if (ORIGINAL_ENV.WS_URL === undefined) delete process.env.NEXT_PUBLIC_WS_URL;
    else process.env.NEXT_PUBLIC_WS_URL = ORIGINAL_ENV.WS_URL;
  });

  it('updates a non-open token row on /markets over WS, flips to Delayed on drop, and refetches on reconnect', async () => {
    const tokenA = PREVIEW_TOKENS[0]!;
    const tokenB = PREVIEW_TOKENS[1]!;
    let tokensFetchCount = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    const liveStats = { ...getPreviewStats(), hypeUsdPrice: '64.00', hypeUsdAsOf: nowSec };

    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v1/stats')) {
        return Promise.resolve(
          new Response(JSON.stringify(liveStats), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (url.includes('/v1/tokens')) {
        tokensFetchCount += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [tokenA, tokenB],
              nextCursor: null,
              hasMore: false,
              limit: 24,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }) as typeof fetch;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { container } = render(
      <Providers queryClient={queryClient}>
        <MarketsDirectory />
      </Providers>,
    );

    await waitFor(() => {
      expect(screen.getByText(tokenB.name)).toBeInTheDocument();
    });
    expect(ControlledWebSocket.instances.length).toBe(1);
    const firstSock = ControlledWebSocket.instances[0]!;
    // Bare WS URL normalized to /ws
    expect(firstSock.url).toBe('wss://api.example.test/ws');

    act(() => {
      firstSock.emitOpen();
    });

    // Connected + fresh data -> Live badge
    await waitFor(() => {
      const pill = container.querySelector('[data-live-state="live"]');
      expect(pill).not.toBeNull();
      expect(pill).toHaveTextContent('Live');
    });

    // Global trade lands for tokenB (not open on any /token/<addr> page)
    act(() => {
      firstSock.emitMessage({
        type: 'trade',
        channel: 'trades',
        data: {
          token: tokenB.address,
          isBuy: true,
          amountQuote: '5000000000000000000',
          priceQuote: '0.0004',
          priceUsd: '0.0082',
          volumeUsd: '25000.00',
          marketCapUsd: '8200000.00',
          volume24hUsd: '950000.00',
          blockTimestamp: nowSec,
          txHash: `0x${'ab'.repeat(32)}`,
        },
      });
    });

    await waitFor(() => {
      const row = container.querySelector(`[data-token-address="${tokenB.address.toLowerCase()}"]`);
      expect(row).not.toBeNull();
      expect(row).toHaveTextContent('$8.20M');
      expect(row).toHaveTextContent('$950K');
    });

    // Kill the socket -> badge immediately switches to Delayed with elapsed age
    const fetchesBeforeDrop = tokensFetchCount;
    act(() => {
      firstSock.emitDrop();
    });

    await waitFor(() => {
      const delayed = container.querySelector('[data-live-state="delayed"]');
      expect(delayed).not.toBeNull();
      expect(delayed).toHaveTextContent(/Delayed/i);
    });

    // Wait for reconnect backoff (1s) and open the second socket -> refetches once and restores Live
    await waitFor(
      () => {
        expect(ControlledWebSocket.instances.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 3_000 },
    );
    const secondSock = ControlledWebSocket.instances[ControlledWebSocket.instances.length - 1]!;
    act(() => {
      secondSock.emitOpen();
    });

    await waitFor(() => {
      expect(tokensFetchCount).toBeGreaterThan(fetchesBeforeDrop);
      const liveAgain = container.querySelector('[data-live-state="live"]');
      expect(liveAgain).not.toBeNull();
      expect(liveAgain).toHaveTextContent('Live');
    });
  });

  it('transitions LiveStatusPill from Live to Delayed once data ages past 15 seconds', () => {
    const base = 1_765_400_000_000;
    const { rerender } = render(
      <LiveStatusPill status="connected" lastDataAtMs={base} nowMs={base + 14_000} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Live');

    rerender(<LiveStatusPill status="connected" lastDataAtMs={base} nowMs={base + 16_000} />);
    expect(screen.getByRole('status')).toHaveTextContent('Delayed · 16s ago');
  });
});
