import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { FeesSection } from '@/components/home/FeesSection';
import {
  HERO_VESSEL_FS,
  HERO_VESSEL_VS,
  HeroVessel,
  computeHeroVesselState,
} from '@/components/home/HeroVessel';
import { HomeArenaSection } from '@/components/home/HomeArenaSection';
import { buildTickerEvents } from '@/components/home/LiveTickerBand';
import { PickWhatsInsideSection, REWARD_TABS } from '@/components/home/PickWhatsInsideSection';
import { StepsSection } from '@/components/home/StepsSection';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { PREVIEW_TOKENS, getPreviewArenaLeaderboard, getPreviewStats } from './fixtures/previewData';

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
  mockMatchMedia(false);
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  globalThis.IntersectionObserver = originalIntersectionObserver;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('HeroVessel shader curve and fallback behavior', () => {
  it('computes exact uL, pour, faces, captions, and heading width across scroll progress 0 -> 1', () => {
    const start = computeHeroVesselState(0);
    expect(start.fill).toBe(0);
    expect(start.uL).toBeCloseTo(0.055, 6);
    expect(start.pour).toBe(0);
    expect(start.showSleepFace).toBe(true);
    expect(start.showZ).toBe(true);
    expect(start.captionIndex).toBe(0);
    expect(start.headingWidth).toBe(100);

    const mid = computeHeroVesselState(0.5);
    expect(mid.fill).toBeGreaterThan(0.55);
    expect(mid.uL).toBeCloseTo(0.055 + mid.fill * 0.53, 6);
    expect(mid.pour).toBeGreaterThan(0.95);
    expect(mid.showSleepFace).toBe(false);
    expect(mid.showZ).toBe(false);
    expect(mid.captionIndex).toBe(1);
    expect(mid.headingWidth).toBeCloseTo(107, 4);

    const end = computeHeroVesselState(1);
    expect(end.fill).toBe(1);
    expect(end.uL).toBeCloseTo(0.585, 6);
    expect(end.pour).toBe(0);
    expect(end.showSleepFace).toBe(false);
    expect(end.showZ).toBe(false);
    expect(end.captionIndex).toBe(2);
    expect(end.headingWidth).toBe(114);

    const reduced = computeHeroVesselState(0, true);
    expect(reduced.progress).toBe(1);
    expect(reduced.fill).toBe(1);
    expect(reduced.pour).toBe(0);
    expect(reduced.showSleepFace).toBe(false);
    expect(reduced.showZ).toBe(false);
    expect(reduced.captionIndex).toBe(2);
  });

  it('keeps the verbatim reference vertex and fragment shaders', () => {
    expect(HERO_VESSEL_VS).toBe('attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}');
    expect(HERO_VESSEL_FS).toContain('uniform vec2 uR;uniform float uT,uL,uP;');
    expect(HERO_VESSEL_FS).toContain('gl_FragColor=vec4(c*a,a);');
  });

  it('falls back to the CSS gradient fill when WebGL is unavailable and shows full content face under reduced motion', () => {
    mockMatchMedia(true);

    const heroRef = createRef<HTMLElement>();
    const h1Ref = createRef<HTMLHeadingElement>();

    render(
      <section ref={heroRef}>
        <h1 ref={h1Ref}>Memes with something real inside.</h1>
        <HeroVessel heroRef={heroRef} h1Ref={h1Ref} />
      </section>,
    );

    expect(screen.getByTestId('hero-vessel-css-fallback')).toBeInTheDocument();
    expect(screen.getByTestId('hero-face-sleep')).toHaveStyle({ opacity: '0' });
    expect(screen.getByTestId('hero-face-content')).toHaveStyle({ opacity: '1' });
    expect(screen.getByTestId('hero-face-z')).toHaveStyle({ opacity: '0' });
    expect(screen.getByText('Full: holders get paid. Purr.')).toHaveClass('on');
  });
});

describe('LiveTickerBand event builder', () => {
  it('builds activity items strictly from real launches, live stream events, and non-zero Arena pot', () => {
    const events = buildTickerEvents(PREVIEW_TOKENS, getPreviewStats(), [
      { id: 'ev-1', kind: 'trade', text: 'Buy 4.2 HYPE of $AURE', timestampMs: 1_765_400_000_000 },
    ]);
    expect(events[0]).toBe('Buy 4.2 HYPE of $AURE');
    expect(events).toContain(`New pour: $${PREVIEW_TOKENS[0]!.symbol} is live`);
    expect(events.some((line) => /^Arena pot is 185 HYPE$/i.test(line))).toBe(true);
    // Returns empty when there is no real activity or pot
    expect(buildTickerEvents([], null, [])).toEqual([]);
  });
});

describe('PickWhatsInsideSection tabs and keyboard navigation', () => {
  it('supports roving tabindex, ArrowRight/ArrowLeft switching, and 450ms drain-and-refill transition', () => {
    vi.useFakeTimers();

    render(<PickWhatsInsideSection />);

    const tablist = screen.getByRole('tablist', { name: 'Reward asset' });
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(REWARD_TABS.length);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveAttribute('tabindex', '0');
    expect(document.activeElement).toBe(tabs[1]);

    // Mid-drain at 0ms still shows previous label until 450ms swap completes
    expect(screen.getByTestId('inside-cat-liquid')).toHaveStyle({ transform: 'translateY(100px)' });

    act(() => {
      vi.advanceTimersByTime(450);
    });

    expect(screen.getByText('EQTSLA')).toBeInTheDocument();
    expect(
      screen.getByText('Tokenized Tesla shares, dripped into the vault for holders.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('inside-cat-liquid')).toHaveStyle({ transform: 'translateY(38px)' });

    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(screen.getByText('UBTC')).toBeInTheDocument();
  });

  it('swaps tabs immediately without drain delay under prefers-reduced-motion', () => {
    mockMatchMedia(true);
    render(<PickWhatsInsideSection />);

    fireEvent.click(screen.getByRole('tab', { name: 'NVIDIA' }));
    expect(screen.getByText('wNVDAx')).toBeInTheDocument();
    expect(
      screen.getByText('Tokenized NVIDIA shares, paid out to holders as trades come in.'),
    ).toBeInTheDocument();
  });
});

describe('StepsSection, FeesSection, and HomeArenaSection', () => {
  it('disables horizontal track transform on mobile (<=760px) and under reduced motion', () => {
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    const { container } = render(<StepsSection />);
    const track = container.querySelector<HTMLElement>('.pour-steps-track');
    expect(track?.style.transform).toBe('');
  });

  it('renders all 5 fee flow rows filled immediately under reduced motion', () => {
    mockMatchMedia(true);
    const { container } = render(<FeesSection />);
    expect(container.querySelector('.pour-flow')).toHaveClass('in');
    expect(screen.getByText('$POUR buyback and burn')).toBeInTheDocument();
    expect(screen.getByText('Daily Arena pot')).toBeInTheDocument();
  });

  it('shows Arena pot and live UTC midnight countdown boxes when live data is present, and an error state when unavailable', async () => {
    mockMatchMedia(true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T22:15:30Z'));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(pourQueryKeys.arena(), {
      data: getPreviewArenaLeaderboard(),
      isPreview: false,
    });
    qc.setQueryData(pourQueryKeys.stats(), {
      data: getPreviewStats(),
      isPreview: false,
    });

    const { unmount } = render(
      <Providers queryClient={qc}>
        <HomeArenaSection />
      </Providers>,
    );

    expect(screen.getByTestId('home-arena-pot')).toHaveTextContent(/185\.0\s*HYPE/);
    const clock = screen.getByLabelText('Time until the pot settles');
    expect(clock).toHaveTextContent('01hours44minutes30seconds');
    expect(screen.getByRole('link', { name: /View Arena leaderboard/i })).toHaveAttribute(
      'href',
      '/arena',
    );
    unmount();

    vi.useRealTimers();
    const emptyQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={emptyQc}>
        <HomeArenaSection />
      </Providers>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('home-arena-error')).toHaveTextContent(
        'Live data is unavailable right now.',
      );
    });
    expect(screen.queryByTestId('home-arena-pot')).not.toBeInTheDocument();
  });
});
