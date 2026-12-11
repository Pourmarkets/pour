import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import { AppShell } from '@/components/layout/AppShell';
import { bricolage, instrumentSerif, jakarta, jetbrains } from './fonts';
import './globals.css';

const SITE_URL = 'https://pourmarkets.xyz';
const SOCIAL_CARD_IMAGE = '/brand/pour-banner-x-cream-1500x500.png';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#F1EDE5',
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  alternates: {
    canonical: '/',
  },
  applicationName: 'POUR',
  title: {
    default: 'POUR — Hard-Asset Token Markets on Elysium',
    template: '%s · POUR',
  },
  description:
    'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, SpaceX & Gold dividends, and X-claimable creator vaults.',
  keywords: [
    'POUR',
    'pourmarkets.xyz',
    'Kinetiq Elysium',
    'Uniswap V4',
    'Hard Asset Dividends',
    'X Creator Vaults',
    'HYPE',
  ],
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: SITE_URL,
    siteName: 'POUR',
    title: 'POUR — Hard-Asset Token Markets on Elysium',
    description:
      'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, and X-claimable creator vaults.',
    images: [
      {
        url: SOCIAL_CARD_IMAGE,
        width: 1500,
        height: 500,
        alt: 'POUR — Hard-Asset Token Markets on Elysium',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'POUR — Hard-Asset Token Markets on Elysium',
    description:
      'Launch tokens backed by real assets on Kinetiq Elysium. Zero launch fee, locked Uniswap V4 pools, and X-claimable creator vaults.',
    images: [SOCIAL_CARD_IMAGE],
  },
};

const THEME_INIT_SCRIPT =
  "try{var t=localStorage.getItem('pour:theme');var isDark=t==='dark';var root=document.documentElement;root.dataset.theme=isDark?'dark':'light';root.style.colorScheme=isDark?'dark':'light';if(isDark){root.classList.add('dark');}else{root.classList.remove('dark');}var c=isDark?'#0A0A0C':'#F1EDE5';var ms=document.querySelectorAll('meta[name=\"theme-color\"]');for(var i=0;i<ms.length;i++){ms[i].setAttribute('content',c);}}catch(e){}";

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${instrumentSerif.variable} ${bricolage.variable} ${jakarta.variable} ${jetbrains.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script>{THEME_INIT_SCRIPT}</script>
      </head>
      <body className="min-h-screen font-sans antialiased selection:bg-amber-300/40">
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
