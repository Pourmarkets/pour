'use client';

import { Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { zeroAddress } from 'viem';
import { useReferral } from '@/hooks/useReferral';
import { shortenAddress } from '@/lib/format';

export interface ReferralBannerProps {
  readonly className?: string;
}

/** Hydration-safe dismissible warm-sand banner displayed when a valid non-self referrer is active. */
export function ReferralBanner({ className = '' }: ReferralBannerProps) {
  const { mounted, effectiveReferrer } = useReferral();
  const [dismissed, setDismissed] = useState(false);

  if (!mounted || dismissed || effectiveReferrer === zeroAddress) {
    return null;
  }

  return (
    <div
      role="status"
      aria-label="Referral attribution notice"
      className={`w-full border-b border-[#EAE2D6] bg-[#F4EFE6] text-xs text-[#6B655D] ${className}`.trim()}
    >
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-3 px-4 py-2 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#B45309]" aria-hidden="true" />
          <p className="truncate sm:whitespace-normal">
            Referred by{' '}
            <span className="font-mono font-semibold tabular-nums text-[#141210]">
              {shortenAddress(effectiveReferrer)}
            </span>{' '}
            · 25% of protocol fees routed to your referrer at zero extra cost
          </p>
        </div>

        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss referral banner"
          className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[#6B655D] transition-colors hover:bg-[#EAE2D6]/60 hover:text-[#141210]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
