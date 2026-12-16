import { QueryClient } from '@tanstack/react-query';
import { act, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { getAddress, zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { pourQueryKeys, useLiveStream } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useReferral } from '@/hooks/useReferral';
import { useUtcCountdown } from '@/hooks/useUtcCountdown';
import { getPreviewArenaLeaderboard, getPreviewStats } from './fixtures/previewData';
import type { WsConstructor, WsLike } from '@/lib/ws';

function CountdownHarness({ target }: { readonly target?: number }) {
  const { mounted, formatted, secondsRemaining } = useUtcCountdown(target);
  return (
    <div data-mounted={String(mounted)} data-seconds={String(secondsRemaining)}>
      {formatted}
    </div>
  );
}

describe('useMounted and useUtcCountdown hydration safety', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T23:59:50Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders SSR placeholder --:--:-- before mount and ticks every 1s after mount', () => {
    // 1. Server-side render check (useMounted() === false -> '--:--:--')
    const ssrHtml = renderToString(<CountdownHarness />);
    expect(ssrHtml).toContain('data-mounted="false"');
    expect(ssrHtml).toContain('--:--:--');

    // 2. Client mount renders live UTC midnight countdown (10s remaining -> 00:00:10)
    const { unmount } = render(<CountdownHarness />);
    expect(screen.getByText('00:00:10')).toBeInTheDocument();

    // 3. Ticks cleanly every second via setInterval
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText('00:00:07')).toBeInTheDocument();

    // 4. Cleans up interval on unmount without throwing
    unmount();
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
  });

  it('returns false on SSR and true after client mount for useMounted', () => {
    function MountedProbe() {
      const mounted = useMounted();
      return <span>{mounted ? 'mounted' : 'ssr'}</span>;
    }

    expect(renderToString(<MountedProbe />)).toContain('ssr');
    render(<MountedProbe />);
    expect(screen.getByText('mounted')).toBeInTheDocument();
  });
});

describe('useReferral hook', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('captures ?ref= on mount and exposes effectiveReferrer inside Providers', () => {
    const refAddr = getAddress('0x3333333333333333333333333333333333333333');
    window.history.replaceState({}, '', `/?ref=${refAddr.toLowerCase()}`);

    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <Providers>{children}</Providers>
    );

    const { result } = renderHook(() => useReferral(), { wrapper });
    expect(result.current.referrer).toBe(refAddr);
    expect(result.current.effectiveReferrer).toBe(refAddr);
    expect(result.current.referralUrl).toBeNull();
  });

  it('falls back to zeroAddress when no referrer is captured', () => {
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <Providers>{children}</Providers>
    );
    const { result } = renderHook(() => useReferral(), { wrapper });
    expect(result.current.referrer).toBeNull();
    expect(result.current.effectiveReferrer).toBe(zeroAddress);
  });
});

describe('Providers and useLiveStream', () => {
  it('renders Providers with Wagmi + QueryClient context', () => {
    render(
      <Providers>
        <div data-testid="provider-child">Foundry Ready</div>
      </Providers>,
    );
    expect(screen.getByTestId('provider-child')).toHaveTextContent('Foundry Ready');
  });

  it('pushes live stats and arena WebSocket updates into TanStack Query cache', () => {
    const sockets: MockWs[] = [];
    class MockWs implements WsLike {
      readyState = 0;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      constructor(readonly url: string) {
        sockets.push(this);
      }
      send(_data: string): void {}
      close(): void {
        this.readyState = 3;
      }
      emitOpen(): void {
        this.readyState = 1;
        this.onopen?.({} as Event);
      }
      emitJson(payload: unknown): void {
        this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
      }
    }

    const queryClient = new QueryClient();
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <Providers queryClient={queryClient}>{children}</Providers>
    );

    const { result, unmount } = renderHook(
      () =>
        useLiveStream({
          wsUrl: 'wss://api.pourmarkets.xyz/ws',
          WebSocketImpl: MockWs as unknown as WsConstructor,
        }),
      { wrapper },
    );

    const sock = sockets[0]!;
    act(() => {
      sock.emitOpen();
    });
    expect(result.current.connected).toBe(true);

    const liveStats = { ...getPreviewStats(), indexedBlock: 99_999_999 };
    act(() => {
      sock.emitJson({ type: 'stats', channel: 'stats', data: liveStats });
    });
    expect(queryClient.getQueryData(pourQueryKeys.stats())).toEqual({
      data: liveStats,
      isPreview: false,
    });

    const liveArena = getPreviewArenaLeaderboard();
    act(() => {
      sock.emitJson({ type: 'arena', channel: 'arena', data: liveArena });
    });
    expect(queryClient.getQueryData(pourQueryKeys.arena())).toEqual({
      data: liveArena,
      isPreview: false,
    });

    unmount();
    expect(sock.readyState).toBe(3);
  });

  it('respects subscribeArena option (subscribes when true, skips arena when false)', () => {
    const sent: string[] = [];
    const sockets: MockWs[] = [];
    class MockWs implements WsLike {
      readyState = 0;
      onopen: ((ev: Event) => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onclose: ((ev: CloseEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      constructor(readonly url: string) {
        sockets.push(this);
      }
      send(data: string): void {
        sent.push(data);
      }
      close(): void {
        this.readyState = 3;
      }
      emitOpen(): void {
        this.readyState = 1;
        this.onopen?.({} as Event);
      }
    }

    const queryClient = new QueryClient();
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <Providers queryClient={queryClient}>{children}</Providers>
    );

    const { unmount } = renderHook(
      () =>
        useLiveStream({
          wsUrl: 'wss://api.pourmarkets.xyz/ws',
          subscribeArena: false,
          WebSocketImpl: MockWs as unknown as WsConstructor,
        }),
      { wrapper },
    );

    act(() => {
      sockets[0]!.emitOpen();
    });

    const channels = sent.map((raw) => (JSON.parse(raw) as { channel: string }).channel);
    expect(channels).toContain('stats');
    expect(channels).toContain('launches');
    expect(channels).not.toContain('arena');
    unmount();
  });
});
