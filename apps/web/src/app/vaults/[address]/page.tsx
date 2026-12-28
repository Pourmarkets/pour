import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { VaultDetailView } from '@/components/vaults/VaultDetailView';
import { getWebConfig } from '@/lib/config';
import { shortenAddress } from '@/lib/format';

export interface VaultDetailPageProps {
  readonly params: Promise<{ readonly address: string }>;
}

function parseValidNonZeroAddress(raw: string): Address | null {
  const trimmed = raw.trim();
  if (!isAddress(trimmed)) return null;
  const checksummed = getAddress(trimmed);
  return checksummed === zeroAddress ? null : checksummed;
}

export async function generateMetadata({ params }: VaultDetailPageProps): Promise<Metadata> {
  const { address } = await params;
  const validAddress = parseValidNonZeroAddress(address);
  if (!validAddress) {
    return {
      title: 'Vault Not Found',
      description: 'The requested Alpha Vault address is invalid.',
    };
  }
  return {
    title: `${shortenAddress(validAddress)} · KNTQ Alpha Vault`,
    description:
      'Inspect live NAV equity curve, token allocation caps, daily drawdown breaker status, operator swap tape, and deposit/redeem KNTQ on Elysium.',
  };
}

export default async function VaultDetailPage({ params }: VaultDetailPageProps) {
  const { address } = await params;
  const validAddress = parseValidNonZeroAddress(address);
  if (!validAddress) {
    notFound();
  }

  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="KNTQ Alpha Vault"
        description="Vault telemetry, deposits, and redemptions open once Pour Alpha Vault contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-4 sm:px-6">
        <VaultDetailView key={validAddress} address={validAddress} />
      </div>
    </div>
  );
}
