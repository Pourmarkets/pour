import { ELYSIUM_ADDRESSES, FILLER_ASSET_SPECS } from '@pour/shared';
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
  getFillerOnlyDividendAssets,
  isFillerOnlyDividendAsset,
} from '@/lib/launch';
import type { TokenDividendItem, TokenSummary } from '@/lib/schemas';

vi.mock('next/navigation', () => ({
  usePathname: () => '/token/0x111100000000000000000000000000000000901d',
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

  it('derives the filler-only dividend asset list from the shared UI routing catalog and responds to live V3 route sets', () => {
    const assets = getFillerOnlyDividendAssets();
    const symbols = assets.map((asset) => asset.symbol);

    // Every asset in FILLER_ASSET_SPECS must appear, including UBTC, UETH, KNTQ, kHYPE, and equities.
    expect(assets).toHaveLength(FILLER_ASSET_SPECS.length);
    for (const spec of FILLER_ASSET_SPECS) {
      expect(symbols).toContain(spec.symbol);
    }
    // Native HYPE and V3-routed USDC are not filler-only.
    expect(symbols).not.toContain('HYPE');
    expect(symbols).not.toContain('USDC');
    expect(isFillerOnlyDividendAsset(zeroAddress)).toBe(false);
    expect(isFillerOnlyDividendAsset(ELYSIUM_ADDRESSES.USDC)).toBe(false);
    expect(isFillerOnlyDividendAsset(ELYSIUM_ADDRESSES.UBTC)).toBe(true);

    // When on-chain getPairRoute reports a live V3 pool for UBTC and USDC, UBTC drops off the filler-only list.
    const customV3Set = new Set<string>([
      ELYSIUM_ADDRESSES.USDC.toLowerCase(),
      ELYSIUM_ADDRESSES.UBTC.toLowerCase(),
    ]);
    const liveAssets = getFillerOnlyDividendAssets(customV3Set);
    expect(liveAssets.map((a) => a.symbol)).not.toContain('UBTC');
    expect(liveAssets.map((a) => a.symbol)).toContain('UETH');
    expect(liveAssets.map((a) => a.symbol)).toContain('EQTSLA');
  });

  it('lists every filler-only asset dynamically in DocsView Known limits without listing USDC', () => {
    render(<DocsView />);
    const limitsItem = screen.getByTestId('docs-filler-only-limits');
    const assetsSpan = screen.getByTestId('docs-filler-only-assets');
    const expectedList = getFillerOnlyDividendAssets()
      .map((a) => a.symbol)
      .join(', ');

    expect(limitsItem).toHaveTextContent(/HardAssetFiller/i);
    expect(limitsItem).toHaveTextContent(/no emergency TWAP backup/i);
    expect(assetsSpan.textContent).toBe(expectedList);
    expect(assetsSpan.textContent).toContain('UBTC');
    expect(assetsSpan.textContent).toContain('UETH');
    expect(assetsSpan.textContent).toContain('KNTQ');
    expect(assetsSpan.textContent).toContain('kHYPE');
    expect(assetsSpan.textContent).toContain('EQTSLA');
    expect(assetsSpan.textContent).not.toContain('USDC');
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

  it('shows filler rate, age, and spread on ClaimableDividendBox for filler-paid tokens and omits it for V3/direct tokens', () => {
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
    process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
    process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
    process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
    process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
    process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
    process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
    process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000009';

    const now = Math.floor(Date.now() / 1000);
    wagmiMock.readContractByFn.set(
      'filler',
      '0x5555000000000000000000000000000000000001',
    );
    wagmiMock.readContractByFn.set('rates', [66_138n, now - 240, 3600, 50]);

    const ubtcToken = makeToken({ dividendRewardAsset: ELYSIUM_ADDRESSES.UBTC });
    const recentConversions: TokenDividendItem[] = [
      {
        id: 'conv-latest',
        blockNumber: 500,
        blockTimestamp: now - 180,
        quoteAsset: zeroAddress,
        rewardAsset: ELYSIUM_ADDRESSES.UBTC,
        quoteSpent: (15_120_000_000_000_000_000n).toString(),
        rewardReceived: (1_000_000n).toString(),
        amountUsd: '950.00',
        viaFiller: true,
        isEmergency: false,
        txHash: '0x00000000000000000000000000000000000000000000000000000000000000cc',
      },
    ];

    const { rerender } = renderWithProviders(
      <ClaimableDividendBox token={ubtcToken} recentConversions={recentConversions} />,
    );

    const fillerSummaryEl = screen.getByTestId('filler-rate-summary');
    expect(fillerSummaryEl).toHaveTextContent('Converted at 1 UBTC = 1,512 HYPE');
    expect(fillerSummaryEl).toHaveTextContent(/rate updated \d+ min ago/i);
    expect(fillerSummaryEl).toHaveTextContent('0.50% spread');

    // V3-routed USDC token must not display a filler-rate summary.
    const usdcToken = makeToken({ dividendRewardAsset: ELYSIUM_ADDRESSES.USDC });
    rerender(
      <Providers>
        <ClaimableDividendBox token={usdcToken} recentConversions={[]} />
      </Providers>,
    );
    expect(screen.queryByTestId('filler-rate-summary')).not.toBeInTheDocument();

    // Direct pair HYPE token must not display a filler-rate summary.
    const hypeToken = makeToken({ dividendRewardAsset: zeroAddress });
    rerender(
      <Providers>
        <ClaimableDividendBox token={hypeToken} recentConversions={[]} />
      </Providers>,
    );
    expect(screen.queryByTestId('filler-rate-summary')).not.toBeInTheDocument();
  });
});
