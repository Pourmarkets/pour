'use client';

import {
  type ArenaLeaderboard,
  DAILY_ARENA_ABI,
  MIN_UNIQUE_USERS_REFERRER,
  REFERRER_WEIGHT_BPS,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Award, CheckCircle2, ExternalLink, Gift, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type Address, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useWriteContract,
} from 'wagmi';
import type { ArenaEpochStatus } from '@/components/arena/ArenaOverview';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig } from '@/lib/config';
import { formatHypeFromWei } from '@/lib/format';
import { formatWalletError } from '@/lib/walletError';

const MIN_REF_USERS = Number(MIN_UNIQUE_USERS_REFERRER);

function formatWeightLabel(rank: number): string {
  const bps = REFERRER_WEIGHT_BPS[rank] ?? 0n;
  return `#${rank + 1} · ${Number(bps) / 100}%`;
}

export interface ArenaReferrerTableProps {
  readonly arena: ArenaLeaderboard;
  readonly status?: ArenaEpochStatus;
  readonly lensClaimablePrize?: bigint;
  readonly onRefetchLens?: () => void;
  readonly className?: string;
}

/** Top-5 referrer prize leaderboard with challenge-window `proposeTopReferrer` and 1-click `claimPrize`. */
export function ArenaReferrerTable({
  arena,
  status = 'active',
  lensClaimablePrize,
  onRefetchLens,
  className = '',
}: ArenaReferrerTableProps) {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
  const dailyArenaAddress = webConfig.contracts.dailyArena;
  const contractsReady = webConfig.contractsConfigured && dailyArenaAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;

  const hasLensClaimable = lensClaimablePrize !== undefined;
  const claimableEnabled = !hasLensClaimable && mounted && isConnected && Boolean(address) && contractsReady;
  const { data: claimableData, refetch } = useReadContract({
    address: dailyArenaAddress,
    abi: DAILY_ARENA_ABI,
    functionName: 'claimablePrizes',
    args: address ? [address] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: claimableEnabled,
      placeholderData: keepPreviousData,
      refetchInterval: claimableEnabled && isVisible ? 20_000 : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const { writeContractAsync, data: txHash, isPending: isWriting, reset: resetWrite } = useWriteContract();
  const {
    isLoading: isConfirming,
    isSuccess: isConfirmed,
    isError: isReceiptError,
    error: receiptError,
  } = useWalletFirstReceipt({
    hash: txHash,
    chainId: webConfig.chainId,
  });

  const [claimError, setClaimError] = useState<string | null>(null);
  const [activeActionLabel, setActiveActionLabel] = useState<string | null>(null);

  useEffect(() => {
    if (isConfirmed) {
      if (onRefetchLens) {
        onRefetchLens();
      } else {
        void refetch();
      }
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.arenaAll() });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
    }
  }, [isConfirmed, onRefetchLens, queryClient, refetch]);

  const claimableWei =
    lensClaimablePrize !== undefined
      ? lensClaimablePrize
      : typeof claimableData === 'bigint'
        ? claimableData
        : 0n;
  const txBusy = isWriting || isConfirming;
  const showWalletReady = mounted && isConnected && Boolean(address);
  const walletReady = showWalletReady && onConfiguredChain;

  async function handleProposeTopReferrer(referrer: Address): Promise<void> {
    setClaimError(null);
    resetWrite?.();
    if (!contractsReady) {
      setClaimError('Preview mode: proposals open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!showWalletReady) {
      setClaimError('Connect your wallet in the top bar to propose a top referrer.');
      return;
    }
    if (!onConfiguredChain) {
      setClaimError(`Switch to ${webConfig.chain.name} (${webConfig.chainId}) to submit proposals.`);
      return;
    }

    try {
      setActiveActionLabel('Top referrer proposal');
      await writeContractAsync({
        address: dailyArenaAddress,
        abi: DAILY_ARENA_ABI,
        functionName: 'proposeTopReferrer',
        args: [BigInt(arena.epoch), referrer],
      });
    } catch (error) {
      setClaimError(formatWalletError(error, 'Top referrer proposal failed.'));
    }
  }

  async function handleClaimPrize(): Promise<void> {
    setClaimError(null);
    resetWrite?.();
    if (!contractsReady) {
      setClaimError('Preview mode: prize claims open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!showWalletReady) {
      setClaimError('Connect your wallet in the top bar to claim your HYPE prizes.');
      return;
    }
    if (!onConfiguredChain) {
      setClaimError(`Switch to ${webConfig.chain.name} (${webConfig.chainId}) to claim prizes.`);
      return;
    }

    try {
      setActiveActionLabel('Prize claim');
      await writeContractAsync({
        address: dailyArenaAddress,
        abi: DAILY_ARENA_ABI,
        functionName: 'claimPrize',
      });
    } catch (error) {
      setClaimError(formatWalletError(error, 'Prize claim transaction failed.'));
    }
  }

  return (
    <section
      aria-label="Top-5 Referrer Prize leaderboard"
      className={`grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12 ${className}`.trim()}
    >
      <div className="pour-card-lg min-w-0 p-5 sm:p-6 lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Award className="h-4 w-4 text-[var(--m1)]" aria-hidden="true" />
              <h2 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)]">
                Top-5 Referrers
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-[var(--ink2)]">
              30% of the daily HYPE pot split 40% / 25% / 15% / 10% / 10% (≥ {MIN_REF_USERS} referred buyers).
            </p>
          </div>
          <span className="rounded-full border border-[var(--line)] bg-[var(--paper)] px-3 py-1 font-mono text-[11px] font-semibold text-[var(--ink2)]">
            20% fee anti-wash cap
          </span>
        </div>

        {arena.referrers.length === 0 ? (
          <div className="py-10 text-center text-sm text-ink-secondary">
            No qualifying referrers recorded for Epoch #{arena.epoch} yet.
          </div>
        ) : (
          <div className="pour-dtable mt-4">
            <table className="min-w-[540px]">
              <thead>
                <tr className="border-b border-hairline text-[11px] font-bold tracking-wider text-ink-secondary uppercase">
                  <th className="py-2.5 pr-3">Slot</th>
                  <th className="px-3 py-2.5">Referrer</th>
                  <th className="px-3 py-2.5 text-right">Referred Fees</th>
                  <th className="px-3 py-2.5">Unique Buyers</th>
                  <th className="py-2.5 pl-3 text-right">Projected Prize</th>
                  {status === 'challenge' && (
                    <th className="py-2.5 pl-3 text-right">Action</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--pour-border)]">
                {arena.referrers.map((entry) => {
                  const userProgress = Math.min(100, Math.round((entry.uniqueUsers / MIN_REF_USERS) * 100));
                  const canPropose =
                    status === 'challenge' &&
                    walletReady &&
                    contractsReady &&
                    entry.uniqueUsers >= MIN_REF_USERS;
                  return (
                    <tr key={`${entry.rank}-${entry.referrer}`} className="hover:bg-[var(--pour-surface-secondary)]/65">
                      <td className="py-3.5 pr-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-xl px-2.5 py-1 font-mono text-xs font-bold tabular-nums ${
                            entry.rank === 0
                              ? 'bg-molten-gold text-[#12100E]'
                              : 'border border-hairline bg-[var(--pour-surface-secondary)]/65 text-ink'
                          }`}
                        >
                          {formatWeightLabel(entry.rank)}
                        </span>
                      </td>

                      <td className="px-3 py-3.5">
                        <CopyAddress address={entry.referrer} className="px-2.5 py-1 text-xs" />
                      </td>

                      <td className="px-3 py-3.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap text-ink">
                        {formatHypeFromWei(entry.feesHype, 2)} HYPE
                      </td>

                      <td className="px-3 py-3.5 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[var(--pour-surface-secondary)]">
                            <div
                              className={`h-full rounded-full ${
                                entry.uniqueUsers >= MIN_REF_USERS
                                  ? 'bg-[var(--pour-positive)]'
                                  : 'bg-[var(--pour-accent)]'
                              }`}
                              style={{ width: `${userProgress}%` }}
                            />
                          </div>
                          <span className="font-mono text-xs font-semibold tabular-nums text-ink">
                            {entry.uniqueUsers}/{MIN_REF_USERS}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 pl-3 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap text-[var(--pour-positive)]">
                        {formatHypeFromWei(entry.projectedPrizeHype, 2)} HYPE
                      </td>

                      {status === 'challenge' && (
                        <td className="py-3.5 pl-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={txBusy || !canPropose}
                            title={
                              !contractsReady
                                ? 'Live proposals open once contracts deploy on Elysium'
                                : !walletReady
                                  ? 'Connect Elysium wallet to propose top referrer'
                                  : entry.uniqueUsers < MIN_REF_USERS
                                    ? `Requires ≥ ${MIN_REF_USERS} unique referred buyers`
                                    : `Propose top referrer for Epoch #${arena.epoch}`
                            }
                            onClick={() => {
                              void handleProposeTopReferrer(entry.referrer as Address);
                            }}
                            className="btn-molten inline-flex cursor-pointer items-center rounded-xl px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Propose Top Referrer
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <aside className="pour-card-lg flex min-w-0 flex-col justify-between gap-4 p-5 sm:p-6 lg:col-span-4">
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl border border-[var(--line)] bg-[var(--paper)] text-[var(--m1)]">
              <Gift className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-2xl font-extrabold text-[var(--ink)]">
                Your Referrer Arena Prizes
              </h2>
              <p className="text-xs text-[var(--ink2)]">Claim your settled HYPE prizes anytime</p>
            </div>
          </div>

          <div className="rounded-2xl border-[1.5px] border-[var(--line)] bg-[var(--paper)] p-4">
            <p className="font-mono text-[11px] font-semibold tracking-wider text-[var(--ink2)] uppercase">
              Claimable Arena Balance
            </p>
            <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-[var(--ink)]">
              {showWalletReady ? `${formatHypeFromWei(claimableWei, 4)} HYPE` : '—'}
            </p>
            <p className="mt-1 text-xs text-[var(--ink2)]">
              {!showWalletReady
                ? 'Connect your wallet in the top bar to check claimable prizes.'
                : !contractsReady
                  ? 'Preview mode: live prizes appear once contracts deploy on Elysium.'
                  : !onConfiguredChain
                    ? `Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}).`
                    : claimableWei > 0n
                      ? 'Ready to claim directly to your wallet.'
                      : 'Share ?ref= links to earn 0.10% of every trade (25% of the protocol fee) + top-5 arena prizes.'}
            </p>
          </div>

          {claimError && (
            <div
              role="alert"
              className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs font-medium text-[var(--pour-accent-text)]"
            >
              {claimError}
            </div>
          )}

          {txHash &&
            (isReceiptError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs font-semibold text-[var(--pour-negative)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{receiptError?.message ?? 'Arena transaction failed on-chain.'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(txHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ) : (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-[var(--pour-positive)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {activeActionLabel ?? 'Arena transaction'}{' '}
                    {isConfirmed ? 'confirmed!' : 'pending...'}
                  </span>
                </span>
                <a
                  href={getExplorerTxUrl(txHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ))}
        </div>

        <button
          type="button"
          disabled={
            txBusy ||
            !showWalletReady ||
            !contractsReady ||
            !onConfiguredChain ||
            claimableWei === 0n
          }
          onClick={() => {
            void handleClaimPrize();
          }}
          className="pour-btn pour-btn-solid w-full justify-center disabled:cursor-not-allowed disabled:opacity-55"
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span>{txBusy ? 'Claiming Prize...' : 'Claim HYPE Prize'}</span>
        </button>
      </aside>
    </section>
  );
}
