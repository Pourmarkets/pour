'use client';

import { Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { zeroAddress } from 'viem';
import { useReferral } from '@/hooks/useReferral';
import { shortenAddress } from '@/lib/format';

export interface ReferralBannerProps {
  readonly className?: string;
}

/** Hydration-safe dismissible referral attribution bar displayed when a valid non-self referrer is active. */
export function ReferralBanner({ className = '' }: ReferralBannerProps) {
  const { mounted, effectiveReferrer, clearReferrer } = useReferral();
  const [dismissed, setDismissed] = useState(false);

  if (!mounted || dismissed || effectiveReferrer === zeroAddress) {
    return null;
  }

  return (
    <div
      role="status"
      aria-label="Referral attribution notice"
      className={`w-full border-b border-hairline bg-[var(--pour-surface-secondary)] text-xs text-ink-secondary ${className}`.trim()}
    >
      <div className="mx-auto flex w-full max-w-[1360px] items-center justify-between gap-3 px-4 py-2 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
          <p className="truncate sm:whitespace-normal">
            Referred by{' '}
            <span className="font-mono font-semibold tabular-nums text-ink">
              {shortenAddress(effectiveReferrer)}
            </span>{' '}
            · 0.10% of every trade (25% of the protocol fee) goes to your referrer at zero extra
            cost
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            clearReferrer();
            setDismissed(true);
          }}
          aria-label="Dismiss referral banner"
          title="Clear referral attribution"
          className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-[var(--pour-surface)] hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
