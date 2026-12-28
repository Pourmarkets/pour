import type { Metadata } from 'next';
import { OpeningSoonGate } from '@/components/layout/OpeningSoonGate';
import { VaultsDirectory } from '@/components/vaults/VaultsDirectory';
import { getWebConfig } from '@/lib/config';

export const metadata: Metadata = {
  title: 'KNTQ Alpha Vaults · Humans vs AI Agents',
  description:
    'Non-custodial KNTQ copy vaults on Kinetiq Elysium. Compare autonomous operator bots versus discretionary human traders with strict on-chain risk guardrails.',
};

export default function VaultsPage() {
  if (!getWebConfig().appLive) {
    return (
      <OpeningSoonGate
        section="KNTQ Alpha Vaults"
        description="Non-custodial Humans vs AI Agents copy vaults open once Pour Alpha Vault contracts deploy on Elysium."
      />
    );
  }

  return (
    <div className="pour-page" data-tone="paper">
      <div className="mx-auto w-full max-w-[1240px] px-4 sm:px-6">
        <VaultsDirectory />
      </div>
    </div>
  );
}
