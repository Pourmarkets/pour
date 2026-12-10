import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { PourLogo } from '@/components/brand/PourLogo';

const PROTOCOL_LINKS = [
  { href: '/', label: 'Explore' },
  { href: '/arena', label: 'Daily War' },
  { href: '/claim', label: 'Claim X Fees' },
  { href: '/launch', label: 'Launch' },
  { href: '/cto', label: 'Montra CTO' },
] as const;

const RESOURCE_LINKS = [
  { href: 'https://github.com/Pourmarkets/pour', label: 'GitHub' },
  { href: 'https://explorer.elysium.kinetiq.xyz', label: 'Elysium Explorer' },
] as const;

export interface FooterProps {
  readonly className?: string;
}

/** Warm porcelain footer with brand mark, Elysium 99901 pill, protocol navigation, and non-custodial notice. */
export function Footer({ className = '' }: FooterProps) {
  return (
    <footer className={`w-full border-t border-[#EAE2D6] bg-white text-[#6B655D] ${className}`.trim()}>
      <div className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-8 md:grid-cols-12">
          <div className="space-y-4 md:col-span-6">
            <Link href="/" className="inline-flex rounded-xl">
              <PourLogo />
            </Link>

            <p className="max-w-md text-sm leading-relaxed text-[#6B655D]">
              Direct-to-Pool Uniswap V4 launchpad pouring Gold, Silver, and SpaceX dividends with
              X-claimable creator vaults on Kinetiq Elysium.
            </p>

            <div className="inline-flex items-center gap-2 rounded-full border border-[#EAE2D6] bg-[#FAF7F2] px-3 py-1.5 text-xs font-semibold text-[#6B655D]">
              <span className="h-2 w-2 rounded-full bg-[#059669]" aria-hidden="true" />
              <span>Kinetiq Elysium</span>
              <span className="font-mono tabular-nums text-[#141210]">99901</span>
            </div>
          </div>

          <div className="space-y-3 md:col-span-3">
            <h3 className="font-display text-xs font-bold tracking-wider text-[#141210] uppercase">
              Protocol
            </h3>
            <ul className="space-y-2 text-sm">
              {PROTOCOL_LINKS.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className="inline-flex items-center text-[#6B655D] transition-colors hover:text-[#141210]"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-3 md:col-span-3">
            <h3 className="font-display text-xs font-bold tracking-wider text-[#141210] uppercase">
              Resources
            </h3>
            <ul className="space-y-2 text-sm">
              {RESOURCE_LINKS.map((item) => (
                <li key={item.href}>
                  <a
                    href={item.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-[#6B655D] transition-colors hover:text-[#141210]"
                  >
                    <span>{item.label}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-8 flex flex-col gap-2 border-t border-[#EAE2D6] pt-6 text-xs leading-relaxed text-[#6B655D] sm:flex-row sm:items-center sm:justify-between">
          <p>
            Non-custodial on-chain protocol. Launches, hard-asset conversions, and X fee claims
            execute directly via smart contracts on Kinetiq Elysium — always verify token
            addresses before swapping.
          </p>
          <span className="shrink-0 font-mono text-[11px] font-semibold text-[#141210]">
            pour.sh
          </span>
        </div>
      </div>
    </footer>
  );
}
