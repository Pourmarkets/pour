'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { WordReveal } from '@/components/motion/MotionPrimitives';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface StepsSectionProps {
  readonly sampleTokenAddress?: string;
}

/** Desktop pinned horizontal 4-step walkthrough with progress bar; stacks vertically on mobile and under reduced motion. */
export function StepsSection({ sampleTokenAddress }: StepsSectionProps) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);

  const tokenHref = sampleTokenAddress ? `/token/${sampleTokenAddress}` : '/markets';

  useEffect(() => {
    const sectionEl = sectionRef.current;
    const trackEl = trackRef.current;
    const barEl = barRef.current;
    if (!sectionEl || !trackEl || !barEl || typeof window === 'undefined') return;

    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    const update = (): void => {
      if (window.innerWidth <= 760 || prefersReducedMotion()) {
        trackEl.style.transform = '';
        barEl.style.setProperty('--sp', '1');
        return;
      }
      const rect = sectionEl.getBoundingClientRect();
      const span = Math.max(sectionEl.offsetHeight - window.innerHeight, 1);
      const progress = clamp(-rect.top / span, 0, 1);
      const maxShift = Math.max(trackEl.scrollWidth - window.innerWidth + 48, 0);
      trackEl.style.transform = `translateX(${(-progress * maxShift).toFixed(2)}px)`;
      barEl.style.setProperty('--sp', String(progress));
    };

    let rafId = 0;
    const onScroll = (): void => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        update();
      });
    };

    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', update);
    media?.addEventListener?.('change', update);

    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', update);
      media?.removeEventListener?.('change', update);
    };
  }, []);

  return (
    <section ref={sectionRef} id="steps" data-tone="paper" className="pour-steps">
      <div className="pour-steps-stick">
        <div className="pour-wrap">
          <div className="pour-steps-head">
            <div>
              <span
                data-testid="steps-example-badge"
                className="mb-3 inline-flex items-center rounded-full border-[1.5px] border-[var(--line)] bg-[var(--raise)] px-3 py-1 font-mono text-xs font-semibold tracking-wider text-[var(--ink2)] uppercase"
              >
                Example
              </span>
              <WordReveal text="Live in one transaction." as="h2" />
            </div>
            <div>
              <p>
                No bonding curve, no migration, no launch fee. Gas only. All 1,000,000,000 tokens
                go straight into the pool.
              </p>
              <Link href="/launch" className="pour-btn pour-btn-solid mt-4">
                Start a launch
              </Link>
            </div>
          </div>
          <div className="pour-steps-bar" aria-hidden="true">
            <i ref={barRef} />
          </div>
        </div>

        <div ref={trackRef} className="pour-steps-track">
          <article className="pour-step-card">
            <h3>Name it.</h3>
            <p>
              A name, a ticker and a picture. Name and ticker are set once and never change.
            </p>
            <div className="pour-step-ui">
              <div className="pour-step-field">
                <span>Name</span>
                <b>Cat Fund</b>
              </div>
              <div className="pour-step-field">
                <span>Ticker</span>
                <b>$CATF</b>
              </div>
            </div>
          </article>

          <article className="pour-step-card">
            <h3>Pair it, then fill it.</h3>
            <p>
              Pair it with HYPE, USDC, bitcoin or a stock. Pay holders in the pair asset or any
              active asset Pour can convert the fees into, or send fees to an X account, a burn or
              your team. Swap fee 1, 2, 3 or 5%.
            </p>
            <div className="pour-step-ui">
              <div className="pour-step-chips">
                <span className="pour-step-chip on">HYPE pair</span>
                <span className="pour-step-chip">Bitcoin</span>
                <span className="pour-step-chip">NVIDIA</span>
                <span className="pour-step-chip">USDC</span>
              </div>
              <div className="pour-step-chips">
                <span className="pour-step-chip on">Pay in Bitcoin</span>
                <span className="pour-step-chip">NVIDIA</span>
                <span className="pour-step-chip">HYPE</span>
              </div>
              <div className="pour-step-chips">
                <span className="pour-step-chip on">1%</span>
                <span className="pour-step-chip">2%</span>
                <span className="pour-step-chip">3%</span>
                <span className="pour-step-chip">5%</span>
              </div>
            </div>
          </article>

          <article className="pour-step-card">
            <h3>Sign. It&apos;s live.</h3>
            <p>
              The pool opens the moment you sign. Your token address ends in 901d, and the
              liquidity can never be pulled.
            </p>
            <div className="pour-step-ui">
              <p className="pour-step-live">
                <i aria-hidden="true" />
                <span>$CATF is trading</span>
              </p>
              <p className="pour-mono">0x7a3e…c4f2901d</p>
              <p>Pool locked forever</p>
            </div>
          </article>

          <article className="pour-step-card">
            <h3>Holders get paid.</h3>
            <p>
              Every trade drips real assets into the vault. Holders see it land and claim it from
              the token page.
            </p>
            <div className="pour-step-ui">
              <div className="pour-step-field">
                <span>Vault payouts</span>
                <b>Claimable anytime</b>
              </div>
              <Link href={tokenHref} className="pour-btn pour-btn-solid pour-btn-sm">
                Explore markets
              </Link>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
