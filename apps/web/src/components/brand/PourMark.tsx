export type PourMarkExpression = 'default' | 'sleep' | 'win' | 'coin';

export interface PourMarkProps {
  size?: number;
  expression?: PourMarkExpression;
  variant?: 'brand' | 'monochrome';
  title?: string;
  decorative?: boolean;
  className?: string;
}

const EXPRESSION_SRC: Record<Exclude<PourMarkExpression, 'default'>, string> = {
  sleep: '/brand/pour-cat-sleep.svg',
  win: '/brand/pour-cat-win.svg',
  coin: '/brand/pour-cat-coin.svg',
};

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

/** Pour cat brand mark with light/dark molten variants, monochrome nav variant, and mascot expressions. */
export function PourMark({
  size = 56,
  expression = 'default',
  variant = 'brand',
  title = 'POUR',
  decorative = false,
  className = '',
}: PourMarkProps) {
  if (variant === 'monochrome') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 100 100"
        role={decorative ? undefined : 'img'}
        aria-label={decorative ? undefined : title}
        aria-hidden={decorative ? true : undefined}
        className={`shrink-0 select-none ${className}`.trim()}
      >
        <path d={CAT_BODY_PATH} fill="currentColor" />
        <g
          stroke="var(--fc, var(--paper))"
          fill="none"
          strokeWidth="6"
          strokeLinecap="round"
        >
          <path d="M29 57 Q36 48.5 43 57" />
          <path d="M57 57 Q64 48.5 71 57" />
        </g>
        <path d="M45.5 66 H54.5 L50 71.5 Z" fill="var(--fc, var(--paper))" />
      </svg>
    );
  }

  if (expression !== 'default') {
    return (
      /* eslint-disable-next-line @next/next/no-img-element -- static unoptimized mascot SVG */
      <img
        src={EXPRESSION_SRC[expression]}
        alt={decorative ? '' : title}
        aria-hidden={decorative ? true : undefined}
        width={size}
        height={size}
        draggable={false}
        className={`inline-block shrink-0 select-none ${className}`.trim()}
      />
    );
  }

  return (
      <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : title}
      aria-hidden={decorative ? true : undefined}
      className={`inline-flex shrink-0 items-center justify-center select-none ${className}`.trim()}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- static unoptimized brand SVG */}
      <img
        src="/brand/pour-mark-molten.svg"
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        draggable={false}
        className="block shrink-0 dark:hidden"
      />
      {/* eslint-disable-next-line @next/next/no-img-element -- static unoptimized brand SVG */}
      <img
        src="/brand/pour-mark-molten-dark.svg"
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        draggable={false}
        className="hidden shrink-0 dark:block"
      />
    </span>
  );
}
