import fs from 'node:fs';
import path from 'node:path';
import { ELYSIUM_ADDRESSES, type UnclaimedXVault } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import {
  type Address,
  encodeAbiParameters,
  getAddress,
  parseEther,
  zeroAddress,
  zeroHash,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { metadata as homeMetadata } from '@/app/page';
import { metadata as launchMetadata } from '@/app/launch/page';
import { Providers } from '@/components/Providers';
import { ArenaReferrerTable } from '@/components/arena/ArenaReferrerTable';
import { XClaimModal } from '@/components/claim/XClaimModal';
import { LaunchForm } from '@/components/launch/LaunchForm';
import { Navbar } from '@/components/layout/Navbar';
import { MarketTokenRow } from '@/components/markets/MarketTokenRow';
import { matchesMarketsFilter } from '@/components/markets/MarketsDirectory';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { CandleChart } from '@/components/token/CandleChart';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { patchTokenTradeInCache, pourQueryKeys } from '@/hooks/useLiveStream';
import { formatV4RouteSummary } from '@/lib/launch';
import {
  type PourLensAccountPortfolio,
  type PourLensArenaSnapshot,
  computeAssetAmountUsd,
  mergeArenaLeaderboardWithLens,
  resolveEffectiveLiveHypeUsd,
} from '@/lib/lens';
import { getLiveEventsSnapshot, resetLiveFeedForTests } from '@/lib/liveFeed';
import { derivePoolKey, simulateZapSell } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';

vi.mock('next/navigation', () => ({
  usePathname: () => '/markets',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const wagmiMock = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  nativeBalanceWei: undefined as bigint | undefined,
  readContractHandler: undefined as
    | ((config: {
        address?: Address;
        functionName?: string;
        args?: readonly unknown[];
        query?: { enabled?: boolean };
      }) => { data: unknown })
    | undefined,
  readContractsHandler: undefined as
    | ((
        contracts: readonly {
          address?: Address;
          functionName?: string;
          args?: readonly unknown[];
        }[],
      ) => readonly { status: 'success' | 'failure'; result?: unknown }[])
    | undefined,
  writeContractAsync: vi.fn(),
  resetWrite: vi.fn(),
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
    useBalance: () => ({
      data:
        wagmiMock.isConnected && wagmiMock.nativeBalanceWei !== undefined
          ? { value: wagmiMock.nativeBalanceWei, decimals: 18, symbol: 'HYPE' }
          : undefined,
    }),
    usePublicClient: () => ({ call: wagmiMock.publicClientCall }),
    useReadContract: (config: {
      address?: Address;
      functionName?: string;
      args?: readonly unknown[];
      query?: { enabled?: boolean };
    }) => {
      if (config.query?.enabled === false) {
        return { data: undefined, isLoading: false, refetch: vi.fn() };
      }
      if (wagmiMock.readContractHandler) {
        return {
          ...wagmiMock.readContractHandler(config),
          isLoading: false,
          refetch: vi.fn(),
        };
      }
      return { data: undefined, isLoading: false, refetch: vi.fn() };
    },
    useReadContracts: (config?: {
      contracts?: readonly {
        address?: Address;
        functionName?: string;
        args?: readonly unknown[];
      }[];
      query?: { enabled?: boolean };
    }) => {
      if (config?.query?.enabled === false) {
        return { data: undefined, isLoading: false, refetch: vi.fn() };
      }
      return {
        data:
          wagmiMock.readContractsHandler && config?.contracts
            ? wagmiMock.readContractsHandler(config.contracts)
            : undefined,
        isLoading: false,
        refetch: vi.fn(),
      };
    },
    useWriteContract: () => ({
      writeContractAsync: wagmiMock.writeContractAsync,
      data: undefined,
      isPending: false,
      error: null,
      reset: wagmiMock.resetWrite,
    }),
    useWaitForTransactionReceipt: () => ({
      data: undefined,
      isLoading: false,
      isSuccess: false,
    }),
    useSignMessage: () => ({
      signMessageAsync: vi.fn(),
      isPending: false,
    }),
    useConnect: () => ({
      connectors: [{ id: 'injected', name: 'Injected', type: 'injected' }],
      connect: vi.fn(),
      connectAsync: vi.fn(),
      reset: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({ disconnect: vi.fn(), disconnectAsync: vi.fn() }),
    useSwitchChain: () => ({
      switchChain: vi.fn(),
      switchChainAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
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

async function withConfiguredEnv<T>(
  fn: () => Promise<T> | T,
  overrides: Partial<Record<(typeof CONTRACT_ENV_KEYS)[number], string | undefined>> = {},
): Promise<T> {
  const backup = new Map<string, string | undefined>();
  for (const key of CONTRACT_ENV_KEYS) {
    backup.set(key, process.env[key]);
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
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [key, prev] of backup.entries()) {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
}

function renderWithProviders(ui: ReactElement, qc?: QueryClient) {
  const client = qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(<Providers queryClient={client}>{ui}</Providers>), queryClient: client };
}

const SAMPLE_TOKEN_ADDR = getAddress('0x123400000000000000000000000000000000901d');
const SAMPLE_CREATOR = getAddress('0x8888000000000000000000000000000000000001');

function makeToken(overrides: Partial<TokenSummary> = {}): TokenSummary {
  return {
    address: SAMPLE_TOKEN_ADDR,
    poolId: `0x${'11'.repeat(32)}`,
    name: 'Test Pool',
    symbol: 'TEST',
    creator: SAMPLE_CREATOR,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: zeroAddress,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 100,
    feeLocked: false,
    antiSniperEnabled: false,
    launchedAt: 1_765_000_000,
    priceUsd: '0.00000285',
    price24hRefUsd: '0.00000285',
    marketCapUsd: '2850',
    volume24hUsd: '120',
    totalDividendsUsd: '0',
    imageUrl: null,
    ...overrides,
  };
}

beforeEach(() => {
  resetLiveFeedForTests();
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.nativeBalanceWei = undefined;
  wagmiMock.readContractHandler = undefined;
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.resetWrite.mockReset();
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({ data: '0x' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Brutal Audit Waves 2 & 3 regressions', () => {
  it('[FE-C1] stacks XClaimModal nested WalletModal at z-[100] above z-[90] and closes cleanly on Escape', async () => {
    const vault: UnclaimedXVault = {
      handleHash: `0x${'aa'.repeat(32)}`,
      xHandle: 'founder',
      token: SAMPLE_TOKEN_ADDR,
      tokenSymbol: 'FND',
      quoteAsset: zeroAddress,
      boundWallet: null,
      boundXUserId: null,
      unclaimedAmount: parseEther('1.5').toString(),
      unclaimedUsd: '90.00',
      firstAccruedAt: 1_765_000_000,
      expiresAt: 1_770_000_000,
      expired: false,
    };
    const onClose = vi.fn();
    renderWithProviders(<XClaimModal open={true} vault={vault} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: /Connect Wallet/i }));
    const dialogs = screen.getAllByRole('dialog');
    expect(dialogs).toHaveLength(2);
    const walletDialog = screen.getByRole('dialog', { name: /Connect a wallet/i });
    expect(walletDialog.parentElement?.className).toContain('z-[100]');

    // Escape closes inner WalletModal first without closing outer XClaimModal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Connect a wallet/i })).not.toBeInTheDocument();
    });

    // Second Escape closes XClaimModal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('[FE-C2] assigns 0-based Arena referrer ranks in mergeArenaLeaderboardWithLens so #1 displays 40% weight', () => {
    const ref1 = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const ref2 = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    const snapshot: PourLensArenaSnapshot = {
      epoch: 100n,
      currentEpoch: 100n,
      epochStart: 1_765_000_000n,
      epochEnd: 1_765_086_400n,
      challengeWindowEnd: 1_765_087_300n,
      epochPot: parseEther('10'),
      pendingHookArenaPot: 0n,
      finalized: false,
      challengeWindowOpen: false,
      canFinalize: false,
      leadingToken: SAMPLE_TOKEN_ADDR,
      leadingTokenScore: 100n,
      topReferrers: [ref1, ref2, zeroAddress, zeroAddress, zeroAddress],
      topReferrerScores: [500n, 200n, 0n, 0n, 0n],
      tokens: [],
      referrers: [
        { referrer: ref1, fees: parseEther('5'), uniqueUsers: 8n, score: 500n, eligible: true },
        { referrer: ref2, fees: parseEther('2'), uniqueUsers: 6n, score: 200n, eligible: true },
      ],
    };

    const merged = mergeArenaLeaderboardWithLens({
      lensSnapshot: snapshot,
      livePrice: { priceUsd: 60, asOf: 1_765_000_000, ageSeconds: 0, isFresh: true },
    });

    expect(merged.referrers[0]?.rank).toBe(0);
    expect(merged.referrers[1]?.rank).toBe(1);

    renderWithProviders(<ArenaReferrerTable arena={merged} />);
    expect(screen.getByText('#1 · 40%')).toBeInTheDocument();
    expect(screen.getByText('#2 · 25%')).toBeInTheDocument();
  });

  it('[FE-C3] preserves quoteUsdPrices in resolveEffectiveLiveHypeUsd and resolves USD across all live quote pairs', () => {
    const now = 1_765_000_100;
    const live = resolveEffectiveLiveHypeUsd({
      stats: {
        hypeUsdPrice: '65.00',
        hypeUsdAsOf: now - 10,
        quoteUsdPrices: {
          [ELYSIUM_ADDRESSES.KNTQ]: '0.25',
          [ELYSIUM_ADDRESSES.UBTC]: '90000',
          [ELYSIUM_ADDRESSES.EQSPCX]: '200',
        },
      },
      nowSeconds: now,
    });

    expect(live.isFresh).toBe(true);
    expect(computeAssetAmountUsd(parseEther('100'), ELYSIUM_ADDRESSES.KNTQ, live)).toBeCloseTo(25, 6);
    expect(computeAssetAmountUsd(100_000_000n, ELYSIUM_ADDRESSES.UBTC, live)).toBeCloseTo(90_000, 4);
    expect(computeAssetAmountUsd(50_000_000n, ELYSIUM_ADDRESSES.EQSPCX, live)).toBeCloseTo(100, 4);
    expect(computeAssetAmountUsd(5_000_000n, ELYSIUM_ADDRESSES.USDC, live)).toBeCloseTo(5, 6);
    expect(computeAssetAmountUsd(parseEther('2'), zeroAddress, live)).toBeCloseTo(130, 6);
  });

  it('[FE-C4] keeps .pour-pcard anchored on --esp / --esp-ink for light and dark contrast', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');
    const block = css.match(/\.pour-pcard\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(block).toContain('background: var(--esp);');
    expect(block).toContain('color: var(--esp-ink);');
  });

  it('[FE-H1] formats live WS trade ticker using actual quoteAsset decimals/symbol and drops fabricated 1.0 fallback', () => {
    const qc = new QueryClient();
    const usdcToken = makeToken({
      address: getAddress('0x222200000000000000000000000000000000901d'),
      symbol: 'USDCX',
      quoteAsset: ELYSIUM_ADDRESSES.USDC,
    });
    const ubtcToken = makeToken({
      address: getAddress('0x333300000000000000000000000000000000901d'),
      symbol: 'BTCX',
      quoteAsset: ELYSIUM_ADDRESSES.UBTC,
    });

    qc.setQueryData(pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 24 }), {
      data: { items: [usdcToken, ubtcToken], nextCursor: null, hasMore: false, limit: 24 },
      isPreview: false,
    });

    // 250 USDC (6 decimals)
    patchTokenTradeInCache(qc, {
      token: getAddress(usdcToken.address),
      isBuy: true,
      amountQuote: '250000000',
      priceQuote: '0.001',
      priceUsd: '0.001',
      volumeUsd: '250',
      blockTimestamp: 1_765_000_100,
      txHash: `0x${'ab'.repeat(32)}`,
    });
    // 0.0025 UBTC (8 decimals)
    patchTokenTradeInCache(qc, {
      token: getAddress(ubtcToken.address),
      isBuy: false,
      amountQuote: '250000',
      priceQuote: '0.00000001',
      priceUsd: '0.0009',
      volumeUsd: '225',
      blockTimestamp: 1_765_000_101,
      txHash: `0x${'cd'.repeat(32)}`,
    });
    // Invalid / zero quote amount must NOT fabricate "1.0 HYPE"
    patchTokenTradeInCache(qc, {
      token: getAddress(usdcToken.address),
      isBuy: true,
      amountQuote: '0',
      priceQuote: '0.001',
      priceUsd: '0.001',
      volumeUsd: '0',
      blockTimestamp: 1_765_000_102,
      txHash: `0x${'ef'.repeat(32)}`,
    });

    const events = getLiveEventsSnapshot();
    expect(events[0]?.text).toBe('Buy $USDCX');
    expect(events[0]?.text).not.toContain('1.0');
    expect(events[1]?.text).toBe('Sell 0.0025 UBTC of $BTCX');
    expect(events[2]?.text).toBe('Buy 250 USDC of $USDCX');
  });

  it('[FE-H2] renders non-dividend mode badges with — dividend, 6-digit 8-dec claimables, !contractsReady guard, and resetWrite on claim', async () => {
    const winToken = makeToken({
      address: getAddress('0x444400000000000000000000000000000000901d'),
      name: 'Win Burn',
      symbol: 'WIN',
      vaultMode: 3,
      dividendRewardAsset: zeroAddress,
    });
    const teamToken = makeToken({
      address: getAddress('0x555500000000000000000000000000000000901d'),
      name: 'Drizzle Team',
      symbol: 'PDRIZZY',
      vaultMode: 4,
      dividendRewardAsset: zeroAddress,
    });
    const divToken = makeToken({
      address: getAddress('0x666600000000000000000000000000000000901d'),
      name: 'BTC Drip',
      symbol: 'BDRIP',
      vaultMode: 0,
      dividendRewardAsset: ELYSIUM_ADDRESSES.UBTC,
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/v1/tokens')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [winToken, teamToken, divToken],
              nextCursor: null,
              hasMore: false,
              limit: 24,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/v1/stats')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              dailyPotUsd: '0',
              dailyPotHype: '0',
              totalUnclaimedXUsd: '0',
              totalDividendsPaidUsd: '0',
              totalPourBurned: '0',
              totalLaunches: 3,
              totalVolume24hUsd: '0',
              hypeUsdPrice: '60',
              hypeUsdAsOf: Math.floor(Date.now() / 1000),
              freshnessState: 'live',
              indexedBlock: 100,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });

    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_CREATOR;
      const portfolio: PourLensAccountPortfolio = {
        account: SAMPLE_CREATOR,
        nativeBalance: parseEther('2'),
        arenaClaimablePrize: 0n,
        tokenPositions: [
          {
            token: getAddress(winToken.address),
            balance: parseEther('100'),
            pendingDividend: 0n,
            dividendRewardAsset: zeroAddress,
            dividendExcluded: false,
          },
          {
            token: getAddress(teamToken.address),
            balance: parseEther('200'),
            pendingDividend: 0n,
            dividendRewardAsset: zeroAddress,
            dividendExcluded: false,
          },
          {
            token: getAddress(divToken.address),
            balance: parseEther('300'),
            pendingDividend: 250n, // 0.0000025 -> 0.000002 UBTC (6 fraction digits)
            dividendRewardAsset: ELYSIUM_ADDRESSES.UBTC,
            dividendExcluded: false,
          },
        ],
        assetClaims: [
          {
            asset: zeroAddress,
            referralClaimable: parseEther('0.5'),
            pendingDeferredReferral: 0n,
            teamClaimable: 0n,
          },
          {
            asset: ELYSIUM_ADDRESSES.UBTC,
            referralClaimable: 1234n, // 0.00001234 -> 0.000012 UBTC (6 fraction digits, not 0!)
            pendingDeferredReferral: 0n,
            teamClaimable: 0n,
          },
        ],
      };
      wagmiMock.readContractHandler = ({ functionName }) =>
        functionName === 'getAccountPortfolio' ? { data: portfolio } : { data: undefined };
      wagmiMock.writeContractAsync.mockResolvedValueOnce(`0x${'12'.repeat(32)}`);

      renderWithProviders(<PortfolioView />);

      await waitFor(() => {
        expect(screen.getByText('Buyback & Burn')).toBeInTheDocument();
        expect(screen.getByText('Team Split')).toBeInTheDocument();
      });

      expect(
        screen.getByTestId(`portfolio-pending-dividend-${winToken.address.toLowerCase()}`),
      ).toHaveTextContent('—');
      expect(
        screen.getByTestId(`portfolio-pending-dividend-${teamToken.address.toLowerCase()}`),
      ).toHaveTextContent('—');
      expect(
        screen.getByTestId(`portfolio-pending-dividend-${divToken.address.toLowerCase()}`),
      ).toHaveTextContent('0.000002 UBTC');
      expect(screen.getByText(/Ref: 0\.000012 UBTC/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Claim Referrals' }));
      await waitFor(() => {
        expect(wagmiMock.resetWrite).toHaveBeenCalledTimes(1);
      });
    });
  });

  it('[FE-H3] scales flat micro-price CandleChart candles cleanly instead of pinning to the bottom pixel', () => {
    const { container } = render(
      <CandleChart
        symbol="MICRO"
        candles={[
          {
            bucket: 1_765_000_000,
            open: '0.00000285',
            high: '0.00000285',
            low: '0.00000285',
            close: '0.00000285',
            volumeQuote: '1',
            volumeUsd: '60',
            trades: 1,
          },
        ]}
      />,
    );

    const circle = container.querySelector('circle');
    expect(circle).not.toBeNull();
    const cy = Number(circle!.getAttribute('cy'));
    // Centered between PAD_TOP (16) and PRICE_BOTTOM (258) -> ~137, nowhere near bottom 258
    expect(cy).toBeGreaterThan(100);
    expect(cy).toBeLessThan(175);
  });

  it('[FE-H4/FE-H5] renders persisted token metadata fields, isolates a reverting Tier-3 token in multicall, and never disables Connect/Switch CTA', async () => {
    await withConfiguredEnv(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');

      // 1. Disconnected + availability unavailable -> "Connect wallet to launch" MUST remain enabled!
      wagmiMock.isConnected = false;
      wagmiMock.readContractHandler = () => ({ data: undefined });
      const { unmount } = renderWithProviders(<LaunchForm />);

      expect(screen.getByLabelText(/Description \(optional\)/i)).toHaveAttribute('maxLength', '280');
      expect(screen.getByLabelText(/X \(optional\)/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Website \(optional\)/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Telegram \(optional\)/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/^Name$/i)).toHaveAttribute('maxLength', '64');
      expect(screen.getByRole('button', { name: 'Connect wallet to launch' })).toBeEnabled();
      unmount();

      // 2. Connected on Elysium + one inactive Tier-3 ERC-20 reverts balanceOf/totalSupply -> HYPE stays enabled!
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_CREATOR;
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };
      wagmiMock.readContractsHandler = (contracts) =>
        contracts.map((call) => {
          if (call.functionName === 'getCurrentBlockTimestamp') {
            return { status: 'success', result: 1_800_000_000n };
          }
          if (call.functionName === 'isDirectQuoteEnabled') {
            const addr = getAddress(call.args?.[0] as Address).toLowerCase();
            return {
              status: 'success',
              result: addr === zeroAddress || addr === ELYSIUM_ADDRESSES.USDC.toLowerCase(),
            };
          }
          if (call.functionName === 'isDividendRewardEnabled') {
            const addr = getAddress(call.args?.[0] as Address).toLowerCase();
            return {
              status: 'success',
              result: addr === zeroAddress || addr === ELYSIUM_ADDRESSES.USDC.toLowerCase(),
            };
          }
          if (call.functionName === 'totalSupply') {
            // Simulate XAUt0 totalSupply reverting on-chain
            return { status: 'failure' };
          }
          if (
            call.functionName === 'balanceOf' &&
            call.address?.toLowerCase() === ELYSIUM_ADDRESSES.EQMU.toLowerCase()
          ) {
            // Simulate inactive Tier-3 token reverting balanceOf
            return { status: 'failure' };
          }
          if (call.functionName === 'slot0') {
            return { status: 'success', result: [1n << 96n, 0, 0, 0, 0, 0, true] };
          }
          if (call.functionName === 'liquidity') {
            return { status: 'success', result: 1_000_000n };
          }
          if (call.functionName === 'extsload') {
            return { status: 'success', result: `0x${'00'.repeat(32)}` };
          }
          return { status: 'success', result: 0n };
        });

      renderWithProviders(<LaunchForm />);

      await waitFor(() => {
        const hypePair = document.querySelector<HTMLInputElement>('input[name="pair"][value="HYPE"]');
        expect(hypePair?.disabled).toBe(false);
      });
      expect(screen.getByRole('button', { name: 'Launch for gas only' })).toBeEnabled();

      // Entering dev buy updates submit CTA copy
      fireEvent.change(screen.getByLabelText(/Buy at launch \(HYPE\)/i), {
        target: { value: '1.25' },
      });
      expect(screen.getByRole('button', { name: 'Launch & buy (1.25 HYPE)' })).toBeEnabled();
    });
  });

  it('[FE-H7] enforces ZapTradePanel allowance loading, buy/sell balance checks, native HYPE keepQuote hiding, double-click lock, and tiny sell probe guard', async () => {
    await withConfiguredEnv(async () => {
      const hypeToken = makeToken({ quoteAsset: zeroAddress, symbol: 'WINK' });
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_CREATOR;
      wagmiMock.nativeBalanceWei = parseEther('0.2'); // < default 0.5 HYPE buy input
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'balanceOf') return { data: parseEther('100') };
        if (functionName === 'allowance') return { data: undefined }; // loading
        return { data: undefined };
      };

      const { rerender, queryClient } = renderWithProviders(<ZapTradePanel token={hypeToken} />);

      // Buy shows native HYPE balance and blocks insufficient buy
      expect(screen.getByTestId('zap-hype-balance')).toHaveTextContent('Bal: 0.2 HYPE');
      expect(screen.getByTestId('zap-insufficient-balance')).toHaveTextContent(
        'Insufficient HYPE balance',
      );
      expect(screen.getByRole('button', { name: 'Buy $WINK' })).toBeDisabled();

      // Switch to Sell on native HYPE pool: Keep pair asset hidden & allowance loading disables Sell
      fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
      expect(screen.queryByRole('switch', { name: /Keep Quote Asset/i })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Checking allowance…' })).toBeDisabled();

      // Allowance loads, user enters > balance -> blocked with Insufficient $WINK balance
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'balanceOf') return { data: parseEther('100') };
        if (functionName === 'allowance') return { data: parseEther('1000') };
        return { data: undefined };
      };
      rerender(
        <Providers queryClient={queryClient}>
          <ZapTradePanel token={hypeToken} />
        </Providers>,
      );

      fireEvent.change(screen.getByLabelText(/You sell \(\$WINK\)/i), {
        target: { value: '250' },
      });
      expect(screen.getByTestId('zap-insufficient-balance')).toHaveTextContent(
        'Insufficient $WINK balance',
      );
      expect(screen.getByRole('button', { name: 'Sell $WINK' })).toBeDisabled();

      // Double-click lock on Buy while simulation is in flight
      wagmiMock.nativeBalanceWei = parseEther('5');
      const simResolvers: Array<(value: { data: `0x${string}` }) => void> = [];
      wagmiMock.publicClientCall.mockImplementation(
        () =>
          new Promise<{ data: `0x${string}` }>((resolve) => {
            simResolvers.push(resolve);
          }),
      );
      wagmiMock.writeContractAsync.mockResolvedValue(`0x${'ab'.repeat(32)}`);

      rerender(
        <Providers queryClient={queryClient}>
          <ZapTradePanel token={hypeToken} />
        </Providers>,
      );
      fireEvent.click(screen.getByRole('tab', { name: 'Buy' }));
      const buyBtn = screen.getByRole('button', { name: 'Buy $WINK' });
      fireEvent.click(buyBtn);
      fireEvent.click(buyBtn); // Second rapid click must be ignored by lock

      await waitFor(() => {
        expect(simResolvers.length).toBeGreaterThan(0);
      });
      act(() => {
        while (simResolvers.length > 0) {
          simResolvers.shift()!({
            data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('500')]),
          });
        }
      });
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
      });
    });

    // simulateZapSell guards tiny 6d/8d outputs (< 1000 raw units) from bogus truncation price impact
    const pool = derivePoolKey({
      tokenAddress: SAMPLE_TOKEN_ADDR,
      quoteAsset: ELYSIUM_ADDRESSES.USDC,
      launchHook: getAddress('0x1111000000000000000000000000000000000002'),
    });
    const tinyRes = await simulateZapSell({
      publicClient: {
        call: vi.fn().mockResolvedValue({
          data: encodeAbiParameters([{ type: 'uint256' }], [500n]),
        }),
      },
      zapRouter: getAddress('0x1111000000000000000000000000000000000003'),
      tokenAddress: SAMPLE_TOKEN_ADDR,
      poolKey: pool.poolKey,
      memeInWei: parseEther('10'),
      referrer: zeroAddress,
      keepQuote: true,
      v3FeeTier: 3000,
    });
    expect(tinyRes.amountOut).toBe(500n);
    expect(tinyRes.priceImpactPct).toBeNull();
  });

  it('[FE-H8] renders AssetBadge with data-asset-tone so scrolling gold badges never hijack Navbar tone', () => {
    const { container } = render(
      <Providers>
        <Navbar />
        <main data-tone="paper">
          <AssetBadge address={ELYSIUM_ADDRESSES.UBTC} />
        </main>
      </Providers>,
    );

    const badge = container.querySelector<HTMLElement>('.badge-asset');
    expect(badge).toHaveAttribute('data-asset-tone', 'gold');
    expect(badge).not.toHaveAttribute('data-tone');

    const main = container.querySelector('main')!;
    main.getBoundingClientRect = () =>
      ({ top: 0, bottom: 800, left: 0, right: 1200, width: 1200, height: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    badge!.getBoundingClientRect = () =>
      ({ top: 20, bottom: 50, left: 100, right: 180, width: 80, height: 30, x: 100, y: 20, toJSON: () => ({}) }) as DOMRect;

    fireEvent.scroll(window);
    expect(container.querySelector('header.pour-nav')).toHaveAttribute('data-tone', 'paper');
  });

  it('[A13/A15/A26/B2] covers SpaceX Stocks filter, hydration-safe MarketTokenRow age, all-10 V4 route fallback, and non-duplicated SEO titles', () => {
    // A13: EQSPCX (preipo) matches Stocks filter
    const spacexToken = makeToken({
      vaultMode: 0,
      dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
    });
    expect(matchesMarketsFilter(spacexToken, 'stocks')).toBe(true);

    // A15: MarketTokenRow renders — (never "just now" / "New") when nowSeconds === 0
    renderWithProviders(<MarketTokenRow token={spacexToken} nowSeconds={0} />);
    expect(screen.queryByText('just now')).not.toBeInTheDocument();
    expect(screen.queryByText('New')).not.toBeInTheDocument();

    // A26: formatV4RouteSummary fallback supports non-HYPE/non-USDC live direct quotes
    expect(
      formatV4RouteSummary({
        quoteAsset: ELYSIUM_ADDRESSES.UBTC,
        rewardAsset: ELYSIUM_ADDRESSES.WNVDAX,
        quoteSymbol: 'UBTC',
        rewardSymbol: 'wNVDAx',
      }),
    ).toBe('Converted on Uniswap V4, UBTC/HYPE 0.30% -> HYPE/wNVDAx 0.30%');
    expect(
      formatV4RouteSummary({
        quoteAsset: ELYSIUM_ADDRESSES.KNTQ,
        rewardAsset: zeroAddress,
        quoteSymbol: 'KNTQ',
        rewardSymbol: 'HYPE',
      }),
    ).toBe('Converted on Uniswap V4, KNTQ/HYPE 0.30%');

    // B2: Home uses absolute title and Launch omits duplicate "· POUR"
    expect(homeMetadata.title).toEqual({ absolute: 'POUR · Memes with something real inside' });
    expect(launchMetadata.title).toBe('Launch a token');
  });
});
