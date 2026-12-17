'use client';

import { useState } from 'react';
import { getWebConfig } from '@/lib/config';

export interface TokenAvatarProps {
  readonly symbol: string;
  readonly name?: string;
  readonly imageUrl?: string | null;
  readonly apiUrl?: string | null;
  readonly size?: number;
  readonly className?: string;
}

function normalizeHttpBase(rawBase: string | null | undefined): string | null {
  if (!rawBase) return null;
  const trimmed = rawBase.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Validates an image URL and prefixes `apiUrl` for `/v1/...` paths while blocking all `data:` URIs. */
export function resolveSafeTokenImageUrl(
  imageUrl: string | null | undefined,
  apiUrl?: string | null,
): string | null {
  if (!imageUrl) return null;
  const trimmed = imageUrl.trim();
  if (trimmed.length === 0) return null;

  // Never allow inline base64 data URIs or non-HTTP schemes
  if (/^(?:data|javascript|vbscript|file|blob):/i.test(trimmed) || trimmed.startsWith('//')) {
    return null;
  }

  if (trimmed.startsWith('/v1/')) {
    const resolvedBase = normalizeHttpBase(apiUrl !== undefined ? apiUrl : getWebConfig().apiUrl);
    return resolvedBase ? `${resolvedBase}${trimmed}` : trimmed;
  }

  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractMonogram(symbol: string, name?: string): string {
  const cleanedSymbol = symbol.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (cleanedSymbol.length >= 2) {
    return cleanedSymbol.slice(0, 2);
  }
  if (cleanedSymbol.length === 1) {
    return cleanedSymbol;
  }
  const cleanedName = (name ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return cleanedName.slice(0, 2) || 'P';
}

/** Token avatar rendering validated off-chain images with a Sunlit Foundry porcelain/gold monogram fallback. */
export function TokenAvatar({
  symbol,
  name,
  imageUrl,
  apiUrl,
  size = 40,
  className = '',
}: TokenAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const resolvedSrc = resolveSafeTokenImageUrl(imageUrl, apiUrl);
  const altText = name ? `${name} (${symbol})` : symbol;
  const showImage = resolvedSrc !== null && failedSrc !== resolvedSrc;
  const monogram = extractMonogram(symbol, name);

  if (showImage) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element -- dynamic token artwork with onError fallback */
      <img
        src={resolvedSrc}
        alt={altText}
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(resolvedSrc)}
        style={{ width: size, height: size }}
        className={`shrink-0 rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)] object-cover shadow-xs ${className}`.trim()}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={altText}
      style={{
        width: size,
        height: size,
        fontSize: `${Math.max(11, Math.round(size * 0.36))}px`,
      }}
      className={`inline-flex shrink-0 select-none items-center justify-center rounded-2xl border border-[var(--pour-accent)]/30 bg-[var(--pour-accent-soft)] font-display font-extrabold tracking-tight text-ink shadow-xs ${className}`.trim()}
    >
      {monogram}
    </span>
  );
}
