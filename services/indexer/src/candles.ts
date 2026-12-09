import { type Address, getAddress } from 'viem';

const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/;
const DEFAULT_PRICE_SCALE = 24;
const DEFAULT_DISPLAY_SCALE = 18;
const Q192 = 1n << 192n;

export interface CandleSwapInput {
  readonly tokenAddress: Address;
  readonly blockNumber: bigint;
  readonly blockTimestamp: number;
  readonly logIndex: number;
  readonly priceUsd: string;
  readonly volumeQuote: string;
  readonly volumeUsd: string;
}

export interface Candle1mRecord {
  readonly tokenAddress: Address;
  readonly bucket: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volumeQuote: string;
  readonly volumeUsd: string;
  readonly trades: number;
  readonly lastBlockNumber: bigint;
}

export interface SwapPriceQuoteInput {
  readonly sqrtPriceX96: bigint;
  readonly amountToken: bigint;
  readonly amountQuote: bigint;
  readonly tokenIsCurrency0: boolean;
  readonly quoteDecimals: number;
  readonly tokenDecimals?: number;
}

function parseDecimalParts(value: string): { readonly intBig: bigint; readonly frac: string } {
  if (!DECIMAL_PATTERN.test(value)) {
    throw new RangeError(`Invalid non-negative decimal string: "${value}"`);
  }
  const dotIdx = value.indexOf('.');
  if (dotIdx === -1) {
    return { intBig: BigInt(value), frac: '' };
  }
  return {
    intBig: BigInt(value.slice(0, dotIdx)),
    frac: value.slice(dotIdx + 1),
  };
}

function toScaledBigInt(value: string, targetScale: number): bigint {
  const { intBig, frac } = parseDecimalParts(value);
  const paddedFrac = frac.padEnd(targetScale, '0');
  const scaleFactor = 10n ** BigInt(targetScale);
  return intBig * scaleFactor + (paddedFrac.length > 0 ? BigInt(paddedFrac) : 0n);
}

/** Formats a non-negative scaled `bigint` into a canonical decimal string without trailing zeros. */
export function formatDecimalFromBigInt(
  value: bigint,
  decimals: number,
  maxFractionDigits: number = decimals,
): string {
  if (value < 0n) {
    throw new RangeError('formatDecimalFromBigInt requires a non-negative value');
  }
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new RangeError('decimals must be a non-negative integer');
  }
  if (!Number.isInteger(maxFractionDigits) || maxFractionDigits < 0) {
    throw new RangeError('maxFractionDigits must be a non-negative integer');
  }

  let scaled = value;
  let effectiveDecimals = decimals;
  if (decimals > maxFractionDigits) {
    scaled = value / 10n ** BigInt(decimals - maxFractionDigits);
    effectiveDecimals = maxFractionDigits;
  }

  if (effectiveDecimals === 0) {
    return scaled.toString();
  }

  const divisor = 10n ** BigInt(effectiveDecimals);
  const intPart = scaled / divisor;
  const fracRaw = (scaled % divisor).toString().padStart(effectiveDecimals, '0');
  const trimmedFrac = fracRaw.replace(/0+$/, '');
  return trimmedFrac.length > 0 ? `${intPart.toString()}.${trimmedFrac}` : intPart.toString();
}

/** Normalizes a non-negative decimal string, stripping leading/trailing redundant zeros. */
export function normalizeDecimalString(value: string): string {
  const { intBig, frac } = parseDecimalParts(value);
  const trimmedFrac = frac.replace(/0+$/, '');
  return trimmedFrac.length > 0 ? `${intBig.toString()}.${trimmedFrac}` : intBig.toString();
}

/** Losslessly adds two non-negative decimal strings using exact `BigInt` scaling. */
export function addDecimals(a: string, b: string): string {
  const partsA = parseDecimalParts(a);
  const partsB = parseDecimalParts(b);
  const scale = Math.max(partsA.frac.length, partsB.frac.length);
  const sum = toScaledBigInt(a, scale) + toScaledBigInt(b, scale);
  return formatDecimalFromBigInt(sum, scale);
}

/** Losslessly multiplies two non-negative decimal strings and formats up to `maxFractionDigits`. */
export function multiplyDecimals(
  a: string,
  b: string,
  maxFractionDigits: number = DEFAULT_DISPLAY_SCALE,
): string {
  const partsA = parseDecimalParts(a);
  const partsB = parseDecimalParts(b);
  const totalScale = partsA.frac.length + partsB.frac.length;
  const product = toScaledBigInt(a, partsA.frac.length) * toScaledBigInt(b, partsB.frac.length);
  return formatDecimalFromBigInt(product, totalScale, maxFractionDigits);
}

/** Exact comparison between two non-negative decimal strings. */
export function compareDecimals(a: string, b: string): -1 | 0 | 1 {
  const partsA = parseDecimalParts(a);
  const partsB = parseDecimalParts(b);
  const scale = Math.max(partsA.frac.length, partsB.frac.length);
  const scaledA = toScaledBigInt(a, scale);
  const scaledB = toScaledBigInt(b, scale);
  if (scaledA < scaledB) return -1;
  if (scaledA > scaledB) return 1;
  return 0;
}

export function maxDecimal(a: string, b: string): string {
  return compareDecimals(a, b) >= 0 ? normalizeDecimalString(a) : normalizeDecimalString(b);
}

export function minDecimal(a: string, b: string): string {
  return compareDecimals(a, b) <= 0 ? normalizeDecimalString(a) : normalizeDecimalString(b);
}

/** Computes exact quote-per-token spot price from Uniswap V4 `sqrtPriceX96` (or fallback swap amounts). */
export function computeSwapPriceQuote(input: SwapPriceQuoteInput): string {
  const { sqrtPriceX96, amountToken, amountQuote, tokenIsCurrency0, quoteDecimals, tokenDecimals = 18 } = input;
  if (sqrtPriceX96 < 0n || amountToken < 0n || amountQuote < 0n) {
    throw new RangeError('Swap price inputs must be non-negative');
  }
  if (!Number.isInteger(quoteDecimals) || quoteDecimals < 0 || !Number.isInteger(tokenDecimals) || tokenDecimals < 0) {
    throw new RangeError('Token decimals must be non-negative integers');
  }

  const tokenScale = 10n ** BigInt(tokenDecimals);
  const quoteScale = 10n ** BigInt(quoteDecimals);
  const outScale = 10n ** BigInt(DEFAULT_PRICE_SCALE);

  if (sqrtPriceX96 > 0n) {
    const sqrtSq = sqrtPriceX96 * sqrtPriceX96;
    const scaled = tokenIsCurrency0
      ? (sqrtSq * tokenScale * outScale) / (Q192 * quoteScale)
      : (Q192 * tokenScale * outScale) / (sqrtSq * quoteScale);
    return formatDecimalFromBigInt(scaled, DEFAULT_PRICE_SCALE);
  }

  if (amountToken === 0n) {
    return '0';
  }
  const fallbackScaled = (amountQuote * tokenScale * outScale) / (amountToken * quoteScale);
  return formatDecimalFromBigInt(fallbackScaled, DEFAULT_PRICE_SCALE);
}

/** Floors a Unix timestamp (seconds) to the start of its 1-minute UTC candle bucket. */
export function bucketTimestamp1m(ts: number): number {
  if (!Number.isFinite(ts) || ts < 0) {
    throw new RangeError(`Timestamp must be a finite non-negative number, got ${ts}`);
  }
  return Math.floor(ts / 60) * 60;
}

function compareSwapOrder(a: CandleSwapInput, b: CandleSwapInput): number {
  if (a.blockNumber < b.blockNumber) return -1;
  if (a.blockNumber > b.blockNumber) return 1;
  return a.logIndex - b.logIndex;
}

/** Builds deterministic 1m OHLCV candles from swaps, bucketing strictly by each swap's own `blockTimestamp`. */
export function buildCandlesFromSwaps(swaps: readonly CandleSwapInput[]): Candle1mRecord[] {
  const grouped = new Map<string, { tokenAddress: Address; bucket: number; swaps: CandleSwapInput[] }>();

  for (const swap of swaps) {
    const tokenAddress = getAddress(swap.tokenAddress);
    const bucket = bucketTimestamp1m(swap.blockTimestamp);
    const key = `${tokenAddress}:${bucket}`;
    let group = grouped.get(key);
    if (!group) {
      group = { tokenAddress, bucket, swaps: [] };
      grouped.set(key, group);
    }
    group.swaps.push(swap);
  }

  const candles: Candle1mRecord[] = [];
  for (const group of grouped.values()) {
    const sorted = [...group.swaps].sort(compareSwapOrder);
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;

    const open = normalizeDecimalString(first.priceUsd);
    const close = normalizeDecimalString(last.priceUsd);
    let high = open;
    let low = open;
    let volumeQuote = '0';
    let volumeUsd = '0';

    for (const swap of sorted) {
      high = maxDecimal(high, swap.priceUsd);
      low = minDecimal(low, swap.priceUsd);
      volumeQuote = addDecimals(volumeQuote, swap.volumeQuote);
      volumeUsd = addDecimals(volumeUsd, swap.volumeUsd);
    }

    candles.push({
      tokenAddress: group.tokenAddress,
      bucket: group.bucket,
      open,
      high,
      low,
      close,
      volumeQuote,
      volumeUsd,
      trades: sorted.length,
      lastBlockNumber: last.blockNumber,
    });
  }

  candles.sort((a, b) => {
    const addrCmp = a.tokenAddress.localeCompare(b.tokenAddress);
    return addrCmp !== 0 ? addrCmp : a.bucket - b.bucket;
  });

  return candles;
}

/** Merges two 1m candle aggregates for the same `(tokenAddress, bucket)`. */
export function mergeCandle(existing: Candle1mRecord, incoming: Candle1mRecord): Candle1mRecord {
  const existingAddr = getAddress(existing.tokenAddress);
  const incomingAddr = getAddress(incoming.tokenAddress);
  if (existingAddr !== incomingAddr || existing.bucket !== incoming.bucket) {
    throw new RangeError('Cannot merge candles with different tokenAddress or bucket');
  }

  const incomingIsNewer = incoming.lastBlockNumber >= existing.lastBlockNumber;
  return {
    tokenAddress: existingAddr,
    bucket: existing.bucket,
    open: normalizeDecimalString(incomingIsNewer ? existing.open : incoming.open),
    high: maxDecimal(existing.high, incoming.high),
    low: minDecimal(existing.low, incoming.low),
    close: normalizeDecimalString(incomingIsNewer ? incoming.close : existing.close),
    volumeQuote: addDecimals(existing.volumeQuote, incoming.volumeQuote),
    volumeUsd: addDecimals(existing.volumeUsd, incoming.volumeUsd),
    trades: existing.trades + incoming.trades,
    lastBlockNumber: incomingIsNewer ? incoming.lastBlockNumber : existing.lastBlockNumber,
  };
}

/** Rebuilds 1m candles from remaining canonical swaps (optionally scoped to target `(tokenAddress, bucket)` pairs). */
export function rebuildCandlesForBuckets(
  remainingSwaps: readonly CandleSwapInput[],
  targetBuckets?: ReadonlyArray<{ readonly tokenAddress: Address; readonly bucket: number }>,
): Candle1mRecord[] {
  if (!targetBuckets) {
    return buildCandlesFromSwaps(remainingSwaps);
  }
  const targetKeys = new Set(targetBuckets.map((entry) => `${getAddress(entry.tokenAddress)}:${entry.bucket}`));
  const filtered = remainingSwaps.filter((swap) =>
    targetKeys.has(`${getAddress(swap.tokenAddress)}:${bucketTimestamp1m(swap.blockTimestamp)}`),
  );
  return buildCandlesFromSwaps(filtered);
}
