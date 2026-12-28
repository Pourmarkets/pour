'use client';

import {
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  POUR_PREDICT_ABI,
  PREDICT_REQUIRED_HITS,
  PREDICT_SIDE,
  computeParimutuelQuote,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  ShieldCheck,
  Target,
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
import { getWebConfig } from '@/lib/config';
import { formatTokenAmount, shortenAddress } from '@/lib/format';
import {
  type EnrichedPredictMarketSummary,
  formatPredictCountdown,
  formatTargetGainLabel,
  usePredictMarketDetail,
  usePredictMarkets,
} from '@/lib/predict';
import type { TokenSummary } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';
import { formatEditableTokenAmount } from './ZapTradePanel';

const KNTQ_ADDRESS = getAddress(ELYSIUM_ADDRESSES.KNTQ);
const STAKE_PERCENT_PRESETS = [
  { label: '25%', pct: 25 },
  { label: '50%', pct: 50 },
  { label: '75%', pct: 75 },
  { label: 'MAX', pct: 100 },
] as const;
const WALLET_READ_POLL_MS = 20_000;

function formatRakePct(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/\.?0+$/, '');
}

export interface PredictMarketTabProps {
  readonly token: TokenSummary;
  readonly pourPredictAddress: Address;
  readonly deploymentId: string;
  readonly activeMarket?: EnrichedPredictMarketSummary | null;
  readonly onSwitchToBuy: () => void;
}

/** Editorial PourPredict Milestone tab embedded inside the token terminal. */
export function PredictMarketTab({
  token,
  pourPredictAddress,
  deploymentId,
  activeMarket,
  onSwitchToBuy,
}: PredictMarketTabProps) {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const webConfig = getWebConfig();
  const { address, isConnected, chainId: accountChainId, connector: activeConnector } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();

  const [walletOpen, setWalletOpen] = useState(false);
  const [selectedSide, setSelectedSide] = useState<'yes' | 'no'>('yes');
  const [stakeInput, setStakeInput] = useState('');
  const [exactStakeWei, setExactStakeWei] = useState<bigint | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
  const submittingRef = useRef(false);
  const handledApproveHashRef = useRef<Hex | null>(null);
  const handledBetHashRef = useRef<Hex | null>(null);

  const contractConfigured = pourPredictAddress !== zeroAddress;
  const walletReady = mounted && isConnected && Boolean(address);
  const onConfiguredChain = chainId === webConfig.chainId;

  const marketsQuery = usePredictMarkets(
    {
      token: token.address,
      kind: 'milestone',
      status: 'active',
      deployment: deploymentId,
      limit: 5,
    },
    { enabled: contractConfigured && activeMarket === undefined },
  );

  const summaryMarket =
    activeMarket !== undefined
      ? activeMarket
      : (marketsQuery.data?.markets.find((m) => m.outcome === 'unresolved') ??
          marketsQuery.data?.markets[0] ??
          null);

  const detailQuery = usePredictMarketDetail(summaryMarket?.id ?? null, {
    deployment: summaryMarket?.deployment ?? deploymentId,
    enabled: contractConfigured && Boolean(summaryMarket?.id),
  });

  const market = detailQuery.data?.market ?? summaryMarket ?? null;
  const recentBets = detailQuery.data?.recentBets ?? [];

  useEffect(() => {
    if (!mounted) {
      setNowSeconds(null);
      return;
    }
    const tick = (): void => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [mounted]);

  const walletContracts = useMemo(() => {
    if (!walletReady || !address || !contractConfigured) return [];
    return [
      {
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'balanceOf' as const,
        args: [address] as const,
        chainId: webConfig.chainId,
      },
      {
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'allowance' as const,
        args: [address, pourPredictAddress] as const,
        chainId: webConfig.chainId,
      },
    ];
  }, [address, contractConfigured, pourPredictAddress, walletReady, webConfig.chainId]);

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
  const kntqBalanceLoaded =
    walletBatch?.[0]?.status === 'success' && typeof walletBatch[0].result === 'bigint';
  const kntqBalanceWei = kntqBalanceLoaded ? (walletBatch[0]!.result as bigint) : 0n;
  const allowanceLoaded =
    walletBatch?.[1]?.status === 'success' && typeof walletBatch[1].result === 'bigint';
  const currentAllowanceWei = allowanceLoaded ? (walletBatch[1]!.result as bigint) : 0n;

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

  const approveReverted = approveReceipt.data?.status === 'reverted';
  const approveFailed = approveReceipt.isError || approveReverted;
  const approveConfirmed = approveReceipt.isSuccess && !approveFailed;
  const betReverted = betReceipt.data?.status === 'reverted';
  const betFailed = betReceipt.isError || betReverted;
  const betConfirmed = betReceipt.isSuccess && !betFailed;

  useEffect(() => {
    if (!approveConfirmed || !approveTxHash || handledApproveHashRef.current === approveTxHash) {
      return;
    }
    handledApproveHashRef.current = approveTxHash;
    void walletReads.refetch();
  }, [approveConfirmed, approveTxHash, walletReads]);

  useEffect(() => {
    if (!betConfirmed || !betTxHash || handledBetHashRef.current === betTxHash) {
      return;
    }
    handledBetHashRef.current = betTxHash;
    setStakeInput('');
    setExactStakeWei(null);
    resetApprove?.();
    void walletReads.refetch();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.predictAll() });
  }, [betConfirmed, betTxHash, queryClient, resetApprove, walletReads]);

  const stakeWei = useMemo(() => {
    if (exactStakeWei !== null) {
      return exactStakeWei > 0n ? exactStakeWei : 0n;
    }
    const trimmed = stakeInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseUnits(trimmed, 18);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [exactStakeWei, stakeInput]);

  const yesPoolWei = market ? BigInt(market.yesPoolKntq) : 0n;
  const noPoolWei = market ? BigInt(market.noPoolKntq) : 0n;
  const totalPotWei = yesPoolWei + noPoolWei;
  const maxTotalPotWei = market ? BigInt(market.maxTotalPotKntq) : 0n;
  const remainingCapWei = maxTotalPotWei > totalPotWei ? maxTotalPotWei - totalPotWei : 0n;

  const baseOdds = useMemo(
    () =>
      computeParimutuelQuote({
        yesPoolWei,
        noPoolWei,
        side: selectedSide,
        stakeWei: 0n,
        feeBps: market?.feeBps ?? 300,
      }),
    [market?.feeBps, noPoolWei, selectedSide, yesPoolWei],
  );

  const yesPreviewQuote = useMemo(
    () =>
      computeParimutuelQuote({
        yesPoolWei,
        noPoolWei,
        side: 'yes',
        stakeWei: stakeWei > 0n ? stakeWei : parseUnits('100', 18),
        feeBps: market?.feeBps ?? 300,
      }),
    [market?.feeBps, noPoolWei, stakeWei, yesPoolWei],
  );

  const noPreviewQuote = useMemo(
    () =>
      computeParimutuelQuote({
        yesPoolWei,
        noPoolWei,
        side: 'no',
        stakeWei: stakeWei > 0n ? stakeWei : parseUnits('100', 18),
        feeBps: market?.feeBps ?? 300,
      }),
    [market?.feeBps, noPoolWei, stakeWei, yesPoolWei],
  );

  const activeQuote = useMemo(
    () =>
      computeParimutuelQuote({
        yesPoolWei,
        noPoolWei,
        side: selectedSide,
        stakeWei,
        feeBps: market?.feeBps ?? 300,
      }),
    [market?.feeBps, noPoolWei, selectedSide, stakeWei, yesPoolWei],
  );

  const cutoffRemainingSec =
    market && nowSeconds !== null ? market.betCloseAt - nowSeconds : null;
  const bettingClosed =
    !market ||
    market.outcome !== 'unresolved' ||
    (cutoffRemainingSec !== null && cutoffRemainingSec <= 0);
  const minBetWei = 5_000_000_000_000_000_000n;
  const belowMinBet = stakeWei > 0n && stakeWei < minBetWei;
  const exceedsBalance =
    walletReady && onConfiguredChain && kntqBalanceLoaded && stakeWei > kntqBalanceWei;
  const exceedsCap =
    Boolean(market) && maxTotalPotWei > 0n && stakeWei > remainingCapWei;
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
    currentAllowanceWei < stakeWei;

  const isApproving = isApproveWriting || approveReceipt.isLoading;
  const isBetting = isBetWriting || betReceipt.isLoading;
  const txBusy = isApproving || isBetting;

  function clearTransientState(): void {
    setFeedback(null);
    if (!isApproveWriting && !approveReceipt.isLoading) {
      resetApprove?.();
    }
    if (!isBetWriting && !betReceipt.isLoading) {
      resetBet?.();
    }
  }

  function applyPercentPreset(pct: number): void {
    clearTransientState();
    if (kntqBalanceWei <= 0n) {
      setExactStakeWei(null);
      setStakeInput('');
      return;
    }
    const share = pct === 100 ? kntqBalanceWei : (kntqBalanceWei * BigInt(pct)) / 100n;
    setExactStakeWei(share);
    setStakeInput(formatEditableTokenAmount(share, 18));
  }

  async function handleApproveKntq(): Promise<void> {
    if (submittingRef.current || txBusy || !needsApproval || !contractConfigured) return;
    clearTransientState();
    if (!walletReady) {
      setWalletOpen(true);
      return;
    }
    if (!onConfiguredChain) {
      const switchErr = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
      if (switchErr) setFeedback(switchErr);
      return;
    }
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

  async function handlePlaceBet(): Promise<void> {
    if (submittingRef.current || txBusy) return;
    clearTransientState();
    if (!walletReady) {
      setWalletOpen(true);
      return;
    }
    if (!onConfiguredChain) {
      const switchErr = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
      if (switchErr) setFeedback(switchErr);
      return;
    }
    if (!contractConfigured) {
      setFeedback('Prediction contract is not configured for this market.');
      return;
    }
    if (!market || bettingClosed) {
      setFeedback('Betting cutoff has passed for this round.');
      return;
    }
    if (stakeWei <= 0n) {
      setFeedback('Enter a KNTQ stake greater than zero.');
      return;
    }
    if (belowMinBet) {
      setFeedback('Minimum prediction stake is 5 KNTQ.');
      return;
    }
    if (exceedsBalance) {
      setFeedback('Insufficient KNTQ balance.');
      return;
    }
    if (exceedsCap) {
      setFeedback('Stake exceeds the remaining LP-depth safety cap.');
      return;
    }
    if (!allowanceLoaded || !kntqBalanceLoaded) {
      setFeedback('Checking KNTQ allowance...');
      return;
    }
    if (needsApproval) {
      setFeedback('Approve KNTQ before placing your prediction.');
      return;
    }

    submittingRef.current = true;
    try {
      await writeBetAsync({
        address: pourPredictAddress,
        abi: POUR_PREDICT_ABI,
        functionName: 'bet',
        args: [
          BigInt(market.marketId),
          selectedSide === 'yes' ? PREDICT_SIDE.YES : PREDICT_SIDE.NO,
          stakeWei,
        ],
      });
    } catch (error) {
      setFeedback(formatWalletError(error, 'Prediction transaction failed.'));
    } finally {
      submittingRef.current = false;
    }
  }

  if (marketsQuery.isPending && !market) {
    return (
      <div className="space-y-3" aria-label="Loading prediction market">
        <div className="h-24 animate-pulse rounded-[16px] bg-[var(--paper)]" />
        <div className="h-14 animate-pulse rounded-[16px] bg-[var(--paper)]" />
        <div className="h-28 animate-pulse rounded-[16px] bg-[var(--paper)]" />
      </div>
    );
  }

  if (!market) {
    return (
      <div
        data-testid="predict-empty-state"
        className="space-y-4 rounded-[18px] border border-[var(--line)] bg-[var(--paper)] p-4 text-center"
      >
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--gold)]/40 bg-[color-mix(in_srgb,var(--gold)_14%,transparent)] text-[var(--pour-accent-text)]">
          <Target className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <p className="font-display text-base font-bold text-[var(--ink)]">
            No active prediction round
          </p>
          <p className="text-xs leading-relaxed text-[var(--ink2)]">
            No active prediction round on this token yet. Check back on the next curated round or
            explore Arena Battles.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Link href="/arena" className="pour-btn pour-btn-solid pour-btn-sm text-xs">
            Explore Arena Battles
          </Link>
          <button
            type="button"
            onClick={onSwitchToBuy}
            className="pour-btn pour-btn-sm text-xs"
          >
            Switch to Buy
          </button>
        </div>
      </div>
    );
  }

  const targetGainLabel = formatTargetGainLabel(market);
  const yesPct = totalPotWei > 0n ? (baseOdds.yesPctBps / 100).toFixed(1) : '50.0';
  const noPct = totalPotWei > 0n ? (baseOdds.noPctBps / 100).toFixed(1) : '50.0';
  const capPct =
    maxTotalPotWei > 0n
      ? Math.min(100, Number((totalPotWei * 100n) / maxTotalPotWei))
      : 0;
  const yesMultLabel =
    yesPreviewQuote.impliedMultiplierBps > 0
      ? `${(yesPreviewQuote.impliedMultiplierBps / 10_000).toFixed(2)}x`
      : '1.00x';
  const noMultLabel =
    noPreviewQuote.impliedMultiplierBps > 0
      ? `${(noPreviewQuote.impliedMultiplierBps / 10_000).toFixed(2)}x`
      : '1.00x';
  const activeMultLabel =
    activeQuote.impliedMultiplierBps > 0
      ? `${(activeQuote.impliedMultiplierBps / 10_000).toFixed(2)}x`
      : '0.00x';
  const feePctText = formatRakePct(market.feeBps);
  const burnPctText = formatRakePct((market.feeBps * 2) / 3);
  const creatorPctText = formatRakePct(market.feeBps / 3);

  return (
    <>
      <div className="space-y-3.5">
        {/* Market Header & LP-Depth Safety Cap */}
        <div className="space-y-2.5 rounded-[16px] border border-[var(--line)] bg-[var(--paper)] p-3.5">
          <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className="inline-flex items-center gap-1 rounded-md border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_14%,transparent)] px-2 py-0.5 font-bold text-[var(--pour-accent-text)]">
              MILESTONE #{market.marketId}
            </span>
            <span className="inline-flex items-center gap-1 text-[var(--ink2)]">
              <Clock className="h-3 w-3" aria-hidden="true" />
              <span>CUTOFF</span>
              <strong className="text-[var(--ink)]">
                {formatPredictCountdown(cutoffRemainingSec)}
              </strong>
            </span>
          </div>

          <p className="text-[13px] font-bold leading-snug text-[var(--ink)]">
            Will ${token.symbol} hold &ge; {targetGainLabel.replace(/^Target\s+/i, '')} across{' '}
            {PREDICT_REQUIRED_HITS} consecutive checks?
          </p>

          <div className="space-y-1 pt-0.5">
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[var(--ink2)]">
              <span>LP-Depth Safety Cap</span>
              <span>
                {formatTokenAmount(totalPotWei, 18, 0)} / {formatTokenAmount(maxTotalPotWei, 18, 0)}{' '}
                KNTQ
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--sand)]">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${capPct}%`,
                  background: 'var(--pour-gradient-molten)',
                }}
              />
            </div>
          </div>
        </div>

        {/* Tug-of-War YES / NO Odds Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between font-mono text-[11px] font-bold tabular-nums">
            <span data-testid="predict-yes-pct" className="text-[var(--up)]">
              YES {yesPct}%
            </span>
            <span data-testid="predict-no-pct" className="text-[var(--down)]">
              NO {noPct}%
            </span>
          </div>
          <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full border border-[var(--line)] bg-[var(--paper)] p-0.5">
            <div
              className="h-full rounded-l-full bg-[var(--up)] transition-all duration-300"
              style={{ width: `${yesPct}%` }}
            />
            <div
              className="h-full rounded-r-full bg-[var(--down)] transition-all duration-300"
              style={{ width: `${noPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[var(--ink2)]">
            <span>{formatTokenAmount(yesPoolWei, 18, 0)} KNTQ</span>
            <span>{formatTokenAmount(noPoolWei, 18, 0)} KNTQ</span>
          </div>
        </div>

        {/* Interactive YES / NO Side Cards */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            aria-pressed={selectedSide === 'yes'}
            onClick={() => {
              clearTransientState();
              setSelectedSide('yes');
            }}
            className={`cursor-pointer rounded-[14px] border p-3 text-left transition-colors ${
              selectedSide === 'yes'
                ? 'border-[var(--up)] bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))]'
                : 'border-[var(--line)] bg-[var(--paper)] hover:border-[var(--ink)]'
            }`}
          >
            <div className="flex items-center justify-between font-mono">
              <span className="text-xs font-extrabold text-[var(--up)]">YES</span>
              <span className="text-sm font-black tabular-nums text-[var(--ink)]">
                {yesMultLabel}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-[var(--ink2)]">Holds target</p>
          </button>

          <button
            type="button"
            aria-pressed={selectedSide === 'no'}
            onClick={() => {
              clearTransientState();
              setSelectedSide('no');
            }}
            className={`cursor-pointer rounded-[14px] border p-3 text-left transition-colors ${
              selectedSide === 'no'
                ? 'border-[var(--down)] bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))]'
                : 'border-[var(--line)] bg-[var(--paper)] hover:border-[var(--ink)]'
            }`}
          >
            <div className="flex items-center justify-between font-mono">
              <span className="text-xs font-extrabold text-[var(--down)]">NO</span>
              <span className="text-sm font-black tabular-nums text-[var(--ink)]">
                {noMultLabel}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-[var(--ink2)]">Fails target</p>
          </button>
        </div>

        {/* KNTQ Stake Input & Presets */}
        <div className="pour-inp">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="predict-stake-input">Stake (KNTQ)</label>
            <span
              data-testid="predict-kntq-balance"
              className="font-mono text-[11px] font-semibold tabular-nums text-[var(--ink2)]"
            >
              {walletReady && kntqBalanceLoaded
                ? `Bal: ${formatTokenAmount(kntqBalanceWei, 18, 2)} KNTQ`
                : 'KNTQ'}
            </span>
          </div>

          <input
            id="predict-stake-input"
            aria-label="Stake (KNTQ)"
            type="text"
            inputMode="decimal"
            value={stakeInput}
            onChange={(event) => {
              clearTransientState();
              setExactStakeWei(null);
              setStakeInput(event.target.value);
            }}
            placeholder="0.0"
          />

          <div className="mt-1 grid grid-cols-4 gap-1.5">
            {STAKE_PERCENT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                disabled={!walletReady || kntqBalanceWei <= 0n}
                onClick={() => applyPercentPreset(preset.pct)}
                className="cursor-pointer rounded-full border border-[var(--line)] bg-[var(--paper)] py-1 font-mono text-[11px] font-bold text-[var(--ink)] transition-colors hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {exceedsBalance && (
          <p
            data-testid="predict-insufficient-balance"
            role="alert"
            className="text-xs font-semibold text-[var(--down)]"
          >
            Insufficient KNTQ balance.
          </p>
        )}

        {exceedsCap && !exceedsBalance && (
          <p
            data-testid="predict-cap-exceeded"
            role="alert"
            className="text-xs font-semibold text-[var(--down)]"
          >
            Exceeds remaining LP-depth cap ({formatTokenAmount(remainingCapWei, 18, 2)} KNTQ left).
          </p>
        )}

        {/* Payout & Rake Receipt */}
        <div className="space-y-1.5 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] p-3 font-mono text-[11px] tabular-nums">
          <div className="flex items-center justify-between">
            <span className="text-[var(--ink2)]">Est. Payout</span>
            <strong data-testid="predict-est-payout" className="font-bold text-[var(--up)]">
              {stakeWei > 0n
                ? `${formatTokenAmount(activeQuote.estPayoutWei, 18, 2)} KNTQ (${activeMultLabel})`
                : '0 KNTQ (0.00x)'}
            </strong>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[var(--ink2)]">Net Profit</span>
            <strong className="text-[var(--ink)]">
              {stakeWei > 0n
                ? `+${formatTokenAmount(activeQuote.estProfitWei, 18, 2)} KNTQ`
                : '+0 KNTQ'}
            </strong>
          </div>
          <div className="flex items-center justify-between border-t border-[var(--line)] pt-1.5">
            <span className="text-[var(--ink2)]">{feePctText}% rake</span>
            <span className="font-semibold text-[var(--pour-accent-text)]">
              {burnPctText}% $POUR burn · {creatorPctText}% creator
            </span>
          </div>
        </div>

        {/* Feedback & Transaction Receipt Banners */}
        {feedback && (
          <div
            role="alert"
            className="rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
          >
            {feedback}
          </div>
        )}

        {approveTxHash &&
          (approveFailed ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {approveReceipt.error?.message ?? 'KNTQ approval reverted on-chain.'}
                </span>
              </span>
              <a
                href={getExplorerTxUrl(approveTxHash, webConfig.chainId)}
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
              className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {approveConfirmed ? 'KNTQ approval confirmed!' : 'KNTQ approval pending...'}
                </span>
              </span>
              <a
                href={getExplorerTxUrl(approveTxHash, webConfig.chainId)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono underline"
              >
                <span>Explorer</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          ))}

        {betTxHash &&
          (betFailed ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{betReceipt.error?.message ?? 'Prediction transaction reverted on-chain.'}</span>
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
              className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{betConfirmed ? 'Bet confirmed!' : 'Submitting prediction...'}</span>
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
            Minimum prediction stake is 5 KNTQ.
          </p>
        )}

        {/* Approve KNTQ (strictly shown only when stake >= 5 KNTQ and allowance < stake) */}
        {needsApproval && (
          <button
            type="button"
            disabled={txBusy}
            onClick={() => {
              void handleApproveKntq();
            }}
            className="pour-btn pour-btn-sm w-full disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{isApproving ? 'Approving KNTQ...' : 'Approve KNTQ'}</span>
          </button>
        )}

        {/* Primary Bet CTA */}
        <button
          type="button"
          disabled={
            !contractConfigured ||
            isSwitchingChain ||
            (walletReady &&
              onConfiguredChain &&
              (txBusy ||
                bettingClosed ||
                checkingWalletAllowance ||
                stakeWei <= 0n ||
                belowMinBet ||
                exceedsBalance ||
                exceedsCap ||
                needsApproval))
          }
          onClick={() => {
            void handlePlaceBet();
          }}
          className="pour-btn pour-btn-solid w-full disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span>
            {!walletReady
              ? 'Connect wallet to predict'
              : !onConfiguredChain
                ? isSwitchingChain
                  ? 'Check your wallet...'
                  : 'Switch to Elysium to predict'
                : bettingClosed
                  ? 'Betting cutoff closed'
                  : checkingWalletAllowance
                    ? 'Checking KNTQ allowance...'
                    : isBetting
                      ? 'Submitting prediction...'
                      : `Place ${selectedSide.toUpperCase()}`}
          </span>
        </button>

        {/* Anti-Flash-Loan 3-Checkpoint Progress Pills */}
        <div
          data-testid="predict-checkpoint-progress"
          className="space-y-2 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] p-3"
        >
          <div className="flex items-center justify-between font-mono text-[11px]">
            <span className="font-bold text-[var(--ink)]">SUSTAINED HOLD CHECKS</span>
            <span className="font-bold text-[var(--pour-accent-text)]">
              {market.hitCount}/{PREDICT_REQUIRED_HITS}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px]">
            {[1, 2, 3].map((step) => {
              const reached = market.hitCount >= step || market.milestoneHit;
              return (
                <div
                  key={step}
                  className={`rounded-lg border px-2 py-1.5 text-center font-bold transition-colors ${
                    reached
                      ? 'border-[var(--up)]/50 bg-[color-mix(in_srgb,var(--up)_14%,transparent)] text-[var(--up)]'
                      : 'border-[var(--line)] bg-[var(--raise)] text-[var(--ink2)]'
                  }`}
                >
                  Check {step}/{PREDICT_REQUIRED_HITS}
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-[var(--ink2)]">
            3 consecutive holds (&ge;60s apart) confirm the target. Dropping below resets count.
          </p>
        </div>

        {/* Compact Live Recent Bets Tape */}
        {recentBets.length > 0 && (
          <div className="space-y-1.5 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] p-3">
            <div className="flex items-center justify-between font-mono text-[10px] font-bold uppercase tracking-wide text-[var(--ink2)]">
              <span>Live Predict Tape</span>
              <span>{recentBets.length} recent</span>
            </div>
            <ul className="divide-y divide-[var(--line)]/60 font-mono text-[11px] tabular-nums">
              {recentBets.slice(0, 5).map((bet) => (
                <li
                  key={bet.id}
                  className="flex items-center justify-between gap-2 py-1.5 first:pt-0.5 last:pb-0"
                >
                  <span className="truncate text-[var(--ink2)]">
                    {shortenAddress(bet.bettor)}
                  </span>
                  <span
                    className={`font-bold uppercase ${
                      bet.side === 'yes' ? 'text-[var(--up)]' : 'text-[var(--down)]'
                    }`}
                  >
                    {bet.side}
                  </span>
                  <span className="font-semibold text-[var(--ink)]">
                    {formatTokenAmount(BigInt(bet.amountKntq), 18, 2)} KNTQ
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Reflexive Spot Buy Hook */}
        <div className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2.5 text-xs">
          <span className="text-[var(--ink2)]">Backed YES? Push spot liquidity</span>
          <button
            type="button"
            onClick={onSwitchToBuy}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-bold text-[var(--pour-accent-text)] hover:underline"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Switch to Buy</span>
          </button>
        </div>
      </div>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
