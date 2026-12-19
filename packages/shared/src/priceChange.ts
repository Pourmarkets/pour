/** Computes signed 24h percentage change from current and reference USD prices, returning null when unavailable. */
export function computePriceChange24hPct(
  currentPriceUsd: string | number | null | undefined,
  referencePriceUsd: string | number | null | undefined,
): number | null {
  if (currentPriceUsd === null || currentPriceUsd === undefined) return null;
  if (referencePriceUsd === null || referencePriceUsd === undefined) return null;

  const current =
    typeof currentPriceUsd === 'number' ? currentPriceUsd : Number.parseFloat(currentPriceUsd);
  const reference =
    typeof referencePriceUsd === 'number' ? referencePriceUsd : Number.parseFloat(referencePriceUsd);

  if (!Number.isFinite(current) || !Number.isFinite(reference) || reference <= 0 || current < 0) {
    return null;
  }

  const pct = ((current - reference) / reference) * 100;
  if (!Number.isFinite(pct)) return null;
  return Math.abs(pct) < 0.05 ? 0 : pct;
}

/** Formats a 24h percentage change as `+X.X%`, `-X.X%`, or `—` when untraded. */
export function formatPriceChange24h(changePct: number | null): string {
  if (changePct === null || !Number.isFinite(changePct)) return '—';
  const normalized = Math.abs(changePct) < 0.05 ? 0 : changePct;
  return `${normalized >= 0 ? '+' : ''}${normalized.toFixed(1)}%`;
}
