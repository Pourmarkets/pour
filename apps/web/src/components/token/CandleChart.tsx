'use client';

import type { Candle1m } from '@pour/shared';
import { BarChart3 } from 'lucide-react';
import { type PointerEvent as ReactPointerEvent, useCallback, useMemo, useRef, useState } from 'react';
import { SegmentedPill } from '@/components/motion/MotionPrimitives';
import {
  CHART_TIMEFRAMES,
  type ChartTimeframe,
  aggregateCandles,
  formatCandleTimeUtc,
} from '@/lib/candles';
import { formatCompactUsd, formatUsd } from '@/lib/format';

const SVG_WIDTH = 760;
const SVG_HEIGHT = 360;
const PAD_LEFT = 12;
const PAD_RIGHT = 72;
const PAD_TOP = 16;
const PRICE_BOTTOM = 252;
const VOL_TOP = 266;
const VOL_BOTTOM = 328;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PRICE_HEIGHT = PRICE_BOTTOM - PAD_TOP;
const VOL_HEIGHT = VOL_BOTTOM - VOL_TOP;

export interface CandleChartProps {
  readonly candles: readonly Candle1m[];
  readonly symbol: string;
  readonly isLoading?: boolean;
  readonly className?: string;
}

/** Sunlit Foundry Light-Mode interactive OHLCV candlestick + volume bar SVG chart. */
export function CandleChart({
  candles,
  symbol,
  isLoading = false,
  className = '',
}: CandleChartProps) {
  const [timeframe, setTimeframe] = useState<ChartTimeframe>('1m');
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const bars = useMemo(
    () => aggregateCandles(candles, timeframe),
    [candles, timeframe],
  );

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
      const idx = Math.min(bars.length - 1, Math.max(0, Math.floor((relX / PLOT_WIDTH) * bars.length)));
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
  const activeBar = safeHoverIdx !== null ? bars[safeHoverIdx] ?? null : null;

  const scale = useMemo(() => {
    if (bars.length === 0) {
      return {
        minPrice: 0,
        maxPrice: 1,
        maxVol: 1,
        ticks: [0, 0.25, 0.5, 0.75, 1],
      };
    }

    let rawMin = Number.POSITIVE_INFINITY;
    let rawMax = 0;
    let maxVol = 0;
    for (const bar of bars) {
      if (bar.low < rawMin) rawMin = bar.low;
      if (bar.high > rawMax) rawMax = bar.high;
      if (bar.volumeUsd > maxVol) maxVol = bar.volumeUsd;
    }

    const baseSpan = rawMax - rawMin;
    const pad = baseSpan > 0 ? baseSpan * 0.12 : Math.max(rawMax * 0.08, 0.0001);
    const minPrice = Math.max(0, rawMin - pad);
    const maxPrice = rawMax + pad;
    const span = Math.max(maxPrice - minPrice, 1e-9);
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => maxPrice - t * span);

    return {
      minPrice,
      maxPrice,
      maxVol: Math.max(maxVol, 1),
      ticks,
    };
  }, [bars]);

  const priceToY = (price: number): number => {
    const span = Math.max(scale.maxPrice - scale.minPrice, 1e-9);
    const ratio = (price - scale.minPrice) / span;
    return PRICE_BOTTOM - ratio * PRICE_HEIGHT;
  };

  const stepWidth = bars.length > 0 ? PLOT_WIDTH / bars.length : PLOT_WIDTH;
  const bodyWidth = Math.max(3, Math.min(14, stepWidth * 0.62));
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

  return (
    <section
      aria-label={`${symbol} price chart`}
      className={`card-porcelain min-w-0 rounded-2xl p-4 sm:p-6 ${className}`.trim()}
    >
      <div className="flex flex-col gap-3 border-b border-hairline pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
            <h2 className="font-serif-editorial text-2xl font-normal text-ink">
              ${symbol} / USD · {timeframe}
            </h2>
          </div>

          {activeBar ? (
            <div
              data-testid="candle-ohlc-bar"
              className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums text-ink-secondary"
            >
              <span>
                O <strong className="text-ink">{formatUsd(activeBar.open)}</strong>
              </span>
              <span>
                H <strong className="text-[var(--pour-positive)]">{formatUsd(activeBar.high)}</strong>
              </span>
              <span>
                L <strong className="text-[var(--pour-negative)]">{formatUsd(activeBar.low)}</strong>
              </span>
              <span>
                C <strong className="text-ink">{formatUsd(activeBar.close)}</strong>
              </span>
              <span>
                Vol <strong className="text-ink">{formatCompactUsd(activeBar.volumeUsd)}</strong>
              </span>
              <span>
                Trades: <strong className="text-ink">{activeBar.trades}</strong>
              </span>
            </div>
          ) : (
            <p className="mt-1 text-xs text-ink-secondary">
              Live price history from Elysium pool trades
            </p>
          )}
        </div>

        <SegmentedPill<ChartTimeframe>
          layoutId="pour-chart-timeframe-pill"
          ariaLabel="Chart timeframe"
          value={timeframe}
          onChange={(tf) => {
            setTimeframe(tf);
            setHoverIndex(null);
          }}
          className="shrink-0 self-start"
          buttonClassName="rounded-lg px-2.5 py-1 font-mono text-xs font-bold"
          options={CHART_TIMEFRAMES.map((tf) => ({ value: tf, label: tf }))}
        />
      </div>

      {isLoading && bars.length === 0 ? (
        <div className="mt-4 h-72 animate-pulse rounded-2xl bg-[var(--pour-surface-secondary)]/65" />
      ) : bars.length === 0 ? (
        <div className="mt-4 flex h-64 flex-col items-center justify-center rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 px-4 text-center">
          <p className="font-display text-sm font-bold text-ink">No candle history yet</p>
          <p className="mt-1 text-xs text-ink-secondary">
            Candles populate automatically after the first Uniswap V4 swap on this pool.
          </p>
        </div>
      ) : (
        <div className="mt-4 w-full overflow-hidden rounded-2xl border border-hairline bg-[var(--pour-surface)] p-2 sm:p-3">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            role="img"
            aria-label={`${symbol} ${timeframe} OHLCV candlestick chart`}
            className="block h-auto w-full touch-pan-y select-none"
            onPointerDown={updateIndexFromPointer}
            onPointerMove={updateIndexFromPointer}
            onPointerLeave={() => setHoverIndex(null)}
            onMouseLeave={() => setHoverIndex(null)}
          >
            {/* Adaptive horizontal price gridlines */}
            {scale.ticks.map((tickPrice, idx) => {
              const y = priceToY(tickPrice);
              return (
                <g key={idx}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    stroke="var(--pour-border)"
                    strokeWidth={1}
                  />
                  <text
                    x={SVG_WIDTH - PAD_RIGHT + 6}
                    y={y + 3.5}
                    fill="var(--pour-ink-muted)"
                    fontSize={10}
                    fontFamily="var(--font-mono), monospace"
                  >
                    {formatUsd(tickPrice)}
                  </text>
                </g>
              );
            })}

            {/* Divider line separating price from volume */}
            <line
              x1={PAD_LEFT}
              y1={VOL_TOP - 6}
              x2={SVG_WIDTH - PAD_RIGHT}
              y2={VOL_TOP - 6}
              stroke="var(--pour-border-strong)"
              strokeWidth={1}
            />

            {/* Active candle vertical crosshair */}
            {safeHoverIdx !== null && (
              <line
                x1={PAD_LEFT + (safeHoverIdx + 0.5) * stepWidth}
                y1={PAD_TOP}
                x2={PAD_LEFT + (safeHoverIdx + 0.5) * stepWidth}
                y2={VOL_BOTTOM}
                stroke="var(--pour-accent)"
                strokeOpacity={0.45}
                strokeDasharray="3 3"
                strokeWidth={1.2}
              />
            )}

            {/* OHLCV Candles + Volume Bars */}
            {bars.map((bar, idx) => {
              const isBull = bar.close >= bar.open;
              const stroke = isBull ? 'var(--pour-positive)' : 'var(--pour-negative)';
              const fill = isBull ? 'var(--pour-positive)' : 'var(--pour-negative)';
              const xCenter = PAD_LEFT + (idx + 0.5) * stepWidth;
              const yHigh = priceToY(bar.high);
              const yLow = priceToY(bar.low);
              const yOpen = priceToY(bar.open);
              const yClose = priceToY(bar.close);
              const rectTop = Math.min(yOpen, yClose);
              const rectHeight = Math.max(2, Math.abs(yClose - yOpen));
              const volBarHeight = Math.max(2, (bar.volumeUsd / scale.maxVol) * VOL_HEIGHT);
              const volY = VOL_BOTTOM - volBarHeight;
              const isSelected = safeHoverIdx === idx;

              return (
                <g
                  key={bar.bucket}
                  data-testid="ohlcv-candle"
                  aria-label={`${formatCandleTimeUtc(bar.bucket, timeframe === '1h')}: Close ${formatUsd(bar.close)}`}
                  onMouseEnter={() => setHoverIndex(idx)}
                  className="cursor-crosshair"
                >
                  {/* Transparent hover hitbox */}
                  <rect
                    x={PAD_LEFT + idx * stepWidth}
                    y={PAD_TOP}
                    width={stepWidth}
                    height={VOL_BOTTOM - PAD_TOP}
                    fill={isSelected ? 'rgba(250, 204, 21, 0.08)' : 'transparent'}
                  />

                  {/* Wick */}
                  <line
                    x1={xCenter}
                    y1={yHigh}
                    x2={xCenter}
                    y2={yLow}
                    stroke={stroke}
                    strokeWidth={1.5}
                  />

                  {/* Candle Body */}
                  <rect
                    x={xCenter - bodyWidth / 2}
                    y={rectTop}
                    width={bodyWidth}
                    height={rectHeight}
                    rx={1.5}
                    fill={fill}
                    fillOpacity={isBull ? 0.88 : 0.9}
                  />

                  {/* Volume Bar */}
                  <rect
                    x={xCenter - bodyWidth / 2}
                    y={volY}
                    width={bodyWidth}
                    height={volBarHeight}
                    rx={1}
                    fill={fill}
                    fillOpacity={isSelected ? 0.55 : 0.25}
                  />
                </g>
              );
            })}

            {/* UTC Time Axis */}
            {labelIndices.map((idx) => {
              const bar = bars[idx];
              if (!bar) return null;
              const x = PAD_LEFT + (idx + 0.5) * stepWidth;
              return (
                <text
                  key={idx}
                  x={x}
                  y={SVG_HEIGHT - 10}
                  textAnchor={idx === 0 ? 'start' : idx === bars.length - 1 ? 'end' : 'middle'}
                  fill="var(--pour-ink-muted)"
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
