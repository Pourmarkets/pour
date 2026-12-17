import { PourMark } from '@/components/brand/PourMark';

export interface PourLogoProps {
  size?: number;
  showWordmark?: boolean;
  showDomainPill?: boolean;
  className?: string;
}

// Brandkit lockup SVGs share a 337x100 viewBox; keep exact ratio so the wordmark never stretches.
const LOCKUP_WIDTH_RATIO = 337 / 100;

export function PourLogo({
  size = 36,
  showWordmark = true,
  showDomainPill = true,
  className = '',
}: PourLogoProps) {
  if (!showWordmark) {
    return <PourMark size={size} title="POUR" className={className} />;
  }

  const lockupWidth = Math.round(size * LOCKUP_WIDTH_RATIO);

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`.trim()}>
      <span role="img" aria-label="POUR" className="inline-flex shrink-0 items-center">
        {/* eslint-disable-next-line @next/next/no-img-element -- static unoptimized brand SVG */}
        <img
          src="/brand/pour-lockup-light.svg"
          alt=""
          aria-hidden="true"
          width={lockupWidth}
          height={size}
          draggable={false}
          className="block shrink-0 dark:hidden"
        />
        {/* eslint-disable-next-line @next/next/no-img-element -- static unoptimized brand SVG */}
        <img
          src="/brand/pour-lockup-dark.svg"
          alt=""
          aria-hidden="true"
          width={lockupWidth}
          height={size}
          draggable={false}
          className="hidden shrink-0 dark:block"
        />
      </span>
      {showDomainPill && (
        <span className="hidden rounded-full border border-hairline bg-[var(--pour-surface-secondary)] px-2 py-0.5 font-mono text-[10px] leading-none font-medium tracking-tight text-ink-secondary sm:inline-flex">
          pourmarkets.xyz
        </span>
      )}
    </span>
  );
}
