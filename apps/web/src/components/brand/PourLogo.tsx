import { useId } from 'react';

export interface PourLogoProps {
  size?: number;
  showWordmark?: boolean;
  showDomainPill?: boolean;
  className?: string;
}

export function PourLogo({
  size = 36,
  showWordmark = true,
  showDomainPill = true,
  className = '',
}: PourLogoProps) {
  const uid = useId();
  const crucibleGradId = `pour-crucible-${uid}`;
  const dropletGradId = `pour-droplet-${uid}`;

  const iconSvg = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0"
      role={showWordmark ? undefined : 'img'}
      aria-label={showWordmark ? undefined : 'POUR'}
      aria-hidden={showWordmark ? true : undefined}
    >
      <defs>
        <linearGradient
          id={crucibleGradId}
          x1="7"
          y1="7"
          x2="30"
          y2="30"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FF7A18" />
          <stop offset="52%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#FACC15" />
        </linearGradient>
        <linearGradient
          id={dropletGradId}
          x1="24"
          y1="19"
          x2="30"
          y2="29"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FACC15" />
          <stop offset="55%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>

      <rect x="1" y="1" width="34" height="34" rx="9.5" fill="var(--pour-logo-bg, #141210)" />
      <rect
        x="1.5"
        y="1.5"
        width="33"
        height="33"
        rx="9"
        stroke="var(--pour-logo-rim, #2D2722)"
        strokeWidth="1"
      />
      <path
        d="M9 2.75H27"
        stroke="#FACC15"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.42"
      />

      {/* Molten pouring P crucible & pouring lip */}
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M8.5 9.5C8.5 8.12 9.62 7 11 7H20.4C24.75 7 27.55 9.35 27.65 13L29.55 14.15L27 16.4C25.75 18.65 23.5 19.75 20.15 19.75H13.5V27.1C13.5 28.15 12.65 29 11.6 29H10.4C9.35 29 8.5 28.15 8.5 27.1V9.5ZM13.5 11.2V15.65H19.45C21.55 15.65 22.7 14.72 22.7 13.42C22.7 12.12 21.55 11.2 19.45 11.2H13.5Z"
        fill={`url(#${crucibleGradId})`}
      />

      {/* Specular rim along crucible spout */}
      <path
        d="M20.5 8.6C23.45 8.7 25.35 9.95 26.15 11.9"
        stroke="#FEF3C7"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.7"
      />

      {/* Gleaming liquid gold droplet */}
      <path
        d="M27 19.35C27 21.2 23.85 23.25 23.85 25.55C23.85 27.3 25.26 28.7 27 28.7C28.74 28.7 30.15 27.3 30.15 25.55C30.15 23.25 27 21.2 27 19.35Z"
        fill={`url(#${dropletGradId})`}
      />
      <path
        d="M25.5 24.75C25.1 25.6 25.35 26.52 26.1 26.98"
        stroke="#FFFBEB"
        strokeWidth="1.1"
        strokeLinecap="round"
        opacity="0.9"
      />
    </svg>
  );

  if (!showWordmark) {
    return <span className={`inline-flex items-center ${className}`.trim()}>{iconSvg}</span>;
  }

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`.trim()}>
      {iconSvg}
      <span className="font-display text-[1.15rem] leading-none font-extrabold tracking-[-0.03em] text-ink">
        POUR
      </span>
      {showDomainPill && (
        <span className="hidden rounded-full border border-hairline bg-[var(--pour-surface-secondary)] px-2 py-0.5 font-mono text-[10px] leading-none font-medium tracking-tight text-ink-secondary sm:inline-flex">
          pourmarkets.xyz
        </span>
      )}
    </span>
  );
}
