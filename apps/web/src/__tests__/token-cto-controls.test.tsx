import { CTO_MIN_TOKEN_AGE_SECONDS, ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactElement, useCallback, useState } from 'react';
import { type Address, type Hex, getAddress, zeroAddress, zeroHash } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { DocsView } from '@/components/docs/DocsView';
import { TokenCard } from '@/components/home/TokenCard';
import { TokenDirectory } from '@/components/home/TokenDirectory';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import { AssetBadge, getCtoBadgeTag } from '@/components/ui/AssetBadge';
import type { TokenDetail, TokenSummary } from '@/lib/schemas';

vi.mock('next/navigation', () => ({
  usePathname: () => '/token/0x123400000000000000000000000000000000901d',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const SAMPLE_TOKEN_ADDR = getAddress('0x123400000000000000000000000000000000901d');
const SAMPLE_POOL_ID = `0x${'11'.repeat(32)}` as Hex;
const SAMPLE_CREATOR = getAddress('0x8888000000000000000000000000000000000001');
const SAMPLE_OTHER = getAddress('0x9999000000000000000000000000000000000002');
const SAMPLE_LEAD = getAddress('0xaaaa000000000000000000000000000000000003');
const SAMPLE_SPLIT_B = getAddress('0xbbbb000000000000000000000000000000000004');
const SAMPLE_MONTRA_ORIGIN = getAddress('0x7777000000000000000000000000000000000005');

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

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

type MockReceipt = {
  data?: { status: 'success' | 'reverted' };
  isLoading: boolean;
  isSuccess: boolean;
  isError?: boolean;
  error?: Error | null;
};

const wagmiMock = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  readContractsCalls: [] as (readonly {
    address?: Address;
    functionName?: string;
    args?: readonly unknown[];
  }[])[],
  readContractsHandler: undefined as
    | ((
        contracts: readonly {
          address?: Address;
          functionName?: string;
          args?: readonly unknown[];
        }[],
      ) => readonly { status: 'success' | 'failure'; result?: unknown }[])
    | undefined,
  refetchReadContracts: vi.fn().mockResolvedValue({ data: undefined }),
  writeContractAsync: vi.fn(),
  receiptByHash: new Map<string, MockReceipt>(),
  signMessageAsync: vi.fn(),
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
    useBalance: () => ({ data: undefined }),
    useBlockNumber: () => ({ data: 100n }),
    usePublicClient: () => ({ call: wagmiMock.publicClientCall }),
    useReadContract: () => ({ data: undefined, isLoading: false, refetch: vi.fn() }),
    useReadContracts: (config?: {
      contracts?: readonly {
        address?: Address;
        functionName?: string;
        args?: readonly unknown[];
      }[];
      query?: { enabled?: boolean };
    }) => {
      if (config?.query?.enabled === false) {
        return {
          data: undefined,
          isPending: false,
          isLoading: false,
          refetch: wagmiMock.refetchReadContracts,
        };
      }
      if (config?.contracts) {
        wagmiMock.readContractsCalls.push(config.contracts);
      }
      const data =
        wagmiMock.readContractsHandler && config?.contracts
          ? wagmiMock.readContractsHandler(config.contracts)
          : undefined;
      return {
        data,
        isPending: false,
        isLoading: false,
        refetch: wagmiMock.refetchReadContracts,
      };
    },
    useWriteContract: function useMockWriteContract() {
      const [data, setData] = useState<Hex | undefined>(undefined);
      const [isPending, setIsPending] = useState(false);
      const [error, setError] = useState<Error | null>(null);
      const writeContractAsync = useCallback(async (params: unknown) => {
        setIsPending(true);
        setError(null);
        try {
          const hash = (await wagmiMock.writeContractAsync(params)) as Hex;
          setData(hash);
          return hash;
        } catch (err) {
          const typed = err instanceof Error ? err : new Error(String(err));
          setError(typed);
          throw typed;
        } finally {
          setIsPending(false);
        }
      }, []);
      const reset = useCallback(() => {
        setData(undefined);
        setError(null);
      }, []);
      return {
        writeContractAsync,
        data,
        isPending,
        error,
        reset,
      };
    },
    useWaitForTransactionReceipt: ({ hash }: { hash?: Hex }) => {
      if (!hash) {
        return { data: undefined, isLoading: false, isSuccess: false, isError: false, error: null };
      }
      const entry = wagmiMock.receiptByHash.get(hash);
      return {
        data: entry?.data,
        isLoading: entry?.isLoading ?? false,
        isSuccess: entry?.isSuccess ?? false,
        isError: entry?.isError ?? false,
        error: entry?.error ?? null,
      };
    },
    useSignMessage: () => ({
      signMessageAsync: wagmiMock.signMessageAsync,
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

async function withConfiguredEnv<T>(fn: () => Promise<T> | T): Promise<T> {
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
  try {
    return await fn();
  } finally {
    for (const [key, prev] of backup.entries()) {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
}

function makeToken(overrides: Partial<TokenSummary> = {}): TokenSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    address: SAMPLE_TOKEN_ADDR,
    poolId: SAMPLE_POOL_ID,
    name: 'Cat Fund',
    symbol: 'CATF',
    creator: SAMPLE_CREATOR,
    quoteAsset: zeroAddress,
    vaultMode: 4,
    dividendRewardAsset: zeroAddress,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 100,
    feeLocked: false,
    antiSniperEnabled: false,
    launchedAt: nowSec - CTO_MIN_TOKEN_AGE_SECONDS - 3600,
    priceUsd: '0.000003',
    price24hRefUsd: '0.000003',
    marketCapUsd: '3000',
    volume24hUsd: '500',
    totalDividendsUsd: '0',
    imageUrl: null,
    pendingCto: null,
    ctoVetoCooldownUntil: null,
    ...overrides,
  };
}

function makeLensOverview(token: TokenSummary) {
  const tokenAddr = getAddress(token.address);
  const quoteAddr = getAddress(token.quoteAsset);
  const tokenIsCurrency0 = tokenAddr.toLowerCase() < quoteAddr.toLowerCase();
  return {
    exists: true,
    token: tokenAddr,
    poolId: token.poolId as Hex,
    config: {
      token: tokenAddr,
      quoteAsset: quoteAddr,
      creator: getAddress(token.creator),
      launchedAt: token.launchedAt,
      totalFeeBps: token.totalFeeBps,
      feeLocked: token.feeLocked,
      antiSniperEnabled: token.antiSniperEnabled,
      isCto: token.isCto,
      tokenIsCurrency0,
      vaultMode: token.vaultMode,
      dividendRewardAsset: getAddress(token.dividendRewardAsset),
      xHandleHash: token.xHandleHash as Hex,
    },
    poolKey: {
      currency0: tokenIsCurrency0 ? tokenAddr : quoteAddr,
      currency1: tokenIsCurrency0 ? quoteAddr : tokenAddr,
      fee: 0x800000,
      tickSpacing: 60,
      hooks: getAddress('0x1111000000000000000000000000000000000002'),
    },
    sqrtPriceX96: 1n << 96n,
    tick: 0,
    liquidity: 1_000_000n,
    effectiveBuyFeeBps: token.totalFeeBps,
    totalSupply: 1_000_000_000_000_000_000_000_000_000n,
    deadBalance: 0n,
    totalTokenBurned: 0n,
    tokenBuybackPending: 0n,
    lastTokenBuybackAt: 0,
    pendingPoolCreatorFees: 0n,
    ctoOriginAddress: token.ctoOriginAddress ? getAddress(token.ctoOriginAddress) : zeroAddress,
    dividend: {
      registered: token.vaultMode === 0 || token.vaultMode === 2 || token.vaultMode === 5,
      quoteAsset: quoteAddr,
      rewardAsset: getAddress(token.dividendRewardAsset),
      accRewardPerShare: 0n,
      eligibleSupply: 0n,
      pendingQuote: 0n,
      totalConverted: 0n,
      totalClaimed: 0n,
      lastConvertAt: 0,
      firstPendingSince: 0,
      emergencyReady: false,
    },
    teamSplits: [],
  };
}

function installTokenApiMock(detail: TokenDetail, extraTokens?: TokenSummary[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    const lower = url.toLowerCase();
    if (lower.includes('/v1/tokens?') || lower.endsWith('/v1/tokens')) {
      const items = extraTokens ?? [detail.token];
      return Promise.resolve(
        new Response(JSON.stringify({ items, nextCursor: null, hasMore: false, limit: 12 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (lower.includes(`/v1/tokens/${detail.token.address.toLowerCase()}/image`) && init?.method === 'PUT') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            token: detail.token.address,
            imageUrl: `/v1/tokens/${detail.token.address}/image?v=aabbccddeeff`,
            mimeType: 'image/png',
            sha256: 'a'.repeat(64),
            byteSize: VALID_PNG_BYTES.byteLength,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }
    if (lower.includes('/candles')) {
      return Promise.resolve(
        new Response(JSON.stringify({ token: detail.token, candles: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (lower.includes(`/v1/tokens/${detail.token.address.toLowerCase()}`)) {
      return Promise.resolve(
        new Response(JSON.stringify(detail), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    if (lower.includes('/v1/stats')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            dailyPotUsd: '0',
            dailyPotHype: '0',
            totalUnclaimedXUsd: '0',
            totalDividendsPaidUsd: '0',
            totalPourBurned: '0',
            totalLaunches: extraTokens?.length ?? 1,
            totalVolume24hUsd: '500',
            hypeUsdPrice: '60',
            hypeUsdAsOf: nowSec,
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
}

function renderWithProviders(ui: ReactElement, qc?: QueryClient) {
  const client = qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(<Providers queryClient={client}>{ui}</Providers>), queryClient: client };
}

beforeEach(() => {
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.readContractsCalls = [];
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.refetchReadContracts.mockReset().mockResolvedValue({ data: undefined });
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.receiptByHash.clear();
  wagmiMock.signMessageAsync.mockReset();
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({ data: '0x' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('TokenDetailView 48h CTO challenge banner, single multicall, and creator veto', () => {
  it('batches getPendingCtoTakeover inside the existing lens multicall, renders countdown & splits, hides veto for non-creators', async () => {
    const token = makeToken({ vaultMode: 4 });
    const executableAt = Math.floor(Date.now() / 1000) + 12 * 3600 + 30;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_OTHER;
    wagmiMock.readContractsHandler = (contracts) =>
      contracts.map((call) => {
        if (call.functionName === 'getTokenOverview') {
          return { status: 'success', result: makeLensOverview(token) };
        }
        if (call.functionName === 'name') return { status: 'success', result: token.name };
        if (call.functionName === 'symbol') return { status: 'success', result: token.symbol };
        if (call.functionName === 'slot0') return { status: 'success', result: [1n << 96n, 0] };
        if (call.functionName === 'getPendingCtoTakeover') {
          return {
            status: 'success',
            result: [
              {
                proposedLead: SAMPLE_LEAD,
                proposedAt: BigInt(executableAt - 48 * 3600),
                executableAt: BigInt(executableAt),
                active: true,
              },
              [
                { account: SAMPLE_LEAD, bps: 6000 },
                { account: SAMPLE_SPLIT_B, bps: 4000 },
              ],
              0n,
            ],
          };
        }
        return { status: 'failure' };
      });

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);

      const banner = await screen.findByTestId('cto-challenge-banner');
      expect(banner).toHaveTextContent(/Community Takeover Proposed \(48h Timelock\)/i);
      expect(banner).toHaveTextContent(/60\.00%/);
      expect(banner).toHaveTextContent(/40\.00%/);
      expect(banner).toHaveTextContent(/\d{2}:\d{2}:\d{2}/);
      expect(banner).toHaveTextContent(/current creator can veto/i);
      expect(screen.getByTestId('token-fee-lock-badge')).toHaveTextContent('Fee mutable');
      expect(screen.queryByRole('button', { name: "I'm still active: Veto CTO" })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Apply for CTO/i })).not.toBeInTheDocument();

      // Single multicall includes both PourLens.getTokenOverview and LaunchHook.getPendingCtoTakeover
      const combinedBatch = wagmiMock.readContractsCalls.find((batch) =>
        batch.some((c) => c.functionName === 'getTokenOverview'),
      );
      expect(combinedBatch?.some((c) => c.functionName === 'getPendingCtoTakeover')).toBe(true);
    });
  });

  it('lets the current creator veto an active CTO proposal, refetches strictly once on confirm, and shows ready-for-execution when timelock elapsed', async () => {
    const token = makeToken({ vaultMode: 4, feeLocked: true });
    const elapsedExecutableAt = Math.floor(Date.now() / 1000) - 60;
    const vetoHash = `0x${'ee'.repeat(32)}` as Hex;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    wagmiMock.writeContractAsync.mockResolvedValueOnce(vetoHash);
    wagmiMock.receiptByHash.set(vetoHash, { isLoading: true, isSuccess: false });
    wagmiMock.readContractsHandler = (contracts) =>
      contracts.map((call) => {
        if (call.functionName === 'getTokenOverview') {
          return { status: 'success', result: makeLensOverview(token) };
        }
        if (call.functionName === 'name') return { status: 'success', result: token.name };
        if (call.functionName === 'symbol') return { status: 'success', result: token.symbol };
        if (call.functionName === 'slot0') return { status: 'success', result: [1n << 96n, 0] };
        if (call.functionName === 'getPendingCtoTakeover') {
          return {
            status: 'success',
            result: [
              {
                proposedLead: SAMPLE_LEAD,
                proposedAt: BigInt(elapsedExecutableAt - 48 * 3600),
                executableAt: BigInt(elapsedExecutableAt),
                active: true,
              },
              [],
              0n,
            ],
          };
        }
        return { status: 'failure' };
      });

    await withConfiguredEnv(async () => {
      const { rerender, queryClient } = renderWithProviders(
        <TokenDetailView address={SAMPLE_TOKEN_ADDR} />,
      );

      const banner = await screen.findByTestId('cto-challenge-banner');
      expect(banner).toHaveTextContent(/Timelock elapsed: ready for governance execution/i);
      expect(screen.getByTestId('token-fee-lock-badge')).toHaveTextContent('Fee locked');

      const vetoButton = screen.getByRole('button', { name: "I'm still active: Veto CTO" });
      fireEvent.click(vetoButton);

      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
      });
      expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          functionName: 'vetoCtoTakeover',
          args: [SAMPLE_TOKEN_ADDR],
        }),
      );

      // Confirm tx and rerender twice to assert no refetch loop
      wagmiMock.receiptByHash.set(vetoHash, { isLoading: false, isSuccess: true });
      rerender(
        <Providers queryClient={queryClient}>
          <TokenDetailView address={SAMPLE_TOKEN_ADDR} />
        </Providers>,
      );
      await waitFor(() => {
        expect(wagmiMock.refetchReadContracts).toHaveBeenCalledTimes(1);
      });
      expect(banner).toHaveTextContent(/CTO vetoed/i);

      rerender(
        <Providers queryClient={queryClient}>
          <TokenDetailView address={SAMPLE_TOKEN_ADDR} />
        </Providers>,
      );
      expect(wagmiMock.refetchReadContracts).toHaveBeenCalledTimes(1);
    });
  });

  it('surfaces revert error cleanly when veto transaction fails on-chain', async () => {
    const token = makeToken({ vaultMode: 0 });
    const executableAt = Math.floor(Date.now() / 1000) + 3600;
    const failedHash = `0x${'ff'.repeat(32)}` as Hex;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    wagmiMock.writeContractAsync.mockResolvedValueOnce(failedHash);
    wagmiMock.receiptByHash.set(failedHash, {
      isLoading: false,
      isSuccess: false,
      isError: true,
      error: new Error('Execution reverted: NoPendingCto'),
    });
    wagmiMock.readContractsHandler = (contracts) =>
      contracts.map((call) => {
        if (call.functionName === 'getPendingCtoTakeover') {
          return {
            status: 'success',
            result: [
              {
                proposedLead: SAMPLE_LEAD,
                proposedAt: BigInt(executableAt - 48 * 3600),
                executableAt: BigInt(executableAt),
                active: true,
              },
              [],
              0n,
            ],
          };
        }
        if (call.functionName === 'getTokenOverview') {
          return { status: 'success', result: makeLensOverview(token) };
        }
        if (call.functionName === 'name') return { status: 'success', result: token.name };
        if (call.functionName === 'symbol') return { status: 'success', result: token.symbol };
        return { status: 'failure' };
      });

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);
      fireEvent.click(await screen.findByRole('button', { name: "I'm still active: Veto CTO" }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/NoPendingCto|reverted|failed/i);
      });
      expect(screen.getByRole('link', { name: /Explorer/i })).toHaveAttribute(
        'href',
        expect.stringContaining(failedHash),
      );
      expect(wagmiMock.refetchReadContracts).not.toHaveBeenCalled();
    });
  });

  it('shows an error alert (not green success) when a mined veto receipt has status reverted', async () => {
    const token = makeToken({ vaultMode: 0 });
    const executableAt = Math.floor(Date.now() / 1000) + 3600;
    const revertedHash = `0x${'d1'.repeat(32)}` as Hex;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    wagmiMock.writeContractAsync.mockResolvedValueOnce(revertedHash);
    wagmiMock.receiptByHash.set(revertedHash, {
      data: { status: 'reverted' },
      isLoading: false,
      isSuccess: true,
      isError: false,
      error: null,
    });
    wagmiMock.readContractsHandler = (contracts) =>
      contracts.map((call) => {
        if (call.functionName === 'getPendingCtoTakeover') {
          return {
            status: 'success',
            result: [
              {
                proposedLead: SAMPLE_LEAD,
                proposedAt: BigInt(executableAt - 48 * 3600),
                executableAt: BigInt(executableAt),
                active: true,
              },
              [],
              0n,
            ],
          };
        }
        if (call.functionName === 'getTokenOverview') {
          return { status: 'success', result: makeLensOverview(token) };
        }
        if (call.functionName === 'name') return { status: 'success', result: token.name };
        if (call.functionName === 'symbol') return { status: 'success', result: token.symbol };
        return { status: 'failure' };
      });

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);
      const vetoButton = await screen.findByRole('button', { name: "I'm still active: Veto CTO" });
      fireEvent.click(vetoButton);

      const banner = screen.getByTestId('cto-challenge-banner');
      await waitFor(() => {
        expect(within(banner).getByRole('alert')).toHaveTextContent(/reverted/i);
      });
      expect(within(banner).queryByText(/CTO vetoed/i)).not.toBeInTheDocument();
      expect(within(banner).getByRole('status')).toHaveTextContent(/reverted/i);
      expect(vetoButton).toBeEnabled();
      expect(wagmiMock.refetchReadContracts).not.toHaveBeenCalled();
    });
  });

  it('does not crash when connecting a wallet shifts lensContracts while keepPreviousData still returns the 5-item disconnected batch', async () => {
    const token = makeToken({ vaultMode: 4 });
    const executableAt = Math.floor(Date.now() / 1000) + 3600;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    const staleFiveItemBatch: readonly { status: 'success' | 'failure'; result?: unknown }[] = [
      { status: 'success', result: makeLensOverview(token) },
      { status: 'success', result: token.name },
      { status: 'success', result: token.symbol },
      { status: 'success', result: [1n << 96n, 0] },
      {
        status: 'success',
        result: [
          {
            proposedLead: SAMPLE_LEAD,
            proposedAt: BigInt(executableAt - 48 * 3600),
            executableAt: BigInt(executableAt),
            active: true,
          },
          [{ account: SAMPLE_LEAD, bps: 10000 }],
          0n,
        ],
      },
    ];

    wagmiMock.isConnected = false;
    wagmiMock.address = undefined;
    wagmiMock.readContractsHandler = () => staleFiveItemBatch;

    await withConfiguredEnv(async () => {
      const { rerender, queryClient } = renderWithProviders(
        <TokenDetailView address={SAMPLE_TOKEN_ADDR} />,
      );

      expect(await screen.findByTestId('cto-challenge-banner')).toBeInTheDocument();

      // Simulate connecting wallet: lensContracts grows to 6 items, while placeholderData is still the stale 5-item array
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_OTHER;
      rerender(
        <Providers queryClient={queryClient}>
          <TokenDetailView address={SAMPLE_TOKEN_ADDR} />
        </Providers>,
      );

      expect(await screen.findByRole('heading', { name: token.name })).toBeInTheDocument();
      // Stale 5-item batch must not crash or mis-parse index 4 tuple as PourLensAccountPortfolio
      expect(screen.queryByTestId('cto-challenge-banner')).not.toBeInTheDocument();
    });
  });
});

describe('Badge differentiation (Montra CTO vs Community CTO)', () => {
  it('renders Montra CTO when ctoOriginAddress is present and Community CTO when null across AssetBadge, TokenCard, TokenDirectory, and TokenDetailView', async () => {
    expect(getCtoBadgeTag(SAMPLE_MONTRA_ORIGIN)).toBe('cto');
    expect(getCtoBadgeTag(null)).toBe('community-cto');
    expect(getCtoBadgeTag(zeroAddress)).toBe('community-cto');

    const { unmount: uBadge } = render(
      <div>
        <AssetBadge tag="cto" size="sm" />
        <AssetBadge tag="community-cto" size="sm" />
      </div>,
    );
    expect(screen.getByText('Montra CTO')).toBeInTheDocument();
    expect(screen.getByText('Community CTO')).toBeInTheDocument();
    uBadge();

    const montraToken = makeToken({
      address: getAddress('0x223400000000000000000000000000000000901d'),
      name: 'Montra Token',
      symbol: 'MTR',
      isCto: true,
      ctoOriginAddress: SAMPLE_MONTRA_ORIGIN,
    });
    const nativeCtoToken = makeToken({
      address: SAMPLE_TOKEN_ADDR,
      name: 'Native CTO Token',
      symbol: 'NCTO',
      isCto: true,
      ctoOriginAddress: null,
      dividendRewardAsset: ELYSIUM_ADDRESSES.XAUT0,
    });

    const { unmount: uCards } = renderWithProviders(
      <div>
        <TokenCard token={montraToken} />
        <TokenCard token={nativeCtoToken} />
      </div>,
    );
    expect(screen.getByText('Montra CTO')).toBeInTheDocument();
    expect(screen.getByText('Community CTO')).toBeInTheDocument();
    uCards();

    installTokenApiMock(
      { token: nativeCtoToken, metadata: null, recentSwaps: [], recentConversions: [] },
      [montraToken, nativeCtoToken],
    );
    await withConfiguredEnv(async () => {
      const { unmount: uDir } = renderWithProviders(<TokenDirectory />);
      await waitFor(() => {
        expect(within(screen.getByTestId('token-directory-grid')).getByText('Native CTO Token')).toBeInTheDocument();
      });
      // Switch to table view and verify both badges appear there too
      fireEvent.click(screen.getByRole('button', { name: 'Table view' }));
      const table = await screen.findByRole('table');
      expect(within(table).getByText('Montra CTO')).toBeInTheDocument();
      expect(within(table).getByText('Community CTO')).toBeInTheDocument();
      uDir();

      // TokenDetailView for native CTO token shows Community CTO
      wagmiMock.readContractsHandler = () => [];
      renderWithProviders(<TokenDetailView address={nativeCtoToken.address} />);
      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Native CTO Token' })).toBeInTheDocument();
      });
      expect(screen.getByText('Community CTO')).toBeInTheDocument();
    });
  });
});

describe('Apply for CTO link visibility on TokenDetailView', () => {
  it('shows Apply for CTO link to /cto?token=... only when age >= 7d, vaultMode !== 5, no pending CTO, no cooldown, and account !== creator', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const eligible = makeToken({ vaultMode: 4, launchedAt: nowSec - CTO_MIN_TOKEN_AGE_SECONDS - 60 });
    const tooYoung = makeToken({ vaultMode: 4, launchedAt: nowSec - CTO_MIN_TOKEN_AGE_SECONDS + 3600 });
    const mode5 = makeToken({ vaultMode: 5, launchedAt: nowSec - CTO_MIN_TOKEN_AGE_SECONDS - 60 });
    const inCooldown = makeToken({
      vaultMode: 4,
      launchedAt: nowSec - CTO_MIN_TOKEN_AGE_SECONDS - 60,
      ctoVetoCooldownUntil: nowSec + 3600,
    });
    const withApiPending = makeToken({
      vaultMode: 4,
      launchedAt: nowSec - CTO_MIN_TOKEN_AGE_SECONDS - 60,
      pendingCto: {
        proposedLead: SAMPLE_LEAD,
        executableAt: nowSec + 3600,
        proposedSplits: [],
      },
    });

    const cases: Array<{
      label: string;
      token: TokenSummary;
      connected: boolean;
      wallet?: Address;
      expectVisible: boolean;
    }> = [
      { label: 'eligible disconnected', token: eligible, connected: false, expectVisible: true },
      { label: 'eligible non-creator', token: eligible, connected: true, wallet: SAMPLE_OTHER, expectVisible: true },
      { label: 'creator wallet', token: eligible, connected: true, wallet: SAMPLE_CREATOR, expectVisible: false },
      { label: 'too young', token: tooYoung, connected: true, wallet: SAMPLE_OTHER, expectVisible: false },
      { label: 'mode 5 POUR_SPLIT', token: mode5, connected: true, wallet: SAMPLE_OTHER, expectVisible: false },
      { label: 'in cooldown', token: inCooldown, connected: true, wallet: SAMPLE_OTHER, expectVisible: false },
      { label: 'pending CTO (API fallback)', token: withApiPending, connected: true, wallet: SAMPLE_OTHER, expectVisible: false },
    ];

    await withConfiguredEnv(async () => {
      for (const tc of cases) {
        vi.restoreAllMocks();
        installTokenApiMock({ token: tc.token, metadata: null, recentSwaps: [], recentConversions: [] });
        wagmiMock.isConnected = tc.connected;
        wagmiMock.address = tc.wallet;
        wagmiMock.readContractsHandler = undefined;

        const { unmount } = renderWithProviders(<TokenDetailView address={tc.token.address} />);
        await screen.findByRole('heading', { name: tc.token.name });
        const link = screen.queryByRole('link', { name: /Apply for CTO/i });
        if (tc.expectVisible) {
          expect(link, tc.label).toHaveAttribute('href', `/cto?token=${tc.token.address}`);
        } else {
          expect(link, tc.label).not.toBeInTheDocument();
        }
        unmount();
      }
    });
  });
});

describe('Expanded Edit details modal (logo upload + collapsible swap fee lower/lock)', () => {
  it('uploads a valid PNG logo with EIP-191 signature and rejects invalid files without signing', async () => {
    const token = makeToken({ vaultMode: 0, totalFeeBps: 100, feeLocked: false });
    const fetchMock = installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    wagmiMock.signMessageAsync.mockResolvedValueOnce(`0x${'ab'.repeat(65)}`);

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);
      fireEvent.click(await screen.findByRole('button', { name: /Edit details/i }));
      await screen.findByRole('dialog');

      const fileInput = screen.getByLabelText(/Token logo/i) as HTMLInputElement;

      // Invalid bytes -> inline error, zero signature
      const badFile = new File([new Uint8Array([1, 2, 3, 4])], 'bad.png', { type: 'image/png' });
      Object.defineProperty(badFile, 'arrayBuffer', {
        value: () => Promise.resolve(new Uint8Array([1, 2, 3, 4]).buffer),
      });
      fireEvent.change(fileInput, { target: { files: [badFile] } });
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/not a valid PNG|PNG, JPEG, and WebP/i);
      });
      expect(wagmiMock.signMessageAsync).not.toHaveBeenCalled();

      // Valid PNG -> signs and PUTs to /v1/tokens/:addr/image
      const goodFile = new File([VALID_PNG_BYTES], 'logo.png', { type: 'image/png' });
      Object.defineProperty(goodFile, 'arrayBuffer', {
        value: () => Promise.resolve(VALID_PNG_BYTES.buffer.slice(0)),
      });
      fireEvent.change(fileInput, { target: { files: [goodFile] } });
      const uploadBtn = await screen.findByRole('button', { name: /Upload logo/i });
      await waitFor(() => expect(uploadBtn).toBeEnabled());

      fireEvent.click(uploadBtn);
      await waitFor(() => {
        expect(wagmiMock.signMessageAsync).toHaveBeenCalledTimes(1);
      });
      const signedMsg = String(wagmiMock.signMessageAsync.mock.calls[0]?.[0]?.message ?? '');
      expect(signedMsg).toMatch(/^POUR:IMAGE_UPLOAD:99901:0x[0-9a-f]{40}:[0-9a-f]{64}:\d+$/);

      await waitFor(() => {
        expect(screen.getByText(/Logo updated/i)).toBeInTheDocument();
      });
      const putImageCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/image') && init?.method === 'PUT',
      );
      expect(putImageCall).toBeDefined();
    });
  });

  it('lowers swap fee and permanently locks fee with confirmation, collapsed by default', async () => {
    const token = makeToken({ vaultMode: 0, totalFeeBps: 100, feeLocked: false });
    const lowerHash = `0x${'22'.repeat(32)}` as Hex;
    const lockHash = `0x${'33'.repeat(32)}` as Hex;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    wagmiMock.writeContractAsync.mockResolvedValueOnce(lowerHash).mockResolvedValueOnce(lockHash);
    wagmiMock.receiptByHash.set(lowerHash, { isLoading: false, isSuccess: true });
    wagmiMock.receiptByHash.set(lockHash, { isLoading: false, isSuccess: true });

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);
      fireEvent.click(await screen.findByRole('button', { name: /Edit details/i }));
      const dialog = await screen.findByRole('dialog');

      const detailsEl = dialog.querySelector('details') as HTMLDetailsElement;
      expect(detailsEl).not.toBeNull();
      expect(detailsEl.open).toBe(false);
      detailsEl.open = true;

      const feeInput = screen.getByLabelText(/New swap fee \(bps\)/i) as HTMLInputElement;
      fireEvent.change(feeInput, { target: { value: '150' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lower swap fee' }));
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/strictly lower/i);
      });
      expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();

      fireEvent.change(feeInput, { target: { value: '30' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lower swap fee' }));
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/0\.40%|40 bps/i);
      });
      expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();

      fireEvent.change(feeInput, { target: { value: '50' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lower swap fee' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            functionName: 'lowerTotalFee',
            args: [SAMPLE_POOL_ID, 50],
          }),
        );
      });

      const lockBtn = screen.getByRole('button', { name: 'Lock fee permanently' });
      expect(lockBtn).toBeDisabled();
      fireEvent.click(screen.getByLabelText(/cannot be undone/i));
      expect(lockBtn).toBeEnabled();
      fireEvent.click(lockBtn);
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            functionName: 'lockFeePermanently',
            args: [SAMPLE_POOL_ID],
          }),
        );
      });
    });
  });

  it('disables lower and lock fee controls when feeLocked is true', async () => {
    const token = makeToken({ vaultMode: 0, totalFeeBps: 100, feeLocked: true });
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);
      fireEvent.click(await screen.findByRole('button', { name: /Edit details/i }));
      const dialog = await screen.findByRole('dialog');
      const detailsEl = dialog.querySelector('details') as HTMLDetailsElement;
      detailsEl.open = true;

      expect(screen.getByText('Swap fee is permanently locked at 1.00%')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Lower swap fee' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Lock fee permanently' })).toBeDisabled();
    });
  });

  it('does not show "Swap fee permanently locked." when lockFeePermanently is rejected after a confirmed lowerTotalFee', async () => {
    const token = makeToken({ vaultMode: 0, totalFeeBps: 100, feeLocked: false });
    const lowerHash = `0x${'44'.repeat(32)}` as Hex;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    wagmiMock.writeContractAsync
      .mockResolvedValueOnce(lowerHash)
      .mockRejectedValueOnce(new Error('User rejected the request.'));
    wagmiMock.receiptByHash.set(lowerHash, { isLoading: false, isSuccess: true });

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);
      fireEvent.click(await screen.findByRole('button', { name: /Edit details/i }));
      const dialog = await screen.findByRole('dialog');
      const detailsEl = dialog.querySelector('details') as HTMLDetailsElement;
      detailsEl.open = true;

      fireEvent.change(screen.getByLabelText(/New swap fee \(bps\)/i), { target: { value: '50' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lower swap fee' }));
      await waitFor(() => {
        expect(screen.getByText('Swap fee lowered.')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByLabelText(/cannot be undone/i));
      fireEvent.click(screen.getByRole('button', { name: 'Lock fee permanently' }));
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/rejected|cancelled/i);
      });
      expect(screen.queryByText('Swap fee permanently locked.')).not.toBeInTheDocument();
      expect(screen.getByText('Swap fee lowered.')).toBeInTheDocument();
    });
  });

  it('shows an error alert (not green success) when mined lowerTotalFee or lockFeePermanently receipts have status reverted', async () => {
    const token = makeToken({ vaultMode: 0, totalFeeBps: 100, feeLocked: false });
    const revertedLowerHash = `0x${'55'.repeat(32)}` as Hex;
    const revertedLockHash = `0x${'66'.repeat(32)}` as Hex;
    installTokenApiMock({ token, metadata: null, recentSwaps: [], recentConversions: [] });

    wagmiMock.isConnected = true;
    wagmiMock.address = SAMPLE_CREATOR;
    wagmiMock.writeContractAsync
      .mockResolvedValueOnce(revertedLowerHash)
      .mockResolvedValueOnce(revertedLockHash);
    wagmiMock.receiptByHash.set(revertedLowerHash, {
      data: { status: 'reverted' },
      isLoading: false,
      isSuccess: true,
      isError: false,
      error: null,
    });
    wagmiMock.receiptByHash.set(revertedLockHash, {
      data: { status: 'reverted' },
      isLoading: false,
      isSuccess: true,
      isError: false,
      error: null,
    });

    await withConfiguredEnv(async () => {
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);
      fireEvent.click(await screen.findByRole('button', { name: /Edit details/i }));
      const dialog = await screen.findByRole('dialog');
      const detailsEl = dialog.querySelector('details') as HTMLDetailsElement;
      detailsEl.open = true;

      fireEvent.change(screen.getByLabelText(/New swap fee \(bps\)/i), { target: { value: '50' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lower swap fee' }));
      await waitFor(() => {
        expect(within(dialog).getByRole('alert')).toHaveTextContent(/reverted/i);
      });
      expect(within(dialog).queryByText('Swap fee lowered.')).not.toBeInTheDocument();
      expect(within(dialog).getByRole('status')).toHaveTextContent(/reverted/i);
      expect(wagmiMock.refetchReadContracts).not.toHaveBeenCalled();

      fireEvent.click(screen.getByLabelText(/cannot be undone/i));
      fireEvent.click(screen.getByRole('button', { name: 'Lock fee permanently' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(2);
        expect(within(dialog).getByRole('alert')).toHaveTextContent(/reverted/i);
      });
      expect(within(dialog).queryByText('Swap fee permanently locked.')).not.toBeInTheDocument();
      expect(within(dialog).queryByText('Swap fee lowered.')).not.toBeInTheDocument();
      expect(within(dialog).getByRole('status')).toHaveTextContent(/reverted/i);
      expect(wagmiMock.refetchReadContracts).not.toHaveBeenCalled();
    });
  });
});

describe('Docs CTO and Who controls what sections', () => {
  it('documents native POUR CTO rules, Mode 4 vs Modes 0-3, safety controls, and Montra vs Community CTO badges', () => {
    const { unmount } = render(<DocsView activeSlug="cto" />);
    const ctoSection = document.querySelector('[data-doc-section="cto"]')?.textContent ?? '';
    expect(ctoSection).toMatch(/7 days/i);
    expect(ctoSection).toMatch(/0\.10%/);
    expect(ctoSection).toMatch(/Mode 5|\$POUR Split/i);
    expect(ctoSection).toMatch(/48-hour/i);
    expect(ctoSection).toMatch(/14-day/i);
    expect(ctoSection).toMatch(/3 active/i);
    expect(ctoSection).toMatch(/Montra CTO/);
    expect(ctoSection).toMatch(/Community CTO/);
    expect(ctoSection).toMatch(/0% creator supply/i);
    expect(ctoSection).not.toMatch(/\s—\s[a-z0-9]/i);
    unmount();

    render(<DocsView activeSlug="control" />);
    const controlSection = document.querySelector('[data-doc-section="control"]')?.textContent ?? '';
    expect(controlSection).toMatch(/veto/i);
    expect(controlSection).toMatch(/logo/i);
    expect(controlSection).toMatch(/0\.40%/);
    expect(controlSection).toMatch(/lock/i);
    expect(controlSection).not.toMatch(/\s—\s[a-z0-9]/i);
  });
});
