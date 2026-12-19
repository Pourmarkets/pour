import { formatUnits, getAddress, isAddress } from 'viem';

const USD_STANDARD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const USD_SUBCENT_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

const USD_MICRO_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

const USD_TINY_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumSignificantDigits: 4,
});

const USD_COMPACT_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const INTEGER_GROUP_FORMATTER = new Intl.NumberFormat('en-US');

const PERCENT_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function parseFiniteNonNegativeNumber(value: string | number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return num;
}

/** Formats a USD value using pinned `'en-US'` locale rules so SSR and client match byte-for-byte. */
export function formatUsd(value: string | number, decimals?: number): string {
  const num = parseFiniteNonNegativeNumber(value);
  if (decimals !== undefined) {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(num);
  }
  if (num === 0 || num >= 1) {
    return USD_STANDARD_FORMATTER.format(num);
  }
  if (num >= 0.01) {
    return USD_SUBCENT_FORMATTER.format(num);
  }
  if (num >= 0.0001) {
    return USD_MICRO_FORMATTER.format(num);
  }
  return USD_TINY_FORMATTER.format(num);
}

/** Formats USD values with compact notation (`$14.25K`, `$1.25M`) pinned to `'en-US'`. */
export function formatCompactUsd(value: string | number): string {
  const num = parseFiniteNonNegativeNumber(value);
  if (num < 1_000) {
    return formatUsd(num);
  }
  return USD_COMPACT_FORMATTER.format(num);
}

/** Formats a raw token/wei bigint or integer string with arbitrary decimals and `'en-US'` grouping (truncated, never rounded up). */
export function formatTokenAmount(
  amount: bigint | string,
  decimals: number = 18,
  maxFractionDigits: number = 4,
): string {
  let raw: bigint;
  try {
    raw = typeof amount === 'bigint' ? amount : BigInt(amount.trim());
  } catch {
    return '0';
  }
  if (raw <= 0n) {
    return '0';
  }

  const decimalStr = formatUnits(raw, decimals);
  const [intPartRaw = '0', fracPartRaw = ''] = decimalStr.split('.');
  const intFormatted = INTEGER_GROUP_FORMATTER.format(BigInt(intPartRaw));
  if (maxFractionDigits <= 0) {
    return intFormatted;
  }
  const trimmedFrac = fracPartRaw.slice(0, maxFractionDigits).replace(/0+$/, '');
  return trimmedFrac.length > 0 ? `${intFormatted}.${trimmedFrac}` : intFormatted;
}

/** Formats native HYPE amounts from wei (`18` decimals) using pinned `'en-US'` grouping without rounding small non-zero pots to `'0'`. */
export function formatHypeFromWei(wei: bigint | string, maxFractionDigits: number = 4): string {
  const formatted = formatTokenAmount(wei, 18, maxFractionDigits);
  if (formatted !== '0') {
    return formatted;
  }
  let raw: bigint;
  try {
    raw = typeof wei === 'bigint' ? wei : BigInt(wei.trim());
  } catch {
    return '0';
  }
  if (raw <= 0n) {
    return '0';
  }
  const extended = formatTokenAmount(raw, 18, Math.max(maxFractionDigits, 4));
  return extended !== '0' ? extended : '<0.0001';
}

/** Formats basis points (e.g. `40` -> `'0.40%'`, `200` -> `'2.00%'`) in `'en-US'`. */
export function formatBps(bps: number | bigint): string {
  const numeric = typeof bps === 'bigint' ? Number(bps) : bps;
  if (!Number.isFinite(numeric) || numeric < 0) {
    return '0.00%';
  }
  return `${PERCENT_FORMATTER.format(numeric / 100)}%`;
}

function normalizeDisplayAddress(address: string): string {
  const trimmed = address.trim();
  if (isAddress(trimmed)) {
    return getAddress(trimmed);
  }
  return trimmed;
}

/** Shortens an EVM address cleanly (default `0x1234...901d`). */
export function shortenAddress(
  address: string,
  prefixChars: number = 6,
  suffixChars: number = 4,
): string {
  const normalized = normalizeDisplayAddress(address);
  if (normalized.length <= prefixChars + suffixChars + 3) {
    return normalized;
  }
  return `${normalized.slice(0, prefixChars)}...${normalized.slice(-suffixChars)}`;
}

export interface VanityAddressParts {
  readonly prefix: string;
  readonly suffix: string;
  readonly isVanity: boolean;
}

/** Splits an EVM address to highlight a trailing `901d` vanity suffix when present. */
export function splitVanityAddress(address: string): VanityAddressParts {
  const normalized = normalizeDisplayAddress(address);
  const isVanity = normalized.length === 42 && normalized.slice(-4).toLowerCase() === '901d';
  if (!isVanity) {
    return { prefix: normalized, suffix: '', isVanity: false };
  }
  return {
    prefix: normalized.slice(0, -4),
    suffix: normalized.slice(-4),
    isVanity: true,
  };
}

/** Formats remaining seconds as deterministic `HH:MM:SS`. */
export function formatCountdown(totalSeconds: number): string {
  const clamped = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const hours = Math.floor(clamped / 3_600);
  const minutes = Math.floor((clamped % 3_600) / 60);
  const seconds = clamped % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Formats multi-day durations as `Xd Yh`, `Xh Ym`, or `Xm` for X-handle vault expiry badges. */
export function formatDaysHours(totalSeconds: number): string {
  const clamped = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const days = Math.floor(clamped / 86_400);
  const hours = Math.floor((clamped % 86_400) / 3_600);
  const minutes = Math.floor((clamped % 3_600) / 60);
  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}
