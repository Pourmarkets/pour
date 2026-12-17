import { ELYSIUM_ADDRESSES, FILLER_ONLY_ASSET_ADDRESSES, V4_DIVIDEND_POOLS } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { type ReactElement } from 'react';
import { type Address, getAddress, zeroAddress, zeroHash } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { DocsView } from '@/components/docs/DocsView';
import { ClaimableDividendBox } from '@/components/token/ClaimableDividendBox';
import {
  formatFillerConversionSummary,
  formatV4RouteSummary,
  getFillerOnlyDividendAssets,
  hasNonZeroPairRoute,
  isDividendAssetPayable,
  isFillerOnlyDividendAsset,
} from '@/lib/launch';
import type { TokenDividendItem, TokenSummary } from '@/lib/schemas';

vi.mock('next/navigation', () => ({
  usePathname: () => '/token/0x111100000000000000000000000000000000901d',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const wagmiMock = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  readContractByFn: new Map<string, unknown>(),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiMock.address,
      isConnected: wagmiMock.isConnected,
      chainId: wagmiMock.chainId,
    }),
    useChainId: () => wagmiMock.chainId,
    useReadContract: (config?: { functionName?: string; query?: { enabled?: boolean } }) => ({
      data:
        config?.query?.enabled === false
          ? undefined
          : config?.functionName
            ? wagmiMock.readContractByFn.get(config.functionName)
            : undefined,
      isPending: false,
      isError: false,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    }),
    useReadContracts: () => ({
      data: undefined,
      isPending: false,
      isError: false,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    }),
    useWriteContract: () => ({
      writeContractAsync: vi.fn(),
      data: undefined,
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
    useWaitForTransactionReceipt: () => ({
      data: undefined,
      isLoading: false,
      isSuccess: false,
    }),
  };
});

const CONTRACT_ENV_KEYS = [
  'NEXT_PUBLIC_APP_LIVE',
  'NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS',
  'NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS',
  'NEXT_PUBLIC_ZAP_ROUTER_ADDRESS',
  'NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS',
  'NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS',
  'NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS',
  'NEXT_PUBLIC_DAILY_ARENA_ADDRESS',
  'NEXT_PUBLIC_POUR_LENS_ADDRESS',
] as const;

const envBackup = new Map<string, string | undefined>();

function renderWithProviders(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<Providers queryClient={qc}>{ui}</Providers>);
}

function makeToken(overrides: Partial<TokenSummary>): TokenSummary {
  return {
    address: getAddress('0x111100000000000000000000000000000000901d'),
    poolId: '0x0000000000000000000000000000000000000000000000000000000000000001',
    name: 'BitCat',
    symbol: 'BCAT',
    imageUrl: null,
    quoteAsset: zeroAddress,
    creator: getAddress('0x2222000000000000000000000000000000000001'),
    launchedAt: 1_750_000_000,
    totalFeeBps: 200,
    feeLocked: false,
    antiSniperEnabled: true,
    isCto: false,
    ctoOriginAddress: null,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.UBTC,
    xHandle: null,
    xHandleHash: zeroHash,
    priceUsd: '0.0064',
    marketCapUsd: '6400000',
    volume24hUsd: '125000',
    totalDividendsUsd: '4200',
    ...overrides,
  };
}

describe('H12 — Honest filler-only dividend limits and live rate transparency', () => {
  beforeEach(() => {
    for (const key of CONTRACT_ENV_KEYS) {
      envBackup.set(key, process.env[key]);
    }
    wagmiMock.address = undefined;
    wagmiMock.isConnected = false;
    wagmiMock.readContractByFn.clear();
  });

  afterEach(() => {
    for (const [key, prev] of envBackup.entries()) {
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
    envBackup.clear();
  });

  it('derives the filler-only dividend asset list excluding live V4-routed assets and marks V4 routes payable with zero filler stock', () => {
    const assets = getFillerOnlyDividendAssets();
    const symbols = assets.map((asset) => asset.symbol);

    // Only UETH, XAUt0, and the Tier-3 equities without live hookless V4 HYPE pools are filler-only.
    expect(assets).toHaveLength(FILLER_ONLY_ASSET_ADDRESSES.size);
    for (const expectedFillerOnly of ['UETH', 'XAUt0', 'EQAAPL', 'EQAMZN', 'EQGOOG', 'EQMETA', 'EQMSFT', 'EQMU', 'EQNVDA', 'EQANT', 'EQSPY', 'EQQQQ']) {
      expect(symbols).toContain(expectedFillerOnly);
    }
    // Native HYPE and all 9 V4-routed assets are NOT filler-only.
    expect(symbols).not.toContain('HYPE');
    for (const v4Pool of V4_DIVIDEND_POOLS) {
      expect(symbols).not.toContain(v4Pool.symbol);
      expect(isFillerOnlyDividendAsset(v4Pool.address)).toBe(false);
    }
    expect(isFillerOnlyDividendAsset(zeroAddress)).toBe(false);
    expect(isFillerOnlyDividendAsset(ELYSIUM_ADDRESSES.UETH)).toBe(true);

    // A live V4 PairRoute (venue === 2) counts as payable with zero filler stock and no filler rate.
    const v4Route = {
      venue: 2,
      hop1: {
        currency0: zeroAddress,
        currency1: ELYSIUM_ADDRESSES.UBTC,
        fee: 3000,
        tickSpacing: 60,
        hooks: zeroAddress,
      },
      hasHop2: false,
      hop2: { currency0: zeroAddress, currency1: zeroAddress, fee: 0, tickSpacing: 0, hooks: zeroAddress },
      twapPool: zeroAddress,
      v3FeeTier: 0,
      maxClipQuote: 8_000_000_000_000_000_000n,
    };
    expect(hasNonZeroPairRoute(v4Route)).toBe(true);
    expect(
      isDividendAssetPayable(
        {
          isSameAsPair: false,
          hasPairRoute: hasNonZeroPairRoute(v4Route),
          fillerBalance: 0n,
          fillerRate: null,
        },
        1_750_000_000,
      ),
    ).toBe(true);

    // When on-chain getPairRoute reports a live route for UETH too, UETH drops off the filler-only list.
    const customDexSet = new Set<string>([
      ...V4_DIVIDEND_POOLS.map((p) => p.address.toLowerCase()),
      ELYSIUM_ADDRESSES.UETH.toLowerCase(),
    ]);
    const liveAssets = getFillerOnlyDividendAssets(customDexSet);
    expect(liveAssets.map((a) => a.symbol)).not.toContain('UETH');
    expect(liveAssets.map((a) => a.symbol)).toContain('EQNVDA');
  });

  it('lists only UETH, XAUt0, and Tier-3 equities in DocsView Known limits and excludes V4-routed assets', () => {
    render(<DocsView activeSlug="limits" />);
    const limitsItem = screen.getByTestId('docs-filler-only-limits');
    const assetsSpan = screen.getByTestId('docs-filler-only-assets');
    const expectedList = getFillerOnlyDividendAssets()
      .map((a) => a.symbol)
      .join(', ');

    expect(limitsItem).toHaveTextContent(/HardAssetFiller/i);
    expect(limitsItem).toHaveTextContent(/no emergency TWAP backup/i);
    expect(assetsSpan.textContent).toBe(expectedList);
    expect(assetsSpan.textContent).toContain('UETH');
    expect(assetsSpan.textContent).toContain('XAUt0');
    expect(assetsSpan.textContent).toContain('EQNVDA');
    expect(assetsSpan.textContent).toContain('EQAAPL');
    for (const v4Pool of V4_DIVIDEND_POOLS) {
      expect(assetsSpan.textContent).not.toContain(v4Pool.symbol);
    }
  });

  it('formats filler conversion rate, age, spread, and delta vs previous conversion in plain words', () => {
    const now = 1_750_000_240;
    const conversions: TokenDividendItem[] = [
      {
        id: 'conv-2',
        blockNumber: 200,
        blockTimestamp: now - 120,
        quoteAsset: zeroAddress,
        rewardAsset: ELYSIUM_ADDRESSES.UBTC,
        // 15.12 HYPE (18 dec) -> 0.01 UBTC (8 dec) => 1 UBTC = 1,512 HYPE
        quoteSpent: (15_120_000_000_000_000_000n).toString(),
        rewardReceived: (1_000_000n).toString(),
        amountUsd: '950.00',
        viaFiller: true,
        isEmergency: false,
        txHash: '0x00000000000000000000000000000000000000000000000000000000000000aa',
      },
      {
        id: 'conv-1',
        blockNumber: 150,
        blockTimestamp: now - 3600,
        quoteAsset: zeroAddress,
        rewardAsset: ELYSIUM_ADDRESSES.UBTC,
        // 15.00 HYPE -> 0.01 UBTC => 1 UBTC = 1,500 HYPE (+0.80% move)
        quoteSpent: (15_000_000_000_000_000_000n).toString(),
        rewardReceived: (1_000_000n).toString(),
        amountUsd: '940.00',
        viaFiller: true,
        isEmergency: false,
        txHash: '0x00000000000000000000000000000000000000000000000000000000000000bb',
      },
    ];

    const summary = formatFillerConversionSummary({
      quoteSymbol: 'HYPE',
      quoteDecimals: 18,
      rewardSymbol: 'UBTC',
      rewardDecimals: 8,
      fillerRate: {
        rewardPerQuoteE18: 66_138n, // ~1 UBTC = 1,512 HYPE gross
        updatedAt: now - 240, // 4 min ago
        maxAge: 3600,
        spreadBps: 50,
      },
      recentConversions: conversions,
      nowSeconds: now,
    });

    expect(summary.isStale).toBe(false);
    expect(summary.text).toContain('Converted at 1 UBTC = 1,512 HYPE');
    expect(summary.text).toContain('rate updated 4 min ago');
    expect(summary.text).toContain('0.50% spread');
    expect(summary.text).toContain('+0.80% vs last rate');

    // Stale rate is explicitly flagged when older than maxAge
    const stale = formatFillerConversionSummary({
      quoteSymbol: 'HYPE',
      quoteDecimals: 18,
      rewardSymbol: 'UBTC',
      rewardDecimals: 8,
      fillerRate: {
        rewardPerQuoteE18: 66_138n,
        updatedAt: now - 7200,
        maxAge: 3600,
        spreadBps: 50,
      },
      recentConversions: [],
      nowSeconds: now,
    });
    expect(stale.isStale).toBe(true);
    expect(stale.text).toContain('Filler rate 1 UBTC =');
    expect(stale.text).toContain('(stale)');
  });

  it('shows Uniswap V4 pool info for V4-routed tokens and filler rate only for filler-paid tokens', () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
    process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
    process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
    process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
    process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
    process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
    process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
    process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000009';

    expect(
      formatV4RouteSummary({
        quoteAsset: zeroAddress,
        rewardAsset: ELYSIUM_ADDRESSES.UBTC,
        quoteSymbol: 'HYPE',
        rewardSymbol: 'UBTC',
      }),
    ).toBe('Converted on Uniswap V4, HYPE/UBTC 0.30%');
    expect(
      formatV4RouteSummary({
        quoteAsset: ELYSIUM_ADDRESSES.USDC,
        rewardAsset: ELYSIUM_ADDRESSES.WSPYX,
        quoteSymbol: 'USDC',
        rewardSymbol: 'wSPYx',
      }),
    ).toBe('Converted on Uniswap V4, USDC/HYPE 0.30% -> HYPE/wSPYx 0.30%');

    const now = Math.floor(Date.now() / 1000);
    wagmiMock.readContractByFn.set(
      'filler',
      '0x5555000000000000000000000000000000000001',
    );
    wagmiMock.readContractByFn.set('rates', [40_000_000_000_000_000n, now - 240, 3600, 50]);

    // 1. Filler-paid UETH token shows filler rate, age, and spread — and NO V4 pool summary.
    const uethToken = makeToken({ dividendRewardAsset: ELYSIUM_ADDRESSES.UETH });
    const recentConversions: TokenDividendItem[] = [
      {
        id: 'conv-latest',
        blockNumber: 500,
        blockTimestamp: now - 180,
        quoteAsset: zeroAddress,
        rewardAsset: ELYSIUM_ADDRESSES.UETH,
        // 25 HYPE -> 1 UETH => 1 UETH = 25 HYPE
        quoteSpent: (25_000_000_000_000_000_000n).toString(),
        rewardReceived: (1_000_000_000_000_000_000n).toString(),
        amountUsd: '1500.00',
        viaFiller: true,
        isEmergency: false,
        txHash: '0x00000000000000000000000000000000000000000000000000000000000000cc',
      },
    ];

    const { rerender } = renderWithProviders(
      <ClaimableDividendBox token={uethToken} recentConversions={recentConversions} />,
    );

    const fillerSummaryEl = screen.getByTestId('filler-rate-summary');
    expect(fillerSummaryEl).toHaveTextContent('Converted at 1 UETH = 25 HYPE');
    expect(fillerSummaryEl).toHaveTextContent(/rate updated \d+ min ago/i);
    expect(fillerSummaryEl).toHaveTextContent('0.50% spread');
    expect(screen.queryByTestId('v4-route-summary')).not.toBeInTheDocument();

    // 2. V4-routed UBTC token shows the Uniswap V4 pool instead of filler rate.
    const ubtcToken = makeToken({ dividendRewardAsset: ELYSIUM_ADDRESSES.UBTC });
    rerender(
      <Providers>
        <ClaimableDividendBox token={ubtcToken} recentConversions={[]} />
      </Providers>,
    );
    expect(screen.queryByTestId('filler-rate-summary')).not.toBeInTheDocument();
    expect(screen.getByTestId('v4-route-summary')).toHaveTextContent(
      'Converted on Uniswap V4, HYPE/UBTC 0.30%',
    );

    // 3. Direct pair HYPE token displays neither filler rate nor V4 pool summary.
    const hypeToken = makeToken({ dividendRewardAsset: zeroAddress });
    rerender(
      <Providers>
        <ClaimableDividendBox token={hypeToken} recentConversions={[]} />
      </Providers>,
    );
    expect(screen.queryByTestId('filler-rate-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('v4-route-summary')).not.toBeInTheDocument();
  });
});
