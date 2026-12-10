import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import { AppShell } from '@/components/layout/AppShell';
import { bricolage, jakarta, jetbrains } from './fonts';
import './globals.css';

const SITE_URL = 'https://pour.sh';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#FAF7F2',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: 'POUR',
  title: {
    default: 'POUR — Liquid Gold Memes on Elysium',
    template: '%s · POUR',
  },
  description:
    'Launch memes paying Gold, Silver, or SpaceX; fees claimable by X. Direct-to-Pool Uniswap V4 launchpad on Kinetiq Elysium.',
  keywords: [
    'POUR',
    'Kinetiq Elysium',
    'Uniswap V4',
    'Hard Asset Dividends',
    'X Social Vault',
    'HYPE',
  ],
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: SITE_URL,
    siteName: 'POUR',
    title: 'POUR — Liquid Gold Memes on Elysium',
    description:
      'Launch memes paying Gold, Silver, or SpaceX; fees claimable by X. Direct-to-Pool Uniswap V4 launchpad on Kinetiq Elysium.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'POUR — Liquid Gold Memes on Elysium',
    description:
      'Launch memes paying Gold, Silver, or SpaceX; fees claimable by X.',
  },
  icons: {
    icon: '/icon.svg',
  },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${bricolage.variable} ${jakarta.variable} ${jetbrains.variable}`}
    >
      <body className="min-h-screen bg-[#FAF7F2] text-[#141210] font-sans antialiased selection:bg-amber-200/70 selection:text-[#141210]">
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
