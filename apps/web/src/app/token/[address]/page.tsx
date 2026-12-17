import type { Metadata } from 'next';
import { getAddress, isAddress } from 'viem';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import { getWebConfig } from '@/lib/config';
import { shortenAddress } from '@/lib/format';

export interface TokenPageProps {
  readonly params: Promise<{ readonly address: string }>;
}

export async function generateMetadata({ params }: TokenPageProps): Promise<Metadata> {
  const { address } = await params;
  const label = isAddress(address) ? shortenAddress(getAddress(address)) : 'Token Terminal';
  return {
    title: `${label} · Trading Terminal`,
    description:
      'Trade on Kinetiq Elysium via 1-Click HYPE Zap, view live price charts, claim hard-asset dividends, and earn 0.10% of every trade (25% of the protocol fee) on referrals.',
  };
}

export default async function TokenDetailPage({ params }: TokenPageProps) {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Token terminal"
        description="Trading and dividend claims open once Pour contracts deploy on Elysium."
      />
    );
  }

  const { address } = await params;
  return (
    <div className="mx-auto w-full max-w-[1240px] px-6 pt-6 pb-24 lg:py-8">
      <TokenDetailView address={address} />
    </div>
  );
}
