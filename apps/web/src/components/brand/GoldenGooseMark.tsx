import { useId } from 'react';

export interface GoldenGooseMarkProps {
  size?: number;
  title?: string;
  className?: string;
}

export function GoldenGooseMark({
  size = 48,
  title = 'POUR Golden Goose Emblem',
  className = '',
}: GoldenGooseMarkProps) {
  const uid = useId();
  const haloGradId = `goose-halo-${uid}`;
  const bodyGradId = `goose-body-${uid}`;
  const wingGradId = `goose-wing-${uid}`;
  const eggGradId = `goose-egg-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={title}
      className={`shrink-0 ${className}`.trim()}
    >
      <defs>
        <linearGradient
          id={haloGradId}
          x1="12"
          y1="8"
          x2="52"
          y2="56"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="var(--pour-goose-halo-start, #FEF3C7)" />
          <stop offset="100%" stopColor="var(--pour-goose-halo-end, #FAF7F2)" />
        </linearGradient>
        <linearGradient
          id={bodyGradId}
          x1="14"
          y1="14"
          x2="46"
          y2="48"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FACC15" />
          <stop offset="52%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#FF7A18" />
        </linearGradient>
        <linearGradient
          id={wingGradId}
          x1="19"
          y1="31"
          x2="35"
          y2="42"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFBEB" />
          <stop offset="100%" stopColor="#FDE047" />
        </linearGradient>
        <linearGradient
          id={eggGradId}
          x1="41"
          y1="38"
          x2="49"
          y2="50"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="55%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>

      {/* Sunlit foundry medallion backdrop */}
      <circle
        cx="32"
        cy="32"
        r="29"
        fill={`url(#${haloGradId})`}
        stroke="var(--pour-goose-rim, #EAE2D6)"
        strokeWidth="1.25"
      />
      <circle
        cx="32"
        cy="32"
        r="25.5"
        stroke="#F59E0B"
        strokeWidth="0.75"
        strokeDasharray="2 3"
        opacity="0.5"
      />

      {/* Geometric beak */}
      <path
        d="M46.5 16.5L54.2 18.6L46.5 21.1Z"
        fill="#FF7A18"
        stroke="var(--pour-goose-stroke, #141210)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />

      {/* Proud geometric goose silhouette */}
      <path
        d="M12.5 31.8L20.5 34.2C24.5 34.2 29.8 33.2 32.8 29.4C35.2 26.4 35.8 21.4 36.8 17.8C37.8 14.3 40.8 12.6 44 13.4C46.4 14 47.6 16.4 47 19C46.5 21.1 44.6 22.3 42.6 22.7C41 26.8 40.4 32.8 39.2 38C38 43.2 33.8 47.4 27.6 47.4C20.6 47.4 15.6 42.6 12.5 31.8Z"
        fill={`url(#${bodyGradId})`}
        stroke="var(--pour-goose-stroke, #141210)"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />

      {/* Faceted folded wing plane */}
      <path
        d="M18.4 35.2L34.4 34.4L30.2 42.4L21.2 42.4L18.4 35.2Z"
        fill={`url(#${wingGradId})`}
        stroke="var(--pour-goose-stroke, #141210)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />

      {/* Crisp geometric eye */}
      <circle cx="42.4" cy="17.2" r="1.15" fill="var(--pour-goose-stroke, #141210)" />

      {/* Gleaming laid golden egg */}
      <path
        d="M45 38.2C47.6 38.2 49.4 41.6 49.4 44.6C49.4 47.3 47.4 49.4 45 49.4C42.6 49.4 40.6 47.3 40.6 44.6C40.6 41.6 42.4 38.2 45 38.2Z"
        fill={`url(#${eggGradId})`}
        stroke="var(--pour-goose-stroke, #141210)"
        strokeWidth="1.5"
      />
      <path
        d="M43.2 42.8C42.9 44.1 43.2 45.4 44 46.2"
        stroke="#FFFBEB"
        strokeWidth="1.1"
        strokeLinecap="round"
      />

      {/* Architectural plinth baseline */}
      <path
        d="M15.5 50.2H49.5"
        stroke="var(--pour-goose-plinth, #141210)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
