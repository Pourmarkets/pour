import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { PourLogo } from '@/components/brand/PourLogo';

const PROTOCOL_LINKS = [
  { href: '/', label: 'Explore' },
  { href: '/launch', label: 'Launch' },
  { href: '/portfolio', label: 'Portfolio' },
  { href: '/arena', label: 'Daily Arena' },
  { href: '/claim', label: 'Claim X Vaults' },
  { href: '/cto', label: 'Migrate from Montra' },
] as const;

const RESOURCE_LINKS = [
  { href: '/docs', label: 'Documentation', external: false },
  { href: 'https://github.com/Pourmarkets/pour', label: 'GitHub', external: true },
  { href: 'https://explorer.elysium.kinetiq.xyz', label: 'Elysium Explorer', external: true },
] as const;

export interface FooterProps {
  readonly className?: string;
}

/** Restrained editorial footer for pourmarkets.xyz on Kinetiq Elysium (99901). */
export function Footer({ className = '' }: FooterProps) {
  return (
    <footer
      className={`w-full border-t border-hairline bg-[var(--pour-surface)] text-ink-secondary ${className}`.trim()}
    >
      <div className="mx-auto w-full max-w-[1360px] px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-8 md:grid-cols-12">
          <div className="space-y-3.5 md:col-span-6">
            <Link href="/" className="inline-flex rounded-lg">
              <PourLogo size={30} />
            </Link>

            <p className="max-w-md text-sm leading-relaxed text-ink-secondary">
              Hard-asset token markets on Kinetiq Elysium. Zero launch fee, permanently locked
              Uniswap V4 pools, and on-chain X creator fee escrow.
            </p>

            <div className="inline-flex items-center gap-2 rounded-full border border-hairline bg-[var(--pour-surface-secondary)] px-3 py-1 text-xs font-medium text-ink-secondary">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--pour-positive)]" aria-hidden="true" />
              <span>Kinetiq Elysium</span>
              <span className="font-mono tabular-nums text-ink">99901</span>
            </div>
          </div>

          <div className="space-y-3 md:col-span-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
              Markets
            </h3>
            <ul className="space-y-2 text-sm">
              {PROTOCOL_LINKS.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className="inline-flex items-center text-ink-secondary transition-colors hover:text-ink"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-3 md:col-span-3">
            <h3 className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
              Protocol
            </h3>
            <ul className="space-y-2 text-sm">
              {RESOURCE_LINKS.map((item) => (
                <li key={item.href}>
                  {item.external ? (
                    <a
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-ink-secondary transition-colors hover:text-ink"
                    >
                      <span>{item.label}</span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />
                    </a>
                  ) : (
                    <Link
                      href={item.href}
                      className="inline-flex items-center text-ink-secondary transition-colors hover:text-ink"
                    >
                      {item.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-8 flex flex-col gap-2 border-t border-hairline pt-5 text-xs leading-relaxed text-ink-muted sm:flex-row sm:items-center sm:justify-between">
          <p>
            Non-custodial on-chain protocol. Always verify token contract addresses before trading.
          </p>
          <span className="shrink-0 font-mono text-[11px] font-medium text-ink">
            pourmarkets.xyz
          </span>
        </div>
      </div>
    </footer>
  );
}
