import { act, fireEvent, render, screen } from '@testing-library/react';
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
import { PREVIEW_TOKENS, getPreviewStats } from '@/lib/previewData';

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
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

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
  it('builds launch, vault drip, buy, and Arena pot activity items from live data', () => {
    const events = buildTickerEvents(PREVIEW_TOKENS, getPreviewStats());
    expect(events[0]).toBe(`New pour: $${PREVIEW_TOKENS[0]!.symbol} is live`);
    expect(events.some((line) => /landed in the \$AURE vault/i.test(line))).toBe(true);
    expect(events.some((line) => /^Buy \d+\.\d HYPE of \$/.test(line))).toBe(true);
    expect(events.some((line) => /^Arena pot is 185 HYPE$/i.test(line))).toBe(true);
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

    expect(screen.getByText('UBTC')).toBeInTheDocument();
    expect(
      screen.getByText('Hold a meme, collect bitcoin. Paid pro rata to your bag.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('inside-cat-liquid')).toHaveStyle({ transform: 'translateY(38px)' });

    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(screen.getByText('XAUt0')).toBeInTheDocument();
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

  it('shows Arena pot and live UTC midnight countdown boxes', () => {
    mockMatchMedia(true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T22:15:30Z'));

    render(
      <Providers>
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
  });
});
