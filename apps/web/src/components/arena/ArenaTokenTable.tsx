'use client';

import { type ArenaLeaderboard, DAILY_ARENA_ABI, MIN_UNIQUE_BUYERS_TOKEN } from '@pour/shared';
import { CheckCircle2, Crown, ExternalLink, Gavel, Trophy } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { type Address, zeroAddress } from 'viem';
import { useAccount, useChainId, useWaitForTransactionReceipt, useWriteContract } from 'wagmi';
import type { ArenaEpochStatus } from '@/components/arena/ArenaOverview';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import { formatHypeFromWei, formatTokenAmount } from '@/lib/format';

const MIN_BUYERS = Number(MIN_UNIQUE_BUYERS_TOKEN);
const EXPLORER_BASE = 'https://explorer.elysium.kinetiq.xyz';

export interface ArenaTokenTableProps {
  readonly arena: ArenaLeaderboard;
  readonly status: ArenaEpochStatus;
  readonly className?: string;
}

/** Responsive token contender leaderboard with CTO 1.2x tags and permissionless propose/finalize actions. */
export function ArenaTokenTable({ arena, status, className = '' }: ArenaTokenTableProps) {
  const mounted = useMounted();
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const { writeContractAsync, data: txHash, isPending: isWriting } = useWriteContract();
  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({
    hash: txHash,
  });

  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [activeActionLabel, setActiveActionLabel] = useState<string | null>(null);

  const webConfig = getWebConfig();
  const dailyArenaAddress = webConfig.contracts.dailyArena;
  const contractsReady = webConfig.contractsConfigured && dailyArenaAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const walletReady = mounted && isConnected && onConfiguredChain;
  const txBusy = isWriting || isConfirming;

  async function handleProposeWinner(token: Address, symbol: string): Promise<void> {
    setActionFeedback(null);
    if (!contractsReady) {
      setActionFeedback('Preview Mode: Configure NEXT_PUBLIC_DAILY_ARENA_ADDRESS to propose winners on-chain.');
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
      setActionFeedback(error instanceof Error ? error.message : 'Proposal transaction failed.');
    }
  }

  async function handleFinalizeEpoch(): Promise<void> {
    setActionFeedback(null);
    if (!contractsReady) {
      setActionFeedback('Preview Mode: Configure NEXT_PUBLIC_DAILY_ARENA_ADDRESS to finalize epochs on-chain.');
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
      setActionFeedback(error instanceof Error ? error.message : 'Epoch finalization failed.');
    }
  }

  return (
    <section
      aria-label="Token contender leaderboard"
      className={`card-porcelain min-w-0 rounded-2xl p-5 sm:p-6 ${className}`.trim()}
    >
      <div className="flex flex-col gap-3 border-b border-hairline pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-[#B45309]" aria-hidden="true" />
            <h2 className="font-display text-xl font-extrabold tracking-tight text-ink">
              Token Contenders
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-ink-secondary">
            #1 qualifying token (&gt;= {MIN_BUYERS} buyers) wins 70% of the daily HYPE pot for buyback-and-burn.
          </p>
        </div>

        {status === 'ready' && !arena.finalized && (
          <button
            type="button"
            disabled={txBusy}
            onClick={() => {
              void handleFinalizeEpoch();
            }}
            className="btn-molten inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Gavel className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{txBusy ? 'Submitting...' : `Finalize Epoch #${arena.epoch}`}</span>
          </button>
        )}
      </div>

      {actionFeedback && (
        <div
          role="alert"
          className="mt-4 rounded-2xl border border-[#B45309]/25 bg-[#FEF3C7] px-4 py-2.5 text-xs font-medium text-[#92400E]"
        >
          {actionFeedback}
        </div>
      )}

      {txHash && (
        <div
          role="status"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#047857]/20 bg-[#ECFDF5] px-4 py-2.5 text-xs font-semibold text-[#047857]"
        >
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {activeActionLabel ?? 'Arena transaction'}{' '}
              {isConfirmed ? 'confirmed on Elysium.' : 'submitted to Elysium...'}
            </span>
          </span>
          <a
            href={`${EXPLORER_BASE}/tx/${txHash}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono underline hover:text-[#065F46]"
          >
            <span>View Tx</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      )}

      {arena.tokens.length === 0 ? (
        <div className="py-10 text-center text-sm text-ink-secondary">
          No qualifying HYPE swaps recorded for Epoch #{arena.epoch} yet.
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-sm">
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
            <tbody className="divide-y divide-[#EAE2D6]">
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
                    className={isLeader ? 'bg-[#FFFBEB]/60' : 'hover:bg-[var(--pour-surface-secondary)]/65/80'}
                  >
                    <td className="py-3.5 pr-3 whitespace-nowrap">
                      <span
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-xl font-mono text-xs font-bold tabular-nums ${
                          idx === 0
                            ? 'bg-molten-gold text-ink shadow-2xs'
                            : 'border border-hairline bg-[var(--pour-surface-secondary)]/65 text-ink-secondary'
                        }`}
                      >
                        {idx === 0 ? (
                          <Crown className="h-3.5 w-3.5" aria-label="Rank 1" />
                        ) : (
                          `#${idx + 1}`
                        )}
                      </span>
                    </td>

                    <td className="px-3 py-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/token/${entry.token}`}
                          className="font-display text-sm font-extrabold text-ink hover:text-[#B45309]"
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
                        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[#EAE2D6]">
                          <div
                            className={`h-full rounded-full ${
                              entry.uniqueBuyers >= MIN_BUYERS ? 'bg-[#059669]' : 'bg-[#F59E0B]'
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

                    <td className="px-3 py-3.5 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap text-[#047857]">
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
                                ? 'Configure DailyArena contract to propose on-chain'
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
