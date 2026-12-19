import { ELYSIUM_ADDRESSES, HARD_ASSET_CATALOG } from '@pour/shared';
import { getAddress, isAddress, zeroAddress } from 'viem';
import { shortenAddress } from '@/lib/format';

export type AssetTone = 'gold' | 'silver' | 'spacex' | 'emerald' | 'x-claim' | 'cto';

export interface AssetMeta {
  readonly symbol: string;
  readonly label: string;
  readonly tone: AssetTone;
}

const TONE_CLASS_MAP: Record<AssetTone, string> = {
  gold: 'badge-gold',
  silver: 'badge-silver',
  spacex: 'badge-spacex',
  emerald: 'badge-emerald',
  'x-claim': 'badge-x-claim',
  cto: 'badge-cto',
};

const SPECIAL_TAG_MAP: Record<string, AssetMeta> = {
  'x-claimable': { symbol: 'X', label: 'X-Claimable', tone: 'x-claim' },
  cto: { symbol: 'CTO', label: 'Montra CTO', tone: 'cto' },
  'community-cto': { symbol: 'CTO', label: 'Community CTO', tone: 'cto' },
  gold: { symbol: 'GOLD', label: 'Gold', tone: 'gold' },
  silver: { symbol: 'SILVER', label: 'Silver', tone: 'silver' },
  spacex: { symbol: 'EQSPCX', label: 'SpaceX', tone: 'spacex' },
  nvda: { symbol: 'wNVDAx', label: 'NVIDIA', tone: 'emerald' },
  tsla: { symbol: 'EQTSLA', label: 'Tesla', tone: 'gold' },
  khype: { symbol: 'kHYPE', label: 'kHYPE', tone: 'emerald' },
  buyback: { symbol: 'HYPE', label: 'Daily Buyback', tone: 'gold' },
  team: { symbol: 'TEAM', label: 'Team Vault', tone: 'silver' },
};

const ADDRESS_OVERRIDES: Record<string, AssetMeta> = {
  [ELYSIUM_ADDRESSES.HYPE.toLowerCase()]: { symbol: 'HYPE', label: 'HYPE', tone: 'gold' },
  [ELYSIUM_ADDRESSES.WHYPE.toLowerCase()]: { symbol: 'WHYPE', label: 'WHYPE', tone: 'gold' },
  [ELYSIUM_ADDRESSES.KNTQ.toLowerCase()]: { symbol: 'KNTQ', label: 'KNTQ', tone: 'cto' },
  [ELYSIUM_ADDRESSES.USDC.toLowerCase()]: { symbol: 'USDC', label: 'USDC', tone: 'spacex' },
  [ELYSIUM_ADDRESSES.KHYPE.toLowerCase()]: { symbol: 'kHYPE', label: 'kHYPE', tone: 'emerald' },
  [ELYSIUM_ADDRESSES.UBTC.toLowerCase()]: { symbol: 'UBTC', label: 'UBTC', tone: 'gold' },
  [ELYSIUM_ADDRESSES.WNVDAX.toLowerCase()]: { symbol: 'wNVDAx', label: 'NVIDIA', tone: 'emerald' },
  [ELYSIUM_ADDRESSES.EQSPCX.toLowerCase()]: { symbol: 'EQSPCX', label: 'SpaceX', tone: 'spacex' },
  [ELYSIUM_ADDRESSES.WSPYX.toLowerCase()]: { symbol: 'wSPYx', label: 'S&P 500', tone: 'spacex' },
  [ELYSIUM_ADDRESSES.EQTSLA.toLowerCase()]: { symbol: 'EQTSLA', label: 'Tesla', tone: 'gold' },
  [ELYSIUM_ADDRESSES.WQQQX.toLowerCase()]: { symbol: 'wQQQx', label: 'Nasdaq-100', tone: 'cto' },
  [ELYSIUM_ADDRESSES.EQAAPL.toLowerCase()]: { symbol: 'EQAAPL', label: 'Apple', tone: 'silver' },
  [ELYSIUM_ADDRESSES.EQAMZN.toLowerCase()]: { symbol: 'EQAMZN', label: 'Amazon', tone: 'gold' },
  [ELYSIUM_ADDRESSES.EQGOOG.toLowerCase()]: { symbol: 'EQGOOG', label: 'Alphabet', tone: 'spacex' },
  [ELYSIUM_ADDRESSES.EQMETA.toLowerCase()]: { symbol: 'EQMETA', label: 'Meta', tone: 'spacex' },
  [ELYSIUM_ADDRESSES.EQMSFT.toLowerCase()]: { symbol: 'EQMSFT', label: 'Microsoft', tone: 'emerald' },
  [ELYSIUM_ADDRESSES.EQMU.toLowerCase()]: { symbol: 'EQMU', label: 'Micron', tone: 'cto' },
  [ELYSIUM_ADDRESSES.XAUT0.toLowerCase()]: { symbol: 'XAUt0', label: 'Gold', tone: 'gold' },
  [ELYSIUM_ADDRESSES.UETH.toLowerCase()]: { symbol: 'UETH', label: 'ETH', tone: 'emerald' },
  [ELYSIUM_ADDRESSES.EQNVDA.toLowerCase()]: { symbol: 'EQNVDA', label: 'EQX NVIDIA', tone: 'emerald' },
  [ELYSIUM_ADDRESSES.EQANT.toLowerCase()]: { symbol: 'EQANT', label: 'EQANT', tone: 'spacex' },
  [ELYSIUM_ADDRESSES.EQSPY.toLowerCase()]: { symbol: 'EQSPY', label: 'EQX S&P 500', tone: 'spacex' },
  [ELYSIUM_ADDRESSES.EQQQQ.toLowerCase()]: { symbol: 'EQQQQ', label: 'EQX Nasdaq-100', tone: 'cto' },
};

function inferCatalogTone(symbol: string, category: string): AssetTone {
  if (category === 'metal') {
    return /silver|slv/i.test(symbol) ? 'silver' : 'gold';
  }
  if (category === 'native') return 'gold';
  if (category === 'preipo') return 'spacex';
  if (category === 'crypto') return 'emerald';
  return 'silver';
}

const ASSET_BY_ADDRESS: ReadonlyMap<string, AssetMeta> = (() => {
  const map = new Map<string, AssetMeta>(Object.entries(ADDRESS_OVERRIDES));
  for (const item of HARD_ASSET_CATALOG) {
    const key = item.address.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        symbol: item.symbol,
        label: item.symbol,
        tone: inferCatalogTone(item.symbol, item.category),
      });
    }
  }
  return map;
})();

/** Resolves a reward/quote EVM address or special protocol tag into badge display metadata. */
export function resolveAssetMeta(addressOrTag: string | null | undefined): AssetMeta {
  const trimmed = addressOrTag?.trim() ?? '';
  if (trimmed.length === 0) {
    return { symbol: 'ASSET', label: 'Asset', tone: 'silver' };
  }

  const lower = trimmed.toLowerCase();
  const special = SPECIAL_TAG_MAP[lower];
  if (special) {
    return special;
  }

  const known = ASSET_BY_ADDRESS.get(lower);
  if (known) {
    return known;
  }

  if (isAddress(trimmed)) {
    const short = shortenAddress(getAddress(trimmed));
    return { symbol: short, label: short, tone: 'silver' };
  }

  return { symbol: trimmed, label: trimmed, tone: 'silver' };
}

/** Resolves the AssetBadge tag distinguishing migrated Montra CTOs from native POUR Community CTOs. */
export function getCtoBadgeTag(
  ctoOriginAddress: string | null | undefined,
): 'cto' | 'community-cto' {
  const trimmed = ctoOriginAddress?.trim() ?? '';
  if (trimmed.length > 0 && trimmed.toLowerCase() !== zeroAddress) {
    return 'cto';
  }
  return 'community-cto';
}

export interface AssetBadgeProps {
  readonly address?: string | null;
  readonly tag?: string | null;
  readonly label?: string;
  readonly showSymbol?: boolean;
  readonly size?: 'sm' | 'md';
  readonly className?: string;
}

/** High-contrast Sunlit Foundry pill representing a hard-asset dividend, quote asset, or vault mode. */
export function AssetBadge({
  address,
  tag,
  label,
  showSymbol = false,
  size = 'md',
  className = '',
}: AssetBadgeProps) {
  const meta = resolveAssetMeta(tag ?? address ?? '');
  const displayLabel = label ?? meta.label;
  const toneClass = TONE_CLASS_MAP[meta.tone];
  const sizeClass = size === 'sm' ? 'px-2 py-0.5 text-[11px] leading-4' : '';

  return (
    <span
      data-asset-tone={meta.tone}
      className={`badge-asset ${toneClass} ${sizeClass} whitespace-nowrap ${className}`.trim()}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-75" aria-hidden="true" />
      {displayLabel}
      {showSymbol && meta.symbol !== displayLabel && (
        <span className="font-mono text-[10px] opacity-75">{meta.symbol}</span>
      )}
    </span>
  );
}
