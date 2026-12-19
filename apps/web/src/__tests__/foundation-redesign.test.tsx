import fs from 'node:fs';
import path from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeesSection } from '@/components/home/FeesSection';
import { Providers } from '@/components/Providers';
import { Navbar } from '@/components/layout/Navbar';
import { WalletModal } from '@/components/layout/WalletModal';
import { WordReveal } from '@/components/motion/MotionPrimitives';
import { PageTransitionProvider } from '@/components/motion/PageTransition';
import { SmoothScroll } from '@/components/motion/SmoothScroll';

const navMock = vi.hoisted(() => ({
  pathname: '/',
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navMock.pathname,
  useRouter: () => ({
    push: navMock.push,
  }),
}));

const lenisMock = vi.hoisted(() => ({
  instances: [] as Array<{
    options: Record<string, unknown>;
    raf: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    scrollTo: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('lenis', () => ({
  default: class MockLenis {
    readonly raf = vi.fn();
    readonly destroy = vi.fn();
    readonly scrollTo = vi.fn();
    readonly options: Record<string, unknown>;

    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      lenisMock.instances.push(this);
    }
  },
}));

interface MockConnector {
  readonly id: string;
  readonly uid?: string;
  readonly name: string;
  readonly type: string;
  readonly icon?: string;
}

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  accountChainId: undefined as number | undefined,
  activeConnector: undefined as MockConnector | undefined,
  connectors: [] as MockConnector[],
  connectAsync: vi.fn(),
  connectReset: vi.fn(),
  disconnect: vi.fn(),
  disconnectAsync: vi.fn(),
  switchChainAsync: vi.fn(),
  isSwitching: false,
  isConnecting: false,
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiMock.address,
      isConnected: wagmiMock.isConnected,
      chainId: wagmiMock.accountChainId ?? wagmiMock.chainId,
      connector: wagmiMock.activeConnector,
    }),
    useBalance: () => ({
      data: wagmiMock.isConnected ? { value: 5_000_000_000_000_000_000n, decimals: 18 } : undefined,
    }),
    useChainId: () => wagmiMock.chainId,
    useConnect: () => ({
      connectors: wagmiMock.connectors,
      connect: wagmiMock.connectAsync,
      connectAsync: wagmiMock.connectAsync,
      reset: wagmiMock.connectReset,
      isPending: wagmiMock.isConnecting,
      error: null,
    }),
    useDisconnect: () => ({
      disconnect: wagmiMock.disconnect,
      disconnectAsync: wagmiMock.disconnectAsync,
    }),
    useSwitchChain: () => ({
      switchChain: wagmiMock.switchChainAsync,
      switchChainAsync: wagmiMock.switchChainAsync,
      isPending: wagmiMock.isSwitching,
      error: null,
    }),
  };
});

function mockMatchMedia(reducedMotion: boolean): void {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

const originalMatchMedia = window.matchMedia;
const originalIntersectionObserver = globalThis.IntersectionObserver;

beforeEach(() => {
  navMock.pathname = '/';
  navMock.push.mockReset();
  lenisMock.instances = [];
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.accountChainId = undefined;
  wagmiMock.activeConnector = undefined;
  wagmiMock.connectors = [];
  wagmiMock.connectAsync.mockReset();
  wagmiMock.connectReset.mockReset();
  wagmiMock.disconnect.mockReset();
  wagmiMock.disconnectAsync.mockReset();
  wagmiMock.switchChainAsync.mockReset();
  wagmiMock.isSwitching = false;
  wagmiMock.isConnecting = false;
  mockMatchMedia(false);
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  globalThis.IntersectionObserver = originalIntersectionObserver;
  vi.useRealTimers();
});

describe('WordReveal', () => {
  it('splits words with staggered --i index and reveals once at 30% visibility', () => {
    let observerCallback: IntersectionObserverCallback | null = null;
    let observerOptions: IntersectionObserverInit | undefined;
    const disconnect = vi.fn();

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds: readonly number[] = [];
      constructor(cb: IntersectionObserverCallback, opts?: IntersectionObserverInit) {
        observerCallback = cb;
        observerOptions = opts;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect = disconnect;
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    globalThis.IntersectionObserver = MockIntersectionObserver;

    const { container } = render(<WordReveal text="Launch it. Let it purr." as="h2" />);
    const heading = container.querySelector('h2');
    expect(heading).toHaveClass('pour-rv');
    expect(heading).not.toHaveClass('pour-rv-in');
    expect(observerOptions?.threshold).toBe(0.3);

    const words = container.querySelectorAll<HTMLSpanElement>('.pour-rv-w');
    expect(words).toHaveLength(5);
    expect(words[0]?.style.getPropertyValue('--i')).toBe('0');
    expect(words[4]?.style.getPropertyValue('--i')).toBe('4');

    act(() => {
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    expect(heading).toHaveClass('pour-rv-in');
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('reveals immediately without waiting for IntersectionObserver when reduced motion is enabled', () => {
    mockMatchMedia(true);
    const { container } = render(<WordReveal text="Instant visible words" />);
    expect(container.querySelector('h2')).toHaveClass('pour-rv-in');
  });

  it('reveals standalone /fees h1 immediately and keeps /docs/fees split bar shrinkable within container width', () => {
    class NeverIntersectingObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds: readonly number[] = [];
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    globalThis.IntersectionObserver = NeverIntersectingObserver;

    const { container } = render(<FeesSection headingAs="h1" />);
    expect(container.querySelector('h1')).toHaveClass('pour-rv-in');

    const css = fs.readFileSync(path.resolve(__dirname, '../app/globals.css'), 'utf8');
    expect(css).toMatch(/\.pour-fees-top\s+h1\b/);
    expect(css).toMatch(/\.pour-dsplit\s+div\s*\{[^}]*flex:\s*0\s+1\s+var\(--w\)/);
  });
});

describe('PageTransitionProvider', () => {
  it('calls router.push immediately on click and finishes the gold wipe in under 400ms', () => {
    vi.useFakeTimers();

    const { container } = render(
      <PageTransitionProvider>
        <a href="/arena">Arena</a>
      </PageTransitionProvider>,
    );

    const wipe = container.querySelector('.pour-wipe');
    expect(wipe).toHaveAttribute('data-wipe-phase', 'idle');

    fireEvent.click(screen.getByRole('link', { name: 'Arena' }));
    expect(navMock.push).toHaveBeenCalledTimes(1);
    expect(navMock.push).toHaveBeenCalledWith('/arena');
    expect(wipe).toHaveAttribute('data-wipe-phase', 'cover');
    expect(wipe).toHaveClass('cover');

    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(wipe).toHaveAttribute('data-wipe-phase', 'leave');
    expect(wipe).toHaveClass('leave');

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(wipe).toHaveAttribute('data-wipe-phase', 'idle');
  });

  it('keeps CSS wipe duration under 400ms and hero headline reveal within 800ms', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../app/globals.css'), 'utf8');
    const coverMatch = css.match(/\.pour-wipe\.cover\s*\{[^}]*transition:\s*transform\s+([0-9.]+)s/);
    const leaveMatch = css.match(/\.pour-wipe\.leave\s*\{[^}]*transition:\s*transform\s+([0-9.]+)s/);
    expect(coverMatch).not.toBeNull();
    expect(leaveMatch).not.toBeNull();
    const totalWipeMs = (Number(coverMatch![1]) + Number(leaveMatch![1])) * 1000;
    expect(totalWipeMs).toBeLessThan(400);

    const heroRule = css.match(/\.pour-hero-l\s*\{[^}]*\}/);
    expect(heroRule).not.toBeNull();
    const durMatch = heroRule![0].match(/animation:\s*pour-drop\s+([0-9.]+)s/);
    const delayMatch = heroRule![0].match(/calc\(var\(--i,\s*0\)\s*\*\s*([0-9.]+)ms\s*\+\s*([0-9.]+)ms\)/);
    expect(durMatch).not.toBeNull();
    expect(delayMatch).not.toBeNull();
    // 29 letters (indices 0..28) in "Memes with something real inside."
    const maxEndMs = Number(durMatch![1]) * 1000 + 28 * Number(delayMatch![1]) + Number(delayMatch![2]);
    expect(maxEndMs).toBeLessThanOrEqual(800);
  });

  it('skips the wipe transition when prefers-reduced-motion is enabled', () => {
    mockMatchMedia(true);

    const { container } = render(
      <PageTransitionProvider>
        <a
          href="/arena"
          onClick={(event) => {
            event.preventDefault();
          }}
        >
          Arena
        </a>
      </PageTransitionProvider>,
    );

    fireEvent.click(screen.getByRole('link', { name: 'Arena' }));
    expect(container.querySelector('.pour-wipe')).toHaveAttribute('data-wipe-phase', 'idle');
  });
});

describe('SmoothScroll', () => {
  it('boots Lenis with lerp 0.09 and smoothWheel true, and disables it under reduced motion', () => {
    const { unmount } = render(
      <SmoothScroll>
        <div>Body</div>
      </SmoothScroll>,
    );

    expect(lenisMock.instances).toHaveLength(1);
    expect(lenisMock.instances[0]?.options).toEqual({ lerp: 0.09, smoothWheel: true });
    unmount();
    expect(lenisMock.instances[0]?.destroy).toHaveBeenCalledTimes(1);

    lenisMock.instances = [];
    mockMatchMedia(true);
    render(
      <SmoothScroll>
        <div>Reduced</div>
      </SmoothScroll>,
    );
    expect(lenisMock.instances).toHaveLength(0);
  });

  it('resets scroll to top on pathname change without writing URL hashes', () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');
    try {
      navMock.pathname = '/';
      const { rerender } = render(
        <SmoothScroll>
          <div>Home</div>
        </SmoothScroll>,
      );

      navMock.pathname = '/fees';
      rerender(
        <SmoothScroll>
          <div>Fees</div>
        </SmoothScroll>,
      );

      expect(lenisMock.instances[0]?.scrollTo).toHaveBeenCalledWith(0, { immediate: true });
      expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
      expect(replaceStateSpy).not.toHaveBeenCalled();
    } finally {
      scrollToSpy.mockRestore();
      replaceStateSpy.mockRestore();
    }
  });
});

describe('Navbar section tone detection & wrong-network switching', () => {
  it('updates header data-tone to paper, gold, and esp as sections cross y=40', () => {
    render(
      <Providers>
        <Navbar />
        <section data-testid="sec-paper" data-tone="paper">
          Paper
        </section>
        <section data-testid="sec-gold" data-tone="gold">
          Gold
        </section>
        <section data-testid="sec-esp" data-tone="esp">
          Espresso
        </section>
      </Providers>,
    );

    const header = screen.getByRole('banner');
    const paper = screen.getByTestId('sec-paper');
    const gold = screen.getByTestId('sec-gold');
    const esp = screen.getByTestId('sec-esp');

    const mockRect = (el: HTMLElement, top: number, bottom: number) => {
      el.getBoundingClientRect = () =>
        ({
          top,
          bottom,
          left: 0,
          right: 1280,
          width: 1280,
          height: bottom - top,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;
    };

    mockRect(paper, 0, 600);
    mockRect(gold, 600, 1200);
    mockRect(esp, 1200, 1800);
    fireEvent.scroll(window);
    expect(header).toHaveAttribute('data-tone', 'paper');

    mockRect(paper, -600, 0);
    mockRect(gold, 0, 600);
    mockRect(esp, 600, 1200);
    fireEvent.scroll(window);
    expect(header).toHaveAttribute('data-tone', 'gold');

    mockRect(paper, -1200, -600);
    mockRect(gold, -600, 0);
    mockRect(esp, 0, 600);
    fireEvent.scroll(window);
    expect(header).toHaveAttribute('data-tone', 'esp');
  });

  it('shows Check your wallet… in the bottom pill while switching network', () => {
    wagmiMock.isConnected = true;
    wagmiMock.address = '0x000000000000000000000000000000000000901d';
    wagmiMock.chainId = 1;
    wagmiMock.accountChainId = 1;
    wagmiMock.isSwitching = true;

    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    expect(screen.getByRole('button', { name: 'Check your wallet…' })).toBeDisabled();
  });
});

describe('WalletModal busy spinner and fallback letter tile', () => {
  it('renders colored letter tile when EIP-6963 connector has no icon and swaps to spinner while connecting', () => {
    const rabbyNoIcon: MockConnector = {
      id: 'io.rabby',
      uid: 'uid-rabby',
      name: 'Rabby Wallet',
      type: 'injected',
    };
    wagmiMock.connectors = [rabbyNoIcon];
    wagmiMock.connectAsync.mockImplementation(
      () => new Promise<void>(() => {
        // Keep pending to verify busy spinner UI
      }),
    );

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    const row = screen.getByRole('button', { name: /Rabby Wallet/i });
    expect(row).toHaveTextContent('Detected');
    expect(row.querySelector('.pour-wl-tile')).toHaveTextContent('R');

    fireEvent.click(row);
    expect(screen.getByText('Open Rabby Wallet to continue')).toBeInTheDocument();
    expect(screen.getByText('Approve the connection in your wallet.')).toBeInTheDocument();
  });
});
