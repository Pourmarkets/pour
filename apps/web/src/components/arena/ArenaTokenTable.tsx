'use client';

import {
  type ArenaLeaderboard,
  DAILY_ARENA_ABI,
  MIN_UNIQUE_BUYERS_TOKEN,
  getExplorerTxUrl,
} from '@pour/shared';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Gavel, Trophy } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { type Address, zeroAddress } from 'viem';
import { useAccount, useChainId, useWriteContract } from 'wagmi';
import type { ArenaEpochStatus } from '@/components/arena/ArenaOverview';
import { PourMark } from '@/components/brand/PourMark';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig } from '@/lib/config';
import { formatHypeFromWei, formatTokenAmount } from '@/lib/format';
import { formatWalletError } from '@/lib/walletError';

const MIN_BUYERS = Number(MIN_UNIQUE_BUYERS_TOKEN);

export interface ArenaTokenTableProps {
  readonly arena: ArenaLeaderboard;
  readonly status: ArenaEpochStatus;
  readonly onRefetchLens?: () => void;
  readonly className?: string;
}

/** Responsive token contender leaderboard with CTO 1.2x tags and permissionless propose/finalize actions. */
export function ArenaTokenTable({
  arena,
  status,
  onRefetchLens,
  className = '',
}: ArenaTokenTableProps) {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const { isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const webConfig = getWebConfig();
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

  useEffect(() => {
    if (!isConfirmed) return;
    onRefetchLens?.();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.arenaAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
  }, [isConfirmed, onRefetchLens, queryClient]);

  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [activeActionLabel, setActiveActionLabel] = useState<string | null>(null);

  const dailyArenaAddress = webConfig.contracts.dailyArena;
  const contractsReady = webConfig.contractsConfigured && dailyArenaAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const walletReady = mounted && isConnected && onConfiguredChain;
  const txBusy = isWriting || isConfirming;

  async function handleProposeWinner(token: Address, symbol: string): Promise<void> {
    setActionFeedback(null);
    resetWrite?.();
    if (!contractsReady) {
      setActionFeedback('Preview mode: proposals open once POUR contracts deploy on Elysium.');
      return;
    }
    if (!mounted || !isConnected) {
      setActionFeedback('Connect your wallet in the top bar to propose a winning token.');
      return;
    }
    if (!onConfiguredChain) {
      setActionFeedback(`Switch to ${webConfig.chain.name} (${webConfig.chainId}) to submit proposals.`);
      return;
    }

    try {
      setActiveActionLabel(`Propose $${symbol}`);
      await writeContractAsync({
        address: dailyArenaAddress,
        abi: DAILY_ARENA_ABI,
        functionName: 'proposeTokenWinner',
        args: [BigInt(arena.epoch), token],
      });
    } catch (error) {
      setActionFeedback(formatWalletError(error, 'Proposal transaction failed.'));
    }
  }

  async function handleFinalizeEpoch(): Promise<void> {
    setActionFeedback(null);
    resetWrite?.();
    if (!contractsReady) {
      setActionFeedback('Preview mode: epoch settlement opens once POUR contracts deploy on Elysium.');
      return;
    }
    if (!mounted || !isConnected) {
      setActionFeedback('Connect your wallet in the top bar to finalize this epoch.');
      return;
    }
    if (!onConfiguredChain) {
      setActionFeedback(`Switch to ${webConfig.chain.name} (${webConfig.chainId}) to finalize.`);
      return;
    }

    try {
      setActiveActionLabel(`Finalize Epoch #${arena.epoch}`);
      await writeContractAsync({
        address: dailyArenaAddress,
        abi: DAILY_ARENA_ABI,
        functionName: 'finalizeEpoch',
        args: [BigInt(arena.epoch)],
      });
    } catch (error) {
      setActionFeedback(formatWalletError(error, 'Epoch finalization failed.'));
    }
  }

  return (
    <section
      aria-label="Token contender leaderboard"
      className={`pour-card-lg min-w-0 p-5 sm:p-6 ${className}`.trim()}
    >
      <div className="flex flex-col gap-3 border-b border-[var(--line)] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-[var(--m1)]" aria-hidden="true" />
            <h2 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)]">
              Token Contenders
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-[var(--ink2)]">
            #1 qualifying token (≥ {MIN_BUYERS} buyers) wins 70% of the daily HYPE pot for buyback-and-burn.
          </p>
        </div>

        {status === 'ready' && !arena.finalized && (
          <button
            type="button"
            disabled={txBusy}
            onClick={() => {
              void handleFinalizeEpoch();
            }}
            className="pour-btn pour-btn-solid pour-btn-sm shrink-0 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Gavel className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{txBusy ? 'Submitting...' : `Finalize Epoch #${arena.epoch}`}</span>
          </button>
        )}
      </div>

      {actionFeedback && (
        <div
          role="alert"
          className="mt-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-[var(--pour-accent-text)]"
        >
          {actionFeedback}
        </div>
      )}

      {txHash &&
        (isReceiptError ? (
          <div
            role="alert"
            className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs font-semibold text-[var(--pour-negative)]"
          >
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{receiptError?.message ?? 'Arena transaction failed on-chain.'}</span>
            </span>
            <a
              href={getExplorerTxUrl(txHash, webConfig.chainId)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono underline hover:opacity-80"
            >
              <span>View Tx</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        ) : (
          <div
            role="status"
            className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-[var(--pour-positive)]"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {activeActionLabel ?? 'Arena transaction'}{' '}
                {isConfirmed ? 'confirmed on Elysium.' : 'submitted to Elysium...'}
              </span>
            </span>
            <a
              href={getExplorerTxUrl(txHash, webConfig.chainId)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono underline hover:opacity-80"
            >
              <span>View Tx</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        ))}

      {arena.tokens.length === 0 ? (
        <div className="py-10 text-center text-sm text-ink-secondary">
          No qualifying swaps recorded for Epoch #{arena.epoch} yet.
        </div>
      ) : (
        <div className="pour-dtable mt-4">
          <table className="min-w-[680px]">
            <thead>
              <tr className="border-b border-hairline text-[11px] font-bold tracking-wider text-ink-secondary uppercase">
                <th className="py-2.5 pr-3">Rank</th>
                <th className="px-3 py-2.5">Token</th>
                <th className="px-3 py-2.5 text-right">Swap Fees</th>
                <th className="px-3 py-2.5">Unique Buyers</th>
                <th className="px-3 py-2.5 text-right">Score</th>
                <th className="px-3 py-2.5 text-right">Projected Buyback</th>
                <th className="py-2.5 pl-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--pour-border)]">
              {arena.tokens.map((entry, idx) => {
                const isLeader =
                  idx === 0 ||
                  (arena.leadingToken !== null &&
                    arena.leadingToken.toLowerCase() === entry.token.toLowerCase());
                const buyerProgress = Math.min(100, Math.round((entry.uniqueBuyers / MIN_BUYERS) * 100));
                const canPropose =
                  status === 'challenge' &&
                  walletReady &&
                  contractsReady &&
                  entry.uniqueBuyers >= MIN_BUYERS;

                return (
                  <tr
                    key={entry.token}
                    className={
                      isLeader
                        ? 'bg-[var(--pour-accent-soft)]'
                        : 'hover:bg-[var(--pour-surface-secondary)]/65'
                    }
                  >
                    <td className="py-3.5 pr-3 whitespace-nowrap">
                      {idx === 0 ? (
                        <PourMark size={32} expression="win" title="Rank 1 Arena winner" />
                      ) : (
                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 font-mono text-xs font-bold tabular-nums text-ink-secondary">
                          {`#${idx + 1}`}
                        </span>
                      )}
                    </td>

                    <td className="px-3 py-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/token/${entry.token}`}
                          className="font-display text-sm font-extrabold text-ink hover:text-[var(--pour-accent-text)]"
                        >
                          ${entry.symbol}
                        </Link>
                        {entry.isCtoBoost && (
                          <AssetBadge tag="cto" size="sm" label="CTO 1.2x" />
                        )}
                        <CopyAddress address={entry.token} className="px-2 py-0.5 text-[11px]" />
                      </div>
                    </td>

                    <td className="px-3 py-3.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap text-ink">
                      {formatHypeFromWei(entry.feesHype, 2)} HYPE
                    </td>

                    <td className="px-3 py-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--pour-surface-secondary)]">
                          <div
                            className={`h-full rounded-full ${
                              entry.uniqueBuyers >= MIN_BUYERS
                                ? 'bg-[var(--pour-positive)]'
                                : 'bg-[var(--pour-accent)]'
                            }`}
                            style={{ width: `${buyerProgress}%` }}
                          />
                        </div>
                        <span className="font-mono text-xs font-semibold tabular-nums text-ink">
                          {entry.uniqueBuyers}/{MIN_BUYERS}
                        </span>
                      </div>
                    </td>

                    <td className="px-3 py-3.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap text-ink-secondary">
                      {formatTokenAmount(entry.score, 18, 0)}
                    </td>

                    <td className="px-3 py-3.5 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap text-[var(--pour-positive)]">
                      {formatHypeFromWei(entry.projectedBuybackHype, 2)} HYPE
                    </td>

                    <td className="py-3.5 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
                        <Link
                          href={`/token/${entry.token}`}
                          className="btn-porcelain inline-flex items-center rounded-xl px-3 py-1.5 text-xs"
                        >
                          Trade
                        </Link>

                        {status === 'challenge' && (
                          <button
                            type="button"
                            disabled={txBusy || !canPropose}
                            title={
                              !contractsReady
                                ? 'Live proposals open once contracts deploy on Elysium'
                                : !walletReady
                                  ? 'Connect Elysium wallet to propose winner'
                                  : `Propose $${entry.symbol} as epoch winner`
                            }
                            onClick={() => {
                              void handleProposeWinner(entry.token as Address, entry.symbol);
                            }}
                            className="btn-molten inline-flex cursor-pointer items-center rounded-xl px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Propose Winner
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
