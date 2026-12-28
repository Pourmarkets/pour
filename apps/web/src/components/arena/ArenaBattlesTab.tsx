'use client';

import {
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  POUR_PREDICT_ABI,
  PREDICT_SIDE,
  computeParimutuelQuote,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  ShieldCheck,
  Swords,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Address, type Hex, getAddress, parseUnits, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContracts,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import { WalletModal, switchOrAddElysiumChain } from '@/components/layout/WalletModal';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig, resolveWebDeployment } from '@/lib/config';
import { formatTokenAmount } from '@/lib/format';
import {
  type EnrichedPredictMarketSummary,
  computeDeathmatchReturnPct,
  formatPredictCountdown,
  usePredictMarkets,
} from '@/lib/predict';
import { formatWalletError } from '@/lib/walletError';

const KNTQ_ADDRESS = getAddress(ELYSIUM_ADDRESSES.KNTQ);
const WALLET_READ_POLL_MS = 20_000;

function buildSparklinePoints(returnPct: number | null): string {
  const clamped = returnPct === null ? 0 : Math.max(-25, Math.min(25, returnPct));
  const endY = Math.round(17 - (clamped / 25) * 12);
  const midY1 = Math.round(18 - (clamped / 25) * 3);
  const midY2 = Math.round(17 - (clamped / 25) * 7);
  const midY3 = Math.round(16 - (clamped / 25) * 9);
  return `2,20 26,${midY1} 52,${midY2} 84,${midY3} 118,${endY}`;
}

function formatReturnLabel(pct: number | null): string {
  if (pct === null) return '0.0%';
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

interface BattleCardProps {
  readonly market: EnrichedPredictMarketSummary;
  readonly nowSeconds: number | null;
  readonly pourPredictAddress: Address;
  readonly kntqBalanceWei: bigint;
  readonly kntqBalanceLoaded: boolean;
  readonly allowanceWei: bigint;
  readonly allowanceLoaded: boolean;
  readonly walletReady: boolean;
  readonly onConfiguredChain: boolean;
  readonly onOpenWallet: () => void;
  readonly onRefreshWallet: () => void;
}

function DeathmatchBattleCard({
  market,
  nowSeconds,
  pourPredictAddress,
  kntqBalanceWei,
  kntqBalanceLoaded,
  allowanceWei,
  allowanceLoaded,
  walletReady,
  onConfiguredChain,
  onOpenWallet,
  onRefreshWallet,
}: BattleCardProps) {
  const queryClient = useQueryClient();
  const webConfig = getWebConfig();
  const { connector: activeConnector } = useAccount();
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();

  const [expandedSide, setExpandedSide] = useState<'yes' | 'no' | null>(null);
  const [stakeInput, setStakeInput] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const handledApproveHashRef = useRef<Hex | null>(null);
  const handledBetHashRef = useRef<Hex | null>(null);

  const {
    writeContractAsync: writeApproveAsync,
    data: approveTxHash,
    isPending: isApproveWriting,
    reset: resetApprove,
  } = useWriteContract();
  const approveReceipt = useWalletFirstReceipt({
    hash: approveTxHash,
    chainId: webConfig.chainId,
  });

  const {
    writeContractAsync: writeBetAsync,
    data: betTxHash,
    isPending: isBetWriting,
    reset: resetBet,
  } = useWriteContract();
  const betReceipt = useWalletFirstReceipt({
    hash: betTxHash,
    chainId: webConfig.chainId,
  });

  const approveFailed = approveReceipt.isError || approveReceipt.data?.status === 'reverted';
  const approveConfirmed = approveReceipt.isSuccess && !approveFailed;
  const betFailed = betReceipt.isError || betReceipt.data?.status === 'reverted';
  const betConfirmed = betReceipt.isSuccess && !betFailed;

  useEffect(() => {
    if (!approveConfirmed || !approveTxHash || handledApproveHashRef.current === approveTxHash) {
      return;
    }
    handledApproveHashRef.current = approveTxHash;
    onRefreshWallet();
  }, [approveConfirmed, approveTxHash, onRefreshWallet]);

  useEffect(() => {
    if (!betConfirmed || !betTxHash || handledBetHashRef.current === betTxHash) {
      return;
    }
    handledBetHashRef.current = betTxHash;
    setStakeInput('');
    resetApprove?.();
    onRefreshWallet();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.predictAll() });
  }, [betConfirmed, betTxHash, onRefreshWallet, queryClient, resetApprove]);

  const symbolA = market.tokenASymbol ?? 'TOKEN A';
  const symbolB = market.tokenBSymbol ?? 'TOKEN B';
  const returnA = computeDeathmatchReturnPct(
    market.startTickA,
    market.tokenACurrentTick,
    market.isToken0A,
  );
  const returnB = computeDeathmatchReturnPct(
    market.startTickB,
    market.tokenBCurrentTick,
    market.isToken0B,
  );
  const aLeading =
    returnA !== null && returnB !== null ? returnA > returnB : false;
  const bLeading =
    returnA !== null && returnB !== null ? returnB > returnA : false;
  const leadDiff =
    returnA !== null && returnB !== null ? Math.abs(returnA - returnB) : 0;

  const yesPoolWei = BigInt(market.yesPoolKntq);
  const noPoolWei = BigInt(market.noPoolKntq);
  const totalPotWei = yesPoolWei + noPoolWei;
  const maxPotWei = BigInt(market.maxTotalPotKntq);
  const remainingCapWei = maxPotWei > totalPotWei ? maxPotWei - totalPotWei : 0n;

  const yesSharePct =
    totalPotWei > 0n ? Number((yesPoolWei * 1000n) / totalPotWei) / 10 : 50;
  const noSharePct = Math.max(0, 100 - yesSharePct);

  const sampleStake = parseUnits('100', 18);
  const quoteA = computeParimutuelQuote({
    yesPoolWei,
    noPoolWei,
    side: 'yes',
    stakeWei: sampleStake,
    feeBps: market.feeBps,
  });
  const quoteB = computeParimutuelQuote({
    yesPoolWei,
    noPoolWei,
    side: 'no',
    stakeWei: sampleStake,
    feeBps: market.feeBps,
  });

  const stakeWei = useMemo(() => {
    const trimmed = stakeInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseUnits(trimmed, 18);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [stakeInput]);

  const remainingSec = nowSeconds !== null ? market.resolveAt - nowSeconds : null;
  const betCutoffSec = nowSeconds !== null ? market.betCloseAt - nowSeconds : null;
  const bettingClosed =
    market.outcome !== 'unresolved' || (betCutoffSec !== null && betCutoffSec <= 0);
  const contractConfigured = pourPredictAddress !== zeroAddress;
  const minBetWei = 5_000_000_000_000_000_000n;
  const belowMinBet = stakeWei > 0n && stakeWei < minBetWei;
  const exceedsBalance =
    walletReady && onConfiguredChain && kntqBalanceLoaded && stakeWei > kntqBalanceWei;
  const exceedsCap = maxPotWei > 0n && stakeWei > remainingCapWei;
  const checkingWalletAllowance =
    walletReady &&
    onConfiguredChain &&
    contractConfigured &&
    (!allowanceLoaded || !kntqBalanceLoaded);
  const needsApproval =
    walletReady &&
    onConfiguredChain &&
    contractConfigured &&
    stakeWei >= minBetWei &&
    !exceedsBalance &&
    !exceedsCap &&
    !bettingClosed &&
    allowanceLoaded &&
    allowanceWei < stakeWei;
  const isApproving = isApproveWriting || approveReceipt.isLoading;
  const isBetting = isBetWriting || betReceipt.isLoading;
  const txBusy = isApproving || isBetting;

  async function handleApprove(): Promise<void> {
    if (submittingRef.current || txBusy || !needsApproval || !contractConfigured) return;
    setFeedback(null);
    submittingRef.current = true;
    try {
      await writeApproveAsync({
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [pourPredictAddress, stakeWei],
      });
    } catch (error) {
      setFeedback(formatWalletError(error, 'KNTQ approval failed.'));
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleSubmitBet(): Promise<void> {
    if (submittingRef.current || txBusy || !expandedSide) return;
    setFeedback(null);
    if (!walletReady) {
      onOpenWallet();
      return;
    }
    if (!onConfiguredChain) {
      const switchErr = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
      if (switchErr) setFeedback(switchErr);
      return;
    }
    if (!contractConfigured) {
      setFeedback('Prediction contract is not configured for this battle.');
      return;
    }
    if (!allowanceLoaded || !kntqBalanceLoaded) {
      setFeedback('Checking KNTQ allowance...');
      return;
    }
    if (belowMinBet) {
      setFeedback('Minimum battle stake is 5 KNTQ.');
      return;
    }
    if (bettingClosed || stakeWei <= 0n || exceedsBalance || exceedsCap || needsApproval) return;

    submittingRef.current = true;
    try {
      await writeBetAsync({
        address: pourPredictAddress,
        abi: POUR_PREDICT_ABI,
        functionName: 'bet',
        args: [
          BigInt(market.marketId),
          expandedSide === 'yes' ? PREDICT_SIDE.YES : PREDICT_SIDE.NO,
          stakeWei,
        ],
      });
    } catch (error) {
      setFeedback(formatWalletError(error, 'Battle prediction failed.'));
    } finally {
      submittingRef.current = false;
    }
  }

  const activeSideSymbol = expandedSide === 'yes' ? symbolA : symbolB;
  const liveQuote =
    expandedSide && stakeWei > 0n
      ? computeParimutuelQuote({
          yesPoolWei,
          noPoolWei,
          side: expandedSide,
          stakeWei,
          feeBps: market.feeBps,
        })
      : null;

  return (
    <article
      data-testid={`deathmatch-card-${market.marketId}`}
      className="pour-card flex flex-col gap-4 p-4 sm:p-5"
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular-nums">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_14%,transparent)] px-2 py-0.5 font-bold text-[var(--pour-accent-text)]">
          <Swords className="h-3.5 w-3.5" aria-hidden="true" />
          <span>BATTLE #{market.marketId}</span>
        </span>
        <span className="inline-flex items-center gap-1 text-[var(--ink2)]">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {market.outcome === 'unresolved' ? (
            <>
              <span>ENDS</span>
              <strong className="text-[var(--ink)]">{formatPredictCountdown(remainingSec)}</strong>
            </>
          ) : market.outcome === 'refund' ? (
            <strong className="text-[var(--ink)]">REFUNDED</strong>
          ) : (
            <strong className="text-[var(--up)]">
              ${market.outcome === 'yes' ? symbolA : symbolB} WON
            </strong>
          )}
        </span>
      </div>

      {/* Side-by-side Token A vs Token B Panels */}
      <div className="grid grid-cols-11 items-center gap-2">
        <div
          className={`col-span-5 rounded-[14px] border bg-[var(--paper)] p-3 ${
            aLeading
              ? 'border-[var(--gold)]'
              : 'border-[var(--line)]'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <Link
              href={`/token/${market.tokenA}`}
              className="truncate text-sm font-black text-[var(--ink)] hover:underline"
            >
              ${symbolA}
            </Link>
            <span
              className={`font-mono text-xs font-bold tabular-nums ${
                (returnA ?? 0) >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
              }`}
            >
              {formatReturnLabel(returnA)}
            </span>
          </div>
          <svg viewBox="0 0 120 34" className="mt-1.5 h-8 w-full" aria-hidden="true">
            <polyline
              points={buildSparklinePoints(returnA)}
              fill="none"
              stroke={aLeading ? '#F0A81C' : 'var(--ink2)'}
              strokeWidth={aLeading ? 2.2 : 1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <p className="mt-1 font-mono text-[11px] tabular-nums text-[var(--ink2)]">
            {(quoteA.impliedMultiplierBps / 10_000).toFixed(2)}x ·{' '}
            {formatTokenAmount(yesPoolWei, 18, 0)} KNTQ
          </p>
        </div>

        <div className="col-span-1 text-center font-mono text-xs font-black text-[var(--ink2)]">
          VS
        </div>

        <div
          className={`col-span-5 rounded-[14px] border bg-[var(--paper)] p-3 ${
            bLeading
              ? 'border-[var(--gold)]'
              : 'border-[var(--line)]'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            {market.tokenB ? (
              <Link
                href={`/token/${market.tokenB}`}
                className="truncate text-sm font-black text-[var(--ink)] hover:underline"
              >
                ${symbolB}
              </Link>
            ) : (
              <span className="truncate text-sm font-black text-[var(--ink)]">${symbolB}</span>
            )}
            <span
              className={`font-mono text-xs font-bold tabular-nums ${
                (returnB ?? 0) >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
              }`}
            >
              {formatReturnLabel(returnB)}
            </span>
          </div>
          <svg viewBox="0 0 120 34" className="mt-1.5 h-8 w-full" aria-hidden="true">
            <polyline
              points={buildSparklinePoints(returnB)}
              fill="none"
              stroke={bLeading ? '#F0A81C' : 'var(--ink2)'}
              strokeWidth={bLeading ? 2.2 : 1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <p className="mt-1 font-mono text-[11px] tabular-nums text-[var(--ink2)]">
            {(quoteB.impliedMultiplierBps / 10_000).toFixed(2)}x ·{' '}
            {formatTokenAmount(noPoolWei, 18, 0)} KNTQ
          </p>
        </div>
      </div>

      {/* Split Pressure Bar & Pot Readout */}
      <div className="space-y-1.5">
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--paper)]">
          <div
            style={{
              width: `${yesSharePct}%`,
              background: aLeading || !bLeading ? 'var(--pour-gradient-molten)' : 'var(--line)',
            }}
          />
          <div
            style={{
              width: `${noSharePct}%`,
              background: bLeading ? 'var(--pour-gradient-molten)' : 'var(--line)',
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular-nums">
          <span className="text-[var(--ink2)]">
            Total Pot:{' '}
            <strong className="text-[var(--ink)]">
              {formatTokenAmount(totalPotWei, 18, 0)} KNTQ
            </strong>
          </span>
          <span className="font-semibold text-[var(--pour-accent-text)]">
            {aLeading
              ? `$${symbolA} leading by +${leadDiff.toFixed(1)}%`
              : bLeading
                ? `$${symbolB} leading by +${leadDiff.toFixed(1)}%`
                : 'Race live'}
          </span>
        </div>
      </div>

      {/* Quick Bet Trigger Buttons */}
      {!bettingClosed && contractConfigured && (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setFeedback(null);
              resetBet?.();
              setExpandedSide((prev) => (prev === 'yes' ? null : 'yes'));
            }}
            className={`pour-btn pour-btn-sm text-xs ${
              expandedSide === 'yes' ? 'pour-btn-solid' : ''
            }`}
          >
            Back ${symbolA}
          </button>
          <button
            type="button"
            onClick={() => {
              setFeedback(null);
              resetBet?.();
              setExpandedSide((prev) => (prev === 'no' ? null : 'no'));
            }}
            className={`pour-btn pour-btn-sm text-xs ${
              expandedSide === 'no' ? 'pour-btn-solid' : ''
            }`}
          >
            Back ${symbolB}
          </button>
        </div>
      )}

      {/* Expandable Inline KNTQ Bet Drawer */}
      {expandedSide && !bettingClosed && (
        <div className="space-y-3 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] p-3.5">
          <div className="flex items-center justify-between font-mono text-[11px]">
            <label htmlFor={`battle-stake-${market.id}`} className="font-bold text-[var(--ink)]">
              Back ${activeSideSymbol} (KNTQ)
            </label>
            <span className="text-[var(--ink2)]">
              {walletReady && kntqBalanceLoaded
                ? `Bal: ${formatTokenAmount(kntqBalanceWei, 18, 2)} KNTQ`
                : 'KNTQ'}
            </span>
          </div>

          <input
            id={`battle-stake-${market.id}`}
            type="text"
            inputMode="decimal"
            value={stakeInput}
            onChange={(event) => {
              setFeedback(null);
              setStakeInput(event.target.value);
            }}
            placeholder="100"
            className="w-full rounded-[10px] border border-[var(--line)] bg-[var(--raise)] px-3 py-2 font-mono text-sm font-bold text-[var(--ink)] focus:outline-none"
          />

          {liveQuote && (
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[var(--ink2)]">
              <span>Est. Payout</span>
              <strong className="text-[var(--up)]">
                {formatTokenAmount(liveQuote.estPayoutWei, 18, 2)} KNTQ (
                {(liveQuote.impliedMultiplierBps / 10_000).toFixed(2)}x)
              </strong>
            </div>
          )}

          {exceedsBalance && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              Insufficient KNTQ balance.
            </p>
          )}
          {exceedsCap && !exceedsBalance && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              Exceeds remaining LP-depth cap.
            </p>
          )}
          {feedback && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              {feedback}
            </p>
          )}

          {approveTxHash && approveFailed && (
            <div role="alert" className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--down)]">
              <span className="inline-flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{approveReceipt.error?.message ?? 'Approval reverted on-chain.'}</span>
              </span>
              <a
                href={getExplorerTxUrl(approveTxHash, webConfig.chainId)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono underline"
              >
                <span>Tx</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          )}

          {betTxHash &&
            (betFailed ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,transparent)] px-3 py-2 text-xs font-semibold text-[var(--down)]"
              >
                <span className="inline-flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{betReceipt.error?.message ?? 'Battle bet reverted on-chain.'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(betTxHash, webConfig.chainId)}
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
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--up)]/35 bg-[color-mix(in_srgb,var(--up)_12%,transparent)] px-3 py-2 text-xs font-semibold text-[var(--up)]"
              >
                <span className="inline-flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{betConfirmed ? 'Battle bet confirmed!' : 'Submitting bet...'}</span>
                </span>
                <a
                  href={getExplorerTxUrl(betTxHash, webConfig.chainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            ))}

          {belowMinBet && (
            <p role="alert" className="text-xs font-semibold text-[var(--down)]">
              Minimum battle stake is 5 KNTQ.
            </p>
          )}

          <div className="flex flex-col gap-2">
            {needsApproval && (
              <button
                type="button"
                disabled={txBusy}
                onClick={() => {
                  void handleApprove();
                }}
                className="pour-btn pour-btn-sm w-full text-xs disabled:opacity-60"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isApproving ? 'Approving KNTQ...' : 'Approve KNTQ'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={
                !contractConfigured ||
                isSwitchingChain ||
                (walletReady &&
                  onConfiguredChain &&
                  (txBusy ||
                    checkingWalletAllowance ||
                    stakeWei <= 0n ||
                    belowMinBet ||
                    exceedsBalance ||
                    exceedsCap ||
                    needsApproval))
              }
              onClick={() => {
                void handleSubmitBet();
              }}
              className="pour-btn pour-btn-solid pour-btn-sm w-full text-xs disabled:opacity-60"
            >
              {!walletReady
                ? 'Connect wallet to bet'
                : !onConfiguredChain
                  ? 'Switch to Elysium'
                  : checkingWalletAllowance
                    ? 'Checking KNTQ allowance...'
                    : isBetting
                      ? 'Submitting...'
                      : `Place Bet on $${activeSideSymbol}`}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

/** Head-to-head Token Deathmatches tab rendered inside `/arena`. */
export function ArenaBattlesTab() {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const webConfig = getWebConfig();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const [walletOpen, setWalletOpen] = useState(false);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);

  const walletReady = mounted && isConnected && Boolean(address);
  const onConfiguredChain = chainId === webConfig.chainId;

  useEffect(() => {
    if (!mounted) {
      setNowSeconds(null);
      return;
    }
    const tick = (): void => setNowSeconds(Math.floor(Date.now() / 1000));
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [mounted]);

  const battlesQuery = usePredictMarkets(
    { kind: 'deathmatch', status: 'all', limit: 24 },
    { enabled: true, subscribeLive: true },
  );

  const battles = useMemo(() => battlesQuery.data?.markets ?? [], [battlesQuery.data]);

  const predictSpenders = useMemo(() => {
    const unique = new Map<string, Address>();
    for (const dep of webConfig.deployments) {
      if (dep.contracts.pourPredict !== zeroAddress) {
        unique.set(dep.contracts.pourPredict.toLowerCase(), dep.contracts.pourPredict);
      }
    }
    for (const battle of battles) {
      const dep = resolveWebDeployment(webConfig, battle.deployment);
      if (dep.contracts.pourPredict !== zeroAddress) {
        unique.set(dep.contracts.pourPredict.toLowerCase(), dep.contracts.pourPredict);
      }
    }
    return [...unique.values()];
  }, [battles, webConfig]);

  const walletContracts = useMemo(() => {
    if (!walletReady || !address || predictSpenders.length === 0) return [];
    return [
      {
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'balanceOf' as const,
        args: [address] as const,
        chainId: webConfig.chainId,
      },
      ...predictSpenders.map((spender) => ({
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'allowance' as const,
        args: [address, spender] as const,
        chainId: webConfig.chainId,
      })),
    ];
  }, [address, predictSpenders, walletReady, webConfig.chainId]);

  const walletReads = useReadContracts({
    contracts: walletContracts as never,
    query: {
      enabled: walletContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: walletContracts.length > 0 && isVisible ? WALLET_READ_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const walletBatch = walletReads.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const walletBatchAligned =
    walletBatch !== undefined && walletBatch.length === walletContracts.length;
  const kntqBalanceLoaded =
    walletBatchAligned &&
    walletBatch[0]?.status === 'success' &&
    typeof walletBatch[0].result === 'bigint';
  const kntqBalanceWei = kntqBalanceLoaded ? (walletBatch[0]!.result as bigint) : 0n;

  const allowanceBySpender = useMemo(() => {
    const map = new Map<string, { readonly wei: bigint; readonly loaded: boolean }>();
    if (!walletBatchAligned) return map;
    for (let idx = 0; idx < predictSpenders.length; idx += 1) {
      const spender = predictSpenders[idx]!;
      const entry = walletBatch[idx + 1];
      const loaded = entry?.status === 'success' && typeof entry.result === 'bigint';
      map.set(spender.toLowerCase(), {
        wei: loaded ? (entry.result as bigint) : 0n,
        loaded,
      });
    }
    return map;
  }, [predictSpenders, walletBatch, walletBatchAligned]);

  return (
    <>
      <section aria-label="Token Deathmatch Battles" className="space-y-6">
        <header className="pour-ph">
          <div>
            <h1>Live Token Deathmatches</h1>
          </div>
          <p>
            Head-to-head percentage gain races settled on-chain by 3-sample tick medians. 2% of
            every settled battle pot burns $POUR, and ties refund 100%.
          </p>
        </header>

        {battlesQuery.isPending && battles.length === 0 ? (
          <div aria-label="Loading token battles" className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="pour-box h-56 animate-pulse" />
            <div className="pour-box h-56 animate-pulse" />
          </div>
        ) : battlesQuery.isError && battles.length === 0 ? (
          <div role="alert" className="pour-box py-10 text-center">
            <p className="font-display text-xl text-[var(--ink)]">
              Live battle data is unavailable right now.
            </p>
            <button
              type="button"
              onClick={() => {
                void battlesQuery.refetch();
              }}
              className="pour-btn pour-btn-solid pour-btn-sm mt-4"
            >
              Retry
            </button>
          </div>
        ) : battles.length === 0 ? (
          <div
            data-testid="deathmatch-empty"
            className="pour-box flex flex-col items-center justify-center gap-2 py-12 text-center"
          >
            <Swords className="h-6 w-6 text-[var(--pour-accent-text)]" aria-hidden="true" />
            <p className="font-display text-xl text-[var(--ink)]">No live battles right now</p>
            <p className="max-w-md text-sm text-[var(--ink2)]">
              Curated Token Deathmatches appear here as soon as the next head-to-head race opens.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {battles.map((battle) => {
              const battleDep = resolveWebDeployment(webConfig, battle.deployment);
              const spenderEntry = allowanceBySpender.get(
                battleDep.contracts.pourPredict.toLowerCase(),
              );
              return (
                <DeathmatchBattleCard
                  key={battle.id}
                  market={battle}
                  nowSeconds={nowSeconds}
                  pourPredictAddress={battleDep.contracts.pourPredict}
                  kntqBalanceWei={kntqBalanceWei}
                  kntqBalanceLoaded={kntqBalanceLoaded}
                  allowanceWei={spenderEntry?.wei ?? 0n}
                  allowanceLoaded={spenderEntry?.loaded ?? false}
                  walletReady={walletReady}
                  onConfiguredChain={onConfiguredChain}
                  onOpenWallet={() => setWalletOpen(true)}
                  onRefreshWallet={() => {
                    void walletReads.refetch();
                  }}
                />
              );
            })}
          </div>
        )}
      </section>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
