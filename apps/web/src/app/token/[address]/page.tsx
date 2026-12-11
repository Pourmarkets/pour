import type { Metadata } from 'next';
import { getAddress, isAddress } from 'viem';
import { TokenDetailView } from '@/components/token/TokenDetailView';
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
      'Trade on Kinetiq Elysium via 1-Click HYPE Zap, view live price charts, claim hard-asset dividends, and earn 25% referral fees.',
  };
}

export default async function TokenDetailPage({ params }: TokenPageProps) {
  const { address } = await params;
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 pt-6 pb-24 sm:px-6 sm:pt-8 lg:px-8 lg:py-8">
      <TokenDetailView address={address} />
    </div>
  );
}
