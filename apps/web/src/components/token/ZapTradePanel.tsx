'use client';

import {
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  LAUNCH_HOOK_ABI,
  POOL_MANAGER_ABI,
  SNIPER_DECAY_DURATION,
  ZAP_ROUTER_ABI,
  computeEffectiveFeeBps,
} from '@pour/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownUp,
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type Address,
  type Hex,
  formatUnits,
  getAddress,
  parseEther,
  parseUnits,
  zeroAddress,
} from 'viem';
import {
  useAccount,
  useChainId,
  useReadContract,
  useWaitForTransactionReceipt,
  useWriteContract,
} from 'wagmi';
import { WalletModal } from '@/components/layout/WalletModal';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useReferral } from '@/hooks/useReferral';
import { fetchStats } from '@/lib/api';
import { getWebConfig } from '@/lib/config';
import { formatBps, formatTokenAmount, formatUsd, shortenAddress } from '@/lib/format';
import { EXPLORER_BASE } from '@/lib/launch';
import {
  type V4PoolKey,
  applySlippageMinOut,
  computeV4PoolStateSlot,
  decodeV4SqrtPriceX96,
  deriveHypeUsdPrice,
  derivePoolKey,
  estimateBuyMemeOut,
  estimateSellQuoteOut,
  getAssetDecimals,
  quoteFromSqrtPriceX96,
  resolveV3FeeTier,
} from '@/lib/pool';
import { getPreviewStats } from '@/lib/previewData';
import type { TokenSummary } from '@/lib/schemas';

const HYPE_PRESETS = ['0.1', '0.5', '1', '5'] as const;
const SELL_PERCENT_PRESETS = [25, 50, 75, 100] as const;
const SLIPPAGE_PRESETS = [
  { label: '0.5%', bps: 50 },
  { label: '1%', bps: 100 },
  { label: '2%', bps: 200 },
  { label: '5%', bps: 500 },
] as const;

export interface ZapTradePanelProps {
  readonly token: TokenSummary;
  readonly className?: string;
}

/** 1-Click HYPE Zap Buy/Sell panel with PoolKey derivation, keepQuote, ERC-20 approval, and mobile quick-trade dock. */
export function ZapTradePanel({ token, className = '' }: ZapTradePanelProps) {
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: accountChainId } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const { referrer, effectiveReferrer } = useReferral();

  const [walletOpen, setWalletOpen] = useState(false);

  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [buyAmountInput, setBuyAmountInput] = useState('0.5');
  const [sellAmountInput, setSellAmountInput] = useState('');
  const [slippageBps, setSlippageBps] = useState(100);
  const [keepQuote, setKeepQuote] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
  const amountInputRef = useRef<HTMLInputElement | null>(null);

  const { data: statsResult } = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: fetchStats,
    placeholderData: () => ({ data: getPreviewStats(), isPreview: true }),
  });
  const hypeUsdPrice = deriveHypeUsdPrice(statsResult?.data);

  const decayEndSeconds = token.launchedAt + Number(SNIPER_DECAY_DURATION);

  useEffect(() => {
    if (!mounted) {
      setNowSeconds(null);
      return;
    }
    const updateClock = (): number => {
      const current = Math.floor(Date.now() / 1000);
      setNowSeconds(current);
      return current;
    };
    const initial = updateClock();
    if (!token.antiSniperEnabled || initial >= decayEndSeconds) {
      return;
    }
    const timer = setInterval(() => {
      const current = updateClock();
      if (current >= decayEndSeconds) {
        clearInterval(timer);
      }
    }, 1_000);
    return () => {
      clearInterval(timer);
    };
  }, [decayEndSeconds, mounted, token.antiSniperEnabled]);

  const webConfig = getWebConfig();
  const zapRouterAddress = webConfig.contracts.zapRouter;
  const launchHookAddress = webConfig.contracts.launchHook;
  const contractsReady =
    webConfig.contractsConfigured &&
    zapRouterAddress !== zeroAddress &&
    launchHookAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const tokenAddress = getAddress(token.address);
  const quoteAddress = getAddress(token.quoteAsset);
  const isNativeQuote = quoteAddress === zeroAddress;
  const quoteMeta = resolveAssetMeta(quoteAddress);
  const quoteDecimals = getAssetDecimals(quoteAddress);
  const sellOutputDecimals = keepQuote && !isNativeQuote ? quoteDecimals : 18;
  const sellOutputSymbol = keepQuote && !isNativeQuote ? quoteMeta.symbol : 'HYPE';
  const sellMaxFractionDigits =
    sellOutputDecimals === 6 ? 2 : sellOutputDecimals === 8 ? 6 : 4;

  const derivedPool = useMemo(
    () =>
      derivePoolKey({
        tokenAddress,
        quoteAsset: quoteAddress,
        launchHook:
          launchHookAddress !== zeroAddress
            ? launchHookAddress
            : getAddress('0x5555000000000000000000000000000000000001'),
      }),
    [launchHookAddress, quoteAddress, tokenAddress],
  );

  const poolId = token.poolId as Hex;

  const { data: onChainPoolKeyData } = useReadContract({
    address: launchHookAddress,
    abi: LAUNCH_HOOK_ABI,
    functionName: 'poolKeys',
    args: [poolId],
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady,
    },
  });

  const { data: slot0WordData, refetch: refetchSlot0 } = useReadContract({
    address: ELYSIUM_ADDRESSES.PoolManager,
    abi: POOL_MANAGER_ABI,
    functionName: 'extsload',
    args: [computeV4PoolStateSlot(poolId)] as const,
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && contractsReady,
    },
  });

  const { data: tokenBalanceData, refetch: refetchBalance } = useReadContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && isConnected && Boolean(address) && contractsReady,
    },
  });

  const { data: allowanceData, refetch: refetchAllowance } = useReadContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: 'allowance',
    args: address && zapRouterAddress !== zeroAddress ? [address, zapRouterAddress] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: mounted && isConnected && Boolean(address) && contractsReady && side === 'sell',
    },
  });

  const {
    writeContractAsync: writeApproveAsync,
    data: approveTxHash,
    isPending: isApproveWriting,
  } = useWriteContract();
  const {
    isLoading: isApproveConfirming,
    isSuccess: isApproveConfirmed,
  } = useWaitForTransactionReceipt({
    hash: approveTxHash,
  });

  useEffect(() => {
    if (isApproveConfirmed) {
      void refetchAllowance();
    }
  }, [isApproveConfirmed, refetchAllowance]);

  const {
    writeContractAsync: writeSwapAsync,
    data: swapTxHash,
    isPending: isWriting,
  } = useWriteContract();
  const { isLoading: isConfirming, isSuccess: isConfirmed } = useWaitForTransactionReceipt({
    hash: swapTxHash,
  });

  useEffect(() => {
    if (isConfirmed) {
      void refetchBalance();
      void refetchAllowance();
      void refetchSlot0();
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(tokenAddress) });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenCandlesAll(tokenAddress) });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.arenaAll() });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
    }
  }, [isConfirmed, queryClient, refetchAllowance, refetchBalance, refetchSlot0, tokenAddress]);

  const resolvedPoolKey: V4PoolKey = useMemo(() => {
    if (Array.isArray(onChainPoolKeyData) && onChainPoolKeyData.length === 5) {
      const c0 = onChainPoolKeyData[0];
      const c1 = onChainPoolKeyData[1];
      const fee = onChainPoolKeyData[2];
      const tickSpacing = onChainPoolKeyData[3];
      const hooks = onChainPoolKeyData[4];
      if (typeof hooks === 'string' && getAddress(hooks) !== zeroAddress) {
        return {
          currency0: getAddress(c0 as Address),
          currency1: getAddress(c1 as Address),
          fee: Number(fee),
          tickSpacing: Number(tickSpacing),
          hooks: getAddress(hooks as Address),
        };
      }
    }
    return derivedPool.poolKey;
  }, [derivedPool.poolKey, onChainPoolKeyData]);

  const slot0Raw: unknown = slot0WordData;
  const liveSqrtPriceX96 =
    typeof slot0Raw === 'string' && slot0Raw.startsWith('0x')
      ? decodeV4SqrtPriceX96(slot0Raw as Hex)
      : 0n;

  const tokenBalanceWei = typeof tokenBalanceData === 'bigint' ? tokenBalanceData : 0n;
  const currentAllowanceWei = typeof allowanceData === 'bigint' ? allowanceData : 0n;
  const v3FeeTier = resolveV3FeeTier(quoteAddress);

  const hypeInWei = useMemo(() => {
    const trimmed = buyAmountInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseEther(trimmed);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [buyAmountInput]);

  const memeSellWei = useMemo(() => {
    const trimmed = sellAmountInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseUnits(trimmed, 18);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [sellAmountInput]);

  const effectiveBuyFeeBps = useMemo(() => {
    if (!mounted || nowSeconds === null) {
      return BigInt(token.totalFeeBps);
    }
    return computeEffectiveFeeBps({
      baseFeeBps: BigInt(token.totalFeeBps),
      antiSniperEnabled: token.antiSniperEnabled,
      isBuyingMeme: true,
      launchedAt: BigInt(token.launchedAt),
      timestamp: BigInt(nowSeconds),
    });
  }, [
    mounted,
    nowSeconds,
    token.antiSniperEnabled,
    token.launchedAt,
    token.totalFeeBps,
  ]);

  const isAntiSniperActive = effectiveBuyFeeBps > BigInt(token.totalFeeBps);
  const sniperRemainingSeconds =
    isAntiSniperActive && nowSeconds !== null ? Math.max(0, decayEndSeconds - nowSeconds) : 0;
  const sniperCountdownMmSs = `${String(Math.floor(sniperRemainingSeconds / 60)).padStart(2, '0')}:${String(sniperRemainingSeconds % 60).padStart(2, '0')}`;

  const computeBuyMemeEstimate = useCallback(
    (feeBps: bigint): bigint => {
      if (hypeInWei <= 0n) return 0n;
      if (isNativeQuote && liveSqrtPriceX96 > 0n) {
        return quoteFromSqrtPriceX96({
          amountIn: hypeInWei,
          sqrtPriceX96: liveSqrtPriceX96,
          zeroForOne: !derivedPool.tokenIsCurrency0,
          feeBps,
        });
      }
      return estimateBuyMemeOut({
        hypeInWei,
        priceUsd: token.priceUsd,
        hypeUsd: hypeUsdPrice,
        feeBps: Number(feeBps),
      });
    },
    [
      derivedPool.tokenIsCurrency0,
      hypeInWei,
      hypeUsdPrice,
      isNativeQuote,
      liveSqrtPriceX96,
      token.priceUsd,
    ],
  );

  const estimatedMemeOut = useMemo(
    () => computeBuyMemeEstimate(effectiveBuyFeeBps),
    [computeBuyMemeEstimate, effectiveBuyFeeBps],
  );

  const estimatedSellOut = useMemo(() => {
    if (memeSellWei <= 0n) return 0n;
    if ((isNativeQuote || keepQuote) && liveSqrtPriceX96 > 0n) {
      return quoteFromSqrtPriceX96({
        amountIn: memeSellWei,
        sqrtPriceX96: liveSqrtPriceX96,
        zeroForOne: derivedPool.tokenIsCurrency0,
        feeBps: BigInt(token.totalFeeBps),
      });
    }
    if (keepQuote && !isNativeQuote && quoteMeta.symbol !== 'USDC' && quoteMeta.symbol !== 'kHYPE') {
      return 0n;
    }
    return estimateSellQuoteOut({
      memeInWei: memeSellWei,
      priceUsd: token.priceUsd,
      quoteUsd: keepQuote && quoteMeta.symbol === 'USDC' ? 1 : hypeUsdPrice,
      quoteDecimals: sellOutputDecimals,
      feeBps: token.totalFeeBps,
    });
  }, [
    derivedPool.tokenIsCurrency0,
    hypeUsdPrice,
    isNativeQuote,
    keepQuote,
    liveSqrtPriceX96,
    memeSellWei,
    quoteMeta.symbol,
    sellOutputDecimals,
    token.priceUsd,
    token.totalFeeBps,
  ]);

  const minBuyOut = estimatedMemeOut > 0n ? applySlippageMinOut(estimatedMemeOut, slippageBps) : 0n;
  const minSellOut = estimatedSellOut > 0n ? applySlippageMinOut(estimatedSellOut, slippageBps) : 0n;

  const estimatedOrderUsd =
    side === 'buy'
      ? Number(formatUnits(hypeInWei, 18)) * hypeUsdPrice
      : Number.isFinite(Number(token.priceUsd)) && Number(token.priceUsd) > 0
        ? Number(formatUnits(memeSellWei, 18)) * Number(token.priceUsd)
        : 0;
  const poolMarketCapUsd = Number(token.marketCapUsd);
  const highPriceImpact =
    estimatedOrderUsd > 0 &&
    ((Number.isFinite(poolMarketCapUsd) &&
      poolMarketCapUsd > 0 &&
      estimatedOrderUsd / poolMarketCapUsd >= 0.01) ||
      estimatedOrderUsd >= 1_000 ||
      (Number.isFinite(poolMarketCapUsd) &&
        poolMarketCapUsd > 0 &&
        poolMarketCapUsd < 25_000));

  const needsApproval =
    side === 'sell' &&
    memeSellWei > 0n &&
    contractsReady &&
    onConfiguredChain &&
    currentAllowanceWei < memeSellWei;
  const isApproving = isApproveWriting || isApproveConfirming;
  const isSwapping = isWriting || isConfirming;
  const txBusy = isApproving || isSwapping;

  function focusTradePanel(targetSide: 'buy' | 'sell'): void {
    setSide(targetSide);
    setFeedback(null);
    const panel = document.getElementById('trade-panel');
    panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => {
      amountInputRef.current?.focus();
    }, 80);
  }

  function applySellPercent(percent: number): void {
    if (tokenBalanceWei <= 0n) {
      setSellAmountInput('0');
      return;
    }
    const share = (tokenBalanceWei * BigInt(percent)) / 100n;
    setSellAmountInput(formatUnits(share, 18));
  }

  async function handleApprove(): Promise<void> {
    setFeedback(null);
    if (!contractsReady || !isConnected || !address || memeSellWei <= 0n) return;
    try {
      await writeApproveAsync({
        address: tokenAddress,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [zapRouterAddress, memeSellWei],
      });
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Token approval failed.');
    }
  }

  async function handleExecuteTrade(): Promise<void> {
    setFeedback(null);
    if (!contractsReady) {
      setFeedback('Preview mode — live trading opens once POUR contracts deploy on Elysium.');
      return;
    }
    if (!mounted || !isConnected || !address) {
      setWalletOpen(true);
      setFeedback('Connect your wallet before trading.');
      return;
    }
    if (!onConfiguredChain) {
      setFeedback(`Switch wallet to ${webConfig.chain.name} (${webConfig.chainId}) to swap.`);
      return;
    }

    const submitTimestamp = Math.floor(Date.now() / 1000);
    const deadline = BigInt(submitTimestamp + 300);

    try {
      if (side === 'buy') {
        if (hypeInWei <= 0n) {
          setFeedback('Enter a HYPE amount greater than zero.');
          return;
        }
        const submitFeeBps = computeEffectiveFeeBps({
          baseFeeBps: BigInt(token.totalFeeBps),
          antiSniperEnabled: token.antiSniperEnabled,
          isBuyingMeme: true,
          launchedAt: BigInt(token.launchedAt),
          timestamp: BigInt(submitTimestamp),
        });
        const submitEstimatedOut = computeBuyMemeEstimate(submitFeeBps);
        const minMemeOut = applySlippageMinOut(submitEstimatedOut, slippageBps);
        if (submitEstimatedOut <= 0n || minMemeOut <= 0n) {
          setFeedback('Live price quote unavailable — wait for pool state to load before swapping.');
          return;
        }
        await writeSwapAsync({
          address: zapRouterAddress,
          abi: ZAP_ROUTER_ABI,
          functionName: 'buyExactHype',
          args: [resolvedPoolKey, minMemeOut, effectiveReferrer, v3FeeTier, deadline],
          value: hypeInWei,
        });
      } else {
        if (memeSellWei <= 0n) {
          setFeedback(`Enter a $${token.symbol} amount greater than zero.`);
          return;
        }
        if (needsApproval) {
          setFeedback(`Approve $${token.symbol} before selling.`);
          return;
        }
        const minOut = applySlippageMinOut(estimatedSellOut, slippageBps);
        if (estimatedSellOut <= 0n || minOut <= 0n) {
          setFeedback('Live price quote unavailable — wait for pool state to load before selling.');
          return;
        }
        await writeSwapAsync({
          address: zapRouterAddress,
          abi: ZAP_ROUTER_ABI,
          functionName: 'sellExactMeme',
          args: [
            resolvedPoolKey,
            memeSellWei,
            minOut,
            effectiveReferrer,
            keepQuote,
            v3FeeTier,
            deadline,
          ],
        });
      }
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Swap transaction failed.');
    }
  }

  const showActiveReferral = mounted && referrer !== null && effectiveReferrer !== zeroAddress;

  return (
    <>
      <section
        id="trade-panel"
        aria-label={`Trade ${token.symbol}`}
        className={`card-porcelain min-w-0 space-y-4 rounded-2xl p-5 ${className}`.trim()}
      >
        <div className="flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Trade side"
            className="grid flex-1 grid-cols-2 rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={side === 'buy'}
              onClick={() => {
                setSide('buy');
                setFeedback(null);
              }}
              className={`cursor-pointer rounded-xl py-2 text-xs font-extrabold transition-colors ${
                side === 'buy'
                  ? 'bg-[#059669] text-white shadow-2xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Buy · Zap HYPE
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={side === 'sell'}
              onClick={() => {
                setSide('sell');
                setFeedback(null);
              }}
              className={`cursor-pointer rounded-xl py-2 text-xs font-extrabold transition-colors ${
                side === 'sell'
                  ? 'bg-[#DC2626] text-white shadow-2xs'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              Sell ${token.symbol}
            </button>
          </div>
        </div>

        {showActiveReferral && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] font-semibold text-[var(--pour-accent)]">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
              <span>25% Instant {quoteMeta.symbol} referral active</span>
            </span>
            <span className="font-mono">{shortenAddress(effectiveReferrer)}</span>
          </div>
        )}

        {isAntiSniperActive && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] font-bold text-[var(--pour-accent)]"
          >
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
            <span>
              Sniper Protection Active: {formatBps(effectiveBuyFeeBps)} buy fee · decays in{' '}
              {sniperCountdownMmSs}
            </span>
          </div>
        )}

        {side === 'buy' ? (
          <div className="space-y-3">
            <div className="rounded-2xl border border-[var(--pour-border-strong)] bg-[var(--pour-input-bg)] p-3.5 transition-colors focus-within:border-[var(--pour-accent)] focus-within:bg-[var(--pour-surface)] focus-within:ring-2 focus-within:ring-[var(--pour-accent)]/20">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="zap-buy-input" className="font-semibold text-ink-secondary">
                  Pay HYPE amount
                </label>
                <span className="font-mono text-[11px] font-semibold text-ink-secondary">
                  1-Click HYPE Zap
                </span>
              </div>

              <div className="mt-2 flex items-center gap-2">
                <input
                  ref={amountInputRef}
                  id="zap-buy-input"
                  aria-label="Pay HYPE amount"
                  type="text"
                  inputMode="decimal"
                  value={buyAmountInput}
                  onChange={(event) => setBuyAmountInput(event.target.value)}
                  placeholder="0.5"
                  className="min-w-0 flex-1 bg-transparent font-mono text-xl font-bold tabular-nums text-ink focus:outline-none"
                />
                <span className="shrink-0 rounded-xl border border-hairline bg-[var(--pour-surface)] px-2.5 py-1 font-mono text-xs font-extrabold text-ink">
                  HYPE
                </span>
              </div>

              <div className="mt-3 grid grid-cols-4 gap-1.5">
                {HYPE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-label={`${preset} HYPE`}
                    onClick={() => setBuyAmountInput(preset)}
                    className={`cursor-pointer rounded-xl border py-1.5 font-mono text-[11px] font-bold transition-colors ${
                      buyAmountInput === preset
                        ? 'border-[var(--pour-ink)] bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                        : 'border-hairline bg-[var(--pour-surface)] text-ink hover:bg-[var(--pour-surface-secondary)]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 rounded-2xl border border-hairline bg-[var(--pour-surface)] p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2 text-ink-secondary">
                <span>Estimated Receive</span>
                <span
                  data-testid="zap-estimated-out"
                  className="font-mono font-bold tabular-nums text-ink"
                >
                  ~{formatTokenAmount(estimatedMemeOut, 18, 2)} ${token.symbol}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-secondary">
                <span>Minimum Received</span>
                <span
                  data-testid="zap-min-out"
                  className="font-mono font-semibold tabular-nums text-ink"
                >
                  {formatTokenAmount(minBuyOut, 18, 2)} ${token.symbol}
                </span>
              </div>
              {!isNativeQuote && (
                <p className="pt-0.5 text-[11px] text-ink-secondary">
                  Automatically swaps HYPE through {quoteMeta.symbol} in one transaction.
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-2xl border border-[var(--pour-border-strong)] bg-[var(--pour-input-bg)] p-3.5 transition-colors focus-within:border-[var(--pour-accent)] focus-within:bg-[var(--pour-surface)] focus-within:ring-2 focus-within:ring-[var(--pour-accent)]/20">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="zap-sell-input" className="font-semibold text-ink-secondary">
                  Sell ${token.symbol} amount
                </label>
                <span className="font-mono text-[11px] tabular-nums text-ink-secondary">
                  Bal: {formatTokenAmount(tokenBalanceWei, 18, 2)}
                </span>
              </div>

              <div className="mt-2 flex items-center gap-2">
                <input
                  ref={amountInputRef}
                  id="zap-sell-input"
                  aria-label={`Sell ${token.symbol} amount`}
                  type="text"
                  inputMode="decimal"
                  value={sellAmountInput}
                  onChange={(event) => setSellAmountInput(event.target.value)}
                  placeholder="0.0"
                  className="min-w-0 flex-1 bg-transparent font-mono text-xl font-bold tabular-nums text-ink focus:outline-none"
                />
                <span className="shrink-0 rounded-xl border border-hairline bg-[var(--pour-surface)] px-2.5 py-1 font-mono text-xs font-extrabold text-ink">
                  ${token.symbol}
                </span>
              </div>

              <div className="mt-3 grid grid-cols-4 gap-1.5">
                {SELL_PERCENT_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => applySellPercent(pct)}
                    className="btn-porcelain cursor-pointer rounded-xl py-1.5 font-mono text-[11px] font-bold"
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-3.5">
              <div className="min-w-0">
                <p className="text-xs font-bold text-ink">
                  Keep Quote Asset ({quoteMeta.symbol})
                </p>
                <p className="text-[11px] text-ink-secondary">
                  {isNativeQuote
                    ? 'Pool already quotes in native HYPE.'
                    : `Toggle on to receive ${quoteMeta.symbol} directly instead of HYPE.`}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={keepQuote}
                aria-label="Keep Quote Asset"
                onClick={() => setKeepQuote((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  keepQuote
                    ? 'border-[var(--pour-accent)] bg-[var(--pour-accent)]'
                    : 'border-hairline bg-[var(--pour-surface-secondary)]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                    keepQuote ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="space-y-1.5 rounded-2xl border border-hairline bg-[var(--pour-surface)] p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2 text-ink-secondary">
                <span>Estimated Receive</span>
                <span
                  data-testid="zap-estimated-out"
                  className="font-mono font-bold tabular-nums text-ink"
                >
                  ~{formatTokenAmount(estimatedSellOut, sellOutputDecimals, sellMaxFractionDigits)}{' '}
                  {sellOutputSymbol}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-secondary">
                <span>Minimum Received</span>
                <span
                  data-testid="zap-min-out"
                  className="font-mono font-semibold tabular-nums text-ink"
                >
                  {formatTokenAmount(minSellOut, sellOutputDecimals, sellMaxFractionDigits)}{' '}
                  {sellOutputSymbol}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Slippage tolerance */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-hairline bg-[var(--pour-surface-secondary)]/65 px-3.5 py-2.5 text-xs">
          <span className="font-semibold text-ink-secondary">Max Slippage</span>
          <div className="flex items-center gap-1">
            {SLIPPAGE_PRESETS.map((preset) => {
              const active = slippageBps === preset.bps;
              return (
                <button
                  key={preset.bps}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSlippageBps(preset.bps)}
                  className={`cursor-pointer rounded-lg px-2 py-1 font-mono text-[11px] font-bold transition-colors ${
                    active
                      ? 'bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                      : 'bg-[var(--pour-surface)] text-ink-secondary hover:text-ink'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {highPriceImpact && (
          <div
            data-testid="zap-price-impact-warning"
            role="note"
            className="flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[11px] font-medium text-[var(--pour-accent)]"
          >
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
            <span>
              Large order for this pool — price impact may be high. Consider 2%+ slippage.
            </span>
          </div>
        )}

        {feedback && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs font-medium text-[var(--pour-accent)]"
          >
            {feedback}
          </div>
        )}

        {approveTxHash && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-[var(--pour-positive)]"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{isApproveConfirmed ? 'Approval confirmed!' : 'Approval pending...'}</span>
            </span>
            <a
              href={`${EXPLORER_BASE}/tx/${approveTxHash}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono underline"
            >
              <span>Explorer</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        )}

        {swapTxHash && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-[var(--pour-positive)]"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{isConfirmed ? 'Swap confirmed!' : 'Swap pending...'}</span>
            </span>
            <a
              href={`${EXPLORER_BASE}/tx/${swapTxHash}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono underline"
            >
              <span>Explorer</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        )}

        {needsApproval && (
          <button
            type="button"
            disabled={txBusy}
            onClick={() => {
              void handleApprove();
            }}
            className="btn-porcelain flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ShieldCheck className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
            <span>
              {isApproving ? `Approving $${token.symbol}...` : `Approve $${token.symbol}`}
            </span>
          </button>
        )}

        <button
          type="button"
          disabled={txBusy || needsApproval}
          onClick={() => {
            void handleExecuteTrade();
          }}
          className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-4 py-3.5 text-sm font-extrabold transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
            side === 'buy'
              ? 'btn-molten'
              : 'border border-[#B91C1C]/30 bg-[#DC2626] text-white shadow-sm hover:bg-[#B91C1C]'
          }`}
        >
          {side === 'buy' ? (
            <>
              <Zap className="h-4 w-4" aria-hidden="true" />
              <span>
                {isSwapping
                  ? 'Swapping...'
                  : isApproving
                    ? `Approving $${token.symbol}...`
                    : `Buy $${token.symbol} with ${buyAmountInput || '0'} HYPE`}
              </span>
            </>
          ) : (
            <>
              <ArrowDownUp className="h-4 w-4" aria-hidden="true" />
              <span>
                {isSwapping
                  ? 'Selling...'
                  : isApproving
                    ? `Approving $${token.symbol}...`
                    : keepQuote && !isNativeQuote
                      ? `Sell $${token.symbol} -> ${quoteMeta.symbol}`
                      : `Sell $${token.symbol} -> HYPE`}
              </span>
            </>
          )}
        </button>
      </section>

      {/* Mobile 390px fixed bottom quick-trade dock */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-hairline bg-[var(--pour-surface)]/95 px-4 py-2.5 shadow-lg backdrop-blur-md lg:hidden">
        <div className="mx-auto flex max-w-md items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-[11px] font-bold text-ink-secondary">${token.symbol}</p>
            <p className="font-mono text-sm font-extrabold tabular-nums text-ink">
              {formatUsd(token.priceUsd)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => focusTradePanel('buy')}
              className="btn-molten cursor-pointer rounded-xl px-3.5 py-2 text-xs whitespace-nowrap"
            >
              Quick Buy HYPE
            </button>
            <button
              type="button"
              onClick={() => focusTradePanel('sell')}
              className="btn-porcelain cursor-pointer rounded-xl px-3.5 py-2 text-xs whitespace-nowrap"
            >
              Sell
            </button>
          </div>
        </div>
      </div>
      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </>
  );
}
