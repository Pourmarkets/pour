import type { ReactNode } from 'react';
import { Footer } from '@/components/layout/Footer';
import { Navbar } from '@/components/layout/Navbar';
import { ReferralBanner } from '@/components/layout/ReferralBanner';
import { TopLiveStrip } from '@/components/layout/TopLiveStrip';

export interface AppShellProps {
  readonly children: ReactNode;
}

/** Shared Sunlit Foundry layout shell composing telemetry strip, sticky navbar, referral banner, main canvas, and footer. */
export function AppShell({ children }: AppShellProps) {
  return (
    <div className="foundry-surface flex min-h-screen flex-col overflow-x-clip">
      <TopLiveStrip />
      <Navbar />
      <ReferralBanner />
      <main className="flex-1">{children}</main>
      <Footer />
    </div>
  );
}
