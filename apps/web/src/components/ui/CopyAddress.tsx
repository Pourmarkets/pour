'use client';

import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getAddress, isAddress } from 'viem';
import { shortenAddress, splitVanityAddress } from '@/lib/format';

export interface CopyAddressProps {
  readonly address: string;
  readonly truncate?: boolean;
  readonly className?: string;
}

/** Displays a checksummed EVM address (`901d` suffix highlighted in gold) and copies cleanly on click. */
export function CopyAddress({ address, truncate = true, className = '' }: CopyAddressProps) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const trimmed = address.trim();
  const checksummed = isAddress(trimmed) ? getAddress(trimmed) : trimmed;
  const parts = splitVanityAddress(checksummed);

  const visiblePrefix = parts.isVanity
    ? truncate && parts.prefix.length > 9
      ? `${parts.prefix.slice(0, 6)}...`
      : parts.prefix
    : truncate
      ? shortenAddress(checksummed)
      : parts.prefix;

  async function handleCopy(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(checksummed);
      setCopied(true);
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1_800);
    } catch {
      // Clipboard API may reject in restricted contexts
    }
  }

  return (
    <button
      type="button"
      onClick={() => {
        void handleCopy();
      }}
      title={checksummed}
      aria-label={copied ? `Copied ${checksummed}` : `Copy address ${checksummed}`}
      className={`group inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-hairline bg-[var(--pour-surface)] px-2 py-1 font-mono text-[11px] tabular-nums text-ink transition-colors hover:border-[var(--pour-border-strong)] hover:bg-[var(--pour-surface-secondary)] ${className}`.trim()}
    >
      <span className={truncate ? 'truncate' : 'break-all'}>
        {visiblePrefix}
        {parts.isVanity && (
          <span className="ml-0.5 inline-block rounded bg-[var(--pour-accent-soft)] px-1 py-0.5 font-semibold text-[var(--pour-accent-text)]">
            {parts.suffix}
          </span>
        )}
      </span>
      {copied ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 font-sans text-[10px] font-semibold text-[var(--pour-positive)]">
          <Check className="h-3 w-3" aria-hidden="true" />
          <span>Copied</span>
        </span>
      ) : (
        <Copy
          className="h-3 w-3 shrink-0 text-ink-muted transition-colors group-hover:text-ink"
          aria-hidden="true"
        />
      )}
    </button>
  );
}
