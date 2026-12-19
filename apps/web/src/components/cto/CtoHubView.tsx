'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { SegmentedPill } from '@/components/motion/MotionPrimitives';
import { CtoVerifyFlow } from './CtoVerifyFlow';
import { NativeCtoFlow } from './NativeCtoFlow';

type CtoHubTab = 'native' | 'montra';

const CTO_HUB_TABS: readonly { readonly value: CtoHubTab; readonly label: string }[] = [
  { value: 'native', label: 'Native POUR CTO' },
  { value: 'montra', label: 'Migrate from Montra' },
];

function resolveInitialTab(searchParams: URLSearchParams): CtoHubTab {
  const tokenParam = searchParams.get('token')?.trim() ?? '';
  if (tokenParam.length > 0) return 'native';
  const tabParam = searchParams.get('tab')?.trim().toLowerCase() ?? '';
  return tabParam === 'montra' ? 'montra' : 'native';
}

/** Two-tab CTO hub combining Native POUR CTO applications with the Montra migration verifier. */
export function CtoHubView() {
  const searchParams = useSearchParams();
  const searchString = searchParams.toString();
  const tokenParam = searchParams.get('token')?.trim() ?? '';

  const [activeTab, setActiveTab] = useState<CtoHubTab>(() => resolveInitialTab(searchParams));
  const prevSearchRef = useRef(searchString);

  useEffect(() => {
    if (prevSearchRef.current === searchString) return;
    prevSearchRef.current = searchString;
    setActiveTab(resolveInitialTab(searchParams));
  }, [searchParams, searchString]);

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex justify-start">
        <SegmentedPill
          layoutId="cto-hub-tabs"
          role="tablist"
          ariaLabel="Community takeover mode"
          value={activeTab}
          onChange={setActiveTab}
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
