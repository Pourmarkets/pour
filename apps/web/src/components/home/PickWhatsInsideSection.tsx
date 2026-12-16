'use client';

import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { GoldWaveTop } from '@/components/home/GoldWaveTop';
import { WordReveal } from '@/components/motion/MotionPrimitives';

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

export interface RewardTabItem {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly asset: string;
  readonly summary: string;
}

export const REWARD_TABS: readonly RewardTabItem[] = [
  {
    key: 'bitcoin',
    label: 'Bitcoin',
    color: '#EE8A1B',
    asset: 'UBTC',
    summary: 'Hold a meme, collect bitcoin. Paid pro rata to your bag.',
  },
  {
    key: 'tesla',
    label: 'Tesla',
    color: '#C81E1E',
    asset: 'EQTSLA',
    summary: 'Tokenized Tesla shares, dripped into the vault for holders.',
  },
  {
    key: 'nvidia',
    label: 'NVIDIA',
    color: '#76B82A',
    asset: 'wNVDAx',
    summary: 'Tokenized NVIDIA shares, paid out to holders as trades come in.',
  },
  {
    key: 'spacex',
    label: 'SpaceX',
    color: '#574E42',
    asset: 'EQSPCX',
    summary: 'Tokenized SpaceX exposure, dripped to every holder as trades come in.',
  },
  {
    key: 'sp500',
    label: 'S&P 500',
    color: '#3B78E0',
    asset: 'wSPYx',
    summary: 'A slice of the index for everyone who holds the token.',
  },
  {
    key: 'hype',
    label: 'HYPE',
    color: '#5FD6B5',
    asset: 'HYPE',
    summary: 'Paid in HYPE, the native token of the chain.',
  },
];

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Gold section showcasing the 6 reward assets with roving-tabindex tabs and draining/refilling cat vessel. */
export function PickWhatsInsideSection() {
  const clipId = useId();
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const swapTimerRef = useRef<number | null>(null);

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [displayedIndex, setDisplayedIndex] = useState(0);
  const [draining, setDraining] = useState(false);
  const [filledOnce, setFilledOnce] = useState(false);

  const clearSwapTimer = useCallback((): void => {
    if (swapTimerRef.current !== null) {
      window.clearTimeout(swapTimerRef.current);
      swapTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSwapTimer, [clearSwapTimer]);

  useEffect(() => {
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      setFilledOnce(true);
      return;
    }
    const panelNode = panelRef.current;
    if (!panelNode) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setFilledOnce(true);
          observer.disconnect();
        }
      },
      { threshold: 0.4 },
    );

    observer.observe(panelNode);
    return () => {
      observer.disconnect();
    };
  }, []);

  const selectTab = useCallback(
    (nextRaw: number, moveFocus: boolean): void => {
      const next = (nextRaw + REWARD_TABS.length) % REWARD_TABS.length;
      setSelectedIndex(next);
      setFilledOnce(true);
      if (moveFocus) {
        tabRefs.current[next]?.focus();
      }

      clearSwapTimer();
      if (prefersReducedMotion()) {
        setDraining(false);
        setDisplayedIndex(next);
        return;
      }

      setDraining(true);
      swapTimerRef.current = window.setTimeout(() => {
        setDisplayedIndex(next);
        setDraining(false);
        swapTimerRef.current = null;
      }, 450);
    },
    [clearSwapTimer],
  );

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      selectTab(selectedIndex + 1, true);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      selectTab(selectedIndex - 1, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectTab(0, true);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectTab(REWARD_TABS.length - 1, true);
    }
  };

  const activeAsset = REWARD_TABS[displayedIndex] ?? REWARD_TABS[0]!;
  const liquidTransform = !filledOnce || draining ? 'translateY(100px)' : 'translateY(38px)';
  const liquidTransition = draining ? 'transform 0.45s var(--pour)' : undefined;

  return (
    <section id="inside" data-tone="gold" className="pour-gold pour-inside">
      <GoldWaveTop phaseOffset={0} />

      <div className="pour-wrap pour-inside-grid">
        <div className="pour-inside-copy">
          <WordReveal text="Pick what's inside." as="h2" />
          <p>
            Every Pour token picks one thing to pay its holders — the pair asset or any active asset
            Pour can convert the fees into — once, at launch. Nobody can change it afterwards, not
            even the creator.
          </p>

          <div
            className="pour-tabs"
            role="tablist"
            aria-label="Reward asset"
            onKeyDown={handleTabKeyDown}
          >
            {REWARD_TABS.map((tab, index) => {
              const selected = index === selectedIndex;
              return (
                <button
                  key={tab.key}
                  ref={(el) => {
                    tabRefs.current[index] = el;
                  }}
                  id={`inside-tab-${tab.key}`}
                  type="button"
                  role="tab"
                  aria-controls={panelId}
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => selectTab(index, false)}
                  className="pour-tab"
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="pour-modes">
            <b>Or send the fees elsewhere:</b>
            <span>an X account</span>
            <span>buy back and burn</span>
            <span>split with your team</span>
          </div>
        </div>

        <div
          ref={panelRef}
          id={panelId}
          role="tabpanel"
          aria-labelledby={`inside-tab-${REWARD_TABS[selectedIndex]?.key ?? 'bitcoin'}`}
          className="pour-inside-panel"
        >
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <defs>
              <clipPath id={clipId}>
                <path d={CAT_BODY_PATH} />
              </clipPath>
            </defs>
            <path d={CAT_BODY_PATH} fill="#F1ECE2" />
            <g clipPath={`url(#${clipId})`}>
              <g
                className="pour-liq"
                data-testid="inside-cat-liquid"
                style={{ transform: liquidTransform, transition: liquidTransition }}
              >
                <g className="pour-wv">
                  <path
                    d="M0 0 Q12.5 -5 25 0 T50 0 T75 0 T100 0 T125 0 T150 0 L150 120 L0 120 Z"
                    fill={activeAsset.color}
                  />
                </g>
              </g>
            </g>
            <path d={CAT_BODY_PATH} fill="none" stroke="#12100E" strokeWidth="2.4" />
            <circle cx="36" cy="55" r="7.2" fill="#12100E" />
            <circle cx="36" cy="55" r="2.6" fill="#FFFEFB" />
            <circle cx="64" cy="55" r="7.2" fill="#12100E" />
            <circle cx="64" cy="55" r="2.6" fill="#FFFEFB" />
            <path
              d="M45.5 66 H54.5 L50 71.5 Z"
              fill="#12100E"
              stroke="#12100E"
              strokeWidth="3"
              strokeLinejoin="round"
            />
          </svg>

          <div>
            <p className="pour-inside-big">{activeAsset.label}</p>
            <p className="pour-inside-sub">{activeAsset.summary}</p>
            <dl>
              <dt>Paid out</dt>
              <dd>Streamed over 6 hours</dd>
              <dt>Claim</dt>
              <dd>Whenever you like</dd>
              <dt>Asset</dt>
              <dd className="pour-mono">{activeAsset.asset}</dd>
            </dl>
          </div>
        </div>
      </div>
    </section>
  );
}
