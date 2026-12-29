'use client';

import {
  BRIDGE_DESTINATION_TOKENS,
  BRIDGE_SOURCE_CHAINS,
  type BridgeQuoteResponse,
  type BridgeSourceChain,
  type BridgeTokenOption,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ERC20_ABI,
  PERMIT2_ABI,
  UNIVERSAL_ROUTER_ABI,
  getBridgeSourceChain,
  getExplorerTxUrl,
} from '@pour/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  type Address,
  type Hex,
  formatUnits,
  getAddress,
  maxUint256,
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
  useSendTransaction,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import { WalletModal } from '@/components/layout/WalletModal';
import { EditorialModal } from '@/components/motion/MotionPrimitives';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useMounted } from '@/hooks/useMounted';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { ApiClientError, fetchStats } from '@/lib/api';
import { fetchBridgeStatus, requestBridgeQuote, switchOrAddBridgeChain } from '@/lib/bridge';
import { getWebConfig } from '@/lib/config';
import { formatTokenAmount, formatUsd } from '@/lib/format';
import {
  ELYSIUM_SWAP_ASSETS,
  type ElysiumSwapAsset,
  MAX_UINT160,
  buildElysiumSwapRoute,
  buildPermit2Expiration,
  computeMinAmountOut,
  encodeUniversalRouterV4Swap,
  getElysiumSwapAssetByAddress,
  getElysiumSwapAssetBySymbol,
  quoteElysiumV4Swap,
} from '@/lib/swap';
import { RATE_LIMIT_ERROR_MESSAGE, formatWalletError, isRateLimitError } from '@/lib/walletError';

type TerminalTab = 'swap' | 'bridge';
type TokenCategoryFilter = 'all' | 'crypto' | 'stock';

const SWAP_QUOTE_DEBOUNCE_MS = 250;
const BRIDGE_QUOTE_DEBOUNCE_MS = 350;
const WALLET_POLL_MS = 20_000;
const BRIDGE_STATUS_POLL_MS = 2_000;
const NATIVE_GAS_BUFFER_WEI = 10_000_000_000_000_000n; // 0.01 native token
const PREVIEW_QUOTE_ADDRESS: Address = '0x000000000000000000000000000000000000901d';

const SLIPPAGE_PRESETS = [
  { label: '0.5%', bps: 50 },
  { label: '1%', bps: 100 },
  { label: '2%', bps: 200 },
  { label: '3%', bps: 300 },
] as const;

const PERCENT_PRESETS = [25, 50, 75, 100] as const;

const ERC20_SWAP_ASSETS = ELYSIUM_SWAP_ASSETS.filter((a) => a.address !== zeroAddress);

function sanitizeDecimalInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const parts = cleaned.split('.');
  if (parts.length <= 1) return cleaned;
  return `${parts[0] ?? ''}.${parts.slice(1).join('')}`;
}

function parseAmountSafe(input: string, decimals: number): bigint {
  const trimmed = input.trim();
  if (!trimmed || trimmed === '.') return 0n;
  try {
    const parsed = parseUnits(trimmed, decimals);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

function formatEditableDecimal(amount: bigint, decimals: number): string {
  if (amount <= 0n) return '';
  const raw = formatUnits(amount, decimals);
  const [intPart = '0', fracPart = ''] = raw.split('.');
  const maxFrac = decimals <= 6 ? 4 : BigInt(intPart) >= 100n ? 4 : 6;
  const trimmed = fracPart.slice(0, maxFrac).replace(/0+$/, '');
  return trimmed.length > 0 ? `${intPart}.${trimmed}` : intPart;
}

function resolveDisplayDecimals(assetDecimals: number): number {
  if (assetDecimals <= 6) return 2;
  if (assetDecimals === 8) return 6;
  return 4;
}

function resolveAssetUsdPrice(
  assetAddress: Address,
  hypeUsdPrice: number | null,
  quoteUsdPrices?: Readonly<Record<string, string>>,
): number | null {
  if (assetAddress === zeroAddress) return hypeUsdPrice;
  if (assetAddress.toLowerCase() === ELYSIUM_ADDRESSES.USDC.toLowerCase()) return 1;
  const mapped = quoteUsdPrices?.[assetAddress.toLowerCase()];
  if (mapped) {
    const num = Number(mapped);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

function computeUsdEstimate(
  amount: bigint,
  decimals: number,
  usdPrice: number | null,
): string | null {
  if (amount <= 0n || usdPrice === null || !Number.isFinite(usdPrice) || usdPrice <= 0) {
    return null;
  }
  const units = Number.parseFloat(formatUnits(amount, decimals));
  if (!Number.isFinite(units) || units <= 0) return null;
  return formatUsd(units * usdPrice);
}

interface TokenDotProps {
  readonly symbol: string;
  readonly color: string;
  readonly size?: 'sm' | 'md';
}

function TokenDot({ symbol, color, size = 'md' }: TokenDotProps) {
  const dim = size === 'sm' ? 'h-6 w-6 text-[10px]' : 'h-7 w-7 text-[11px]';
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-mono font-bold text-white shadow-xs ${dim}`}
      style={{ backgroundColor: color }}
      aria-hidden="true"
    >
      {symbol.slice(0, 2).toUpperCase()}
    </span>
  );
}

interface TokenPickerModalProps {
  readonly open: boolean;
  readonly title: string;
  readonly selectedAddress: Address;
  readonly balances: ReadonlyMap<string, bigint>;
  readonly onSelect: (asset: ElysiumSwapAsset) => void;
  readonly onClose: () => void;
}

function TokenPickerModal({
  open,
  title,
  selectedAddress,
  balances,
  onSelect,
  onClose,
}: TokenPickerModalProps) {
  const headingId = useId();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<TokenCategoryFilter>('all');

  useEffect(() => {
    if (!open) {
      setQuery('');
      setCategory('all');
    }
  }, [open]);

  const filteredAssets = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return ELYSIUM_SWAP_ASSETS.filter((asset) => {
      if (category !== 'all' && asset.category !== category) return false;
      if (!needle) return true;
      return (
        asset.symbol.toLowerCase().includes(needle) || asset.name.toLowerCase().includes(needle)
      );
    }).sort((a, b) => {
      const balA = balances.get(a.address.toLowerCase()) ?? 0n;
      const balB = balances.get(b.address.toLowerCase()) ?? 0n;
      if (balA > 0n && balB === 0n) return -1;
      if (balB > 0n && balA === 0n) return 1;
      return 0;
    });
  }, [balances, category, query]);

  return (
    <EditorialModal
      open={open}
      onClose={onClose}
      ariaLabelledBy={headingId}
      maxWidthClass="max-w-md"
    >
      <div className="rounded-[24px] border border-[var(--line)] bg-[var(--paper)] p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <h2 id={headingId} className="font-display text-xl text-[var(--ink)]">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close token selector"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--line)] text-[var(--ink2)] transition-colors hover:border-[var(--ink)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="relative mt-4">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--ink2)]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search symbol or asset name"
            aria-label="Search Elysium tokens"
            className="w-full rounded-full border border-[var(--line)] bg-[var(--raise)] py-2.5 pr-4 pl-10 text-sm text-[var(--ink)] outline-none placeholder:text-[var(--ink2)] focus:border-[var(--ink)]"
          />
        </div>

        <div className="mt-3 flex items-center gap-1.5" role="group" aria-label="Asset category">
          {(
            [
              { id: 'all', label: 'All (10)' },
              { id: 'crypto', label: 'Crypto (5)' },
              { id: 'stock', label: 'Stocks (5)' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={category === tab.id}
              onClick={() => setCategory(tab.id)}
              className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                category === tab.id
                  ? 'bg-[var(--ink)] text-[var(--paper)]'
                  : 'border border-[var(--line)] bg-[var(--raise)] text-[var(--ink2)] hover:text-[var(--ink)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="mt-3 max-h-[340px] space-y-1 overflow-y-auto pr-1">
          {filteredAssets.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--ink2)]">
              No matching Elysium assets found.
            </p>
          ) : (
            filteredAssets.map((asset) => {
              const selected = asset.address.toLowerCase() === selectedAddress.toLowerCase();
              const bal = balances.get(asset.address.toLowerCase()) ?? 0n;
              return (
                <button
                  key={asset.address}
                  type="button"
                  data-testid={`swap-token-option-${asset.symbol}`}
                  onClick={() => {
                    onSelect(asset);
                    onClose();
                  }}
                  className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-colors ${
                    selected
                      ? 'border-[var(--ink)] bg-[var(--sand)]'
                      : 'border-transparent hover:border-[var(--line)] hover:bg-[var(--raise)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <TokenDot symbol={asset.symbol} color={asset.accentColor} />
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--ink)]">
                        <span>{asset.symbol}</span>
                        {asset.category === 'stock' && (
                          <span className="rounded-full border border-[var(--line)] px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-[var(--ink2)]">
                            Stock
                          </span>
                        )}
                      </p>
                      <p className="truncate text-xs text-[var(--ink2)]">{asset.name}</p>
                    </div>
                  </div>
                  <div className="text-right font-mono text-xs tabular-nums">
                    <p className="font-semibold text-[var(--ink)]">
                      {formatTokenAmount(bal, asset.decimals, resolveDisplayDecimals(asset.decimals))}
                    </p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </EditorialModal>
  );
}

/**
 * Unified native On-Elysium Swap (Uniswap V4 UniversalRouter) and Cross-Chain Bridge (Relay) terminal.
 */
export function SwapBridgeTerminal() {
  const searchParams = useSearchParams();
  const mounted = useMounted();
  const isVisible = useDocumentVisible();
  const webConfig = getWebConfig();
  const elysiumChainId = webConfig.chainId;

  const {
    address,
    isConnected,
    chainId: accountChainId,
    connector: activeConnector,
  } = useAccount();
  const fallbackChainId = useChainId();
  const activeChainId = accountChainId ?? fallbackChainId;
  const walletReady = mounted && isConnected && Boolean(address);
  const onElysium = activeChainId === elysiumChainId;

  const { switchChainAsync, isPending: isSwitchingChain } = useSwitchChain();
  const elysiumPublicClient = usePublicClient({ chainId: elysiumChainId });
  const {
    writeContractAsync,
    data: swapTxHash,
    isPending: isSwapWriting,
    reset: resetSwapWrite,
  } = useWriteContract();
  const {
    writeContractAsync: writeApprovalAsync,
    data: approvalTxHash,
    isPending: isApprovalWriting,
    reset: resetApprovalWrite,
  } = useWriteContract();
  const { sendTransactionAsync, isPending: isBridgeSending } = useSendTransaction();

  // Resolve initial URL params cleanly on mount
  const initialTab: TerminalTab =
    searchParams.get('tab')?.toLowerCase() === 'bridge' ? 'bridge' : 'swap';
  const initialFromAsset = useMemo(() => {
    const param = searchParams.get('from');
    const found = param ? getElysiumSwapAssetBySymbol(param) : null;
    return found ?? ELYSIUM_SWAP_ASSETS[0]!; // HYPE
  }, [searchParams]);
  const initialToAsset = useMemo(() => {
    const param = searchParams.get('to');
    const found = param ? getElysiumSwapAssetBySymbol(param) : null;
    if (found && found.address !== initialFromAsset.address) return found;
    return initialFromAsset.address === zeroAddress
      ? ELYSIUM_SWAP_ASSETS[1]! // KNTQ
      : ELYSIUM_SWAP_ASSETS[0]!; // HYPE
  }, [initialFromAsset.address, searchParams]);
  const initialBridgeChain = useMemo<BridgeSourceChain>(() => {
    const rawChain = Number(searchParams.get('chain') ?? '');
    return getBridgeSourceChain(rawChain) ?? BRIDGE_SOURCE_CHAINS[0]!; // Base
  }, [searchParams]);
  const initialBridgeDest = useMemo(() => {
    const param = searchParams.get('to')?.toUpperCase();
    const found = BRIDGE_DESTINATION_TOKENS.find((t) => t.symbol.toUpperCase() === param);
    return found ?? BRIDGE_DESTINATION_TOKENS[0]!; // HYPE
  }, [searchParams]);

  const [tab, setTab] = useState<TerminalTab>(initialTab);
  const [walletOpen, setWalletOpen] = useState(false);

  // --- SWAP TAB STATE ---
  const [tokenInAddress, setTokenInAddress] = useState<Address>(initialFromAsset.address);
  const [tokenOutAddress, setTokenOutAddress] = useState<Address>(initialToAsset.address);
  const [swapInput, setSwapInput] = useState('0.5');
  const [debouncedSwapInput, setDebouncedSwapInput] = useState('0.5');
  const [slippageBps, setSlippageBps] = useState(100);
  const [pickerSide, setPickerSide] = useState<'in' | 'out' | null>(null);
  const [swapFeedback, setSwapFeedback] = useState<string | null>(null);
  const [approvalStepLabel, setApprovalStepLabel] = useState<string | null>(null);

  // --- BRIDGE TAB STATE ---
  const [originChainId, setOriginChainId] = useState<number>(initialBridgeChain.id);
  const [originTokenAddress, setOriginTokenAddress] = useState<Address>(
    initialBridgeChain.tokens[0]!.address,
  );
  const [destTokenAddress, setDestTokenAddress] = useState<Address>(initialBridgeDest.address);
  const [bridgeInput, setBridgeInput] = useState('0.05');
  const [debouncedBridgeInput, setDebouncedBridgeInput] = useState('0.05');
  const [bridgeFeedback, setBridgeFeedback] = useState<string | null>(null);
  const [bridgeActiveStepIdx, setBridgeActiveStepIdx] = useState<number | null>(null);
  const [bridgeOriginTxHash, setBridgeOriginTxHash] = useState<Hex | null>(null);
  const [bridgeTrackingId, setBridgeTrackingId] = useState<string | null>(null);

  const tokenIn = useMemo(
    () => getElysiumSwapAssetByAddress(tokenInAddress) ?? ELYSIUM_SWAP_ASSETS[0]!,
    [tokenInAddress],
  );
  const tokenOut = useMemo(
    () => getElysiumSwapAssetByAddress(tokenOutAddress) ?? ELYSIUM_SWAP_ASSETS[1]!,
    [tokenOutAddress],
  );
  const originChain = useMemo(
    () => getBridgeSourceChain(originChainId) ?? BRIDGE_SOURCE_CHAINS[0]!,
    [originChainId],
  );
  const originToken = useMemo<BridgeTokenOption>(() => {
    const match = originChain.tokens.find(
      (t) => t.address.toLowerCase() === originTokenAddress.toLowerCase(),
    );
    return match ?? originChain.tokens[0]!;
  }, [originChain, originTokenAddress]);
  const destToken = useMemo(() => {
    const match = BRIDGE_DESTINATION_TOKENS.find(
      (t) => t.address.toLowerCase() === destTokenAddress.toLowerCase(),
    );
    return match ?? BRIDGE_DESTINATION_TOKENS[0]!;
  }, [destTokenAddress]);

  // Debounce inputs
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSwapInput(swapInput), SWAP_QUOTE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [swapInput]);

  useEffect(() => {
    const id = window.setTimeout(
      () => setDebouncedBridgeInput(bridgeInput),
      BRIDGE_QUOTE_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(id);
  }, [bridgeInput]);

  // Live USD prices from /v1/stats
  const statsQuery = useQuery({
    queryKey: pourQueryKeys.stats(),
    queryFn: () => fetchStats(),
    retry: false,
    staleTime: 30_000,
    refetchInterval: isVisible ? 45_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });

  const hypeUsdPrice = useMemo(() => {
    const raw = statsQuery.data?.data.hypeUsdPrice;
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [statsQuery.data]);
  const quoteUsdPrices = statsQuery.data?.data.quoteUsdPrices;

  // --- ON-ELYSIUM BALANCES (1 native call + 1 Multicall3 batch for 9 ERC-20s) ---
  const { data: nativeHypeBalance, refetch: refetchNativeBalance } = useBalance({
    address,
    chainId: elysiumChainId,
    query: {
      enabled: walletReady && tab === 'swap',
      refetchInterval: walletReady && tab === 'swap' && isVisible ? WALLET_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const erc20BalanceContracts = useMemo(
    () =>
      address
        ? ERC20_SWAP_ASSETS.map((asset) => ({
            address: asset.address,
            abi: ERC20_ABI,
            functionName: 'balanceOf' as const,
            args: [address] as const,
            chainId: elysiumChainId,
          }))
        : [],
    [address, elysiumChainId],
  );

  const { data: erc20BalancesRaw, refetch: refetchErc20Balances } = useReadContracts({
    contracts: erc20BalanceContracts as never,
    query: {
      enabled: walletReady && tab === 'swap' && erc20BalanceContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: walletReady && tab === 'swap' && isVisible ? WALLET_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const elysiumBalances = useMemo(() => {
    const map = new Map<string, bigint>();
    map.set(zeroAddress.toLowerCase(), nativeHypeBalance?.value ?? 0n);
    const list = erc20BalancesRaw as
      | readonly { readonly status?: string; readonly result?: unknown }[]
      | undefined;
    ERC20_SWAP_ASSETS.forEach((asset, idx) => {
      const entry = list?.[idx];
      const val = entry?.status === 'success' && typeof entry.result === 'bigint' ? entry.result : 0n;
      map.set(asset.address.toLowerCase(), val);
    });
    return map;
  }, [erc20BalancesRaw, nativeHypeBalance?.value]);

  const tokenInBalance = elysiumBalances.get(tokenIn.address.toLowerCase()) ?? 0n;
  const tokenOutBalance = elysiumBalances.get(tokenOut.address.toLowerCase()) ?? 0n;

  // --- ALLOWANCES FOR ERC-20 INPUT (1 Multicall3 batch: ERC20->Permit2 + Permit2->UniversalRouter) ---
  const isErc20Input = tokenIn.address !== zeroAddress;
  const allowanceContracts = useMemo(() => {
    if (!address || !isErc20Input) return [];
    return [
      {
        address: tokenIn.address,
        abi: ERC20_ABI,
        functionName: 'allowance' as const,
        args: [address, ELYSIUM_ADDRESSES.Permit2] as const,
        chainId: elysiumChainId,
      },
      {
        address: ELYSIUM_ADDRESSES.Permit2,
        abi: PERMIT2_ABI,
        functionName: 'allowance' as const,
        args: [address, tokenIn.address, ELYSIUM_ADDRESSES.UniversalRouter] as const,
        chainId: elysiumChainId,
      },
    ];
  }, [address, elysiumChainId, isErc20Input, tokenIn.address]);

  const { data: allowanceRaw, refetch: refetchAllowances } = useReadContracts({
    contracts: allowanceContracts as never,
    query: {
      enabled: walletReady && onElysium && tab === 'swap' && allowanceContracts.length > 0,
      placeholderData: keepPreviousData,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const erc20AllowanceToPermit2 = useMemo(() => {
    const entry = (allowanceRaw as readonly { status?: string; result?: unknown }[] | undefined)?.[0];
    return entry?.status === 'success' && typeof entry.result === 'bigint' ? entry.result : 0n;
  }, [allowanceRaw]);

  const permit2Allowance = useMemo(() => {
    const entry = (allowanceRaw as readonly { status?: string; result?: unknown }[] | undefined)?.[1];
    if (entry?.status === 'success' && Array.isArray(entry.result)) {
      const amount = typeof entry.result[0] === 'bigint' ? entry.result[0] : 0n;
      const expiration =
        typeof entry.result[1] === 'number'
          ? entry.result[1]
          : typeof entry.result[1] === 'bigint'
            ? Number(entry.result[1])
            : 0;
      return { amount, expiration };
    }
    return { amount: 0n, expiration: 0 };
  }, [allowanceRaw]);

  // --- SWAP QUOTING ---
  const swapAmountInWei = useMemo(
    () => parseAmountSafe(swapInput, tokenIn.decimals),
    [swapInput, tokenIn.decimals],
  );
  const debouncedSwapWei = useMemo(
    () => parseAmountSafe(debouncedSwapInput, tokenIn.decimals),
    [debouncedSwapInput, tokenIn.decimals],
  );
  const swapRoute = useMemo(
    () => buildElysiumSwapRoute(tokenIn.address, tokenOut.address),
    [tokenIn.address, tokenOut.address],
  );

  const swapQuoteQuery = useQuery({
    queryKey: [
      'elysium-v4-swap-quote',
      elysiumChainId,
      tokenIn.address,
      tokenOut.address,
      debouncedSwapWei.toString(),
    ],
    enabled:
      mounted &&
      tab === 'swap' &&
      Boolean(elysiumPublicClient) &&
      Boolean(swapRoute) &&
      debouncedSwapWei > 0n,
    retry: false,
    staleTime: 30_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!elysiumPublicClient) {
        throw new Error('Elysium client unavailable.');
      }
      return quoteElysiumV4Swap({
        client: elysiumPublicClient,
        tokenIn: tokenIn.address,
        tokenOut: tokenOut.address,
        amountIn: debouncedSwapWei,
      });
    },
  });

  const isSwapDebouncing = swapAmountInWei !== debouncedSwapWei;
  const swapQuoteLoading = swapAmountInWei > 0n && (isSwapDebouncing || swapQuoteQuery.isFetching);
  const swapQuotedOut =
    swapAmountInWei > 0n && !isSwapDebouncing && !swapQuoteQuery.isError
      ? (swapQuoteQuery.data?.amountOut ?? 0n)
      : 0n;
  const swapMinOut = computeMinAmountOut(swapQuotedOut, slippageBps);
  const swapQuoteFailed =
    swapAmountInWei > 0n &&
    !swapQuoteLoading &&
    (swapQuoteQuery.isError || (swapQuoteQuery.isFetched && swapQuotedOut <= 0n));

  const insufficientSwapBalance =
    walletReady && onElysium && swapAmountInWei > 0n && swapAmountInWei > tokenInBalance;

  const nowSeconds = Math.floor(Date.now() / 1000);
  const needsErc20Approve =
    walletReady &&
    onElysium &&
    isErc20Input &&
    swapAmountInWei > 0n &&
    !insufficientSwapBalance &&
    erc20AllowanceToPermit2 < swapAmountInWei;
  const needsPermit2Approve =
    walletReady &&
    onElysium &&
    isErc20Input &&
    swapAmountInWei > 0n &&
    !insufficientSwapBalance &&
    !needsErc20Approve &&
    (permit2Allowance.amount < swapAmountInWei || permit2Allowance.expiration <= nowSeconds + 60);

  // Receipts for Swap & Approval
  const approvalReceipt = useWalletFirstReceipt({
    hash: approvalTxHash,
    chainId: elysiumChainId,
  });
  const swapReceipt = useWalletFirstReceipt({
    hash: swapTxHash,
    chainId: elysiumChainId,
  });

  useEffect(() => {
    if (!approvalReceipt.isSuccess) return;
    setApprovalStepLabel(null);
    void refetchAllowances();
  }, [approvalReceipt.isSuccess, refetchAllowances]);

  useEffect(() => {
    if (!swapReceipt.isSuccess) return;
    void refetchNativeBalance();
    void refetchErc20Balances();
    void refetchAllowances();
    void swapQuoteQuery.refetch();
  }, [
    refetchAllowances,
    refetchErc20Balances,
    refetchNativeBalance,
    swapQuoteQuery,
    swapReceipt.isSuccess,
  ]);

  const isSwapBusy =
    isSwapWriting ||
    swapReceipt.isLoading ||
    isApprovalWriting ||
    approvalReceipt.isLoading ||
    isSwitchingChain;

  function clearSwapTransient(): void {
    setSwapFeedback(null);
    if (!isSwapWriting && !swapReceipt.isLoading) resetSwapWrite();
    if (!isApprovalWriting && !approvalReceipt.isLoading) resetApprovalWrite();
  }

  function handleFlipTokens(): void {
    clearSwapTransient();
    setTokenInAddress(tokenOut.address);
    setTokenOutAddress(tokenIn.address);
  }

  function handleSelectSwapToken(side: 'in' | 'out', asset: ElysiumSwapAsset): void {
    clearSwapTransient();
    if (side === 'in') {
      if (asset.address.toLowerCase() === tokenOut.address.toLowerCase()) {
        setTokenOutAddress(tokenIn.address);
      }
      setTokenInAddress(asset.address);
    } else {
      if (asset.address.toLowerCase() === tokenIn.address.toLowerCase()) {
        setTokenInAddress(tokenOut.address);
      }
      setTokenOutAddress(asset.address);
    }
  }

  function applySwapPercent(pct: number): void {
    clearSwapTransient();
    if (tokenInBalance <= 0n) return;
    let target = (tokenInBalance * BigInt(pct)) / 100n;
    if (pct === 100 && tokenIn.address === zeroAddress && tokenInBalance > NATIVE_GAS_BUFFER_WEI) {
      target = tokenInBalance - NATIVE_GAS_BUFFER_WEI;
    }
    const formatted = formatEditableDecimal(target, tokenIn.decimals);
    setSwapInput(formatted);
    setDebouncedSwapInput(formatted);
  }

  async function handleSwapPrimaryAction(): Promise<void> {
    setSwapFeedback(null);
    if (!walletReady) {
      setWalletOpen(true);
      return;
    }
    if (!onElysium) {
      const errMsg = await switchOrAddBridgeChain({
        chainId: elysiumChainId,
        switchChainAsync,
        activeConnector,
      });
      if (errMsg) setSwapFeedback(errMsg);
      return;
    }
    if (!swapRoute || swapAmountInWei <= 0n || swapMinOut <= 0n) {
      setSwapFeedback('Enter an amount and wait for a valid quote.');
      return;
    }

    try {
      if (needsErc20Approve) {
        setApprovalStepLabel(`Approving ${tokenIn.symbol} for Permit2...`);
        await writeApprovalAsync({
          address: tokenIn.address,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [ELYSIUM_ADDRESSES.Permit2, maxUint256],
          chainId: elysiumChainId,
        });
        return;
      }

      if (needsPermit2Approve) {
        setApprovalStepLabel(`Authorizing ${tokenIn.symbol} on swap router...`);
        await writeApprovalAsync({
          address: ELYSIUM_ADDRESSES.Permit2,
          abi: PERMIT2_ABI,
          functionName: 'approve',
          args: [
            tokenIn.address,
            ELYSIUM_ADDRESSES.UniversalRouter,
            MAX_UINT160,
            buildPermit2Expiration(),
          ],
          chainId: elysiumChainId,
        });
        return;
      }

      const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
      const encoded = encodeUniversalRouterV4Swap({
        route: swapRoute,
        amountIn: swapAmountInWei,
        minAmountOut: swapMinOut,
        deadline,
      });

      await writeContractAsync({
        address: encoded.to,
        abi: UNIVERSAL_ROUTER_ABI,
        functionName: 'execute',
        args: [encoded.commands, encoded.inputs, encoded.deadline],
        value: encoded.value,
        chainId: elysiumChainId,
      });
    } catch (err) {
      setApprovalStepLabel(null);
      setSwapFeedback(formatWalletError(err, 'Swap could not be submitted. Try again.'));
    }
  }

  // --- BRIDGE TAB: SOURCE BALANCE + QUOTE + LIVE STATUS ---
  const isOriginNative = originToken.address === zeroAddress;
  const { data: originNativeBal } = useBalance({
    address,
    chainId: originChain.id,
    query: {
      enabled: walletReady && tab === 'bridge' && isOriginNative,
      refetchInterval:
        walletReady && tab === 'bridge' && isOriginNative && isVisible ? WALLET_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const { data: originErc20Bal } = useReadContract({
    address: isOriginNative ? undefined : originToken.address,
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: originChain.id,
    query: {
      enabled: walletReady && tab === 'bridge' && !isOriginNative && Boolean(address),
      refetchInterval:
        walletReady && tab === 'bridge' && !isOriginNative && isVisible ? WALLET_POLL_MS : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      retry: false,
    },
  });

  const originBalanceWei = isOriginNative
    ? (originNativeBal?.value ?? 0n)
    : typeof originErc20Bal === 'bigint'
      ? originErc20Bal
      : 0n;

  const bridgeAmountWei = useMemo(
    () => parseAmountSafe(bridgeInput, originToken.decimals),
    [bridgeInput, originToken.decimals],
  );
  const debouncedBridgeWei = useMemo(
    () => parseAmountSafe(debouncedBridgeInput, originToken.decimals),
    [debouncedBridgeInput, originToken.decimals],
  );

  const quoteUserAddress = address ?? PREVIEW_QUOTE_ADDRESS;

  const bridgeQuoteQuery = useQuery<BridgeQuoteResponse>({
    queryKey: [
      'bridge-quote',
      quoteUserAddress,
      originChain.id,
      originToken.address,
      destToken.address,
      debouncedBridgeWei.toString(),
    ],
    enabled: mounted && tab === 'bridge' && debouncedBridgeWei > 0n,
    retry: false,
    staleTime: 15_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    queryFn: () =>
      requestBridgeQuote({
        user: quoteUserAddress,
        recipient: quoteUserAddress,
        originChainId: originChain.id,
        destinationChainId: ELYSIUM_MAINNET.id,
        originCurrency: originToken.address,
        destinationCurrency: destToken.address,
        amount: debouncedBridgeWei.toString(),
      }),
  });

  const isBridgeDebouncing = bridgeAmountWei !== debouncedBridgeWei;
  const bridgeQuoteLoading =
    bridgeAmountWei > 0n && (isBridgeDebouncing || bridgeQuoteQuery.isFetching);
  const bridgeQuote =
    bridgeAmountWei > 0n && !isBridgeDebouncing && !bridgeQuoteQuery.isError
      ? bridgeQuoteQuery.data
      : undefined;

  const insufficientBridgeBalance =
    walletReady &&
    activeChainId === originChain.id &&
    bridgeAmountWei > 0n &&
    bridgeAmountWei > originBalanceWei;

  const bridgeStatusQuery = useQuery({
    queryKey: ['bridge-status', bridgeTrackingId],
    enabled: Boolean(bridgeTrackingId),
    retry: false,
    refetchInterval: (query) => {
      if (!isVisible) return false;
      const st = query.state.data?.status;
      if (st === 'success' || st === 'refund' || st === 'failure') return false;
      return BRIDGE_STATUS_POLL_MS;
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    queryFn: () => fetchBridgeStatus(bridgeTrackingId!),
  });

  function clearBridgeTransient(): void {
    setBridgeFeedback(null);
    setBridgeActiveStepIdx(null);
    setBridgeOriginTxHash(null);
    setBridgeTrackingId(null);
  }

  function handleSelectOriginChain(chain: BridgeSourceChain): void {
    clearBridgeTransient();
    setOriginChainId(chain.id);
    setOriginTokenAddress(chain.tokens[0]!.address);
    const defaultInput = chain.tokens[0]!.symbol === 'USDC' ? '50' : '0.05';
    setBridgeInput(defaultInput);
    setDebouncedBridgeInput(defaultInput);
  }

  function applyBridgePercent(pct: number): void {
    clearBridgeTransient();
    if (originBalanceWei <= 0n) return;
    let target = (originBalanceWei * BigInt(pct)) / 100n;
    if (pct === 100 && isOriginNative) {
      const gasReserve = originChain.id === 1 ? 5_000_000_000_000_000n : 1_000_000_000_000_000n;
      if (originBalanceWei > gasReserve) {
        target = originBalanceWei - gasReserve;
      }
    }
    const formatted = formatEditableDecimal(target, originToken.decimals);
    setBridgeInput(formatted);
    setDebouncedBridgeInput(formatted);
  }

  async function handleBridgePrimaryAction(): Promise<void> {
    setBridgeFeedback(null);
    if (!walletReady || !address) {
      setWalletOpen(true);
      return;
    }

    if (activeChainId !== originChain.id) {
      const errMsg = await switchOrAddBridgeChain({
        chainId: originChain.id,
        switchChainAsync,
        activeConnector,
      });
      if (errMsg) setBridgeFeedback(errMsg);
      return;
    }

    if (!bridgeQuote || bridgeQuote.steps.length === 0) {
      setBridgeFeedback('Wait for a bridge quote before submitting.');
      return;
    }

    try {
      let lastHash: Hex | null = null;
      let resolvedRequestId: string | null = bridgeQuote.requestId;

      for (let i = 0; i < bridgeQuote.steps.length; i += 1) {
        const step = bridgeQuote.steps[i]!;
        setBridgeActiveStepIdx(i);
        if (step.requestId) {
          resolvedRequestId = step.requestId;
        }
        const txHash = await sendTransactionAsync({
          to: getAddress(step.tx.to),
          data: step.tx.data as Hex,
          value: BigInt(step.tx.value),
          chainId: step.tx.chainId,
        });
        lastHash = txHash;
      }

      setBridgeActiveStepIdx(null);
      if (lastHash) {
        setBridgeOriginTxHash(lastHash);
      }
      if (resolvedRequestId) {
        setBridgeTrackingId(resolvedRequestId);
      }
    } catch (err) {
      setBridgeActiveStepIdx(null);
      setBridgeFeedback(formatWalletError(err, 'Bridge transaction cancelled or failed.'));
    }
  }

  async function handleSwitchBackToElysium(): Promise<void> {
    await switchOrAddBridgeChain({
      chainId: elysiumChainId,
      switchChainAsync,
      activeConnector,
    });
  }

  const swapInUsd = computeUsdEstimate(
    swapAmountInWei,
    tokenIn.decimals,
    resolveAssetUsdPrice(tokenIn.address, hypeUsdPrice, quoteUsdPrices ?? undefined),
  );
  const swapOutUsd = computeUsdEstimate(
    swapQuotedOut,
    tokenOut.decimals,
    resolveAssetUsdPrice(tokenOut.address, hypeUsdPrice, quoteUsdPrices ?? undefined),
  );

  const bridgeDeliveryStatus = bridgeStatusQuery.data?.status ?? (bridgeTrackingId ? 'waiting' : null);
  const bridgeDestTxHash = bridgeStatusQuery.data?.txHashes[0] ?? null;
  const bridgeIsBusy = isBridgeSending || bridgeActiveStepIdx !== null || isSwitchingChain;

  const swapButtonLabel = !walletReady
    ? 'Connect wallet'
    : !onElysium
      ? isSwitchingChain
        ? 'Check your wallet…'
        : 'Switch to Elysium'
      : insufficientSwapBalance
        ? `Insufficient ${tokenIn.symbol} balance`
        : isApprovalWriting || approvalReceipt.isLoading
          ? (approvalStepLabel ?? `Approving ${tokenIn.symbol}...`)
          : isSwapWriting || swapReceipt.isLoading
            ? 'Swapping on Elysium...'
            : needsErc20Approve
              ? `1/2 Approve ${tokenIn.symbol}`
              : needsPermit2Approve
                ? `2/2 Authorize ${tokenIn.symbol}`
                : swapAmountInWei <= 0n
                  ? 'Enter an amount'
                  : swapQuoteLoading
                    ? 'Fetching quote…'
                    : swapQuoteFailed
                      ? 'Quote unavailable'
                      : `Swap ${tokenIn.symbol} for ${tokenOut.symbol}`;

  const swapButtonDisabled =
    isSwapBusy ||
    (walletReady &&
      onElysium &&
      (swapAmountInWei <= 0n ||
        insufficientSwapBalance ||
        swapQuoteLoading ||
        swapQuoteFailed ||
        swapMinOut <= 0n));

  const bridgeButtonLabel = !walletReady
    ? 'Connect wallet to bridge'
    : activeChainId !== originChain.id
      ? isSwitchingChain
        ? 'Check your wallet…'
        : `Switch to ${originChain.name}`
      : insufficientBridgeBalance
        ? `Insufficient ${originToken.symbol} on ${originChain.name}`
        : bridgeActiveStepIdx !== null && bridgeQuote
          ? `Confirm step ${bridgeActiveStepIdx + 1}/${bridgeQuote.steps.length} in wallet…`
          : bridgeAmountWei <= 0n
            ? 'Enter an amount'
            : bridgeQuoteLoading
              ? 'Finding fastest route…'
              : !bridgeQuote
                ? 'Bridge quote unavailable'
                : `Bridge ${originToken.symbol} to ${destToken.symbol}`;

  const bridgeButtonDisabled =
    bridgeIsBusy ||
    (walletReady &&
      activeChainId === originChain.id &&
      (bridgeAmountWei <= 0n ||
        insufficientBridgeBalance ||
        bridgeQuoteLoading ||
        !bridgeQuote));

  const bridgeQuoteErrorText = useMemo(() => {
    const err = bridgeQuoteQuery.error;
    if (!err) return null;
    if (err instanceof ApiClientError) return err.message;
    if (isRateLimitError(err)) return RATE_LIMIT_ERROR_MESSAGE;
    return 'No bridge route is available for this amount right now.';
  }, [bridgeQuoteQuery.error]);

  return (
    <div className="mx-auto w-full max-w-[540px] space-y-5">
      {/* Header */}
      <div className="space-y-2 text-center">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--raise)] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--ink2)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--gold)]" aria-hidden="true" />
          <span>Elysium Native Liquidity · ~1s Cross-Chain</span>
        </div>
        <h1 className="font-display text-4xl tracking-tight text-[var(--ink)] sm:text-5xl">
          Swap &amp; Bridge
        </h1>
        <p className="mx-auto max-w-md text-sm text-[var(--ink2)]">
          Swap all 10 Elysium assets directly on-chain or bridge from 7 EVM networks into HYPE,
          KNTQ, or USDC without leaving Pour.
        </p>
      </div>

      {/* Main Terminal Card */}
      <section
        aria-label="Swap and bridge terminal"
        className="pour-card space-y-4 p-4 sm:p-6"
      >
        {/* Mode Switcher */}
        <div
          role="tablist"
          aria-label="Terminal mode"
          className="grid grid-cols-2 gap-1 rounded-full border border-[var(--line)] bg-[var(--paper)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'swap'}
            data-testid="terminal-tab-swap"
            onClick={() => setTab('swap')}
            className={`cursor-pointer rounded-full py-2 text-sm font-bold transition-colors ${
              tab === 'swap'
                ? 'bg-[var(--ink)] text-[var(--paper)]'
                : 'text-[var(--ink2)] hover:text-[var(--ink)]'
            }`}
          >
            Swap on Elysium
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'bridge'}
            data-testid="terminal-tab-bridge"
            onClick={() => setTab('bridge')}
            className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full py-2 text-sm font-bold transition-colors ${
              tab === 'bridge'
                ? 'bg-[var(--ink)] text-[var(--paper)]'
                : 'text-[var(--ink2)] hover:text-[var(--ink)]'
            }`}
          >
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Bridge (~1s)</span>
          </button>
        </div>

        {tab === 'swap' ? (
          <div className="space-y-3" data-testid="swap-panel">
            {/* You Pay Box */}
            <div className="rounded-[18px] border border-[var(--line)] bg-[var(--paper)] p-4">
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink2)]">
                <label htmlFor="swap-pay-input" className="font-semibold">
                  You pay
                </label>
                <span className="font-mono tabular-nums">
                  Bal:{' '}
                  {formatTokenAmount(
                    tokenInBalance,
                    tokenIn.decimals,
                    resolveDisplayDecimals(tokenIn.decimals),
                  )}{' '}
                  {tokenIn.symbol}
                </span>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-3">
                <input
                  id="swap-pay-input"
                  aria-label="Swap input amount"
                  type="text"
                  inputMode="decimal"
                  value={swapInput}
                  onChange={(e) => {
                    clearSwapTransient();
                    setSwapInput(sanitizeDecimalInput(e.target.value));
                  }}
                  placeholder="0.0"
                  className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-bold tabular-nums text-[var(--ink)] outline-none placeholder:text-[var(--ink2)]/45 sm:text-3xl"
                />
                <button
                  type="button"
                  data-testid="swap-select-in"
                  onClick={() => setPickerSide('in')}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--raise)] py-1.5 pr-3 pl-2 text-sm font-bold text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
                >
                  <TokenDot symbol={tokenIn.symbol} color={tokenIn.accentColor} size="sm" />
                  <span>{tokenIn.symbol}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[var(--ink2)]" aria-hidden="true" />
                </button>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs tabular-nums text-[var(--ink2)]">
                  {swapInUsd ? `~${swapInUsd}` : 'Elysium Mainnet'}
                </span>
                <div className="flex items-center gap-1">
                  {PERCENT_PRESETS.map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      disabled={!walletReady || tokenInBalance <= 0n}
                      onClick={() => applySwapPercent(pct)}
                      className="cursor-pointer rounded-full border border-[var(--line)] bg-[var(--raise)] px-2.5 py-0.5 font-mono text-[11px] font-bold text-[var(--ink)] transition-colors hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {pct === 100 ? 'MAX' : `${pct}%`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Flip Button */}
            <div className="relative z-10 -my-1.5 flex justify-center">
              <button
                type="button"
                data-testid="swap-flip-btn"
                aria-label="Flip swap tokens"
                onClick={handleFlipTokens}
                className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border-2 border-[var(--line)] bg-[var(--raise)] text-[var(--ink)] shadow-sm transition-transform hover:scale-105 hover:border-[var(--ink)]"
              >
                <ArrowDownUp className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* You Receive Box */}
            <div className="rounded-[18px] border border-[var(--line)] bg-[var(--paper)] p-4">
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink2)]">
                <span className="font-semibold">You receive</span>
                <span className="font-mono tabular-nums">
                  Bal:{' '}
                  {formatTokenAmount(
                    tokenOutBalance,
                    tokenOut.decimals,
                    resolveDisplayDecimals(tokenOut.decimals),
                  )}{' '}
                  {tokenOut.symbol}
                </span>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-3">
                <div
                  data-testid="swap-estimated-out"
                  className="min-w-0 flex-1 truncate font-mono text-2xl font-bold tabular-nums text-[var(--ink)] sm:text-3xl"
                >
                  {swapQuoteLoading ? (
                    <span className="inline-flex items-center gap-2 text-lg text-[var(--ink2)]">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Quoting…</span>
                    </span>
                  ) : swapQuotedOut > 0n ? (
                    formatTokenAmount(
                      swapQuotedOut,
                      tokenOut.decimals,
                      resolveDisplayDecimals(tokenOut.decimals),
                    )
                  ) : (
                    <span className="text-[var(--ink2)]/45">0.0</span>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="swap-select-out"
                  onClick={() => setPickerSide('out')}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--raise)] py-1.5 pr-3 pl-2 text-sm font-bold text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
                >
                  <TokenDot symbol={tokenOut.symbol} color={tokenOut.accentColor} size="sm" />
                  <span>{tokenOut.symbol}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[var(--ink2)]" aria-hidden="true" />
                </button>
              </div>

              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-[var(--ink2)]">
                <span className="font-mono tabular-nums">{swapOutUsd ? `~${swapOutUsd}` : ' '}</span>
                {swapMinOut > 0n && (
                  <span className="font-mono tabular-nums" data-testid="swap-min-out">
                    Min:{' '}
                    {formatTokenAmount(
                      swapMinOut,
                      tokenOut.decimals,
                      resolveDisplayDecimals(tokenOut.decimals),
                    )}{' '}
                    {tokenOut.symbol}
                  </span>
                )}
              </div>
            </div>

            {/* Route & Slippage Summary */}
            <div className="space-y-2 rounded-[14px] border border-[var(--line)] bg-[var(--paper)] px-3.5 py-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--ink2)]">Route</span>
                <span
                  data-testid="swap-route-pill"
                  className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--ink)]"
                >
                  {swapRoute ? (
                    <>
                      <span>{swapRoute.routeSymbols.join(' -> ')}</span>
                      <span className="text-[var(--ink2)]">
                        · {swapRoute.hopCount === 1 ? 'V4 Direct' : 'V4 2-Hop'}
                      </span>
                    </>
                  ) : (
                    <span>Unavailable</span>
                  )}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--ink2)]">Max slippage</span>
                <div className="flex items-center gap-1">
                  {SLIPPAGE_PRESETS.map((preset) => (
                    <button
                      key={preset.bps}
                      type="button"
                      aria-pressed={slippageBps === preset.bps}
                      onClick={() => {
                        clearSwapTransient();
                        setSlippageBps(preset.bps);
                      }}
                      className={`cursor-pointer rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold transition-colors ${
                        slippageBps === preset.bps
                          ? 'bg-[var(--ink)] text-[var(--paper)]'
                          : 'text-[var(--ink2)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Quote error */}
            {swapQuoteFailed && (
              <div
                role="alert"
                data-testid="swap-quote-error"
                className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_10%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
              >
                <span>
                  {isRateLimitError(swapQuoteQuery.error)
                    ? RATE_LIMIT_ERROR_MESSAGE
                    : 'No live V4 quote returned for this size. Try a smaller amount.'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void swapQuoteQuery.refetch();
                  }}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 underline"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {/* Approval / Swap Feedback */}
            {swapFeedback && (
              <div
                role="alert"
                className="rounded-[14px] border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--ink)]"
              >
                {swapFeedback}
              </div>
            )}

            {approvalTxHash && (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--up)]/35 bg-[color-mix(in_srgb,var(--up)_10%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {approvalReceipt.isSuccess
                      ? 'Token authorized. Click Swap to execute.'
                      : 'Confirming token authorization...'}
                  </span>
                </span>
                <a
                  href={getExplorerTxUrl(approvalTxHash, elysiumChainId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono underline"
                >
                  <span>Explorer</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}

            {swapTxHash &&
              (swapReceipt.isError ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_10%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{swapReceipt.error?.message ?? 'Swap reverted on-chain.'}</span>
                  </span>
                  <a
                    href={getExplorerTxUrl(swapTxHash, elysiumChainId)}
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
                  className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--up)]/35 bg-[color-mix(in_srgb,var(--up)_10%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--up)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{swapReceipt.isSuccess ? 'Swap confirmed on Elysium!' : 'Swap pending...'}</span>
                  </span>
                  <a
                    href={getExplorerTxUrl(swapTxHash, elysiumChainId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono underline"
                  >
                    <span>Explorer</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              ))}

            {/* Primary Swap CTA */}
            <button
              type="button"
              data-testid="swap-submit-btn"
              disabled={swapButtonDisabled}
              onClick={() => {
                void handleSwapPrimaryAction();
              }}
              className="pour-btn pour-btn-solid w-full justify-center disabled:cursor-not-allowed disabled:opacity-55"
            >
              {!walletReady && <Wallet className="h-4 w-4" aria-hidden="true" />}
              <span>{swapButtonLabel}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-3.5" data-testid="bridge-panel">
            {/* Source Chain Selector */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--ink2)]">From network</span>
                <span className="font-mono text-[11px] text-[var(--ink2)]">7 EVM chains live</span>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Source network">
                {BRIDGE_SOURCE_CHAINS.map((chain) => {
                  const active = chain.id === originChain.id;
                  return (
                    <button
                      key={chain.id}
                      type="button"
                      data-testid={`bridge-chain-${chain.id}`}
                      aria-pressed={active}
                      onClick={() => handleSelectOriginChain(chain)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
                        active
                          ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]'
                          : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:border-[var(--ink)]'
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: chain.accentColor }}
                        aria-hidden="true"
                      />
                      <span>{chain.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Source Amount & Asset */}
            <div className="rounded-[18px] border border-[var(--line)] bg-[var(--paper)] p-4">
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink2)]">
                <label htmlFor="bridge-pay-input" className="font-semibold">
                  Send from {originChain.name}
                </label>
                <span className="font-mono tabular-nums">
                  Bal:{' '}
                  {formatTokenAmount(
                    originBalanceWei,
                    originToken.decimals,
                    resolveDisplayDecimals(originToken.decimals),
                  )}{' '}
                  {originToken.symbol}
                </span>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-3">
                <input
                  id="bridge-pay-input"
                  aria-label="Bridge input amount"
                  type="text"
                  inputMode="decimal"
                  value={bridgeInput}
                  onChange={(e) => {
                    clearBridgeTransient();
                    setBridgeInput(sanitizeDecimalInput(e.target.value));
                  }}
                  placeholder="0.0"
                  className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-bold tabular-nums text-[var(--ink)] outline-none placeholder:text-[var(--ink2)]/45 sm:text-3xl"
                />

                <div className="flex shrink-0 items-center gap-1">
                  {originChain.tokens.map((tok) => {
                    const active = tok.address.toLowerCase() === originToken.address.toLowerCase();
                    return (
                      <button
                        key={tok.address}
                        type="button"
                        data-testid={`bridge-origin-token-${tok.symbol}`}
                        aria-pressed={active}
                        onClick={() => {
                          clearBridgeTransient();
                          setOriginTokenAddress(tok.address);
                        }}
                        className={`cursor-pointer rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
                          active
                            ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]'
                            : 'border-[var(--line)] bg-[var(--raise)] text-[var(--ink)] hover:border-[var(--ink)]'
                        }`}
                      >
                        {tok.symbol}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs tabular-nums text-[var(--ink2)]">
                  {bridgeQuote?.amountInUsd ? `~${formatUsd(bridgeQuote.amountInUsd)}` : originChain.name}
                </span>
                <div className="flex items-center gap-1">
                  {PERCENT_PRESETS.map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      disabled={!walletReady || originBalanceWei <= 0n}
                      onClick={() => applyBridgePercent(pct)}
                      className="cursor-pointer rounded-full border border-[var(--line)] bg-[var(--raise)] px-2.5 py-0.5 font-mono text-[11px] font-bold text-[var(--ink)] transition-colors hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {pct === 100 ? 'MAX' : `${pct}%`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Destination Asset on Elysium */}
            <div className="rounded-[18px] border border-[var(--line)] bg-[var(--paper)] p-4">
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink2)]">
                <span className="font-semibold">Receive on Elysium (99901)</span>
                <span className="inline-flex items-center gap-1 font-mono text-[var(--up)]">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  <span>~{bridgeQuote?.timeEstimateSec ?? 1}s arrival</span>
                </span>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-3">
                <div
                  data-testid="bridge-estimated-out"
                  className="min-w-0 flex-1 truncate font-mono text-2xl font-bold tabular-nums text-[var(--ink)] sm:text-3xl"
                >
                  {bridgeQuoteLoading ? (
                    <span className="inline-flex items-center gap-2 text-lg text-[var(--ink2)]">
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Quoting…</span>
                    </span>
                  ) : bridgeQuote ? (
                    formatTokenAmount(
                      bridgeQuote.amountOut,
                      destToken.decimals,
                      resolveDisplayDecimals(destToken.decimals),
                    )
                  ) : (
                    <span className="text-[var(--ink2)]/45">0.0</span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Elysium destination asset">
                  {BRIDGE_DESTINATION_TOKENS.map((tok) => {
                    const active = tok.address.toLowerCase() === destToken.address.toLowerCase();
                    return (
                      <button
                        key={tok.address}
                        type="button"
                        data-testid={`bridge-dest-token-${tok.symbol}`}
                        aria-pressed={active}
                        onClick={() => {
                          clearBridgeTransient();
                          setDestTokenAddress(tok.address);
                        }}
                        className={`cursor-pointer rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
                          active
                            ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]'
                            : 'border-[var(--line)] bg-[var(--raise)] text-[var(--ink)] hover:border-[var(--ink)]'
                        }`}
                      >
                        {tok.symbol}
                      </button>
                    );
                  })}
                </div>
              </div>

              {bridgeQuote && (
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--line)] pt-2.5 text-[11px]">
                  <div>
                    <p className="text-[var(--ink2)]">Est. value</p>
                    <p className="font-mono font-semibold text-[var(--ink)]">
                      {bridgeQuote.amountOutUsd ? formatUsd(bridgeQuote.amountOutUsd) : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[var(--ink2)]">Bridge + gas</p>
                    <p className="font-mono font-semibold text-[var(--ink)]">
                      {bridgeQuote.relayerFeeUsd || bridgeQuote.gasFeeUsd
                        ? formatUsd(
                            Number(bridgeQuote.relayerFeeUsd ?? 0) +
                              Number(bridgeQuote.gasFeeUsd ?? 0),
                          )
                        : '—'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[var(--ink2)]">Steps</p>
                    <p className="font-mono font-semibold text-[var(--ink)]">
                      {bridgeQuote.steps.length} {bridgeQuote.steps.length === 1 ? 'tx' : 'txs'}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Bridge Quote Error */}
            {bridgeQuoteErrorText && bridgeAmountWei > 0n && !bridgeQuoteLoading && (
              <div
                role="alert"
                data-testid="bridge-quote-error"
                className="flex items-center justify-between gap-2 rounded-[14px] border border-[var(--down)]/35 bg-[color-mix(in_srgb,var(--down)_10%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--down)]"
              >
                <span>{bridgeQuoteErrorText}</span>
                <button
                  type="button"
                  onClick={() => {
                    void bridgeQuoteQuery.refetch();
                  }}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 underline"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {/* Bridge Feedback */}
            {bridgeFeedback && (
              <div
                role="alert"
                className="rounded-[14px] border border-[var(--gold)]/45 bg-[color-mix(in_srgb,var(--gold)_12%,var(--paper))] px-3.5 py-2.5 text-xs font-semibold text-[var(--ink)]"
              >
                {bridgeFeedback}
              </div>
            )}

            {/* Live Delivery Tracker */}
            {(bridgeOriginTxHash || bridgeTrackingId) && (
              <div
                data-testid="bridge-delivery-tracker"
                role="status"
                className="space-y-3 rounded-[16px] border border-[var(--up)]/35 bg-[color-mix(in_srgb,var(--up)_9%,var(--paper))] p-4 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold text-[var(--ink)]">
                    {bridgeDeliveryStatus === 'success' ? (
                      <CheckCircle2 className="h-4 w-4 text-[var(--up)]" aria-hidden="true" />
                    ) : (
                      <Loader2 className="h-4 w-4 animate-spin text-[var(--up)]" aria-hidden="true" />
                    )}
                    <span>
                      {bridgeDeliveryStatus === 'success'
                        ? `Arrived on Elysium as ${destToken.symbol}!`
                        : bridgeDeliveryStatus === 'refund' || bridgeDeliveryStatus === 'failure'
                          ? 'Bridge refunded on source chain.'
                          : 'Relayer filling on Elysium...'}
                    </span>
                  </span>
                  <span className="font-mono uppercase text-[var(--ink2)]">
                    {bridgeDeliveryStatus ?? 'submitted'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                  {bridgeOriginTxHash && (
                    <a
                      href={`${originChain.explorerUrl}/tx/${bridgeOriginTxHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--ink)] underline"
                    >
                      <span>{originChain.name} Tx</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                  {bridgeDestTxHash && (
                    <a
                      href={getExplorerTxUrl(bridgeDestTxHash, elysiumChainId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--up)] underline"
                    >
                      <span>Elysium Receipt</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>

                {bridgeDeliveryStatus === 'success' && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {!onElysium && (
                      <button
                        type="button"
                        onClick={() => {
                          void handleSwitchBackToElysium();
                        }}
                        className="pour-btn pour-btn-solid pour-btn-sm text-xs"
                      >
                        Switch to Elysium
                      </button>
                    )}
                    <Link
                      href="/markets"
                      className="pour-btn pour-btn-sm inline-flex items-center gap-1 text-xs"
                    >
                      <span>Trade on Pour</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  </div>
                )}
              </div>
            )}

            {/* Primary Bridge CTA */}
            <button
              type="button"
              data-testid="bridge-submit-btn"
              disabled={bridgeButtonDisabled}
              onClick={() => {
                void handleBridgePrimaryAction();
              }}
              className="pour-btn pour-btn-solid w-full justify-center disabled:cursor-not-allowed disabled:opacity-55"
            >
              {!walletReady && <Wallet className="h-4 w-4" aria-hidden="true" />}
              <span>{bridgeButtonLabel}</span>
            </button>
          </div>
        )}
      </section>

      {/* Bottom Trust Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2 text-xs text-[var(--ink2)]">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-[var(--up)]" aria-hidden="true" />
          <span>
            {tab === 'swap'
              ? '100% non-custodial via Uniswap V4 UniversalRouter'
              : 'Non-custodial cross-chain settlement via Relay Protocol'}
          </span>
        </span>
        <Link href="/markets" className="font-semibold text-[var(--ink)] underline">
          Explore Markets
        </Link>
      </div>

      <TokenPickerModal
        open={pickerSide !== null}
        title={pickerSide === 'in' ? 'Select token to pay' : 'Select token to receive'}
        selectedAddress={pickerSide === 'in' ? tokenIn.address : tokenOut.address}
        balances={elysiumBalances}
        onSelect={(asset) => {
          if (pickerSide) handleSelectSwapToken(pickerSide, asset);
        }}
        onClose={() => setPickerSide(null)}
      />

      <WalletModal open={walletOpen} onClose={() => setWalletOpen(false)} />
    </div>
  );
}
