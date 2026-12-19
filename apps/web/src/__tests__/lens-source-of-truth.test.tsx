import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import { type Address, getAddress, parseEther, zeroAddress, zeroHash } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { ArenaView } from '@/components/arena/ArenaView';
import { MarketsDirectory } from '@/components/markets/MarketsDirectory';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import {
  type PourLensAccountPortfolio,
  type PourLensArenaSnapshot,
  type PourLensTokenOverview,
  deriveHypeUsdFromV3Slot0,
} from '@/lib/lens';

const wagmiMock = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  readContractByFn: new Map<string, unknown>(),
  readContractsHandler: undefined as
    | ((contracts: readonly { functionName?: string; args?: readonly unknown[] }[]) => unknown[])
    | undefined,
  writeContractAsync: vi.fn(),
  publicClientCall: vi.fn(),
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
    usePublicClient: () => ({ call: wagmiMock.publicClientCall }),
    useReadContract: (config: { functionName?: string; query?: { enabled?: boolean } }) => ({
      data:
        config.query?.enabled === false
          ? undefined
          : config.functionName
            ? wagmiMock.readContractByFn.get(config.functionName)
            : undefined,
      isPending: false,
      isError: false,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    }),
    useReadContracts: (config?: {
      contracts?: readonly { functionName?: string; args?: readonly unknown[] }[];
      query?: { enabled?: boolean };
    }) => ({
      data:
        config?.query?.enabled === false
          ? undefined
          : wagmiMock.readContractsHandler && config?.contracts
            ? wagmiMock.readContractsHandler(config.contracts)
            : undefined,
      isPending: false,
      isError: false,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    }),
    useWriteContract: () => ({
      writeContractAsync: wagmiMock.writeContractAsync,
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
    useSwitchChain: () => ({
      switchChainAsync: vi.fn(),
      isPending: false,
    }),
    useConnect: () => ({
      connectors: [],
      connect: vi.fn(),
      connectAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({ disconnect: vi.fn() }),
  };
});

const CONTRACT_ENV_KEYS = [
  'NEXT_PUBLIC_APP_LIVE',
  'NEXT_PUBLIC_API_URL',
  'NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS',
  'NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS',
  'NEXT_PUBLIC_ZAP_ROUTER_ADDRESS',
  'NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS',
  'NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS',
  'NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS',
  'NEXT_PUBLIC_DAILY_ARENA_ADDRESS',
  'NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS',
  'NEXT_PUBLIC_POUR_LENS_ADDRESS',
] as const;

const envBackup = new Map<string, string | undefined>();

function renderWithProviders(ui: ReactElement, qc?: QueryClient) {
  const client = qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(<Providers queryClient={client}>{ui}</Providers>), queryClient: client };
}

const SAMPLE_TOKEN = getAddress('0x347DC1E2a5Df9a31f1CaB1369Fafb82f1a07901d');
const SAMPLE_CREATOR = getAddress('0xA9b665c8d6628b1A7499c9A16585Ce81B5511F9D');
const LIVE_WHYPE_USDC_SQRT = 10073423149988612268315249704428070n; // ~61.859301 USDC/WHYPE

function makeExistingTokenOverview(): PourLensTokenOverview {
  return {
    exists: true,
    token: SAMPLE_TOKEN,
    poolId: `0x${'11'.repeat(32)}`,
    config: {
      token: SAMPLE_TOKEN,
      quoteAsset: zeroAddress,
      creator: SAMPLE_CREATOR,
      launchedAt: 1_765_000_000,
      totalFeeBps: 200,
      feeLocked: false,
      antiSniperEnabled: false,
      isCto: false,
      tokenIsCurrency0: false,
      vaultMode: 0,
      dividendRewardAsset: ELYSIUM_ADDRESSES.USDC,
      xHandleHash: zeroHash,
    },
    poolKey: {
      currency0: zeroAddress,
      currency1: SAMPLE_TOKEN,
      fee: 0x800000,
      tickSpacing: 200,
      hooks: getAddress('0x1111000000000000000000000000000000000002'),
    },
    // tokenIsCurrency0=false, priceQuote ~ 0.000000045 HYPE/token
    sqrtPriceX96: 373_540_000_000_000_000_000_000_000_000_000n,
    tick: 169000,
    liquidity: 10n ** 22n,
    effectiveBuyFeeBps: 200,
    totalSupply: 1_000_000_000n * 10n ** 18n,
    deadBalance: 0n,
    totalTokenBurned: 0n,
    tokenBuybackPending: 0n,
    lastTokenBuybackAt: 0,
    pendingPoolCreatorFees: 0n,
    ctoOriginAddress: zeroAddress,
    dividend: {
      registered: true,
      quoteAsset: zeroAddress,
      rewardAsset: ELYSIUM_ADDRESSES.USDC,
      accRewardPerShare: 10n ** 18n,
      eligibleSupply: 100_000_000n * 10n ** 18n,
      pendingQuote: parseEther('0.25'),
      totalConverted: 42_500_000n, // 42.50 USDC
      totalClaimed: 10_000_000n,
      lastConvertAt: Math.floor(Date.now() / 1000) - 600,
      firstPendingSince: 0,
      emergencyReady: false,
    },
    teamSplits: [],
  };
}

beforeEach(() => {
  for (const key of CONTRACT_ENV_KEYS) {
    envBackup.set(key, process.env[key]);
  }
  process.env.NEXT_PUBLIC_APP_LIVE = 'true';
  process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.test';
  process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
  process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
  process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
  process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
  process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
  process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
  process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
  process.env.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS = '0x1111000000000000000000000000000000000008';
  process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000009';

  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.readContractByFn.clear();
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({ data: '0x' });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of envBackup.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('PourLens on-chain source of truth (H6)', () => {
  it('converts live WHYPE/USDC V3 sqrtPriceX96 accurately on-chain', () => {
    const usd = deriveHypeUsdFromV3Slot0(LIVE_WHYPE_USDC_SQRT);
    expect(usd).not.toBeNull();
    expect(usd!).toBeCloseTo(61.859301, 4);
  });

  it('renders a real on-chain token via PourLens with live price, dividends, and history-unavailable note when the API fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('indexer down'));

    const overview = makeExistingTokenOverview();
    wagmiMock.readContractsHandler = () => [
      { status: 'success', result: overview },
      { status: 'success', result: 'On-Chain Proof Token' },
      { status: 'success', result: 'OCPT' },
      { status: 'success', result: [LIVE_WHYPE_USDC_SQRT, 235073, 0, 0, 0, 0, true] },
    ];

    renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'On-Chain Proof Token' })).toBeInTheDocument();
      expect(screen.getByTestId('history-unavailable-note')).toHaveTextContent(
        /Trade history and candles are temporarily unavailable/i,
      );
    });
    expect(screen.queryByText(/Token Not Found/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('live-hype-price')).toHaveTextContent(/HYPE \$61\.86/);
    expect(screen.getByText('$42.50')).toBeInTheDocument();
    expect(screen.getByTestId('lens-dividend-stats')).toHaveTextContent(/42\.5 USDC distributed/i);
  });

  it('shows "Token Not Found" ONLY when PourLens reports exists == false', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('indexer down'));

    const missingOverview: PourLensTokenOverview = {
      ...makeExistingTokenOverview(),
      exists: false,
    };
    wagmiMock.readContractsHandler = () => [
      { status: 'success', result: missingOverview },
      { status: 'failure' },
      { status: 'failure' },
      { status: 'success', result: [LIVE_WHYPE_USDC_SQRT, 235073, 0, 0, 0, 0, true] },
    ];

    renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN} />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: /Token Not Found/i })).toBeInTheDocument();
    });
  });

  it('reads Portfolio balances and claimables from PourLens.getAccountPortfolio even when indexer token list is down', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('indexer down'));
    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;

    const portfolio: PourLensAccountPortfolio = {
      account: SAMPLE_CREATOR,
      nativeBalance: parseEther('12.5'),
      arenaClaimablePrize: parseEther('1.25'),
      tokenPositions: [],
      assetClaims: [
        {
          asset: zeroAddress,
          referralClaimable: parseEther('0.5'),
          pendingDeferredReferral: 0n,
          teamClaimable: parseEther('0.75'),
        },
      ],
    };
    wagmiMock.readContractByFn.set('getAccountPortfolio', portfolio);

    renderWithProviders(<PortfolioView />);

    await waitFor(() => {
      expect(screen.getByTestId('portfolio-native-balance')).toHaveTextContent('12.5 HYPE');
      expect(screen.getByTestId('portfolio-markets-error')).toHaveTextContent(
        'Live data is unavailable right now.',
      );
    });
    expect(screen.getByText('2.5 HYPE')).toBeInTheDocument(); // 1.25 + 0.5 + 0.75
  });

  it('renders live Arena pot and epoch from PourLens.getArenaSnapshot when indexer API fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('indexer down'));
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const snapshot: PourLensArenaSnapshot = {
      epoch: 20450n,
      currentEpoch: 20450n,
      epochStart: nowSec - 3600n,
      epochEnd: nowSec + 82_800n,
      challengeWindowEnd: nowSec + 83_700n,
      epochPot: parseEther('5.5'),
      pendingHookArenaPot: parseEther('0.5'),
      finalized: false,
      challengeWindowOpen: false,
      canFinalize: false,
      leadingToken: SAMPLE_TOKEN,
      leadingTokenScore: 1000n,
      topReferrers: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
      topReferrerScores: [0n, 0n, 0n, 0n, 0n],
      tokens: [],
      referrers: [],
    };
    wagmiMock.readContractsHandler = () => [
      { status: 'success', result: snapshot },
      { status: 'success', result: [LIVE_WHYPE_USDC_SQRT, 235073, 0, 0, 0, 0, true] },
    ];

    renderWithProviders(<ArenaView />);

    await waitFor(() => {
      expect(screen.getByTestId('arena-history-unavailable')).toBeInTheDocument();
    });
    expect(screen.getByText(/6 HYPE/i)).toBeInTheDocument();
  });

  it('does not collide in React Query cache when navigating Markets -> Portfolio -> Markets', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const tokenListResponse = {
      items: [
        {
          address: SAMPLE_TOKEN,
          poolId: `0x${'11'.repeat(32)}`,
          name: 'Sample Token',
          symbol: 'SMPL',
          creator: SAMPLE_CREATOR,
          quoteAsset: ELYSIUM_ADDRESSES.KNTQ,
          vaultMode: 3,
          dividendRewardAsset: zeroAddress,
          xHandleHash: zeroHash,
          xHandle: null,
          isCto: false,
          ctoOriginAddress: null,
          totalFeeBps: 100,
          feeLocked: false,
          antiSniperEnabled: false,
          launchedAt: nowSec - 60,
          priceUsd: '0.00000285',
          price24hRefUsd: '0.00000285',
          marketCapUsd: '2850',
          volume24hUsd: '8.22',
          totalDividendsUsd: '0',
          imageUrl: null,
        },
      ],
      nextCursor: null,
      hasMore: false,
      limit: 24,
    };
    const statsResponse = {
      dailyPotUsd: '0',
      dailyPotHype: '0',
      totalUnclaimedXUsd: '0',
      totalDividendsPaidUsd: '0',
      totalPourBurned: '0',
      totalLaunches: 1,
      totalVolume24hUsd: '8.22',
      hypeUsdPrice: '66.00',
      hypeUsdAsOf: nowSec,
      quoteUsdPrices: {
        [zeroAddress]: '66.00',
        [ELYSIUM_ADDRESSES.KNTQ]: '0.21',
      },
      freshnessState: 'live',
      indexedBlock: 100,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/v1/tokens')) {
        return Promise.resolve(
          new Response(JSON.stringify(tokenListResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/v1/stats')) {
        return Promise.resolve(
          new Response(JSON.stringify(statsResponse), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('/v1/claims')) {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    const portfolio: PourLensAccountPortfolio = {
      account: SAMPLE_CREATOR,
      nativeBalance: parseEther('1.127'),
      arenaClaimablePrize: 0n,
      tokenPositions: [
        {
          token: SAMPLE_TOKEN,
          balance: parseEther('1717607'),
          pendingDividend: 0n,
          dividendRewardAsset: zeroAddress,
          dividendExcluded: false,
        },
      ],
      assetClaims: [
        {
          asset: zeroAddress,
          referralClaimable: 0n,
          pendingDeferredReferral: 0n,
          teamClaimable: 0n,
        },
      ],
    };
    wagmiMock.readContractByFn.set('getAccountPortfolio', portfolio);

    // 1. Visit /markets first (populates infinite token list cache)
    const sharedQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderWithProviders(<MarketsDirectory />, sharedQc);
    await waitFor(() => {
      expect(screen.getByText('Sample Token')).toBeInTheDocument();
    });
    first.unmount();

    // 2. Navigate SPA to /portfolio sharing the exact same QueryClient
    const second = renderWithProviders(<PortfolioView />, sharedQc);
    await waitFor(() => {
      expect(screen.getByTestId('portfolio-native-balance')).toHaveTextContent('1.127 HYPE');
      expect(screen.getByTestId(`portfolio-balance-${SAMPLE_TOKEN.toLowerCase()}`)).toHaveTextContent(
        '1,717,607 $SMPL',
      );
    });
    second.unmount();

    // 3. Navigate SPA back to /markets sharing the exact same QueryClient
    const third = renderWithProviders(<MarketsDirectory />, sharedQc);
    await waitFor(() => {
      expect(screen.getByText('Sample Token')).toBeInTheDocument();
    });
    third.unmount();
  });
});
