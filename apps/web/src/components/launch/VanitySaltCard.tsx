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
  readonly className?: string;
}

/** Reserves an API-signed `0x...901d` vanity salt or mines a local creator-bound fallback via `@pour/shared`. */
export function VanitySaltCard({
  creator,
  launchFactory,
  memeTokenImpl,
  value,
  onChange,
  className = '',
}: VanitySaltCardProps) {
  const mounted = useMounted();
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
  const [reserving, setReserving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const nonceRef = useRef<bigint>(0n);
  const lastScopeKeyRef = useRef<string | null>(null);

  const webConfig = getWebConfig();
  const hasApi = Boolean(webConfig.apiUrl);
  const hasCreator = Boolean(creator) && creator !== zeroAddress;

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

  // Keep a deterministic 0x...901d address ready whenever creator or factory scope changes.
  useEffect(() => {
    if (!mounted) return;
    const scopeKey = `${creator ?? 'none'}:${launchFactory}:${memeTokenImpl ?? 'none'}`;
    if (lastScopeKeyRef.current === scopeKey && value !== null) {
      return;
    }
    lastScopeKeyRef.current = scopeKey;
    const next = runLocalMine(0n);
    onChange(next);
  }, [creator, launchFactory, memeTokenImpl, mounted, onChange, runLocalMine, value]);

  // Tick 1s expiry countdown solely when an API-signed salt reservation is active.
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
      setFeedback('Connect your creator wallet first to bind a signed 901d salt.');
      return;
    }
    if (!hasApi) {
      const localSalt = runLocalMine(nonceRef.current);
      onChange(localSalt);
      setFeedback('Preview Mode: Mined local creator-bound 0x...901d salt via EIP-1167 CREATE2.');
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
      const localSalt = runLocalMine(nonceRef.current);
      onChange(localSalt);
      if (error instanceof ApiClientError && error.code === 'PREVIEW_MODE_READONLY') {
        setFeedback('Preview Mode: Switched to local creator-bound 0x...901d salt mining.');
      } else {
        setFeedback(
          error instanceof Error
            ? `API reservation unavailable (${error.message}); fell back to local 0x...901d mining.`
            : 'API reservation unavailable; fell back to local 0x...901d mining.',
        );
      }
    } finally {
      setReserving(false);
    }
  }

  function handleMineLocal(): void {
    setFeedback(null);
    const next = runLocalMine(nonceRef.current);
    onChange(next);
  }

  const parts = value ? splitVanityAddress(value.predictedAddress) : null;
  const remainingSeconds =
    mounted && value?.source === 'api' && nowSeconds !== null
      ? Math.max(0, Number(value.saltDeadline) - nowSeconds)
      : null;
  const reservationExpired = remainingSeconds !== null && remainingSeconds === 0;

  return (
    <section
      aria-label="Vanity 901d address salt"
      className={`rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4 sm:p-5 ${className}`.trim()}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#B45309]" aria-hidden="true" />
            <h3 className="font-display text-sm font-extrabold text-[#141210]">
              Vanity Token Address (`0x...901d`)
            </h3>
          </div>
          <p className="text-xs text-[#6B655D]">
            Every POUR clone deploys deterministically via EIP-1167 CREATE2 ending in{' '}
            <span className="font-mono font-bold text-[#B45309]">901d</span>.
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
            value?.source === 'api'
              ? reservationExpired
                ? 'border-[#DC2626]/25 bg-[#FEE2E2] text-[#B91C1C]'
                : 'border-[#047857]/20 bg-[#ECFDF5] text-[#047857]'
              : 'border-[#B45309]/25 bg-[#FEF3C7] text-[#B45309]'
          }`}
        >
          {value?.source === 'api'
            ? reservationExpired
              ? 'Reservation Expired'
              : 'API Signed Salt'
            : value?.isPreview
              ? 'Local Preview Salt'
              : 'Creator-Bound Salt'}
        </span>
      </div>

      <div className="mt-3 rounded-xl border border-[#EAE2D6] bg-white px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-[#6B655D]">
          <span>Predicted Contract Address</span>
          {value?.source === 'api' && remainingSeconds !== null && (
            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[#B45309]">
              <Clock className="h-3 w-3" aria-hidden="true" />
              <span>Expires in {formatCountdown(remainingSeconds)}</span>
            </span>
          )}
        </div>

        <p
          data-testid="vanity-predicted-address"
          className="mt-1.5 break-all font-mono text-xs font-semibold tabular-nums text-[#141210] sm:text-sm"
        >
          {parts ? (
            <>
              <span>{parts.prefix}</span>
              {parts.isVanity && (
                <span className="ml-0.5 inline-block rounded bg-[#FEF3C7] px-1 py-0.5 font-bold text-[#B45309]">
                  {parts.suffix}
                </span>
              )}
            </>
          ) : (
            'Mining 0x...901d...'
          )}
        </p>

        {value && (
          <p className="mt-1.5 truncate font-mono text-[11px] text-[#6B655D]">
            Salt: {value.userSalt}
          </p>
        )}
      </div>

      {feedback && (
        <p
          role="status"
          className="mt-2.5 rounded-xl border border-[#B45309]/25 bg-[#FEF3C7] px-3 py-2 text-xs font-medium text-[#92400E]"
        >
          {feedback}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {hasApi && (
          <button
            type="button"
            disabled={reserving || !hasCreator}
            onClick={() => {
              void handleReserveFromApi();
            }}
            className="btn-molten inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-55"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reserving ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{reserving ? 'Reserving...' : 'Reserve Signed 901d Salt'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleMineLocal}
          className="btn-porcelain inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs"
        >
          <Cpu className="h-3.5 w-3.5 text-[#B45309]" aria-hidden="true" />
          <span>Mine Local 901d Salt</span>
        </button>
      </div>
    </section>
  );
}
