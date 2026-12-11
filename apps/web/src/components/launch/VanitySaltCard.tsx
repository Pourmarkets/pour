'use client';

import { Clock, Cpu, RefreshCw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type Address, type Hex, zeroAddress } from 'viem';
import { useMounted } from '@/hooks/useMounted';
import { ApiClientError, reserveVanitySalt } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatCountdown, splitVanityAddress } from '@/lib/format';
import { createSaltPreview } from '@/lib/launch';

export interface SelectedVanitySalt {
  readonly userSalt: Hex;
  readonly predictedAddress: Address;
  readonly saltSig: Hex;
  readonly saltDeadline: bigint;
  readonly source: 'api' | 'local';
  readonly isPreview: boolean;
}

export interface VanitySaltCardProps {
  readonly creator: Address | undefined;
  readonly launchFactory: Address;
  readonly memeTokenImpl: Address | undefined;
  readonly value: SelectedVanitySalt | null;
  readonly onChange: (next: SelectedVanitySalt) => void;
  readonly compact?: boolean;
  readonly autoInit?: boolean;
  readonly className?: string;
}

function randomStartNonce(): bigint {
  if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test') {
    return 0n;
  }
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const buf = new Uint32Array(2);
    globalThis.crypto.getRandomValues(buf);
    return (BigInt(buf[0] ?? 0) << 32n) | BigInt(buf[1] ?? 0);
  }
  return BigInt(Date.now());
}

/** Reserves an API-signed `0x...901d` vanity salt or mines a local creator-bound fallback via `@pour/shared`. */
export function VanitySaltCard({
  creator,
  launchFactory,
  memeTokenImpl,
  value,
  onChange,
  compact = false,
  autoInit = true,
  className = '',
}: VanitySaltCardProps) {
  const mounted = useMounted();
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
  const [reserving, setReserving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const nonceRef = useRef<bigint | null>(null);
  const lastScopeKeyRef = useRef<string | null>(null);

  const webConfig = getWebConfig();
  const hasApi = Boolean(webConfig.apiUrl);
  const hasCreator = Boolean(creator) && creator !== zeroAddress;

  const nextStartNonce = useCallback((): bigint => {
    if (nonceRef.current === null) {
      nonceRef.current = randomStartNonce();
    }
    return nonceRef.current;
  }, []);

  const runLocalMine = useCallback(
    (startNonce: bigint): SelectedVanitySalt => {
      const preview = createSaltPreview({
        creator,
        launchFactory,
        memeTokenImpl,
        startNonce,
      });
      nonceRef.current = startNonce + BigInt(preview.iterations);
      return {
        userSalt: preview.userSalt,
        predictedAddress: preview.predictedAddress,
        saltSig: '0x',
        saltDeadline: 0n,
        source: 'local',
        isPreview: preview.isPreview,
      };
    },
    [creator, launchFactory, memeTokenImpl],
  );

  useEffect(() => {
    if (!mounted || !autoInit) return;
    const scopeKey = `${creator ?? 'none'}:${launchFactory}:${memeTokenImpl ?? 'none'}`;
    if (lastScopeKeyRef.current === scopeKey && value !== null) {
      return;
    }
    lastScopeKeyRef.current = scopeKey;
    const next = runLocalMine(nextStartNonce());
    onChange(next);
  }, [autoInit, creator, launchFactory, memeTokenImpl, mounted, nextStartNonce, onChange, runLocalMine, value]);

  useEffect(() => {
    if (!mounted || value?.source !== 'api' || value.saltDeadline <= 0n) {
      setNowSeconds(null);
      return;
    }
    const updateClock = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    updateClock();
    const timer = setInterval(updateClock, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [mounted, value?.saltDeadline, value?.source]);

  async function handleReserveFromApi(): Promise<void> {
    setFeedback(null);
    if (!hasCreator || !creator) {
      setFeedback('Connect your wallet first to reserve a signed 0x...901d address.');
      return;
    }
    if (!hasApi) {
      const localSalt = runLocalMine(nextStartNonce());
      onChange(localSalt);
      setFeedback('Generated a fresh local 0x...901d address.');
      return;
    }

    setReserving(true);
    try {
      const reserved = await reserveVanitySalt(creator);
      onChange({
        userSalt: reserved.userSalt as Hex,
        predictedAddress: reserved.predictedAddress as Address,
        saltSig: reserved.signature as Hex,
        saltDeadline: BigInt(reserved.deadline),
        source: 'api',
        isPreview: false,
      });
    } catch (error) {
      const localSalt = runLocalMine(nextStartNonce());
      onChange(localSalt);
      if (error instanceof ApiClientError && error.code === 'PREVIEW_MODE_READONLY') {
        setFeedback('Generated a fresh local 0x...901d address.');
      } else {
        setFeedback(
          error instanceof Error
            ? `Server salt unavailable (${error.message}); using local 0x...901d address.`
            : 'Server salt unavailable; using local 0x...901d address.',
        );
      }
    } finally {
      setReserving(false);
    }
  }

  function handleMineLocal(): void {
    setFeedback(null);
    const next = runLocalMine(nextStartNonce());
    onChange(next);
  }

  const parts = value ? splitVanityAddress(value.predictedAddress) : null;
  const remainingSeconds =
    mounted && value?.source === 'api' && nowSeconds !== null
      ? Math.max(0, Number(value.saltDeadline) - nowSeconds)
      : null;
  const reservationExpired = remainingSeconds !== null && remainingSeconds === 0;

  if (compact) {
    return null;
  }

  return (
    <section
      aria-label="Vanity 901d address salt"
      className={`space-y-3 rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4 ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
          <Sparkles className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
          <span>Vanity address ending in 901d</span>
        </div>

        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            value?.source === 'api'
              ? reservationExpired
                ? 'border-red-500/25 bg-red-500/10 text-[var(--pour-negative)]'
                : 'border-emerald-500/25 bg-emerald-500/10 text-[var(--pour-positive)]'
              : 'border-amber-500/25 bg-amber-500/10 text-[var(--pour-accent-text)]'
          }`}
        >
          {value?.source === 'api'
            ? reservationExpired
              ? 'Expired'
              : 'Signed'
            : value?.isPreview
              ? 'Preview'
              : 'Ready'}
        </span>
      </div>

      <div className="rounded-lg border border-hairline bg-[var(--pour-surface)] px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
          <span>Contract address</span>
          {value?.source === 'api' && remainingSeconds !== null && (
            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[var(--pour-accent-text)]">
              <Clock className="h-3 w-3" aria-hidden="true" />
              <span>{formatCountdown(remainingSeconds)}</span>
            </span>
          )}
        </div>

        <p
          data-testid="vanity-predicted-address"
          className="mt-1 break-all font-mono text-xs font-medium tabular-nums text-ink"
        >
          {parts ? (
            <>
              <span>{parts.prefix}</span>
              {parts.isVanity && (
                <span className="ml-0.5 rounded bg-[var(--pour-accent-soft)] px-1 py-0.5 font-bold text-[var(--pour-accent-text)]">
                  {parts.suffix}
                </span>
              )}
            </>
          ) : (
            'Preparing 0x...901d...'
          )}
        </p>
      </div>

      {feedback && (
        <p role="status" className="text-xs text-ink-secondary">
          {feedback}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {hasApi && (
          <button
            type="button"
            disabled={reserving || !hasCreator}
            onClick={() => {
              void handleReserveFromApi();
            }}
            className="btn-molten inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-55"
          >
            <RefreshCw className={`h-3 w-3 ${reserving ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{reserving ? 'Reserving...' : 'Reserve signed salt'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleMineLocal}
          className="btn-porcelain inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs"
        >
          <Cpu className="h-3 w-3 text-[var(--pour-accent)]" aria-hidden="true" />
          <span>Roll new address</span>
        </button>
      </div>
    </section>
  );
}
