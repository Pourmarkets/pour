'use client';

import {
  ALPHA_VAULT_EMERGENCY_EXIT_SECONDS,
  ALPHA_VAULT_MAX_OPEN_POSITIONS,
  ALPHA_VAULT_MIN_DEPOSIT_KNTQ,
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  POUR_ALPHA_VAULT_ABI,
  computeVaultCapacityRemaining,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Address, type Hex, formatUnits, getAddress, parseUnits, zeroAddress } from 'viem';
import {
  useAccount,
  useChainId,
  useReadContracts,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import { WalletModal, switchOrAddElysiumChain } from '@/components/layout/WalletModal';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getAlphaVaultsFactoryAddress, getWebConfig } from '@/lib/config';
import { shortenAddress } from '@/lib/format';
import {
  decodeAlphaVaultError,
  formatCountdown,
  formatKntq,
  formatSignedBps,
  useVaultDetail,
} from '@/lib/vaults';

const KNTQ_ADDRESS = getAddress(ELYSIUM_ADDRESSES.KNTQ);
const WALLET_POLL_MS = 18_000;
const SEGMENT_COLORS = ['#F0A81C', '#057A55', '#EA7317', '#574E42', '#D99116', '#3B82F6', '#9A5508', '#EAB308'];

function formatEditableKntq(wei: bigint): string {
  const full = formatUnits(wei, 18);
  const [intPart = '0', fracPart = ''] = full.split('.');
  const trimmed = fracPart.slice(0, 6).replace(/0+$/, '');
  return trimmed.length > 0 ? `${intPart}.${trimmed}` : intPart;
}

export interface VaultDetailViewProps {
  readonly address: Address;
}

/** Full /vaults/[address] execution terminal: equity curve, allocation bar, breaker gauge, swap tape, deposit/redeem/escape hatch. */
export function VaultDetailView({ address }: VaultDetailViewProps) {
  const vaultAddress = getAddress(address);
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const webConfig = getWebConfig();
  const { address: account, isConnected, chainId: accountChainId, connector: activeConnector } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();

  const [walletOpen, setWalletOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'deposit' | 'redeem'>('deposit');
  const [depositInput, setDepositInput] = useState('');
  const [redeemInput, setRedeemInput] = useState('');
  const [exactRedeemWei, setExactRedeemWei] = useState<bigint | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
  const submittingRef = useRef(false);
  const handledApproveHashRef = useRef<Hex | null>(null);
  const handledActionHashRef = useRef<Hex | null>(null);

  const walletReady = mounted && isConnected && Boolean(account);
  const onConfiguredChain = chainId === webConfig.chainId;

  const detailQuery = useVaultDetail(vaultAddress);
  const detail = detailQuery.data;
  const vault = detail?.vault ?? null;
  const positions = detail?.positions ?? [];
  const trades = detail?.trades ?? [];
  const snapshots = detail?.snapshots ?? [];

  const factoryAddress = getAlphaVaultsFactoryAddress(webConfig, vault?.deployment);
  const factoryConfigured = factoryAddress !== zeroAddress;
  const vaultConfigured = vaultAddress !== zeroAddress && factoryConfigured;

  useEffect(() => {
    if (!mounted) {
      setNowSeconds(null);
      return;
    }
    const tick = (): void => setNowSeconds(Math.floor(Date.now() / 1000));
    tick();
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, [mounted]);

  const vaultRiskContracts = useMemo(() => {
    if (!vaultConfigured) return [];
    return [
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'dayStartEquityKntq' as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'tradingKntq' as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'totalOpenCostBasisKntq' as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'lastDrawdownDay' as const,
        chainId: webConfig.chainId,
      },
    ];
  }, [vaultAddress, vaultConfigured, webConfig.chainId]);

  const vaultRiskReads = useReadContracts({
    contracts: vaultRiskContracts as never,
    query: {
      enabled: vaultRiskContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: vaultRiskContracts.length > 0 && isVisible ? WALLET_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const riskBatch = vaultRiskReads.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const readRiskBigInt = (idx: number): { readonly loaded: boolean; readonly value: bigint } => {
    const entry = riskBatch?.[idx];
    if (entry?.status === 'success' && typeof entry.result === 'bigint') {
      return { loaded: true, value: entry.result };
    }
    return { loaded: false, value: 0n };
  };
  const dayStartEquityRead = readRiskBigInt(0);
  const onChainTradingKntqRead = readRiskBigInt(1);
  const onChainCostBasisRead = readRiskBigInt(2);
  const lastDrawdownDayRead = readRiskBigInt(3);

  const walletContracts = useMemo(() => {
    if (!walletReady || !account || !vaultConfigured) return [];
    return [
      {
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'balanceOf' as const,
        args: [account] as const,
        chainId: webConfig.chainId,
      },
      {
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'allowance' as const,
        args: [account, vaultAddress] as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'sharesOf' as const,
        args: [account] as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'shareUnlockAt' as const,
        args: [account] as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'pendingDepositKntq' as const,
        args: [account] as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'pendingRedeemShares' as const,
        args: [account] as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'redeemRequestedAt' as const,
        args: [account] as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'claimableRedeemKntq' as const,
        args: [account] as const,
        chainId: webConfig.chainId,
      },
      {
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName: 'managerFeeClaimable' as const,
        chainId: webConfig.chainId,
      },
    ];
  }, [account, vaultAddress, vaultConfigured, walletReady, webConfig.chainId]);

  const walletReads = useReadContracts({
    contracts: walletContracts as never,
    query: {
      enabled: walletContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: walletContracts.length > 0 && isVisible ? WALLET_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const batch = walletReads.data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;
  const readBigInt = (idx: number): { readonly loaded: boolean; readonly value: bigint } => {
    const entry = batch?.[idx];
    if (entry?.status === 'success' && typeof entry.result === 'bigint') {
      return { loaded: true, value: entry.result };
    }
    return { loaded: false, value: 0n };
  };

  const balRead = readBigInt(0);
  const allowRead = readBigInt(1);
  const sharesRead = readBigInt(2);
  const unlockRead = readBigInt(3);
  const pendingDepRead = readBigInt(4);
  const pendingRedeemRead = readBigInt(5);
  const redeemReqAtRead = readBigInt(6);
  const claimableRead = readBigInt(7);
  const mgrFeeRead = readBigInt(8);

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
    writeContractAsync: writeActionAsync,
    data: actionTxHash,
    isPending: isActionWriting,
    reset: resetAction,
  } = useWriteContract();
  const actionReceipt = useWalletFirstReceipt({
    hash: actionTxHash,
    chainId: webConfig.chainId,
  });

  const approveFailed = approveReceipt.isError || approveReceipt.data?.status === 'reverted';
  const approveConfirmed = approveReceipt.isSuccess && !approveFailed;
  const actionFailed = actionReceipt.isError || actionReceipt.data?.status === 'reverted';
  const actionConfirmed = actionReceipt.isSuccess && !actionFailed;

  useEffect(() => {
    if (!approveConfirmed || !approveTxHash || handledApproveHashRef.current === approveTxHash) {
      return;
    }
    handledApproveHashRef.current = approveTxHash;
    void walletReads.refetch();
  }, [approveConfirmed, approveTxHash, walletReads]);

  useEffect(() => {
    if (!actionConfirmed || !actionTxHash || handledActionHashRef.current === actionTxHash) {
      return;
    }
    handledActionHashRef.current = actionTxHash;
    setDepositInput('');
    setRedeemInput('');
    setExactRedeemWei(null);
    resetApprove?.();
    void walletReads.refetch();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.vaultsAll() });
  }, [actionConfirmed, actionTxHash, queryClient, resetApprove, walletReads]);

  function clearTransientState(): void {
    setFeedback(null);
    if (!isApproveWriting && !approveReceipt.isLoading) resetApprove?.();
    if (!isActionWriting && !actionReceipt.isLoading) resetAction?.();
  }

  const depositWei = useMemo(() => {
    const trimmed = depositInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseUnits(trimmed, 18);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [depositInput]);

  const redeemWei = useMemo(() => {
    if (exactRedeemWei !== null) return exactRedeemWei > 0n ? exactRedeemWei : 0n;
    const trimmed = redeemInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseUnits(trimmed, 18);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [exactRedeemWei, redeemInput]);

  const isManager =
    walletReady &&
    Boolean(account && vault && account.toLowerCase() === vault.manager.toLowerCase());
  const capacityInfo = useMemo(() => {
    if (!vault) return null;
    return computeVaultCapacityRemaining(
      BigInt(vault.tradingKntq),
      BigInt(vault.totalShares),
      BigInt(vault.managerShares),
    );
  }, [vault]);

  const checkingWalletAllowance =
    walletReady &&
    onConfiguredChain &&
    vaultConfigured &&
    (!allowRead.loaded || !balRead.loaded);
  const depositBelowMin = depositWei > 0n && depositWei < ALPHA_VAULT_MIN_DEPOSIT_KNTQ;
  const depositExceedsBal = walletReady && onConfiguredChain && balRead.loaded && depositWei > balRead.value;
  const depositExceedsCap =
    capacityInfo !== null && capacityInfo.maxTvlKntq > 0n && depositWei > capacityInfo.remainingCapacityKntq;
  const needsApproval =
    walletReady &&
    onConfiguredChain &&
    vaultConfigured &&
    depositWei >= ALPHA_VAULT_MIN_DEPOSIT_KNTQ &&
    !depositExceedsBal &&
    allowRead.loaded &&
    allowRead.value < depositWei;

  const lockupRemainingSec =
    nowSeconds !== null && unlockRead.value > 0n ? Number(unlockRead.value) - nowSeconds : null;
  const sharesLocked = lockupRemainingSec !== null && lockupRemainingSec > 0;
  const redeemExceedsShares =
    walletReady && onConfiguredChain && sharesRead.loaded && redeemWei > sharesRead.value;

  const escapeUnlockAtSec =
    redeemReqAtRead.value > 0n
      ? Number(redeemReqAtRead.value) + ALPHA_VAULT_EMERGENCY_EXIT_SECONDS
      : null;
  const escapeRemainingSec =
    nowSeconds !== null && escapeUnlockAtSec !== null ? escapeUnlockAtSec - nowSeconds : null;
  const escapeReady =
    pendingRedeemRead.value > 0n &&
    escapeUnlockAtSec !== null &&
    nowSeconds !== null &&
    nowSeconds >= escapeUnlockAtSec;

  const isFlat = (vault?.openPositionsCount ?? positions.length) === 0 && positions.length === 0;
  const canSettleEpoch = isFlat && (pendingDepRead.value > 0n || pendingRedeemRead.value > 0n);

  const isApproving = isApproveWriting || approveReceipt.isLoading;
  const isActing = isActionWriting || actionReceipt.isLoading;
  const txBusy = isApproving || isActing;

  async function ensureWalletReady(): Promise<boolean> {
    if (!vaultConfigured) {
      setFeedback('Alpha Vault contracts are not configured for this network.');
      return false;
    }
    if (!walletReady) {
      setWalletOpen(true);
      return false;
    }
    if (!onConfiguredChain) {
      const switchErr = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
      if (switchErr) setFeedback(switchErr);
      return false;
    }
    return true;
  }

  async function handleApprove(): Promise<void> {
    if (submittingRef.current || txBusy || !needsApproval) return;
    clearTransientState();
    if (!(await ensureWalletReady())) return;
    submittingRef.current = true;
    try {
      await writeApproveAsync({
        address: KNTQ_ADDRESS,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [vaultAddress, depositWei],
      });
    } catch (error) {
      setFeedback(decodeAlphaVaultError(error, 'KNTQ approval failed.'));
    } finally {
      submittingRef.current = false;
    }
  }

  async function runVaultWrite(
    functionName:
      | 'requestDeposit'
      | 'cancelDeposit'
      | 'requestRedeem'
      | 'cancelRedeem'
      | 'claimRedeem'
      | 'claimManagerFees'
      | 'emergencyProRataRedeem'
      | 'settleEpoch'
      | 'resumeOperator',
    args: readonly unknown[] = [],
  ): Promise<void> {
    if (submittingRef.current || txBusy) return;
    clearTransientState();
    if (!(await ensureWalletReady())) return;
    submittingRef.current = true;
    try {
      await writeActionAsync({
        address: vaultAddress,
        abi: POUR_ALPHA_VAULT_ABI,
        functionName,
        args,
      } as never);
    } catch (error) {
      setFeedback(decodeAlphaVaultError(error, 'Vault transaction failed.'));
    } finally {
      submittingRef.current = false;
    }
  }

  if (detailQuery.isPending && !vault) {
    return (
      <div className="space-y-4" aria-label="Loading vault">
        <div className="h-32 animate-pulse rounded-2xl bg-[var(--sand)]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="h-80 animate-pulse rounded-2xl bg-[var(--sand)] lg:col-span-8" />
          <div className="h-80 animate-pulse rounded-2xl bg-[var(--sand)] lg:col-span-4" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError && !vault) {
    return (
      <div role="alert" className="pour-card p-8 text-center text-sm text-[var(--ink2)]">
        Vault telemetry is unavailable right now.
      </div>
    );
  }

  if (!vault) {
    return (
      <div className="pour-card p-10 text-center">
        <h1 className="font-display text-2xl font-bold text-[var(--ink)]">Vault not found</h1>
        <p className="mt-2 text-xs text-[var(--ink2)]">
          No indexed Alpha Vault exists at {shortenAddress(vaultAddress)}.
        </p>
        <Link href="/vaults" className="pour-btn pour-btn-solid pour-btn-sm mt-5">
          Back to Vaults
        </Link>
      </div>
    );
  }

  // Equity Curve math (NAV normalized to 1.0000 baseline)
  const curvePoints =
    snapshots.length >= 2
      ? snapshots
      : [
          {
            timestamp: vault.createdAt,
            blockNumber: 0,
            epochId: 0,
            navPerShare: '1000000000000000000',
            tradingKntq: vault.managerSeedKntq,
            totalOpenCostBasisKntq: '0',
            tvlKntq: vault.managerSeedKntq,
          },
          {
            timestamp: vault.updatedAt,
            blockNumber: 0,
            epochId: vault.epochId,
            navPerShare: vault.navPerShare,
            tradingKntq: vault.tradingKntq,
            totalOpenCostBasisKntq: vault.totalOpenCostBasisKntq,
            tvlKntq: vault.tvlKntq,
          },
        ];

  const navFloats = curvePoints.map((s) => Number.parseFloat(formatUnits(BigInt(s.navPerShare), 18)));
  const minNav = Math.min(1.0, ...navFloats) * 0.96;
  const maxNav = Math.max(1.0, ...navFloats) * 1.04;
  const navSpan = maxNav - minNav || 0.1;
  const svgW = 640;
  const svgH = 210;
  const padX = 24;
  const padY = 18;
  const plotW = svgW - padX * 2;
  const plotH = svgH - padY * 2 - 18;
  const yForNav = (nav: number): number => padY + plotH - ((nav - minNav) / navSpan) * plotH;
  const xForIdx = (idx: number): number =>
    padX + (curvePoints.length > 1 ? (idx / (curvePoints.length - 1)) * plotW : plotW / 2);

  const polylinePts = curvePoints
    .map((_, idx) => `${xForIdx(idx).toFixed(1)},${yForNav(navFloats[idx] ?? 1).toFixed(1)}`)
    .join(' ');
  const areaPts = `${padX},${(padY + plotH).toFixed(1)} ${polylinePts} ${(padX + plotW).toFixed(1)},${(padY + plotH).toFixed(1)}`;
  const baselineY = yForNav(1.0);
  const activeSnapIdx = hoverIdx !== null && hoverIdx < curvePoints.length ? hoverIdx : curvePoints.length - 1;
  const activeSnap = curvePoints[activeSnapIdx]!;
  const activeNav = navFloats[activeSnapIdx] ?? 1;
  const activeRoiBps = Math.round((activeNav - 1) * 10_000);

  // Portfolio allocation segments
  const tvlWei = BigInt(vault.tvlKntq);
  const idleWei = BigInt(vault.tradingKntq);
  const idlePct = tvlWei > 0n ? Math.min(100, Number((idleWei * 1000n) / tvlWei) / 10) : 100;
  const allocSegments = [
    { key: 'kntq-idle', label: 'KNTQ Idle', pct: idlePct, color: '#F0A81C' },
    ...positions.map((pos, idx) => ({
      key: pos.token,
      label: `$${pos.symbol}`,
      pct: Math.min(100, pos.weightBps / 100),
      color: SEGMENT_COLORS[(idx + 1) % SEGMENT_COLORS.length]!,
    })),
  ];

  // Live intraday drawdown gauge computed from on-chain day-start equity vs current book equity
  const ddLimitPct = vault.dailyDrawdownLimitBps / 100;
  const riskLoaded =
    dayStartEquityRead.loaded &&
    onChainTradingKntqRead.loaded &&
    onChainCostBasisRead.loaded &&
    lastDrawdownDayRead.loaded &&
    nowSeconds !== null;
  const utcDay = nowSeconds !== null ? BigInt(Math.floor(nowSeconds / 86_400)) : 0n;
  const bookEquity = onChainTradingKntqRead.value + onChainCostBasisRead.value;
  const intradayDdBps =
    riskLoaded &&
    lastDrawdownDayRead.value === utcDay &&
    dayStartEquityRead.value > 0n &&
    dayStartEquityRead.value > bookEquity
      ? Number(((dayStartEquityRead.value - bookEquity) * 10_000n) / dayStartEquityRead.value)
      : 0;
  const currentDdPct = Math.max(0, intradayDdBps / 100);
  const ddFillPct = riskLoaded && ddLimitPct > 0 ? Math.min(100, (currentDdPct / ddLimitPct) * 100) : 0;
  const ddDanger = vault.operatorPaused || (riskLoaded && ddFillPct >= 80);

  return (
    <>
      <div className="space-y-6">
        <Link
          href="/vaults"
          className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[var(--ink2)] no-underline hover:text-[var(--ink)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to Humans vs AI Agents</span>
        </Link>

        {/* Header Strip & KPI Bar */}
        <section className="pour-card-lg space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl font-black text-[var(--ink)] sm:text-3xl">
                  {vault.name}
                </h1>
                {vault.isAiAgent ? (
                  <span className="rounded border border-[var(--gold)]/55 bg-[color-mix(in_srgb,var(--gold)_15%,transparent)] px-2 py-0.5 font-mono text-[11px] font-extrabold text-[var(--pour-accent-text)]">
                    AI
                  </span>
                ) : (
                  <span className="rounded border border-[var(--line)] bg-[var(--sand)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--ink2)]">
                    HUM
                  </span>
                )}
                {vault.operatorPaused ? (
                  <span className="rounded border border-[var(--down)]/45 bg-[color-mix(in_srgb,var(--down)_12%,transparent)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--down)]">
                    Circuit Breaker Paused
                  </span>
                ) : isFlat ? (
                  <span className="rounded border border-[var(--up)]/40 bg-[color-mix(in_srgb,var(--up)_12%,transparent)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--up)]">
                    Flat &middot; Ready to Settle
                  </span>
                ) : (
                  <span className="rounded border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_12%,transparent)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--pour-accent-text)]">
                    Live
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--ink2)]">
                <span className="inline-flex items-center gap-1.5 font-mono">
                  Manager: <CopyAddress address={vault.manager} />
                </span>
                <span className="inline-flex items-center gap-1.5 font-mono">
                  Operator: <CopyAddress address={vault.operator} />
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-[11px] text-[var(--ink2)]">
              Perf Fee: <strong className="text-[var(--ink)]">15% Mgr / 5% $POUR Burn</strong>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <div className="pour-stat border border-[var(--line)]">
              <span>TVL (KNTQ)</span>
              <b className="font-mono text-xl tabular-nums">{formatKntq(vault.tvlKntq, 0)}</b>
            </div>
            <div className="pour-stat border border-[var(--line)]">
              <span>7d ROI</span>
              <b
                className={`font-mono text-xl tabular-nums ${
                  vault.roi7dBps >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                }`}
              >
                {formatSignedBps(vault.roi7dBps)}
              </b>
            </div>
            <div className="pour-stat border border-[var(--line)]">
              <span>NAV / Share (vs HWM)</span>
              <b className="font-mono text-lg tabular-nums">
                {Number.parseFloat(formatUnits(BigInt(vault.navPerShare), 18)).toFixed(4)}
                <span className="ml-1.5 text-xs font-normal text-[var(--ink2)]">
                  / {Number.parseFloat(formatUnits(BigInt(vault.highWaterMarkNavPerShare), 18)).toFixed(4)}
                </span>
              </b>
            </div>
            <div className="pour-stat border border-[var(--line)]">
              <span>All-Time Max DD</span>
              <b className="font-mono text-xl tabular-nums text-[var(--down)]">
                -{(vault.maxDrawdownBps / 100).toFixed(2)}%
              </b>
            </div>
            <div className="pour-stat border border-[var(--line)] col-span-2 sm:col-span-1">
              <span>10× Capacity Left</span>
              <b className="font-mono text-xl tabular-nums text-[var(--pour-accent-text)]">
                {capacityInfo ? `${formatKntq(capacityInfo.remainingCapacityKntq, 0)} KNTQ` : '--'}
              </b>
            </div>
          </div>
        </section>

        {/* Main Grid */}
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
          {/* Left Column (8 cols): Equity Curve + Guardrails + Operator Swaps */}
          <div className="space-y-5 lg:col-span-8 min-w-0">
            {/* Equity Curve SVG */}
            <section className="pour-card space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                <span className="font-bold text-[var(--pour-accent-text)]">
                  &mdash; Vault NAV (KNTQ) vs --- Hold KNTQ (1.0000)
                </span>
                <span className="tabular-nums text-[var(--ink2)]">
                  NAV <strong className="text-[var(--ink)]">{activeNav.toFixed(4)}</strong> &middot;
                  TVL {formatKntq(activeSnap.tvlKntq, 0)} KNTQ &middot;{' '}
                  <strong className={activeRoiBps >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'}>
                    {formatSignedBps(activeRoiBps)}
                  </strong>
                </span>
              </div>

              <svg
                data-testid="vault-equity-curve"
                viewBox={`0 0 ${svgW} ${svgH}`}
                className="block h-auto w-full cursor-crosshair select-none"
                onMouseMove={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  const relX = ((event.clientX - rect.left) / rect.width) * svgW;
                  const frac = Math.max(0, Math.min(1, (relX - padX) / plotW));
                  const idx = Math.round(frac * (curvePoints.length - 1));
                  setHoverIdx(idx);
                }}
                onMouseLeave={() => setHoverIdx(null)}
                role="img"
                aria-label="Vault NAV equity curve versus holding KNTQ"
              >
                <defs>
                  <linearGradient id="vaultEqGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#F0A81C" stopOpacity="0.25" />
                    <stop offset="100%" stopColor="#F0A81C" stopOpacity="0.02" />
                  </linearGradient>
                </defs>

                <line
                  x1={padX}
                  y1={baselineY}
                  x2={svgW - padX}
                  y2={baselineY}
                  stroke="var(--ink2)"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                  strokeOpacity="0.55"
                />
                <polygon points={areaPts} fill="url(#vaultEqGrad)" />
                <polyline
                  points={polylinePts}
                  fill="none"
                  stroke="#F0A81C"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <line
                  x1={xForIdx(activeSnapIdx)}
                  y1={padY}
                  x2={xForIdx(activeSnapIdx)}
                  y2={padY + plotH}
                  stroke="var(--ink)"
                  strokeOpacity="0.2"
                  strokeDasharray="3 3"
                />
                <circle
                  cx={xForIdx(activeSnapIdx)}
                  cy={yForNav(activeNav)}
                  r="4.5"
                  fill="#F0A81C"
                />
                <text x={padX} y={svgH - 6} fontSize="11" fontFamily="monospace" fill="var(--ink2)">
                  Hold KNTQ (1.0000)
                </text>
                <text
                  x={svgW - padX}
                  y={svgH - 6}
                  textAnchor="end"
                  fontSize="11"
                  fontFamily="monospace"
                  fill="#D99116"
                >
                  {formatSignedBps(vault.roiBps)} total ROI
                </text>
              </svg>
            </section>

            {/* On-Chain Guardrails & Risk Telemetry */}
            <section className="pour-card space-y-5 p-4 sm:p-5">
              {/* Segmented Allocation Bar */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                  <span className="font-bold text-[var(--ink)]">
                    LIVE ALLOCATION (&le; {(vault.maxTokenWeightBps / 100).toFixed(0)}% / TOKEN ·{' '}
                    {positions.length}/{ALPHA_VAULT_MAX_OPEN_POSITIONS} SLOTS)
                  </span>
                  <span className="font-semibold text-[var(--pour-accent-text)]">
                    {idlePct.toFixed(1)}% KNTQ Idle
                  </span>
                </div>

                <div
                  data-testid="vault-allocation-bar"
                  className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full border border-[var(--line)] bg-[var(--paper)] p-0.5"
                >
                  {allocSegments.map((seg) => (
                    <div
                      key={seg.key}
                      className="h-full first:rounded-l-full last:rounded-r-full"
                      style={{
                        width: `${Math.max(seg.pct, 0)}%`,
                        backgroundColor: seg.color,
                      }}
                      title={`${seg.label}: ${seg.pct.toFixed(1)}%`}
                    />
                  ))}
                </div>

                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--ink2)]">
                  {allocSegments.map((seg) => (
                    <span key={seg.key} className="inline-flex items-center gap-1.5">
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: seg.color }}
                        aria-hidden="true"
                      />
                      <span>
                        {seg.label} {seg.pct.toFixed(1)}%
                      </span>
                    </span>
                  ))}
                </div>
              </div>

              {/* Daily Drawdown Circuit Breaker Gauge */}
              <div
                data-testid="vault-drawdown-gauge"
                className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular-nums">
                  <span className="font-bold text-[var(--ink)]">DAILY DRAWDOWN CIRCUIT BREAKER</span>
                  <span
                    data-testid="vault-drawdown-value"
                    className={`font-bold ${
                      ddDanger
                        ? 'text-[var(--down)]'
                        : riskLoaded
                          ? 'text-[var(--up)]'
                          : 'text-[var(--ink2)]'
                    }`}
                  >
                    {riskLoaded
                      ? `${currentDdPct > 0 ? '-' : ''}${currentDdPct.toFixed(1)}% / -${ddLimitPct.toFixed(1)}% LIMIT`
                      : `-- / -${ddLimitPct.toFixed(1)}% LIMIT`}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--sand)]">
                  <div
                    className={`h-full rounded-full transition-all ${
                      ddDanger ? 'bg-[var(--down)]' : 'bg-[var(--up)]'
                    }`}
                    style={{ width: `${ddFillPct}%` }}
                  />
                </div>

                {vault.operatorPaused && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--down)]/40 bg-[color-mix(in_srgb,var(--down)_12%,var(--raise))] px-3 py-2 text-xs font-semibold text-[var(--down)]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Daily drawdown breaker tripped. Operator trading is paused.</span>
                    </span>
                    {isManager && (
                      <button
                        type="button"
                        disabled={!vaultConfigured || txBusy}
                        onClick={() => {
                          void runVaultWrite('resumeOperator');
                        }}
                        className="pour-btn pour-btn-solid pour-btn-sm text-xs disabled:opacity-50"
                      >
                        Resume Operator
                      </button>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-1.5 pt-1 font-mono text-[11px] text-[var(--ink2)] sm:grid-cols-2">
                  <span>&#10003; KNTQ-only Pour pools</span>
                  <span>&#10003; Anti-self-rug verified</span>
                  <span>&#10003; 24h lockup &middot; 48h Pro-Rata Escape</span>
                  <span>&#10003; Zero admin sweep</span>
                </div>
              </div>
            </section>

            {/* Live Scoped Operator Swaps Tape */}
            <section data-testid="vault-trades-tape" className="pour-card overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3 font-mono text-xs">
                <span className="font-bold text-[var(--ink)]">LIVE SCOPED OPERATOR SWAPS</span>
                <span className="text-[var(--ink2)]">{trades.length} recent</span>
              </div>
              {trades.length === 0 ? (
                <p className="p-6 text-center text-xs text-[var(--ink2)]">
                  No operator swaps executed yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-[var(--line)] text-[var(--ink2)]">
                        <th className="px-4 py-2 font-medium">SIDE</th>
                        <th className="px-3 py-2 font-medium">TOKEN</th>
                        <th className="px-3 py-2 text-right font-medium">IN</th>
                        <th className="px-3 py-2 text-right font-medium">OUT</th>
                        <th className="px-3 py-2 text-right font-medium">LIQUID KNTQ</th>
                        <th className="px-4 py-2 text-right font-medium">TX</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--line)]/60">
                      {trades.slice(0, 20).map((trade) => (
                        <tr key={trade.id}>
                          <td className="px-4 py-2.5">
                            <span
                              className={`font-bold ${
                                trade.isBuy ? 'text-[var(--up)]' : 'text-[var(--down)]'
                              }`}
                            >
                              {trade.isBuy ? 'BUY' : 'SELL'}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 font-semibold text-[var(--ink)]">
                            ${trade.symbol}
                          </td>
                          <td className="px-3 py-2.5 text-right text-[var(--ink2)]">
                            {formatKntq(trade.amountIn, 2)} {trade.isBuy ? 'KNTQ' : `$${trade.symbol}`}
                          </td>
                          <td className="px-3 py-2.5 text-right text-[var(--ink2)]">
                            {formatKntq(trade.amountOut, 2)} {trade.isBuy ? `$${trade.symbol}` : 'KNTQ'}
                          </td>
                          <td className="px-3 py-2.5 text-right text-[var(--ink)]">
                            {formatKntq(trade.tradingKntqAfter, 0)} KNTQ
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <a
                              href={getExplorerTxUrl(trade.txHash, webConfig.chainId)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[var(--ink2)] underline hover:text-[var(--ink)]"
                            >
                              <span>Tx</span>
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {/* Right Column (4 cols): Deposit / Redeem / Escape Hatch Action Panel */}
          <aside className="pour-card space-y-4 p-4 sm:p-5 lg:col-span-4 min-w-0">
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-1 text-xs font-bold">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'deposit'}
                onClick={() => {
                  clearTransientState();
                  setActiveTab('deposit');
                }}
                className={`cursor-pointer rounded-lg py-2 transition-colors ${
                  activeTab === 'deposit'
                    ? 'bg-[var(--ink)] text-[var(--paper)]'
                    : 'text-[var(--ink2)] hover:text-[var(--ink)]'
                }`}
              >
                Deposit
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'redeem'}
                onClick={() => {
                  clearTransientState();
                  setActiveTab('redeem');
                }}
                className={`cursor-pointer rounded-lg py-2 transition-colors ${
                  activeTab === 'redeem'
                    ? 'bg-[var(--ink)] text-[var(--paper)]'
                    : 'text-[var(--ink2)] hover:text-[var(--ink)]'
                }`}
              >
                Redeem
              </button>
            </div>

            {activeTab === 'deposit' ? (
              <div className="space-y-3">
                <div className="pour-inp">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="vault-deposit-input">Deposit Amount (KNTQ)</label>
                    <span className="font-mono text-[10px] tabular-nums text-[var(--ink2)]">
                      {walletReady && balRead.loaded ? `Bal: ${formatKntq(balRead.value, 2)}` : 'Min 10 KNTQ'}
                    </span>
                  </div>
                  <input
                    id="vault-deposit-input"
                    aria-label="Deposit Amount (KNTQ)"
                    type="text"
                    inputMode="decimal"
                    value={depositInput}
                    onChange={(event) => {
                      clearTransientState();
                      setDepositInput(event.target.value);
                    }}
                    placeholder="100"
                  />
                </div>

                {depositBelowMin && (
                  <p role="alert" className="text-xs font-semibold text-[var(--down)]">
                    Minimum deposit is 10 KNTQ.
                  </p>
                )}
                {depositExceedsBal && (
                  <p role="alert" className="text-xs font-semibold text-[var(--down)]">
                    Insufficient KNTQ balance.
                  </p>
                )}
                {depositExceedsCap && !depositExceedsBal && (
                  <p className="rounded-lg border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_10%,var(--paper))] px-3 py-2 text-xs text-[var(--pour-accent-text)]">
                    Vault is near its 10× manager capacity cap (
                    {capacityInfo ? formatKntq(capacityInfo.remainingCapacityKntq, 0) : '0'} KNTQ
                    remaining). Excess deposits stay queued until the manager adds seed capital.
                  </p>
                )}

                {needsApproval && (
                  <button
                    type="button"
                    disabled={txBusy}
                    onClick={() => {
                      void handleApprove();
                    }}
                    className="pour-btn pour-btn-sm w-full disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                    <span>{isApproving ? 'Approving KNTQ...' : 'Approve KNTQ'}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={
                    !vaultConfigured ||
                    isSwitchingChain ||
                    (walletReady &&
                      onConfiguredChain &&
                      (txBusy ||
                        checkingWalletAllowance ||
                        depositWei < ALPHA_VAULT_MIN_DEPOSIT_KNTQ ||
                        depositExceedsBal ||
                        needsApproval))
                  }
                  onClick={() => {
                    void runVaultWrite('requestDeposit', [depositWei]);
                  }}
                  className="pour-btn pour-btn-solid w-full disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span>
                    {!walletReady
                      ? 'Connect wallet to deposit'
                      : !onConfiguredChain
                        ? isSwitchingChain
                          ? 'Check your wallet...'
                          : 'Switch to Elysium'
                        : checkingWalletAllowance
                          ? 'Checking KNTQ allowance...'
                          : isActing
                            ? 'Submitting...'
                            : 'Request Deposit'}
                  </span>
                </button>

                {pendingDepRead.value > 0n && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-xs">
                    <div className="flex justify-between font-mono">
                      <span className="text-[var(--ink2)]">Pending Deposit</span>
                      <strong className="text-[var(--ink)]">
                        {formatKntq(pendingDepRead.value, 2)} KNTQ
                      </strong>
                    </div>
                    <button
                      type="button"
                      disabled={!vaultConfigured || txBusy}
                      onClick={() => {
                        void runVaultWrite('cancelDeposit');
                      }}
                      className="pour-btn pour-btn-sm w-full text-xs disabled:opacity-50"
                    >
                      Cancel Pending Deposit
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="pour-inp">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="vault-redeem-input">Shares to Redeem</label>
                    <span className="font-mono text-[10px] tabular-nums text-[var(--ink2)]">
                      {walletReady && sharesRead.loaded
                        ? `Bal: ${formatKntq(sharesRead.value, 4)}`
                        : 'Shares'}
                    </span>
                  </div>
                  <input
                    id="vault-redeem-input"
                    aria-label="Shares to Redeem"
                    type="text"
                    inputMode="decimal"
                    value={redeemInput}
                    onChange={(event) => {
                      clearTransientState();
                      setExactRedeemWei(null);
                      setRedeemInput(event.target.value);
                    }}
                    placeholder="0.0"
                  />
                  <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                    {[25, 50, 75, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        disabled={!walletReady || sharesRead.value <= 0n}
                        onClick={() => {
                          clearTransientState();
                          const amt =
                            pct === 100 ? sharesRead.value : (sharesRead.value * BigInt(pct)) / 100n;
                          setExactRedeemWei(amt);
                          setRedeemInput(formatEditableKntq(amt));
                        }}
                        className="cursor-pointer rounded-full border border-[var(--line)] bg-[var(--paper)] py-1 font-mono text-[11px] font-bold text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {pct === 100 ? 'MAX' : `${pct}%`}
                      </button>
                    ))}
                  </div>
                </div>

                {sharesLocked && (
                  <p className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-2 font-mono text-[11px] text-[var(--ink2)]">
                    24h lockup active. Unlocks in {formatCountdown(lockupRemainingSec)}.
                  </p>
                )}
                {isManager && (
                  <p className="rounded-lg border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_10%,var(--paper))] px-3 py-2 text-[11px] text-[var(--pour-accent-text)]">
                    Manager floor: retain at least 10% of vault TVL as skin-in-the-game.
                  </p>
                )}
                {redeemExceedsShares && (
                  <p role="alert" className="text-xs font-semibold text-[var(--down)]">
                    Exceeds your available vault shares.
                  </p>
                )}

                <button
                  type="button"
                  disabled={
                    !vaultConfigured ||
                    isSwitchingChain ||
                    (walletReady &&
                      onConfiguredChain &&
                      (txBusy || redeemWei <= 0n || redeemExceedsShares || sharesLocked))
                  }
                  onClick={() => {
                    void runVaultWrite('requestRedeem', [redeemWei]);
                  }}
                  className="pour-btn pour-btn-solid w-full disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span>
                    {!walletReady
                      ? 'Connect wallet to redeem'
                      : !onConfiguredChain
                        ? 'Switch to Elysium'
                        : isActing
                          ? 'Submitting...'
                          : 'Request Redeem'}
                  </span>
                </button>

                {pendingRedeemRead.value > 0n && (
                  <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--paper)] p-3 text-xs">
                    <div className="flex justify-between font-mono">
                      <span className="text-[var(--ink2)]">Pending Redeem</span>
                      <strong className="text-[var(--ink)]">
                        {formatKntq(pendingRedeemRead.value, 4)} sh
                      </strong>
                    </div>
                    <button
                      type="button"
                      disabled={!vaultConfigured || txBusy}
                      onClick={() => {
                        void runVaultWrite('cancelRedeem');
                      }}
                      className="pour-btn pour-btn-sm w-full text-xs disabled:opacity-50"
                    >
                      Cancel Pending Redeem
                    </button>
                  </div>
                )}

                {claimableRead.value > 0n && (
                  <button
                    type="button"
                    disabled={!vaultConfigured || txBusy}
                    onClick={() => {
                      void runVaultWrite('claimRedeem');
                    }}
                    className="pour-btn pour-btn-solid pour-btn-sm w-full text-xs disabled:opacity-50"
                  >
                    Claim Settled KNTQ ({formatKntq(claimableRead.value, 2)})
                  </button>
                )}

                {isManager && mgrFeeRead.value > 0n && (
                  <button
                    type="button"
                    disabled={!vaultConfigured || txBusy}
                    onClick={() => {
                      void runVaultWrite('claimManagerFees');
                    }}
                    className="pour-btn pour-btn-sm w-full text-xs disabled:opacity-50"
                  >
                    Claim Performance Fees ({formatKntq(mgrFeeRead.value, 2)} KNTQ)
                  </button>
                )}
              </div>
            )}

            {/* 48h Permissionless Emergency Pro-Rata Exit Banner */}
            {pendingRedeemRead.value > 0n && (
              <div
                data-testid="emergency-exit-banner"
                className={`space-y-2 rounded-xl border p-3 text-xs ${
                  escapeReady
                    ? 'border-[var(--down)]/50 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))]'
                    : 'border-[var(--line)] bg-[var(--paper)]'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-bold text-[var(--ink)]">48h Escape Hatch</span>
                  <span className={escapeReady ? 'font-bold text-[var(--down)]' : 'text-[var(--ink2)]'}>
                    {escapeReady ? 'Unlocked' : formatCountdown(escapeRemainingSec)}
                  </span>
                </div>
                {escapeReady ? (
                  <button
                    type="button"
                    disabled={!vaultConfigured || txBusy}
                    onClick={() => {
                      void runVaultWrite('emergencyProRataRedeem');
                    }}
                    className="pour-btn pour-btn-solid pour-btn-sm w-full bg-[var(--down)] border-[var(--down)] text-white disabled:opacity-50"
                  >
                    Emergency Pro-Rata Exit
                  </button>
                ) : (
                  <p className="text-[11px] text-[var(--ink2)]">
                    If the vault stays un-settled for 48 hours, you can slice out your pro-rata
                    KNTQ and tokens directly on-chain.
                  </p>
                )}
              </div>
            )}

            {/* Permissionless Settle Epoch CTA */}
            {canSettleEpoch && (
              <button
                type="button"
                disabled={!vaultConfigured || txBusy}
                onClick={() => {
                  void runVaultWrite('settleEpoch');
                }}
                className="pour-btn pour-btn-sm w-full text-xs disabled:opacity-50"
              >
                Settle Epoch
              </button>
            )}

            {/* Errors & Transaction Receipt Status */}
            {feedback && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
              >
                {feedback}
              </div>
            )}

            {approveTxHash &&
              (approveFailed ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{approveReceipt.error?.message ?? 'KNTQ approval reverted on-chain.'}</span>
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
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{approveConfirmed ? 'KNTQ approved!' : 'Approving KNTQ...'}</span>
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

            {actionTxHash &&
              (actionFailed ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{actionReceipt.error?.message ?? 'Vault transaction reverted on-chain.'}</span>
                  </span>
                  <a
                    href={getExplorerTxUrl(actionTxHash, webConfig.chainId)}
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
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--up)]/30 bg-[color-mix(in_srgb,var(--up)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {actionConfirmed ? 'Transaction confirmed!' : 'Confirming transaction...'}
                    </span>
                  </span>
                  <a
                    href={getExplorerTxUrl(actionTxHash, webConfig.chainId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              ))}
          </aside>
        </div>
      </div>

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
