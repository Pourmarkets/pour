'use client';

import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { WordReveal } from '@/components/motion/MotionPrimitives';

interface FeeFlowRow {
  readonly label: string;
  readonly sublabel: string;
  readonly share: number;
}

export const FEE_FLOW_ROWS: readonly FeeFlowRow[] = [
  {
    label: "To the creator's choice",
    sublabel: 'vault, X account, burn or team',
    share: 0.6,
  },
  {
    label: '$POUR buyback and burn',
    sublabel: 'bought and sent to the dead address',
    share: 0.14,
  },
  {
    label: 'The referrer',
    sublabel: 'claimable right away',
    share: 0.1,
  },
  {
    label: 'Treasury',
    sublabel: 'runs the protocol',
    share: 0.1,
  },
  {
    label: 'Daily Arena pot',
    sublabel: 'all pairs (converted to HYPE)',
    share: 0.06,
  },
];

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface FeesSectionProps {
  readonly headingAs?: 'h1' | 'h2';
}

/** Espresso section visualizing the immutable 1% fee split with flowing molten-gold pipes. */
export function FeesSection({ headingAs = 'h2' }: FeesSectionProps = {}) {
  const isStandalonePage = headingAs === 'h1';
  const flowRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(isStandalonePage);

  useEffect(() => {
    if (isStandalonePage || prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const node = flowRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.25 },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [isStandalonePage]);

  return (
    <section id="fees" data-tone="esp" className="pour-esp pour-fees">
      <div className="pour-wrap">
        <div className="pour-fees-top">
          <WordReveal text="Where a 1% fee goes." as={headingAs} immediate={isStandalonePage} />
          <p>A 100 HYPE buy on a 1% token pays 1 HYPE. Here is every drop of it.</p>
        </div>

        <div ref={flowRef} className={`pour-flow ${visible ? 'in' : ''}`.trim()}>
          {FEE_FLOW_ROWS.map((row, index) => {
            const widthPercent = `${((row.share / 0.6) * 100).toFixed(2)}%`;
            return (
              <div key={row.label} className="pour-fee-row">
                <div>
                  <div className="pour-fee-lab">
                    <b>{row.label}</b>
                    <span>{row.sublabel}</span>
                  </div>
                  <div className="pour-pipe" aria-hidden="true">
                    <i
                      style={
                        {
                          '--w': widthPercent,
                          '--i': index,
                        } as CSSProperties
                      }
                    />
                  </div>
                </div>
                <div className="pour-fee-num">{row.share.toFixed(2)}</div>
              </div>
            );
          })}
        </div>

        <p className="pour-fees-fine">
          The 0.40 protocol part is fixed in the contract. Nobody can raise it, lower it or
          redirect it. Creators can lower their own fee down to 0.40%, never raise it. On non-HYPE
          pairs, the 0.06 Arena share routes into $POUR buyback and burn instead (0.20 total).
        </p>
      </div>
    </section>
  );
}
