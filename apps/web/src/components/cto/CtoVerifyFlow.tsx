'use client';

import {
  ANTI_WASH_CAP_BPS,
  CTO_BOOST_DURATION,
  DEAD_ADDRESS,
  LAUNCH_FACTORY_ABI,
} from '@pour/shared';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Crown,
  Search,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import { useReadContract } from 'wagmi';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import { MONTRA_REGISTRY_ABI } from '@/lib/pool';
import { PREVIEW_TOKENS } from '@/lib/previewData';

type CtoEligibilityStatus =
  | 'empty'
  | 'invalid'
  | 'checking'
  | 'unverified'
  | 'eligible'
  | 'already-migrated'
  | 'not-registered';

const PREVIEW_MIGRATED_ORIGINS = new Set<string>(
  PREVIEW_TOKENS.filter((t) => t.ctoOriginAddress !== null).map((t) =>
    getAddress(t.ctoOriginAddress!).toLowerCase(),
  ),
);

const SAMPLE_ELIGIBLE_ORIGIN = getAddress('0x7777000000000000000000000000000000000099');
const SAMPLE_MIGRATED_ORIGIN = getAddress('0x7777000000000000000000000000000000000001');

export interface CtoVerifyFlowProps {
  readonly className?: string;
}

/** Montra CTO provenance verifier reading `IMontraRegistry.isRegistered` and `LaunchFactory.ctoUsed`. */
export function CtoVerifyFlow({ className = '' }: CtoVerifyFlowProps) {
  const mounted = useMounted();
  const [rawOrigin, setRawOrigin] = useState('');

  const webConfig = getWebConfig();
  const launchFactoryAddress = webConfig.contracts.launchFactory;
  const contractsReady =
    webConfig.contractsConfigured && launchFactoryAddress !== zeroAddress;

  const trimmed = rawOrigin.trim();
  const validOrigin: Address | null = useMemo(() => {
    if (trimmed.length === 0 || !isAddress(trimmed)) return null;
    const checksummed = getAddress(trimmed);
    return checksummed === zeroAddress ? null : checksummed;
  }, [trimmed]);

  const invalidInput = trimmed.length > 0 && validOrigin === null;

  const needsFactoryRegistryLookup = webConfig.contracts.montraRegistry === zeroAddress;

  const {
    data: factoryRegistryData,
    isLoading: factoryRegistryLoading,
    isError: factoryRegistryError,
  } = useReadContract({
    address: launchFactoryAddress,
    abi: LAUNCH_FACTORY_ABI,
    functionName: 'montraRegistry',
    query: {
      enabled: mounted && contractsReady && needsFactoryRegistryLookup,
    },
  });

  const resolvedRegistry: Address = !needsFactoryRegistryLookup
    ? webConfig.contracts.montraRegistry
    : typeof factoryRegistryData === 'string' && isAddress(factoryRegistryData)
      ? getAddress(factoryRegistryData)
      : zeroAddress;

  const {
    data: ctoUsedData,
    isLoading: ctoUsedLoading,
    isError: ctoUsedError,
  } = useReadContract({
    address: launchFactoryAddress,
    abi: LAUNCH_FACTORY_ABI,
    functionName: 'ctoUsed',
    args: validOrigin ? [validOrigin] : undefined,
    query: {
      enabled: mounted && contractsReady && validOrigin !== null,
    },
  });

  const {
    data: registeredData,
    isLoading: registeredLoading,
    isError: registeredError,
  } = useReadContract({
    address: resolvedRegistry,
    abi: MONTRA_REGISTRY_ABI,
    functionName: 'isRegistered',
    args: validOrigin ? [validOrigin] : undefined,
    query: {
      enabled:
        mounted &&
        contractsReady &&
        resolvedRegistry !== zeroAddress &&
        validOrigin !== null,
    },
  });

  const status: CtoEligibilityStatus = useMemo(() => {
    if (trimmed.length === 0) return 'empty';
    if (invalidInput || validOrigin === null) return 'invalid';

    if (contractsReady) {
      if ((needsFactoryRegistryLookup && factoryRegistryLoading) || ctoUsedLoading) {
        return 'checking';
      }
      if (ctoUsedData === true) {
        return 'already-migrated';
      }
      if (
        factoryRegistryError ||
        ctoUsedError ||
        registeredError ||
        resolvedRegistry === zeroAddress
      ) {
        return 'unverified';
      }
      if (registeredLoading) {
        return 'checking';
      }
      if (registeredData === false) {
        return 'not-registered';
      }
      if (
        !factoryRegistryLoading &&
        resolvedRegistry !== zeroAddress &&
        ctoUsedData === false &&
        registeredData === true
      ) {
        return 'eligible';
      }
      return 'checking';
    }

    const lower = validOrigin.toLowerCase();
    if (PREVIEW_MIGRATED_ORIGINS.has(lower)) {
      return 'already-migrated';
    }
    if (lower === DEAD_ADDRESS.toLowerCase()) {
      return 'not-registered';
    }
    return 'eligible';
  }, [
    contractsReady,
    ctoUsedData,
    ctoUsedError,
    ctoUsedLoading,
    factoryRegistryError,
    factoryRegistryLoading,
    invalidInput,
    needsFactoryRegistryLookup,
    registeredData,
    registeredError,
    registeredLoading,
    resolvedRegistry,
    trimmed.length,
    validOrigin,
  ]);

  const boostHours = Number(CTO_BOOST_DURATION) / 3_600;
  const washCapPct = Number(ANTI_WASH_CAP_BPS) / 100;

  return (
    <div className={`min-w-0 space-y-6 ${className}`.trim()}>
      <header className="card-porcelain rounded-2xl p-5 sm:p-8">
        <div className="flex flex-wrap items-center gap-2">
          <AssetBadge tag="cto" label="Verified Montra CTO" />
          <span className="rounded-full border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3 py-1 font-mono text-xs font-semibold text-ink-secondary">
            1.2x Day-1 Arena Boost · 0 HYPE
          </span>
        </div>

        <h1 className="mt-3 font-serif-editorial text-3xl font-normal tracking-tight text-ink sm:text-4xl">
          Verified Montra CTO Migrate
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-secondary sm:text-base">
          Migrate an existing Montra community takeover onto POUR in one transaction. Provenance
          is verified directly against <span className="font-mono text-ink">IMontraRegistry</span>{' '}
          and <span className="font-mono text-ink">LaunchFactory.ctoUsed</span>.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section
          aria-label="Montra CTO origin verification"
          className="card-porcelain min-w-0 space-y-5 rounded-2xl p-5 sm:p-6 lg:col-span-7"
        >
          <div>
            <label
              htmlFor="cto-origin-input"
              className="block font-display text-base font-extrabold text-ink"
            >
              Montra Origin Token Address
            </label>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Paste the original Montra token address (<code className="font-mono text-ink">0x...</code>) to check registry status and
              one-time migration availability.
            </p>

            <div className="relative mt-3">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-ink-secondary"
                aria-hidden="true"
              />
              <input
                id="cto-origin-input"
                type="text"
                value={rawOrigin}
                onChange={(event) => setRawOrigin(event.target.value)}
                placeholder="0x7777000000000000000000000000000000000099"
                className="w-full rounded-2xl border border-hairline bg-[var(--pour-surface)] py-3 pr-4 pl-10 font-mono text-sm text-ink placeholder:text-ink-secondary/60 focus:border-[#F59E0B] focus:outline-none"
              />
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-ink-secondary">Quick samples:</span>
              <button
                type="button"
                onClick={() => setRawOrigin(SAMPLE_ELIGIBLE_ORIGIN)}
                className="btn-porcelain cursor-pointer rounded-xl px-2.5 py-1 text-[11px]"
              >
                Sample: Eligible
              </button>
              <button
                type="button"
                onClick={() => setRawOrigin(SAMPLE_MIGRATED_ORIGIN)}
                className="btn-porcelain cursor-pointer rounded-xl px-2.5 py-1 text-[11px]"
              >
                Sample: Migrated
              </button>
              <button
                type="button"
                onClick={() => setRawOrigin(DEAD_ADDRESS)}
                className="btn-porcelain cursor-pointer rounded-xl px-2.5 py-1 text-[11px]"
              >
                Sample: Unregistered
              </button>
            </div>
          </div>

          {invalidInput && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-xs font-medium text-[var(--pour-negative)]"
            >
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Enter a valid 0x EVM address (non-zero 42-character hexadecimal address).
              </span>
            </div>
          )}

          {status === 'checking' && (
            <div className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-5 text-xs font-semibold text-ink-secondary">
              Checking IMontraRegistry.isRegistered and LaunchFactory.ctoUsed on Elysium...
            </div>
          )}

          {status === 'unverified' && validOrigin && (
            <div
              role="alert"
              className="space-y-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
                  <h2 className="font-display text-base font-extrabold text-ink">
                    Registry Check Unavailable
                  </h2>
                </div>
                <CopyAddress address={validOrigin} />
              </div>
              <p className="text-xs leading-relaxed text-ink-secondary">
                Could not confirm <code className="font-mono text-ink">LaunchFactory.montraRegistry()</code>{' '}
                or <code className="font-mono text-ink">IMontraRegistry.isRegistered</code> from RPC. Retry
                once your Elysium RPC connection responds.
              </p>
            </div>
          )}

          {status === 'eligible' && validOrigin && (
            <div className="space-y-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-[var(--pour-positive)]"
                    aria-hidden="true"
                  />
                  <div>
                    <h2 className="font-display text-base font-extrabold text-ink">
                      Eligible for Verified Montra CTO · 1.2x Day-1 Arena Ranking Boost
                    </h2>
                    <p className="mt-1 text-xs text-[var(--pour-positive)]">
                      {contractsReady
                        ? 'Confirmed registered on IMontraRegistry and unclaimed on LaunchFactory.'
                        : 'Preview Mode check: valid unused origin ready to prefill Launch Wizard.'}
                    </p>
                  </div>
                </div>
                <CopyAddress address={validOrigin} />
              </div>

              <Link
                href={`/launch?cto=${validOrigin}`}
                className="btn-molten inline-flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm sm:w-auto"
              >
                <span>Launch Verified CTO</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          )}

          {status === 'already-migrated' && validOrigin && (
            <div className="space-y-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
                  <h2 className="font-display text-base font-extrabold text-ink">
                    Already Migrated
                  </h2>
                </div>
                <CopyAddress address={validOrigin} />
              </div>
              <p className="text-xs leading-relaxed text-ink-secondary">
                <code className="font-mono text-ink">LaunchFactory.ctoUsed</code> is already marked true for this Montra origin address. Each
                Montra token may only mint one Verified CTO launch on POUR.
              </p>
            </div>
          )}

          {status === 'not-registered' && validOrigin && (
            <div className="space-y-2 rounded-2xl border border-red-500/30 bg-red-500/10 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <XCircle className="h-5 w-5 shrink-0 text-[var(--pour-negative)]" aria-hidden="true" />
                  <h2 className="font-display text-base font-extrabold text-ink">
                    Not Registered on Montra
                  </h2>
                </div>
                <CopyAddress address={validOrigin} />
              </div>
              <p className="text-xs leading-relaxed text-ink-secondary">
                <code className="font-mono text-ink">IMontraRegistry.isRegistered</code> returned false for this address. Only registered
                Montra origin tokens qualify for the Verified CTO provenance badge and Day-1 boost.
              </p>
            </div>
          )}
        </section>

        <aside className="card-porcelain min-w-0 space-y-4 rounded-2xl p-5 sm:p-6 lg:col-span-5">
          <div className="flex items-center gap-2">
            <Crown className="h-5 w-5 text-[#B45309]" aria-hidden="true" />
            <h2 className="font-display text-lg font-extrabold text-ink">
              Montra CTO Protocol Rules
            </h2>
          </div>

          <ul className="space-y-3 text-xs leading-relaxed text-ink-secondary">
            <li className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5">
              <p className="font-display text-sm font-extrabold text-ink">
                1.2x Strictly Ranking Multiplier ({boostHours}h Day-1)
              </p>
              <p className="mt-1">
                Verified CTO launches earn a 1.2x ranking multiplier on <code className="font-mono text-ink">DailyArena.tokenScore</code> during
                their first 24 hours live (12 / 10), never altering swap fees or payouts.
              </p>
            </li>

            <li className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5">
              <p className="font-display text-sm font-extrabold text-ink">
                {washCapPct}% Anti-Wash Cap Unchanged
              </p>
              <p className="mt-1">
                Daily Arena buyback awards remain strictly capped at {washCapPct}% of the winning token&apos;s
                epoch HYPE fees (<code className="font-mono text-ink">ANTI_WASH_CAP_BPS</code>), with &gt;= 15 unique qualifying buyers required.
              </p>
            </li>

            <li className="rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5">
              <p className="font-display text-sm font-extrabold text-ink">
                One-Time On-Chain Provenance
              </p>
              <p className="mt-1 flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#047857]" aria-hidden="true" />
                <span>
                  <code className="font-mono text-ink">LaunchFactory.tokenCtoOrigin</code> permanently records provenance on-chain at $0
                  platform launch fee.
                </span>
              </p>
            </li>
          </ul>
        </aside>
      </div>
    </div>
  );
}
