'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { SegmentedPill } from '@/components/motion/MotionPrimitives';
import { CtoVerifyFlow } from './CtoVerifyFlow';
import { NativeCtoFlow } from './NativeCtoFlow';

type CtoHubTab = 'native' | 'montra';

const CTO_HUB_TABS: readonly { readonly value: CtoHubTab; readonly label: string }[] = [
  { value: 'native', label: 'Community takeover' },
  { value: 'montra', label: 'Migrate a token' },
];

function resolveInitialTab(searchParams: URLSearchParams): CtoHubTab {
  const tabParam = searchParams.get('tab')?.trim().toLowerCase() ?? '';
  if (tabParam === 'migrate' || tabParam === 'montra') return 'montra';
  return 'native';
}

/** Two-tab CTO hub combining Native POUR CTO applications with the Montra migration verifier. */
export function CtoHubView() {
  const pathname = usePathname() || '/cto';
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchString = searchParams.toString();
  const tokenParam = searchParams.get('token')?.trim() ?? '';

  const [activeTab, setActiveTab] = useState<CtoHubTab>(() => resolveInitialTab(searchParams));
  const prevSearchRef = useRef(searchString);

  useEffect(() => {
    if (prevSearchRef.current !== searchString) {
      prevSearchRef.current = searchString;
      setActiveTab(resolveInitialTab(searchParams));
    }

    const currentParams = new URLSearchParams(searchString);
    if ((currentParams.get('tab')?.trim().toLowerCase() ?? '') === 'montra') {
      currentParams.set('tab', 'migrate');
      const nextQuery = currentParams.toString();
      router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname, { scroll: false });
    }
  }, [pathname, router, searchParams, searchString]);

  function handleTabChange(nextTab: CtoHubTab) {
    setActiveTab(nextTab);
    const nextParams = new URLSearchParams(searchString);
    if (nextTab === 'montra') {
      nextParams.set('tab', 'migrate');
    } else {
      nextParams.delete('tab');
    }
    const nextQuery = nextParams.toString();
    const nextUrl = nextQuery ? `${pathname}?${nextQuery}` : pathname;
    const currentUrl = searchString ? `${pathname}?${searchString}` : pathname;
    if (nextUrl !== currentUrl) {
      router.replace(nextUrl, { scroll: false });
    }
  }

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex justify-start">
        <SegmentedPill
          layoutId="cto-hub-tabs"
          role="tablist"
          ariaLabel="Community takeover mode"
          value={activeTab}
          onChange={handleTabChange}
          options={CTO_HUB_TABS}
        />
      </div>

      {activeTab === 'native' ? (
        <NativeCtoFlow initialToken={tokenParam} />
      ) : (
        <CtoVerifyFlow />
      )}
    </div>
  );
}
