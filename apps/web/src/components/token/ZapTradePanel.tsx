'use client';

import {
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  LAUNCH_HOOK_ABI,
  SNIPER_DECAY_DURATION,
  ZAP_ROUTER_ABI,
  computeEffectiveFeeBps,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  useBalance,
  useChainId,
  usePublicClient,
  useReadContract,
  useReadContracts,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import { WalletModal, switchOrAddElysiumChain } from '@/components/layout/WalletModal';
import { resolveAssetMeta } from '@/components/ui/AssetBadge';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useReferral } from '@/hooks/useReferral';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig, hasCoreContracts, resolveWebDeployment } from '@/lib/config';
import { formatBps, formatTokenAmount, formatUsd, shortenAddress } from '@/lib/format';
import type { EnrichedPredictMarketSummary } from '@/lib/predict';
import {
  type LiveHypeUsdStatus,
  type V4PoolKey,
  applySlippageMinOut,
  buildPairRouteMulticallContracts,
  derivePoolKey,
  evaluatePairRouteMulticallResults,
  formatPriceImpact,
  formatUsdForAsset,
  getAssetDecimals,
  resolveV3FeeTier,
  simulateZapBuy,
  simulateZapSell,
} from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';
import { RATE_LIMIT_ERROR_MESSAGE, formatWalletError, isRateLimitError } from '@/lib/walletError';
import { PredictMarketTab } from './PredictMarketTab';

const HYPE_PRESETS = ['0.1', '0.5', '1', '5'] as const;
const SELL_PERCENT_PRESETS = [25, 50, 75, 100] as const;
const QUOTE_DEBOUNCE_MS = 250;
const HIGH_PRICE_IMPACT_PCT = 5;
const WALLET_READ_POLL_MS = 20_000;

const SLIPPAGE_PRESETS = [
  { label: '0.5%', bps: 50 },
  { label: '1%', bps: 100 },
  { label: '2%', bps: 200 },
  { label: '5%', bps: 500 },
] as const;

/** Formats a token bigint into a readable, trimmed decimal string (never raw 18 decimals, no trailing zeros). */
export function formatEditableTokenAmount(amountWei: bigint, decimals: number = 18): string {
  if (amountWei <= 0n) return '';
  const [intPart = '0', fracPart = ''] = formatUnits(amountWei, decimals).split('.');
  const intValue = BigInt(intPart);
  let maxDecimals: number;
  if (intValue >= 1_000n) {
    maxDecimals = 2;
  } else if (intValue >= 1n) {
    maxDecimals = 4;
  } else {
    const firstNonZero = fracPart.search(/[1-9]/);
    maxDecimals = firstNonZero === -1 ? 0 : Math.min(8, Math.max(6, firstNonZero + 2));
  }
  const trimmedFrac = fracPart.slice(0, maxDecimals).replace(/0+$/, '');
  return trimmedFrac.length > 0 ? `${intPart}.${trimmedFrac}` : intPart;
}

export interface ZapTradePanelProps {
  readonly token: TokenSummary;
  readonly livePrice?: LiveHypeUsdStatus;
  readonly activePredictMarket?: EnrichedPredictMarketSummary | null;
  readonly className?: string;
}

/** 1-Click HYPE Zap Buy/Sell panel with optional PourPredict 3rd tab, eth_call simulation, price impact, keepQuote, and mobile quick-trade dock. */
export function ZapTradePanel({
  token,
  livePrice,
  activePredictMarket,
  className = '',
}: ZapTradePanelProps) {
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const queryClient = useQueryClient();
  const { address, isConnected, chainId: accountChainId, connector: activeConnector } = useAccount();
  const fallbackChainId = useChainId();
  const chainId = accountChainId ?? fallbackChainId;
  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();
  const { referrer, effectiveReferrer } = useReferral();

  const [walletOpen, setWalletOpen] = useState(false);

  const [side, setSide] = useState<'buy' | 'sell' | 'predict'>('buy');
  const [buyAmountInput, setBuyAmountInput] = useState('0.5');
  const [sellAmountInput, setSellAmountInput] = useState('');
  const [exactSellWei, setExactSellWei] = useState<bigint | null>(null);
  const [slippageBps, setSlippageBps] = useState(100);
  const [keepQuote, setKeepQuote] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const submittingRef = useRef(false);
  const lastSubmittedSideRef = useRef<'buy' | 'sell'>('buy');
  const handledApproveHashRef = useRef<Hex | null>(null);
  const handledSwapHashRef = useRef<Hex | null>(null);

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
  const tokenDeployment = resolveWebDeployment(webConfig, token.deployment);
  const publicClient = usePublicClient({ chainId: webConfig.chainId });
  const zapRouterAddress = tokenDeployment.contracts.zapRouter;
  const launchHookAddress = tokenDeployment.contracts.launchHook;
  const pourPredictAddress = tokenDeployment.contracts.pourPredict;
  const hasPredict = pourPredictAddress !== zeroAddress;
  const effectiveSide: 'buy' | 'sell' | 'predict' =
    side === 'predict' && !hasPredict ? 'buy' : side;
  const contractsReady =
    hasCoreContracts(tokenDeployment.contracts) &&
    zapRouterAddress !== zeroAddress &&
    launchHookAddress !== zeroAddress;
  const onConfiguredChain = chainId === webConfig.chainId;
  const tokenAddress = getAddress(token.address);
  const quoteAddress = getAddress(token.quoteAsset);
  const isNativeQuote = quoteAddress === zeroAddress;
  const effectiveKeepQuote = isNativeQuote ? false : keepQuote;
  const quoteMeta = resolveAssetMeta(quoteAddress);
  const quoteDecimals = getAssetDecimals(quoteAddress);
  const sellOutputDecimals = effectiveKeepQuote ? quoteDecimals : 18;
  const sellOutputSymbol = effectiveKeepQuote ? quoteMeta.symbol : 'HYPE';
  const sellMaxFractionDigits =
    sellOutputDecimals === 6 ? 2 : sellOutputDecimals === 8 ? 6 : 4;
  const walletReady = mounted && isConnected && Boolean(address);

  const derivedPool = useMemo(
    () =>
      launchHookAddress === zeroAddress
        ? null
        : derivePoolKey({
            tokenAddress,
            quoteAsset: quoteAddress,
            launchHook: launchHookAddress,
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
      staleTime: Infinity,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const pairRouteContracts = useMemo(
    () =>
      isNativeQuote || quoteAddress === getAddress(ELYSIUM_ADDRESSES.WHYPE)
        ? []
        : buildPairRouteMulticallContracts(quoteAddress, webConfig.chainId),
    [isNativeQuote, quoteAddress, webConfig.chainId],
  );

  const { data: pairRouteData } = useReadContracts({
    contracts: pairRouteContracts,
    query: {
      enabled: mounted && contractsReady && pairRouteContracts.length > 0,
      staleTime: Infinity,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      retry: false,
      meta: { skipBlockRefresh: true },
    },
  });

  const pairHasNoMarket = useMemo(() => {
    if (isNativeQuote || quoteAddress === getAddress(ELYSIUM_ADDRESSES.WHYPE)) {
      return false;
    }
    if (!contractsReady) {
      return false;
    }
    if (pairRouteContracts.length === 0) {
      return true;
    }
    if (!Array.isArray(pairRouteData) || pairRouteData.length < pairRouteContracts.length) {
      return false;
    }
    return !evaluatePairRouteMulticallResults(quoteAddress, pairRouteData);
  }, [contractsReady, isNativeQuote, pairRouteContracts.length, pairRouteData, quoteAddress]);

  const { data: nativeBalanceData, refetch: refetchNativeBalance } = useBalance({
    address,
    chainId: webConfig.chainId,
    query: {
      enabled: walletReady,
      refetchInterval: walletReady && isVisible ? WALLET_READ_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const { data: tokenBalanceData, refetch: refetchBalance } = useReadContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: webConfig.chainId,
    query: {
      enabled: walletReady && contractsReady,
      placeholderData: keepPreviousData,
      refetchInterval: walletReady && contractsReady && isVisible ? WALLET_READ_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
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
      placeholderData: keepPreviousData,
      refetchInterval:
        mounted && isConnected && Boolean(address) && contractsReady && side === 'sell' && isVisible
          ? WALLET_READ_POLL_MS
          : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const {
    writeContractAsync: writeApproveAsync,
    data: approveTxHash,
    isPending: isApproveWriting,
    reset: resetApprove,
  } = useWriteContract();
  const {
    isLoading: isApproveConfirming,
    isSuccess: isApproveConfirmed,
    isError: isApproveReceiptError,
    error: approveReceiptError,
  } = useWalletFirstReceipt({
    hash: approveTxHash,
    chainId: webConfig.chainId,
  });

  useEffect(() => {
    if (!isApproveConfirmed || !approveTxHash || handledApproveHashRef.current === approveTxHash) {
      return;
    }
    handledApproveHashRef.current = approveTxHash;
    void refetchAllowance();
  }, [approveTxHash, isApproveConfirmed, refetchAllowance]);

  const {
    writeContractAsync: writeSwapAsync,
    data: swapTxHash,
    isPending: isWriting,
    reset: resetSwap,
  } = useWriteContract();
  const {
    isLoading: isConfirming,
    isSuccess: isConfirmed,
    isError: isSwapReceiptError,
    error: swapReceiptError,
  } = useWalletFirstReceipt({
    hash: swapTxHash,
    chainId: webConfig.chainId,
  });

  const sideRef = useRef<'buy' | 'sell' | 'predict'>(effectiveSide);
  sideRef.current = effectiveSide;

  useEffect(() => {
    if (!isConfirmed || !swapTxHash || handledSwapHashRef.current === swapTxHash) {
      return;
    }
    handledSwapHashRef.current = swapTxHash;
    if (lastSubmittedSideRef.current === 'buy') {
      setBuyAmountInput('');
    } else {
      setSellAmountInput('');
      setExactSellWei(null);
    }
    if (sideRef.current === lastSubmittedSideRef.current) {
      setDebouncedWei(0n);
    }
    resetApprove();
    queryClient.removeQueries({ queryKey: ['zap-quote', tokenAddress] });
    void refetchNativeBalance?.();
    void refetchBalance();
    void refetchAllowance();
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(tokenAddress) });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenCandlesAll(tokenAddress) });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.stats() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.arenaAll() });
    void queryClient.invalidateQueries({ queryKey: pourQueryKeys.unclaimedXAll() });
    // Single follow-up refresh catches newly indexed swaps (~1.5s indexer cycle) if WS is reconnecting.
    const followUpTimer = setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenDetail(tokenAddress) });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokenCandlesAll(tokenAddress) });
      void queryClient.invalidateQueries({ queryKey: pourQueryKeys.tokensAll() });
    }, 2_200);
    return () => clearTimeout(followUpTimer);
  }, [
    isConfirmed,
    queryClient,
    refetchAllowance,
    refetchBalance,
    refetchNativeBalance,
    resetApprove,
    swapTxHash,
    tokenAddress,
  ]);

  const resolvedPoolKey: V4PoolKey | null = useMemo(() => {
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
    return derivedPool?.poolKey ?? null;
  }, [derivedPool, onChainPoolKeyData]);

  const nativeBalanceLoaded = typeof nativeBalanceData?.value === 'bigint';
  const nativeBalanceWei = nativeBalanceLoaded ? nativeBalanceData.value : 0n;
  const tokenBalanceLoaded = typeof tokenBalanceData === 'bigint';
  const tokenBalanceWei = tokenBalanceLoaded ? tokenBalanceData : 0n;
  const noSellBalance =
    side === 'sell' && walletReady && contractsReady && tokenBalanceData === 0n;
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
    if (noSellBalance) return 0n;
    if (exactSellWei !== null) {
      return exactSellWei > 0n ? exactSellWei : 0n;
    }
    const trimmed = sellAmountInput.trim();
    if (!trimmed) return 0n;
    try {
      const parsed = parseUnits(trimmed, 18);
      return parsed > 0n ? parsed : 0n;
    } catch {
      return 0n;
    }
  }, [exactSellWei, noSellBalance, sellAmountInput]);

  const activeInputWei = side === 'buy' ? hypeInWei : memeSellWei;
  const [debouncedWei, setDebouncedWei] = useState<bigint>(() => activeInputWei);

  useEffect(() => {
    if (activeInputWei === 0n) {
      setDebouncedWei(0n);
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedWei(activeInputWei);
    }, QUOTE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [activeInputWei]);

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

  const sellOutputUsdPrice = useMemo(() => {
    if (!effectiveKeepQuote) {
      return livePrice?.priceUsd ?? null;
    }
    if (quoteAddress === getAddress(ELYSIUM_ADDRESSES.USDC)) {
      return 1;
    }
    if (quoteAddress === getAddress(ELYSIUM_ADDRESSES.WHYPE)) {
      return livePrice?.priceUsd ?? null;
    }
    const mappedQuoteUsd = livePrice?.quoteUsdPrices?.[quoteAddress.toLowerCase()];
    if (mappedQuoteUsd) {
      const parsed = Number(mappedQuoteUsd);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
    return null;
  }, [effectiveKeepQuote, livePrice?.priceUsd, livePrice?.quoteUsdPrices, quoteAddress]);

  const quoteQuery = useQuery({
    queryKey: [
      'zap-quote',
      tokenAddress,
      webConfig.chainId,
      zapRouterAddress,
      resolvedPoolKey?.currency0 ?? '',
      resolvedPoolKey?.currency1 ?? '',
      resolvedPoolKey?.hooks ?? '',
      side,
      debouncedWei.toString(),
      effectiveKeepQuote,
      slippageBps,
      v3FeeTier,
      effectiveReferrer,
      isAntiSniperActive,
    ],
    enabled:
      mounted &&
      contractsReady &&
      effectiveSide !== 'predict' &&
      Boolean(publicClient) &&
      Boolean(resolvedPoolKey) &&
      debouncedWei > 0n &&
      !pairHasNoMarket &&
      !noSellBalance,
    retry: false,
    refetchInterval: false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 60_000,
    queryFn: async () => {
      if (!publicClient || !resolvedPoolKey) {
        return { amountOut: 0n, priceImpactPct: null };
      }
      if (side === 'buy') {
        return simulateZapBuy({
          publicClient,
          zapRouter: zapRouterAddress,
          poolKey: resolvedPoolKey,
          hypeInWei: debouncedWei,
          referrer: effectiveReferrer,
          v3FeeTier,
          account: address,
          tokenPriceUsd: token.priceUsd,
          hypeUsdPrice: livePrice?.priceUsd ?? null,
          effectiveFeeBps: Number(effectiveBuyFeeBps),
        });
      }
      return simulateZapSell({
        publicClient,
        zapRouter: zapRouterAddress,
        tokenAddress,
        poolKey: resolvedPoolKey,
        memeInWei: debouncedWei,
        referrer: effectiveReferrer,
        keepQuote: effectiveKeepQuote,
        v3FeeTier,
        outputDecimals: sellOutputDecimals,
        tokenPriceUsd: token.priceUsd,
        outputAssetUsdPrice: sellOutputUsdPrice,
        effectiveFeeBps: token.totalFeeBps,
      });
    },
  });

  const isDebouncing = activeInputWei !== debouncedWei;
  const quoteLoading = activeInputWei > 0n && (isDebouncing || quoteQuery.isFetching);
  const quotedOut =
    activeInputWei > 0n && !isDebouncing && !quoteQuery.isError
      ? (quoteQuery.data?.amountOut ?? 0n)
      : 0n;
  const quoteFailed =
    activeInputWei > 0n &&
    !quoteLoading &&
    (quoteQuery.isError || (quoteQuery.isFetched && quotedOut <= 0n));
  const priceImpactPct =
    activeInputWei > 0n && !isDebouncing && !quoteFailed
      ? (quoteQuery.data?.priceImpactPct ?? null)
      : null;

  const estimatedMemeOut = side === 'buy' ? quotedOut : 0n;
  const estimatedSellOut = side === 'sell' ? quotedOut : 0n;
  const minBuyOut = estimatedMemeOut > 0n ? applySlippageMinOut(estimatedMemeOut, slippageBps) : 0n;
  const minSellOut = estimatedSellOut > 0n ? applySlippageMinOut(estimatedSellOut, slippageBps) : 0n;
  const buyQuoteUnavailable =
    side === 'buy' && (hypeInWei <= 0n || quoteLoading || quoteFailed || estimatedMemeOut <= 0n || minBuyOut <= 0n);
  const sellQuoteUnavailable =
    side === 'sell' &&
    !noSellBalance &&
    memeSellWei > 0n &&
    (quoteLoading || quoteFailed || estimatedSellOut <= 0n || minSellOut <= 0n);
  const highPriceImpact = priceImpactPct !== null && priceImpactPct > HIGH_PRICE_IMPACT_PCT;

  const allowanceLoaded = typeof allowanceData === 'bigint';
  const insufficientBuyBalance =
    side === 'buy' &&
    walletReady &&
    onConfiguredChain &&
    nativeBalanceLoaded &&
    hypeInWei > nativeBalanceWei;
  const insufficientSellBalance =
    side === 'sell' &&
    walletReady &&
    contractsReady &&
    tokenBalanceLoaded &&
    !noSellBalance &&
    memeSellWei > tokenBalanceWei;
  const checkingSellAllowance =
    side === 'sell' &&
    walletReady &&
    contractsReady &&
    onConfiguredChain &&
    !noSellBalance &&
    !allowanceLoaded;
  const needsApproval =
    side === 'sell' &&
    walletReady &&
    contractsReady &&
    onConfiguredChain &&
    tokenBalanceWei > 0n &&
    memeSellWei > 0n &&
    !insufficientSellBalance &&
    allowanceLoaded &&
    currentAllowanceWei < memeSellWei;
  const isApproving = isApproveWriting || isApproveConfirming;
  const isSwapping = isWriting || isConfirming;
  const txBusy = isApproving || isSwapping || isSimulating;

  function clearTransientFeedback(): void {
    setFeedback(null);
    if (!isApproveWriting && !isApproveConfirming && typeof resetApprove === 'function') {
      resetApprove();
    }
    if (!isWriting && !isConfirming && typeof resetSwap === 'function') {
      resetSwap();
    }
  }

  function focusTradePanel(targetSide: 'buy' | 'sell'): void {
    setSide(targetSide);
    clearTransientFeedback();
    const panel = document.getElementById('trade-panel');
    panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => {
      amountInputRef.current?.focus();
    }, 80);
  }

  function applySellPercent(percent: number): void {
    clearTransientFeedback();
    if (tokenBalanceWei <= 0n) {
      setExactSellWei(null);
      setSellAmountInput('');
      return;
    }
    const share = percent === 100 ? tokenBalanceWei : (tokenBalanceWei * BigInt(percent)) / 100n;
    setExactSellWei(share);
    setSellAmountInput(formatEditableTokenAmount(share, 18));
  }

  async function handleApprove(): Promise<void> {
    if (submittingRef.current || txBusy) return;
    clearTransientFeedback();
    if (
      !contractsReady ||
      !isConnected ||
      !address ||
      memeSellWei <= 0n ||
      zapRouterAddress === zeroAddress ||
      insufficientSellBalance ||
      !needsApproval
    ) {
      return;
    }
    submittingRef.current = true;
    setIsSimulating(true);
    try {
      await writeApproveAsync({
        address: tokenAddress,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [zapRouterAddress, memeSellWei],
      });
    } catch (error) {
      setFeedback(formatWalletError(error, 'Token approval failed.'));
    } finally {
      submittingRef.current = false;
      setIsSimulating(false);
    }
  }

  async function handleExecuteTrade(): Promise<void> {
    if (submittingRef.current || txBusy) return;
    clearTransientFeedback();
    if (!walletReady) {
      setWalletOpen(true);
      return;
    }
    if (!onConfiguredChain) {
      const switchErr = await switchOrAddElysiumChain({ switchChainAsync, activeConnector });
      if (switchErr) {
        setFeedback(switchErr);
      }
      return;
    }
    if (!contractsReady || !resolvedPoolKey) {
      setFeedback('Live trading requires deployed POUR contracts on Elysium.');
      return;
    }
    if (pairHasNoMarket) {
      setFeedback('This pair has no Elysium market');
      return;
    }

    const submitTimestamp = Math.floor(Date.now() / 1000);
    const deadline = BigInt(submitTimestamp + 300);

    submittingRef.current = true;
    setIsSimulating(true);
    try {
      if (side === 'buy') {
        if (hypeInWei <= 0n) {
          setFeedback('Enter a HYPE amount greater than zero.');
          return;
        }
        if (insufficientBuyBalance) {
          setFeedback('Insufficient HYPE balance');
          return;
        }
        if (isDebouncing || quoteLoading || quoteFailed || estimatedMemeOut <= 0n || minBuyOut <= 0n) {
          setFeedback(
            isRateLimitError(quoteQuery.error)
              ? RATE_LIMIT_ERROR_MESSAGE
              : 'Live price quote unavailable. Wait for the quote to load before swapping.',
          );
          return;
        }
        lastSubmittedSideRef.current = 'buy';
        await writeSwapAsync({
          address: zapRouterAddress,
          abi: ZAP_ROUTER_ABI,
          functionName: 'buyExactHype',
          args: [resolvedPoolKey, minBuyOut, effectiveReferrer, v3FeeTier, deadline],
          value: hypeInWei,
        });
      } else {
        if (memeSellWei <= 0n) {
          setFeedback(`Enter a $${token.symbol} amount greater than zero.`);
          return;
        }
        if (insufficientSellBalance) {
          setFeedback(`Insufficient $${token.symbol} balance`);
          return;
        }
        if (!allowanceLoaded) {
          setFeedback('Checking allowance…');
          return;
        }
        if (needsApproval) {
          setFeedback(`Approve $${token.symbol} before selling.`);
          return;
        }
        if (isDebouncing || quoteLoading || quoteFailed || estimatedSellOut <= 0n || minSellOut <= 0n) {
          setFeedback(
            isRateLimitError(quoteQuery.error)
              ? RATE_LIMIT_ERROR_MESSAGE
              : 'Live price quote unavailable. Wait for the quote to load before selling.',
          );
          return;
        }
        lastSubmittedSideRef.current = 'sell';
        await writeSwapAsync({
          address: zapRouterAddress,
          abi: ZAP_ROUTER_ABI,
          functionName: 'sellExactMeme',
          args: [
            resolvedPoolKey,
            memeSellWei,
            minSellOut,
            effectiveReferrer,
            effectiveKeepQuote,
            v3FeeTier,
            deadline,
          ],
        });
      }
    } catch (error) {
      setFeedback(formatWalletError(error, 'Swap transaction failed.'));
    } finally {
      submittingRef.current = false;
      setIsSimulating(false);
    }
  }

  const showActiveReferral = mounted && referrer !== null && effectiveReferrer !== zeroAddress;

  if (!contractsReady) {
    return (
      <section
        id="trade-panel"
        aria-label={`Trade ${token.symbol}`}
        data-testid="zap-contracts-unavailable"
        role="alert"
        className={`pour-box pour-tbox min-w-0 space-y-3 ${className}`.trim()}
      >
        <div className="flex items-start gap-2.5 text-sm font-semibold text-[var(--pour-negative)]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <p>Trading is temporarily unavailable for ${token.symbol}.</p>
            <p className="text-xs font-normal text-[var(--ink2)]">
              Required protocol contract addresses are not configured for this market. Please refresh
              or try again shortly.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <>
      <section
        id="trade-panel"
        aria-label={`Trade ${token.symbol}`}
        className={`pour-box pour-tbox min-w-0 space-y-4 ${className}`.trim()}
      >
        <div
          className={hasPredict ? 'pour-seg pour-seg-3' : 'pour-seg'}
          data-v={effectiveSide}
          role="tablist"
          aria-label="Trade side"
        >
          <i aria-hidden="true" />
          <button
            type="button"
            role="tab"
            aria-selected={effectiveSide === 'buy'}
            onClick={() => {
              setSide('buy');
              clearTransientFeedback();
            }}
          >
            Buy
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveSide === 'sell'}
            onClick={() => {
              setSide('sell');
              clearTransientFeedback();
            }}
          >
            Sell
          </button>
          {hasPredict && (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveSide === 'predict'}
              onClick={() => {
                setSide('predict');
                clearTransientFeedback();
              }}
            >
              Predict
            </button>
          )}
        </div>

        {hasPredict && effectiveSide === 'predict' ? (
          <PredictMarketTab
            token={token}
            pourPredictAddress={pourPredictAddress}
            deploymentId={tokenDeployment.id}
            activeMarket={activePredictMarket}
            onSwitchToBuy={() => focusTradePanel('buy')}
          />
        ) : (
          <>

        {showActiveReferral && (
          <div className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--m1)]/35 bg-[color-mix(in_srgb,var(--m1)_12%,var(--paper))] px-3 py-2 text-[11px] font-semibold text-[var(--ink)]">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--m1)]" aria-hidden="true" />
              <span>
                Referral active · 0.10% of every trade (25% of the protocol fee) in{' '}
                {quoteMeta.symbol}
              </span>
            </span>
            <span className="font-mono">{shortenAddress(effectiveReferrer)}</span>
          </div>
        )}

        {isAntiSniperActive && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-[14px] border border-[var(--m1)]/35 bg-[color-mix(in_srgb,var(--m1)_12%,var(--paper))] px-3 py-2 text-[11px] font-bold text-[var(--ink)]"
          >
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--m1)]" aria-hidden="true" />
            <span>
              Sniper Protection Active: {formatBps(effectiveBuyFeeBps)} buy fee · decays in{' '}
              {sniperCountdownMmSs}
            </span>
          </div>
        )}

        {side === 'buy' ? (
          <div className="space-y-3">
            <div className="pour-inp">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="zap-buy-input">You pay (HYPE)</label>
                <span
                  data-testid="zap-hype-balance"
                  className="font-mono text-[11px] font-semibold tabular-nums text-[var(--ink2)]"
                >
                  {walletReady && nativeBalanceLoaded
                    ? `Bal: ${formatTokenAmount(nativeBalanceWei, 18, 4)} HYPE`
                    : 'HYPE'}
                </span>
              </div>

              <input
                ref={amountInputRef}
                id="zap-buy-input"
                aria-label="You pay (HYPE)"
                type="text"
                inputMode="decimal"
                value={buyAmountInput}
                onChange={(event) => {
                  clearTransientFeedback();
                  setBuyAmountInput(event.target.value);
                }}
                placeholder="0.5"
              />

              <div className="mt-1 grid grid-cols-4 gap-1.5">
                {HYPE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-label={`${preset} HYPE`}
                    onClick={() => {
                      clearTransientFeedback();
                      setBuyAmountInput(preset);
                    }}
                    className={`cursor-pointer rounded-full border py-1 font-mono text-[11px] font-bold transition-colors ${
                      buyAmountInput === preset
                        ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]'
                        : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:border-[var(--ink)]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {(insufficientBuyBalance ||
              (walletReady && onConfiguredChain && nativeBalanceLoaded && nativeBalanceWei === 0n)) && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                {insufficientBuyBalance ? (
                  <p
                    data-testid="zap-insufficient-balance"
                    role="alert"
                    className="font-semibold text-[var(--pour-negative)]"
                  >
                    Insufficient HYPE balance
                  </p>
                ) : (
                  <span className="font-medium text-[var(--ink2)]">0 HYPE on Elysium</span>
                )}
                <Link
                  href="/swap?tab=bridge&to=HYPE"
                  data-testid="zap-bridge-shortcut"
                  className="font-semibold text-[var(--pour-accent-text)] underline hover:opacity-85"
                >
                  Need HYPE? Bridge in ~1s &rarr;
                </Link>
              </div>
            )}

            <div className="space-y-1.5 text-[14px] text-[var(--ink2)]">
              <p>
                {quoteLoading ? (
                  <span data-testid="zap-quote-loading">Quoting…</span>
                ) : quoteFailed ? (
                  <span data-testid="zap-quote-error" className="inline-flex items-center gap-2">
                    <span>
                      {isRateLimitError(quoteQuery.error)
                        ? RATE_LIMIT_ERROR_MESSAGE
                        : 'Quote unavailable'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void quoteQuery.refetch();
                      }}
                      className="cursor-pointer font-semibold text-[var(--ink)] underline"
                    >
                      Retry
                    </button>
                  </span>
                ) : (
                  <>
                    You get about{' '}
                    <strong data-testid="zap-estimated-out" className="font-mono text-[var(--ink)]">
                      ~{formatTokenAmount(estimatedMemeOut, 18, 2)} ${token.symbol}
                    </strong>{' '}
                    (min{' '}
                    <span data-testid="zap-min-out" className="font-mono">
                      {formatTokenAmount(minBuyOut, 18, 2)} ${token.symbol}
                    </span>
                    )
                  </>
                )}
              </p>
              <p data-testid="zap-price-impact" className="text-[13px] text-[var(--ink2)]">
                Price impact{' '}
                <strong
                  className={`font-mono ${highPriceImpact ? 'text-[var(--pour-negative)]' : 'text-[var(--ink)]'}`}
                >
                  {quoteLoading ? '…' : formatPriceImpact(priceImpactPct)}
                </strong>
              </p>
              {!isNativeQuote && (
                <p className="text-[13px] opacity-85">
                  Your HYPE is swapped into {quoteMeta.label} first, then into ${token.symbol}, in
                  one transaction.
                </p>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="pour-inp">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="zap-sell-input">You sell (${token.symbol})</label>
                <span className="font-mono text-[11px] tabular-nums text-[var(--ink2)]">
                  Bal: {formatTokenAmount(tokenBalanceWei, 18, 2)}
                </span>
              </div>

              <input
                ref={amountInputRef}
                id="zap-sell-input"
                aria-label={`You sell ($${token.symbol})`}
                type="text"
                inputMode="decimal"
                value={sellAmountInput}
                onChange={(event) => {
                  clearTransientFeedback();
                  setExactSellWei(null);
                  setSellAmountInput(event.target.value);
                }}
                placeholder="0.0"
              />

              <div className="mt-1 grid grid-cols-4 gap-1.5">
                {SELL_PERCENT_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    disabled={noSellBalance || tokenBalanceWei <= 0n}
                    onClick={() => applySellPercent(pct)}
                    className="cursor-pointer rounded-full border border-[var(--line)] bg-[var(--paper)] py-1 font-mono text-[11px] font-bold text-[var(--ink)] hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            {insufficientSellBalance && (
              <p
                data-testid="zap-insufficient-balance"
                role="alert"
                className="text-xs font-semibold text-[var(--pour-negative)]"
              >
                Insufficient ${token.symbol} balance
              </p>
            )}

            {!isNativeQuote && (
              <div className="flex items-center justify-between gap-3 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] p-3">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[var(--ink)]">
                    Keep pair asset ({quoteMeta.symbol})
                  </p>
                  <p className="text-[11px] text-[var(--ink2)]">
                    Receive {quoteMeta.symbol} directly instead of HYPE.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={keepQuote}
                  aria-label="Keep Quote Asset"
                  onClick={() => {
                    clearTransientFeedback();
                    setKeepQuote((prev) => !prev);
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                    keepQuote
                      ? 'border-[var(--ink)] bg-[var(--ink)]'
                      : 'border-[var(--line)] bg-[var(--sand)]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-[var(--paper)] shadow-xs transition-transform ${
                      keepQuote ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            )}

            <div className="space-y-1.5 text-[14px] text-[var(--ink2)]">
              {noSellBalance ? (
                <p data-testid="zap-no-sell-balance">You have no ${token.symbol} to sell.</p>
              ) : (
                <>
                  <p>
                    {quoteLoading ? (
                      <span data-testid="zap-quote-loading">Quoting…</span>
                    ) : quoteFailed ? (
                      <span data-testid="zap-quote-error" className="inline-flex items-center gap-2">
                        <span>
                          {isRateLimitError(quoteQuery.error)
                            ? RATE_LIMIT_ERROR_MESSAGE
                            : 'Quote unavailable'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void quoteQuery.refetch();
                          }}
                          className="cursor-pointer font-semibold text-[var(--ink)] underline"
                        >
                          Retry
                        </button>
                      </span>
                    ) : (
                      <>
                        You get about{' '}
                        <strong
                          data-testid="zap-estimated-out"
                          className="font-mono text-[var(--ink)]"
                        >
                          ~{formatTokenAmount(estimatedSellOut, sellOutputDecimals, sellMaxFractionDigits)}{' '}
                          {sellOutputSymbol}
                        </strong>{' '}
                        (min{' '}
                        <span data-testid="zap-min-out" className="font-mono">
                          {formatTokenAmount(minSellOut, sellOutputDecimals, sellMaxFractionDigits)}{' '}
                          {sellOutputSymbol}
                        </span>
                        )
                      </>
                    )}
                  </p>
                  <p data-testid="zap-price-impact" className="text-[13px] text-[var(--ink2)]">
                    Price impact{' '}
                    <strong
                      className={`font-mono ${highPriceImpact ? 'text-[var(--pour-negative)]' : 'text-[var(--ink)]'}`}
                    >
                      {quoteLoading ? '…' : formatPriceImpact(priceImpactPct)}
                    </strong>
                  </p>
                </>
              )}
            </div>
          </div>
        )}

        {/* Slippage tolerance */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] px-3.5 py-2 text-xs">
          <span className="font-semibold text-[var(--ink2)]">Max slippage</span>
          <div className="flex items-center gap-1">
            {SLIPPAGE_PRESETS.map((preset) => {
              const active = slippageBps === preset.bps;
              return (
                <button
                  key={preset.bps}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    clearTransientFeedback();
                    setSlippageBps(preset.bps);
                  }}
                  className={`cursor-pointer rounded-full px-2.5 py-1 font-mono text-[11px] font-bold transition-colors ${
                    active
                      ? 'bg-[var(--ink)] text-[var(--paper)]'
                      : 'text-[var(--ink2)] hover:text-[var(--ink)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {pairHasNoMarket && (
          <div
            data-testid="zap-pair-no-market"
            role="alert"
            className="flex items-start gap-2 rounded-[14px] border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs font-semibold text-[var(--pour-negative)]"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>This pair has no Elysium market</span>
          </div>
        )}

        {highPriceImpact && !pairHasNoMarket && (
          <div
            data-testid="zap-price-impact-warning"
            role="note"
            className="flex items-start gap-2 rounded-[14px] border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-[11px] font-semibold text-[var(--pour-negative)]"
          >
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              High price impact ({priceImpactPct.toFixed(2)}%): this trade moves the pool price
              significantly. Consider a smaller size.
            </span>
          </div>
        )}

        {feedback && (
          <div
            role="alert"
            className="rounded-[14px] border border-[var(--m1)]/40 bg-[color-mix(in_srgb,var(--m1)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-medium text-[var(--ink)]"
          >
            {feedback}
          </div>
        )}

        {approveTxHash &&
          (isApproveReceiptError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{approveReceiptError?.message ?? 'Approval transaction failed on-chain.'}</span>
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
                <span>{isApproveConfirmed ? 'Approval confirmed!' : 'Approval pending...'}</span>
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

        {swapTxHash &&
          (isSwapReceiptError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
            >
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{swapReceiptError?.message ?? 'Swap transaction failed on-chain.'}</span>
              </span>
              <a
                href={getExplorerTxUrl(swapTxHash, webConfig.chainId)}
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
                <span>{isConfirmed ? 'Swap confirmed!' : 'Swap pending...'}</span>
              </span>
              <a
                href={getExplorerTxUrl(swapTxHash, webConfig.chainId)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono underline"
              >
                <span>Explorer</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          ))}

        {walletReady && onConfiguredChain && needsApproval && (
          <button
            type="button"
            disabled={txBusy}
            onClick={() => {
              void handleApprove();
            }}
            className="pour-btn pour-btn-sm w-full disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>
              {isApproving ? `Approving $${token.symbol}...` : `Approve $${token.symbol}`}
            </span>
          </button>
        )}

        <button
          type="button"
          disabled={
            pairHasNoMarket ||
            isSwitchingChain ||
            (walletReady &&
              onConfiguredChain &&
              (txBusy ||
                needsApproval ||
                noSellBalance ||
                checkingSellAllowance ||
                insufficientBuyBalance ||
                insufficientSellBalance ||
                buyQuoteUnavailable ||
                sellQuoteUnavailable))
          }
          onClick={() => {
            void handleExecuteTrade();
          }}
          className="pour-btn pour-btn-solid w-full disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span>
            {!walletReady
              ? 'Connect wallet to trade'
              : !onConfiguredChain
                ? isSwitchingChain
                  ? 'Check your wallet…'
                  : 'Switch to Elysium to trade'
                : checkingSellAllowance
                  ? 'Checking allowance…'
                  : isSwapping || isSimulating
                    ? side === 'buy'
                      ? 'Swapping...'
                      : 'Selling...'
                    : isApproving
                      ? `Approving $${token.symbol}...`
                      : side === 'buy'
                        ? `Buy $${token.symbol}`
                        : `Sell $${token.symbol}`}
          </span>
        </button>
          </>
        )}
      </section>

      {/* Mobile fixed bottom quick-trade dock (matches .pour-tgrid 860px single-column breakpoint) */}
      <div className="pour-mobile-dock fixed inset-x-0 bottom-0 z-30 border-t border-[var(--line)] bg-[var(--raise)]/95 px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-lg backdrop-blur-md">
        <div className="mx-auto flex max-w-md items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-[11px] font-bold text-[var(--ink2)]">${token.symbol}</p>
            <p className="truncate font-mono text-sm font-extrabold tabular-nums text-[var(--ink)]">
              {livePrice
                ? formatUsdForAsset(token.priceUsd, token.quoteAsset, livePrice)
                : formatUsd(token.priceUsd)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => focusTradePanel('buy')}
              className="pour-btn pour-btn-solid pour-btn-sm"
            >
              Quick Buy
            </button>
            <button
              type="button"
              onClick={() => focusTradePanel('sell')}
              className="pour-btn pour-btn-sm"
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
