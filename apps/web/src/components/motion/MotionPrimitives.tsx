'use client';

import { motion } from 'framer-motion';
import { type ReactNode, useId } from 'react';

export const EDITORIAL_EASE: readonly [number, number, number, number] = [0.22, 1, 0.36, 1];

export interface EditorialRevealProps {
  readonly children: ReactNode;
  readonly delay?: number;
  readonly y?: number;
  readonly className?: string;
}

/** Smooth editorial entrance animation with restrained vertical travel and zero layout shift. */
export function EditorialReveal({
  children,
  delay = 0,
  y = 12,
  className = '',
}: EditorialRevealProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay, ease: EDITORIAL_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export interface SparklineSvgProps {
  readonly seed: string;
  readonly positive: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
}

/** Deterministic crisp SVG area sparkline derived from a token's address + 24h delta for dense market rows and cards. */
export function SparklineSvg({
  seed,
  positive,
  width = 88,
  height = 28,
  className = '',
}: SparklineSvgProps) {
  const uid = useId();
  const gradId = `spark-${uid}`;

  // Build 14 deterministic wave points trending upward or downward based on `positive`.
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const count = 14;
  const pts: number[] = [];
  let cursor = positive ? 0.34 : 0.68;
  for (let i = 0; i < count; i += 1) {
    hash = Math.imul(hash ^ (i + 17), 16777619);
    const noise = ((hash >>> 0) % 1000) / 1000 - 0.5;
    const drift = positive ? 0.036 : -0.034;
    cursor = Math.min(0.92, Math.max(0.1, cursor + drift + noise * 0.16));
    pts.push(cursor);
  }

  const padY = 3;
  const usableH = height - padY * 2;
  const stepX = width / (count - 1);

  const coords = pts.map((v, idx) => ({
    x: Number((idx * stepX).toFixed(2)),
    y: Number((height - padY - v * usableH).toFixed(2)),
  }));

  const linePath = coords
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x},${p.y}`)
    .join(' ');
  const areaPath = `${linePath} L${width},${height} L0,${height} Z`;

  const stroke = positive ? 'var(--pour-positive)' : 'var(--pour-negative)';

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      aria-hidden="true"
      className={`overflow-visible ${className}`.trim()}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.22" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
