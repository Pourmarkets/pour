'use client';

import type { Candle1m } from '@pour/shared';
import { type PointerEvent as ReactPointerEvent, useCallback, useId, useMemo, useRef, useState } from 'react';
import { SegmentedPill } from '@/components/motion/MotionPrimitives';
import {
  CHART_TIMEFRAMES,
  type ChartTimeframe,
  aggregateCandles,
  formatCandleTimeUtc,
} from '@/lib/candles';
import { formatCompactUsd, formatUsd } from '@/lib/format';

const SVG_WIDTH = 760;
const SVG_HEIGHT = 300;
const PAD_LEFT = 10;
const PAD_RIGHT = 88;
const PAD_TOP = 16;
const PRICE_BOTTOM = 258;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PRICE_HEIGHT = PRICE_BOTTOM - PAD_TOP;

export interface CandleChartProps {
  readonly candles: readonly Candle1m[];
  readonly symbol: string;
  readonly isLoading?: boolean;
  readonly className?: string;
  readonly milestoneTargetPriceUsd?: number | null;
  readonly milestoneTargetLabel?: string | null;
  readonly checkpointHitCount?: number | null;
}

/** Gold line (#D99116, 2.5px) and area-fade chart with 1m/5m/15m/1h intervals and interactive hover readout. */
export function CandleChart({
  candles,
  symbol,
  isLoading = false,
  className = '',
  milestoneTargetPriceUsd = null,
  milestoneTargetLabel = null,
  checkpointHitCount = null,
}: CandleChartProps) {
  const gradId = useId();
  const [timeframe, setTimeframe] = useState<ChartTimeframe>('1m');
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const bars = useMemo(() => aggregateCandles(candles, timeframe), [candles, timeframe]);

  const updateIndexFromPointer = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (bars.length === 0) return;
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((event.clientX - rect.left) / rect.width) * SVG_WIDTH;
      const relX = svgX - PAD_LEFT;
      if (relX < 0 || relX > PLOT_WIDTH) return;
      const idx = Math.min(
        bars.length - 1,
        Math.max(0, Math.floor((relX / PLOT_WIDTH) * bars.length)),
      );
      setHoverIndex(idx);
    },
    [bars.length],
  );

  const safeHoverIdx =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < bars.length
      ? hoverIndex
      : bars.length > 0
        ? bars.length - 1
        : null;
  const activeBar = safeHoverIdx !== null ? (bars[safeHoverIdx] ?? null) : null;

  const scale = useMemo(() => {
    if (bars.length === 0) {
      return {
        minPrice: 0,
        maxPrice: 1,
        ticks: [0, 0.33, 0.66, 1],
      };
    }

    let rawMin = Number.POSITIVE_INFINITY;
    let rawMax = 0;
    for (const bar of bars) {
      if (bar.low < rawMin) rawMin = bar.low;
      if (bar.high > rawMax) rawMax = bar.high;
    }
    if (
      milestoneTargetPriceUsd !== null &&
      Number.isFinite(milestoneTargetPriceUsd) &&
      milestoneTargetPriceUsd > 0
    ) {
      if (milestoneTargetPriceUsd < rawMin) rawMin = milestoneTargetPriceUsd;
      if (milestoneTargetPriceUsd > rawMax) rawMax = milestoneTargetPriceUsd;
    }

    const baseSpan = rawMax - rawMin;
    const pad = baseSpan > 0 ? baseSpan * 0.14 : rawMax > 0 ? rawMax * 0.08 : 1e-9;
    const minPrice = Math.max(0, rawMin - pad);
    const maxPrice = rawMax + pad;
    const span = Math.max(maxPrice - minPrice, 1e-12);
    const ticks = [0, 0.33, 0.66, 1].map((t) => maxPrice - t * span);

    return { minPrice, maxPrice, ticks };
  }, [bars, milestoneTargetPriceUsd]);

  const priceToY = useCallback(
    (price: number): number => {
      const span = Math.max(scale.maxPrice - scale.minPrice, 1e-12);
      const ratio = (price - scale.minPrice) / span;
      return PRICE_BOTTOM - ratio * PRICE_HEIGHT;
    },
    [scale.maxPrice, scale.minPrice],
  );

  const stepWidth = bars.length > 0 ? PLOT_WIDTH / bars.length : PLOT_WIDTH;

  const { linePoints, areaPoints } = useMemo(() => {
    if (bars.length === 0) return { linePoints: '', areaPoints: '' };
    const coords = bars.map((bar, idx) => {
      const x =
        bars.length === 1
          ? PAD_LEFT + PLOT_WIDTH / 2
          : PAD_LEFT + (idx / (bars.length - 1)) * PLOT_WIDTH;
      const y = priceToY(bar.close);
      return [x, y] as const;
    });
    const line = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const firstX = coords[0]![0].toFixed(1);
    const lastX = coords[coords.length - 1]![0].toFixed(1);
    const area = `${firstX},${PRICE_BOTTOM} ${line} ${lastX},${PRICE_BOTTOM}`;
    return { linePoints: line, areaPoints: area };
  }, [bars, priceToY]);

  const labelIndices =
    bars.length > 0
      ? Array.from(
          new Set([
            0,
            Math.floor((bars.length - 1) / 3),
            Math.floor(((bars.length - 1) * 2) / 3),
            bars.length - 1,
          ]),
        )
      : [];

  const activeX =
    safeHoverIdx !== null
      ? bars.length === 1
        ? PAD_LEFT + PLOT_WIDTH / 2
        : PAD_LEFT + (safeHoverIdx / (bars.length - 1)) * PLOT_WIDTH
      : null;

  const hasMilestoneTarget =
    milestoneTargetPriceUsd !== null &&
    Number.isFinite(milestoneTargetPriceUsd) &&
    milestoneTargetPriceUsd > 0;
  const milestoneTargetY = hasMilestoneTarget ? priceToY(milestoneTargetPriceUsd) : null;
  const milestonePillText = hasMilestoneTarget
    ? `${milestoneTargetLabel ?? 'Target'}${
        checkpointHitCount !== null && checkpointHitCount !== undefined
          ? ` · ${checkpointHitCount}/3 checks`
          : ''
      }`
    : null;

  return (
    <section aria-label={`${symbol} price chart`} className={`min-w-0 ${className}`.trim()}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {activeBar ? (
          <div
            data-testid="candle-ohlc-bar"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-[var(--ink2)]"
          >
            <span>
              O <strong className="text-[var(--ink)]">{formatUsd(activeBar.open)}</strong>
            </span>
            <span>
              H <strong className="text-[var(--up)]">{formatUsd(activeBar.high)}</strong>
            </span>
            <span>
              L <strong className="text-[var(--down)]">{formatUsd(activeBar.low)}</strong>
            </span>
            <span>
              C <strong className="text-[var(--ink)]">{formatUsd(activeBar.close)}</strong>
            </span>
            <span>
              Vol <strong className="text-[var(--ink)]">{formatCompactUsd(activeBar.volumeUsd)}</strong>
            </span>
            <span>
              Trades: <strong className="text-[var(--ink)]">{activeBar.trades}</strong>
            </span>
          </div>
        ) : (
          <p className="text-xs text-[var(--ink2)]">Live price history from Elysium pool trades</p>
        )}

        <SegmentedPill<ChartTimeframe>
          layoutId="pour-chart-timeframe-pill"
          ariaLabel="Chart timeframe"
          value={timeframe}
          onChange={(tf) => {
            setTimeframe(tf);
            setHoverIndex(null);
          }}
          className="shrink-0 bg-[var(--paper)]"
          buttonClassName="rounded-lg px-2.5 py-1 font-mono text-xs font-bold"
          options={CHART_TIMEFRAMES.map((tf) => ({ value: tf, label: tf }))}
        />
      </div>

      {isLoading && bars.length === 0 ? (
        <div className="mt-4 h-[280px] animate-pulse rounded-[18px] bg-[var(--paper)]" />
      ) : bars.length === 0 ? (
        <div className="mt-4 flex h-[260px] flex-col items-center justify-center rounded-[18px] border border-[var(--line)] bg-[var(--paper)] px-4 text-center">
          <p className="font-display text-sm font-bold text-[var(--ink)]">No trade history yet</p>
          <p className="mt-1 text-xs text-[var(--ink2)]">
            Price history appears as soon as the first trade lands on this pool.
          </p>
        </div>
      ) : (
        <div className="mt-4 w-full overflow-hidden rounded-[18px] bg-[var(--paper)] p-2 sm:p-3">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            role="img"
            aria-label={`${symbol} ${timeframe} price chart`}
            className="block h-auto w-full touch-pan-y select-none"
            onPointerDown={updateIndexFromPointer}
            onPointerMove={updateIndexFromPointer}
            onPointerLeave={() => setHoverIndex(null)}
            onMouseLeave={() => setHoverIndex(null)}
          >
            <defs>
              <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#EAB308" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#EAB308" stopOpacity="0" />
              </linearGradient>
            </defs>

            {scale.ticks.map((tickPrice, idx) => {
              const y = priceToY(tickPrice);
              return (
                <g key={idx}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke="var(--line)"
                    strokeWidth={1}
                    strokeOpacity={0.65}
                  />
                  <text
                    x={SVG_WIDTH - PAD_RIGHT + 6}
                    y={y + 3.5}
                    fill="var(--ink2)"
                    fontSize={10}
                    fontFamily="var(--font-mono), monospace"
                  >
                    {formatUsd(tickPrice)}
                  </text>
                </g>
              );
            })}

            <polygon points={areaPoints} fill={`url(#${gradId})`} />
            <polyline
              points={linePoints}
              fill="none"
              stroke="#D99116"
              strokeWidth={2.5}
              strokeLinejoin="round"
              strokeLinecap="round"
            />

            {hasMilestoneTarget && milestoneTargetY !== null && milestonePillText && (
              <g>
                <line
                  data-testid="milestone-target-line"
                  x1={PAD_LEFT}
                  y1={milestoneTargetY}
                  x2={SVG_WIDTH - PAD_RIGHT}
                  y2={milestoneTargetY}
                  stroke="#F0A81C"
                  strokeWidth={1.75}
                  strokeDasharray="6 4"
                />
                <rect
                  x={SVG_WIDTH - PAD_RIGHT - 184}
                  y={Math.max(PAD_TOP, milestoneTargetY - 22)}
                  width={180}
                  height={18}
                  rx={6}
                  fill="var(--raise)"
                  stroke="#F0A81C"
                  strokeOpacity={0.75}
                  strokeWidth={1}
                />
                <text
                  data-testid="milestone-target-label"
                  x={SVG_WIDTH - PAD_RIGHT - 94}
                  y={Math.max(PAD_TOP, milestoneTargetY - 22) + 12.5}
                  textAnchor="middle"
                  fill="#D99116"
                  fontSize={10}
                  fontWeight={700}
                  fontFamily="var(--font-mono), monospace"
                >
                  {milestonePillText}
                </text>
              </g>
            )}

            {activeX !== null && activeBar && (
              <>
                <line
                  x1={activeX}
                  y1={PAD_TOP}
                  x2={activeX}
                  y2={PRICE_BOTTOM}
                  stroke="#D99116"
                  strokeOpacity={0.45}
                  strokeDasharray="3 3"
                  strokeWidth={1.2}
                />
                <circle
                  cx={activeX}
                  cy={priceToY(activeBar.close)}
                  r={4.5}
                  fill="#D99116"
                  stroke="var(--paper)"
                  strokeWidth={2}
                />
              </>
            )}

            {bars.map((bar, idx) => (
              <g
                key={bar.bucket}
                data-testid="ohlcv-candle"
                aria-label={`${formatCandleTimeUtc(bar.bucket, timeframe === '1h')}: Close ${formatUsd(bar.close)}`}
                onMouseEnter={() => setHoverIndex(idx)}
                className="cursor-crosshair"
              >
                <rect
                  x={PAD_LEFT + idx * stepWidth}
                  y={PAD_TOP}
                  width={stepWidth}
                  height={PRICE_HEIGHT}
                  fill="transparent"
                />
              </g>
            ))}

            {labelIndices.map((idx) => {
              const bar = bars[idx];
              if (!bar) return null;
              const x =
                bars.length === 1
                  ? PAD_LEFT + PLOT_WIDTH / 2
                  : PAD_LEFT + (idx / (bars.length - 1)) * PLOT_WIDTH;
              return (
                <text
                  key={idx}
                  x={x}
                  y={SVG_HEIGHT - 10}
                  textAnchor={idx === 0 ? 'start' : idx === bars.length - 1 ? 'end' : 'middle'}
                  fill="var(--ink2)"
                  fontSize={10}
                  fontFamily="var(--font-mono), monospace"
                >
                  {formatCandleTimeUtc(bar.bucket, timeframe === '1h')}
                </text>
              );
            })}
          </svg>
        </div>
      )}
    </section>
  );
}
