import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import { getWebConfig } from '@/lib/config';
import { shortenAddress } from '@/lib/format';

export interface TokenPageProps {
  readonly params: Promise<{ readonly address: string }>;
}

function parseValidNonZeroAddress(raw: string): Address | null {
  const trimmed = raw.trim();
  if (!isAddress(trimmed)) return null;
  const checksummed = getAddress(trimmed);
  return checksummed === zeroAddress ? null : checksummed;
}

export async function generateMetadata({ params }: TokenPageProps): Promise<Metadata> {
  const { address } = await params;
  const validAddress = parseValidNonZeroAddress(address);
  if (!validAddress) {
    return {
      title: 'Token Not Found',
      description: 'The requested Pour token address is invalid.',
    };
  }
  const label = shortenAddress(validAddress);
  return {
    title: `${label} · Trading Terminal`,
    description:
      'Trade on Kinetiq Elysium via 1-Click HYPE Zap, view live price charts, claim hard-asset dividends, and earn 0.10% of every trade (25% of the protocol fee) on referrals.',
  };
}

export default async function TokenDetailPage({ params }: TokenPageProps) {
  const { address } = await params;
  const validAddress = parseValidNonZeroAddress(address);
  if (!validAddress) {
    notFound();
  }

  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="Token terminal"
        description="Trading and dividend claims open once Pour contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1240px] px-6 pt-6 pb-24 lg:py-8">
      <TokenDetailView key={validAddress} address={validAddress} />
    </div>
  );
}
