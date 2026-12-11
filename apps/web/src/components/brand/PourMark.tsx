export type PourMarkExpression = 'default' | 'sleep' | 'win' | 'coin';

export interface PourMarkProps {
  size?: number;
  expression?: PourMarkExpression;
  title?: string;
  className?: string;
}

const EXPRESSION_SRC: Record<Exclude<PourMarkExpression, 'default'>, string> = {
  sleep: '/brand/pour-cat-sleep.svg',
  win: '/brand/pour-cat-win.svg',
  coin: '/brand/pour-cat-coin.svg',
};

/** Pour cat brand mark with light/dark molten variants and mascot expressions. */
export function PourMark({
  size = 56,
  expression = 'default',
  title = 'POUR',
  className = '',
}: PourMarkProps) {
  if (expression !== 'default') {
    return (
      <img
        src={EXPRESSION_SRC[expression]}
        alt={title}
        width={size}
        height={size}
        draggable={false}
        className={`inline-block shrink-0 select-none ${className}`.trim()}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={title}
      className={`inline-flex shrink-0 items-center justify-center select-none ${className}`.trim()}
    >
      <img
        src="/brand/pour-mark-molten.svg"
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        draggable={false}
        className="block shrink-0 dark:hidden"
      />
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
