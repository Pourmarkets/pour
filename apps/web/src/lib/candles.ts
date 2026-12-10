import type { Candle1m } from '@pour/shared';

export type ChartTimeframe = '1m' | '5m' | '15m' | '1h';

export const CHART_TIMEFRAMES: readonly ChartTimeframe[] = ['1m', '5m', '15m', '1h'];

const INTERVAL_SECONDS: Record<ChartTimeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3_600,
};

export interface AggregatedCandle {
  readonly bucket: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volumeQuote: number;
  readonly volumeUsd: number;
  readonly trades: number;
}

function parseFinite(raw: string): number {
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

/** Deterministically aggregates 1m OHLCV candles into `1m`, `5m`, `15m`, or `1h` bars. */
export function aggregateCandles(
  candles: readonly Candle1m[],
  timeframe: ChartTimeframe,
): readonly AggregatedCandle[] {
  if (candles.length === 0) {
    return [];
  }

  const interval = INTERVAL_SECONDS[timeframe];
  const sorted = [...candles].sort((a, b) => a.bucket - b.bucket);
  const grouped = new Map<number, AggregatedCandle>();

  for (const item of sorted) {
    const bucket = Math.floor(item.bucket / interval) * interval;
    const open = parseFinite(item.open);
    const high = parseFinite(item.high);
    const low = parseFinite(item.low);
    const close = parseFinite(item.close);
    const volumeQuote = parseFinite(item.volumeQuote);
    const volumeUsd = parseFinite(item.volumeUsd);
    const trades = Math.max(0, Math.trunc(item.trades));

    const existing = grouped.get(bucket);
    if (!existing) {
      grouped.set(bucket, {
        bucket,
        open,
        high: Math.max(open, high, close),
        low: Math.min(open, low, close),
        close,
        volumeQuote,
        volumeUsd,
        trades,
      });
    } else {
      grouped.set(bucket, {
        bucket,
        open: existing.open,
        high: Math.max(existing.high, high, close),
        low: Math.min(existing.low, low, close),
        close,
        volumeQuote: existing.volumeQuote + volumeQuote,
        volumeUsd: existing.volumeUsd + volumeUsd,
        trades: existing.trades + trades,
      });
    }
  }

  return Array.from(grouped.values()).sort((a, b) => a.bucket - b.bucket);
}

/** Formats a Unix timestamp in seconds as deterministic UTC `HH:MM` (or `MM/DD HH:MM` for 1h). */
export function formatCandleTimeUtc(bucketSeconds: number, includeDate: boolean = false): string {
  const date = new Date(bucketSeconds * 1000);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  if (!includeDate) {
    return `${hh}:${mm}`;
  }
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${month}/${day} ${hh}:${mm}`;
}
