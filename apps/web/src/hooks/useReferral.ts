'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { type Address, zeroAddress } from 'viem';
import { useAccount } from 'wagmi';
import {
  buildReferralUrl,
  captureReferrerFromSearch,
  resolveEffectiveReferrer,
} from '@/lib/referral';
import { useMounted } from './useMounted';

export interface UseReferralOptions {
  readonly pathname?: string;
}

export interface UseReferralResult {
  readonly mounted: boolean;
  readonly referrer: Address | null;
  readonly effectiveReferrer: Address;
  readonly referralUrl: string | null;
}

interface ReferralMountState {
  readonly referrer: Address | null;
  readonly origin: string;
  readonly pathname: string;
}

/** Captures `?ref=` safely on mount and across route transitions, resolving anti-self-referral attribution. */
export function useReferral(options: UseReferralOptions = {}): UseReferralResult {
  const mounted = useMounted();
  const currentRoutePath = usePathname();
  const { address } = useAccount();
  const [state, setState] = useState<ReferralMountState>({
    referrer: null,
    origin: '',
    pathname: '/',
  });

  useEffect(() => {
    if (!mounted || typeof window === 'undefined') return;
    const captured = captureReferrerFromSearch(window.location.search);
    setState({
      referrer: captured,
      origin: window.location.origin,
      pathname: window.location.pathname,
    });
  }, [mounted, currentRoutePath]);

  if (!mounted) {
    return {
      mounted: false,
      referrer: null,
      effectiveReferrer: zeroAddress,
      referralUrl: null,
    };
  }

  const targetPathname = options.pathname ?? state.pathname;
  return {
    mounted: true,
    referrer: state.referrer,
    effectiveReferrer: resolveEffectiveReferrer(state.referrer, address),
    referralUrl: state.origin ? buildReferralUrl(state.origin, targetPathname, address) : null,
  };
}
