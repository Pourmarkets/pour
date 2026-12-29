import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { SwapBridgeTerminal } from '@/components/swap/SwapBridgeTerminal';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'Swap & Bridge · Pour',
  description:
    'Swap all 10 liquid Elysium assets directly via Uniswap V4 or bridge from Base, Arbitrum, Ethereum, HyperEVM, Optimism, BNB, and Polygon in about one second.',
};

export default function SwapPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Swap & Bridge"
        description="Native Elysium V4 swaps and cross-chain bridging open alongside Pourmarkets mainnet launch."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-4 py-4 sm:px-6 sm:py-8">
        <Suspense
          fallback={
            <div className="mx-auto h-[520px] w-full max-w-[540px] animate-pulse rounded-[24px] border border-[var(--line)] bg-[var(--raise)]" />
          }
        >
          <SwapBridgeTerminal />
        </Suspense>
      </div>
    </div>
  );
}
