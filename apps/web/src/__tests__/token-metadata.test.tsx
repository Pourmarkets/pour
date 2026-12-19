import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import { type Address, getAddress, zeroAddress, zeroHash } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { LaunchForm } from '@/components/launch/LaunchForm';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import type { TokenDetail } from '@/lib/schemas';

vi.mock('next/navigation', () => ({
  usePathname: () => '/launch',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const SAMPLE_TOKEN_ADDR = getAddress('0x123400000000000000000000000000000000901d');
const SAMPLE_CREATOR = getAddress('0x8888000000000000000000000000000000000001');
const SAMPLE_REGISTRY = getAddress('0x2222000000000000000000000000000000000001');
const SAMPLE_IMPL = getAddress('0x3333000000000000000000000000000000000001');
const SAMPLE_FILLER = getAddress('0x4444000000000000000000000000000000000001');

const wagmiMock = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  launchTxHash: undefined as `0x${string}` | undefined,
  launchConfirmed: false,
  receiptLogs: [] as unknown[],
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
      data: wagmiMock.launchTxHash,
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
    useWaitForTransactionReceipt: (config?: { hash?: `0x${string}` }) => ({
      data:
        config?.hash && wagmiMock.launchConfirmed
          ? { logs: wagmiMock.receiptLogs }
          : undefined,
      isLoading: false,
      isSuccess: Boolean(config?.hash && wagmiMock.launchConfirmed),
    }),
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

function renderWithProviders(ui: ReactElement, qc?: QueryClient) {
  const client = qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(<Providers queryClient={client}>{ui}</Providers>), queryClient: client };
}

function wireReadyLaunchMulticall() {
  wagmiMock.readContractHandler = ({ functionName }) => {
    if (functionName === 'assetRegistry') return { data: SAMPLE_REGISTRY };
    if (functionName === 'memeTokenImpl') return { data: SAMPLE_IMPL };
    if (functionName === 'filler') return { data: SAMPLE_FILLER };
    return { data: undefined };
  };
  wagmiMock.readContractsHandler = (contracts) =>
    contracts.map((call) => {
      if (call.functionName === 'getCurrentBlockTimestamp') {
        return { status: 'success', result: 1_800_000_000n };
      }
      if (call.functionName === 'isDirectQuoteEnabled' || call.functionName === 'isDividendRewardEnabled') {
        const addr = getAddress(call.args?.[0] as Address).toLowerCase();
        return {
          status: 'success',
          result: addr === zeroAddress || addr === ELYSIUM_ADDRESSES.USDC.toLowerCase(),
        };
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
}

beforeEach(() => {
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.launchTxHash = undefined;
  wagmiMock.launchConfirmed = false;
  wagmiMock.receiptLogs = [];
  wagmiMock.readContractHandler = undefined;
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.signMessageAsync.mockReset();
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({ data: '0x' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Token social metadata (launch + token detail page)', () => {
  it('validates invalid website URLs before submitting launch tx', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_CREATOR;
      wireReadyLaunchMulticall();

      renderWithProviders(<LaunchForm />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Launch for gas only' })).toBeEnabled();
      });

      fireEvent.change(screen.getByLabelText(/^Name$/i), { target: { value: 'Cat Fund' } });
      fireEvent.change(screen.getByLabelText(/^Ticker$/i), { target: { value: 'CATF' } });
      fireEvent.change(screen.getByLabelText(/Website \(optional\)/i), {
        target: { value: 'javascript:alert(1)' },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Launch for gas only' }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/Website must use https:\/\//i);
      });
      expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
    });
  });

  it('signs and persists description and normalized social links after launch confirms', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_CREATOR;
      wireReadyLaunchMulticall();
      wagmiMock.signMessageAsync.mockResolvedValueOnce(`0x${'ab'.repeat(65)}`);

      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        if (url.includes('/metadata') && init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
          const matchAddr = url.match(/\/v1\/tokens\/(0x[0-9a-fA-F]{40})\/metadata/);
          const headers = init.headers as Record<string, string> | undefined;
          const ts = Number(headers?.['x-pour-timestamp'] ?? 1_800_000_000);
          return Promise.resolve(
            new Response(
              JSON.stringify({
                token: matchAddr?.[1] ?? SAMPLE_TOKEN_ADDR,
                metadata: {
                  description: parsed.description ?? null,
                  xUrl: parsed.xUrl ?? null,
                  websiteUrl: parsed.websiteUrl ?? null,
                  telegramUrl: parsed.telegramUrl ?? null,
                  updatedAt: ts,
                },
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

      const { rerender, queryClient } = renderWithProviders(<LaunchForm />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Launch for gas only' })).toBeEnabled();
      });

      fireEvent.change(screen.getByLabelText(/^Name$/i), { target: { value: 'Cat Fund' } });
      fireEvent.change(screen.getByLabelText(/^Ticker$/i), { target: { value: 'CATF' } });
      fireEvent.change(screen.getByLabelText(/Description \(optional\)/i), {
        target: { value: 'Community meme token paying holders in real assets.' },
      });
      fireEvent.change(screen.getByLabelText(/X \(optional\)/i), {
        target: { value: '@pourmarketsxyz' },
      });
      fireEvent.change(screen.getByLabelText(/Website \(optional\)/i), {
        target: { value: 'https://pourmarkets.xyz' },
      });
      fireEvent.change(screen.getByLabelText(/Telegram \(optional\)/i), {
        target: { value: '@pourmarkets' },
      });

      // Simulate launch receipt confirming
      wagmiMock.launchTxHash = `0x${'cc'.repeat(32)}`;
      wagmiMock.launchConfirmed = true;
      rerender(
        <Providers queryClient={queryClient}>
          <LaunchForm />
        </Providers>,
      );

      await waitFor(() => {
        expect(screen.getByText('Description and links saved.')).toBeInTheDocument();
      });

      expect(wagmiMock.signMessageAsync).toHaveBeenCalledTimes(1);
      const signedMsg = String(wagmiMock.signMessageAsync.mock.calls[0]?.[0]?.message ?? '');
      expect(signedMsg).toMatch(/^POUR:TOKEN_METADATA:99901:0x[0-9a-f]{40}:0x[0-9a-f]{64}:\d+$/);

      const putCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/metadata') && init?.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(String(putCall?.[1]?.body)) as Record<string, unknown>;
      expect(body.description).toBe('Community meme token paying holders in real assets.');
      expect(body.xUrl).toBe('https://x.com/pourmarketsxyz');
      expect(body.websiteUrl).toBe('https://pourmarkets.xyz/');
      expect(body.telegramUrl).toBe('https://t.me/pourmarkets');
    });
  });

  it('renders description and https:// social links on TokenDetailView and rejects non-https URLs in schema', async () => {
    const { TokenMetadataSchema } = await import('@/lib/schemas');
    expect(
      TokenMetadataSchema.safeParse({
        description: 'Bad link',
        xUrl: null,
        websiteUrl: 'javascript:alert(1)',
        telegramUrl: null,
        updatedAt: 1_765_000_100,
      }).success,
    ).toBe(false);

    const detail: TokenDetail = {
      token: {
        address: SAMPLE_TOKEN_ADDR,
        poolId: `0x${'11'.repeat(32)}`,
        name: 'Cat Fund',
        symbol: 'CATF',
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
        priceUsd: '0.000003',
        price24hRefUsd: '0.000003',
        marketCapUsd: '3000',
        volume24hUsd: '500',
        totalDividendsUsd: '0',
        imageUrl: null,
      },
      metadata: {
        description: 'Built on Elysium with locked liquidity.',
        xUrl: 'https://x.com/pourmarketsxyz',
        websiteUrl: 'https://pourmarkets.xyz',
        telegramUrl: 'https://t.me/pourmarkets',
        updatedAt: 1_765_000_100,
      },
      recentSwaps: [],
      recentConversions: [],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input).toLowerCase();
      if (url.includes(`/v1/tokens/${SAMPLE_TOKEN_ADDR.toLowerCase()}`) && !url.includes('/candles')) {
        return Promise.resolve(
          new Response(JSON.stringify(detail), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (url.includes('/candles')) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: detail.token, candles: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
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
              totalLaunches: 1,
              totalVolume24hUsd: '500',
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
      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);

      await waitFor(() => {
        expect(screen.getByTestId('token-description')).toHaveTextContent(
          'Built on Elysium with locked liquidity.',
        );
      });

      const linksBox = screen.getByTestId('token-social-links');
      const xLink = linksBox.querySelector('a[href="https://x.com/pourmarketsxyz"]');
      const webLink = linksBox.querySelector('a[href="https://pourmarkets.xyz"]');
      const tgLink = linksBox.querySelector('a[href="https://t.me/pourmarkets"]');
      expect(xLink).not.toBeNull();
      expect(xLink).toHaveAttribute('target', '_blank');
      expect(xLink).toHaveAttribute('rel', 'noopener noreferrer');
      expect(webLink).not.toBeNull();
      expect(webLink).toHaveAttribute('target', '_blank');
      expect(webLink).toHaveAttribute('rel', 'noopener noreferrer');
      expect(tgLink).not.toBeNull();
      expect(tgLink).toHaveAttribute('target', '_blank');
      expect(tgLink).toHaveAttribute('rel', 'noopener noreferrer');
    });
  });

  it('hides Edit details button when disconnected or connected as a non-creator wallet', async () => {
    const otherWallet = getAddress('0x9999000000000000000000000000000000000002');
    const detail: TokenDetail = {
      token: {
        address: SAMPLE_TOKEN_ADDR,
        poolId: `0x${'11'.repeat(32)}`,
        name: 'Cat Fund',
        symbol: 'CATF',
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
        priceUsd: '0.000003',
        price24hRefUsd: '0.000003',
        marketCapUsd: '3000',
        volume24hUsd: '500',
        totalDividendsUsd: '0',
        imageUrl: null,
      },
      metadata: null,
      recentSwaps: [],
      recentConversions: [],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input).toLowerCase();
      if (url.includes(`/v1/tokens/${SAMPLE_TOKEN_ADDR.toLowerCase()}`) && !url.includes('/candles')) {
        return Promise.resolve(
          new Response(JSON.stringify(detail), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (url.includes('/candles')) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: detail.token, candles: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            dailyPotUsd: '0',
            dailyPotHype: '0',
            totalUnclaimedXUsd: '0',
            totalDividendsPaidUsd: '0',
            totalPourBurned: '0',
            totalLaunches: 1,
            totalVolume24hUsd: '500',
            hypeUsdPrice: '60',
            hypeUsdAsOf: Math.floor(Date.now() / 1000),
            freshnessState: 'live',
            indexedBlock: 100,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = otherWallet;

      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Cat Fund' })).toBeInTheDocument();
      });

      expect(screen.queryByRole('button', { name: /Edit details/i })).not.toBeInTheDocument();
    });
  });

  it('lets the token creator open Edit details, validates invalid links, signs, and updates rendered metadata immediately', async () => {
    const initialUpdatedAt = Math.floor(Date.now() / 1000) + 5;
    let currentDetail: TokenDetail = {
      token: {
        address: SAMPLE_TOKEN_ADDR,
        poolId: `0x${'11'.repeat(32)}`,
        name: 'Cat Fund',
        symbol: 'CATF',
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
        priceUsd: '0.000003',
        price24hRefUsd: '0.000003',
        marketCapUsd: '3000',
        volume24hUsd: '500',
        totalDividendsUsd: '0',
        imageUrl: null,
      },
      metadata: {
        description: 'Old pitch',
        xUrl: 'https://x.com/oldhandle',
        websiteUrl: null,
        telegramUrl: 'https://t.me/oldgroup',
        updatedAt: initialUpdatedAt,
      },
      recentSwaps: [],
      recentConversions: [],
    };

    wagmiMock.signMessageAsync.mockResolvedValueOnce(`0x${'de'.repeat(65)}`);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      const lower = url.toLowerCase();
      if (lower.includes(`/v1/tokens/${SAMPLE_TOKEN_ADDR.toLowerCase()}/metadata`) && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body)) as {
          description: string | null;
          xUrl: string | null;
          websiteUrl: string | null;
          telegramUrl: string | null;
        };
        const headers = init.headers as Record<string, string> | undefined;
        const ts = Number(headers?.['x-pour-timestamp'] ?? 0);
        const nextMeta = {
          description: parsed.description ?? null,
          xUrl: parsed.xUrl ?? null,
          websiteUrl: parsed.websiteUrl ?? null,
          telegramUrl: parsed.telegramUrl ?? null,
          updatedAt: ts,
        };
        currentDetail = { ...currentDetail, metadata: nextMeta };
        return Promise.resolve(
          new Response(JSON.stringify({ token: SAMPLE_TOKEN_ADDR, metadata: nextMeta }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (lower.includes(`/v1/tokens/${SAMPLE_TOKEN_ADDR.toLowerCase()}`) && !lower.includes('/candles')) {
        return Promise.resolve(
          new Response(JSON.stringify(currentDetail), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      if (lower.includes('/candles')) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: currentDetail.token, candles: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            dailyPotUsd: '0',
            dailyPotHype: '0',
            totalUnclaimedXUsd: '0',
            totalDividendsPaidUsd: '0',
            totalPourBurned: '0',
            totalLaunches: 1,
            totalVolume24hUsd: '500',
            hypeUsdPrice: '60',
            hypeUsdAsOf: Math.floor(Date.now() / 1000),
            freshnessState: 'live',
            indexedBlock: 100,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_CREATOR;

      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);

      const editBtn = await screen.findByRole('button', { name: /Edit details/i });
      fireEvent.click(editBtn);

      const dialog = await screen.findByRole('dialog');
      expect(dialog).toBeInTheDocument();

      const descInput = screen.getByLabelText(/^Description$/i) as HTMLTextAreaElement;
      const xInput = screen.getByLabelText(/^X$/i) as HTMLInputElement;
      const webInput = screen.getByLabelText(/^Website$/i) as HTMLInputElement;
      const tgInput = screen.getByLabelText(/^Telegram$/i) as HTMLInputElement;

      expect(descInput.value).toBe('Old pitch');
      expect(xInput.value).toBe('https://x.com/oldhandle');
      expect(webInput.value).toBe('');
      expect(tgInput.value).toBe('https://t.me/oldgroup');

      // Invalid website must fail inline without requesting a wallet signature
      fireEvent.change(webInput, { target: { value: 'javascript:alert(1)' } });
      fireEvent.click(screen.getByRole('button', { name: /Save details/i }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/Website must use https:\/\//i);
      });
      expect(wagmiMock.signMessageAsync).not.toHaveBeenCalled();

      // Update description, X, website, and clear Telegram
      fireEvent.change(descInput, { target: { value: 'Updated creator pitch.' } });
      fireEvent.change(xInput, { target: { value: '@pourmarketsxyz' } });
      fireEvent.change(webInput, { target: { value: 'pourmarkets.xyz' } });
      fireEvent.change(tgInput, { target: { value: '' } });

      fireEvent.click(screen.getByRole('button', { name: /Save details/i }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      expect(wagmiMock.signMessageAsync).toHaveBeenCalledTimes(1);
      const signedMsg = String(wagmiMock.signMessageAsync.mock.calls[0]?.[0]?.message ?? '');
      const tsMatch = signedMsg.match(/:(\d+)$/);
      expect(Number(tsMatch?.[1] ?? 0)).toBeGreaterThan(initialUpdatedAt);

      const putCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/metadata') && init?.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(String(putCall?.[1]?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        description: 'Updated creator pitch.',
        xUrl: 'https://x.com/pourmarketsxyz',
        websiteUrl: 'https://pourmarkets.xyz/',
        telegramUrl: null,
      });

      await waitFor(() => {
        expect(screen.getByTestId('token-description')).toHaveTextContent('Updated creator pitch.');
      });
      const linksBox = screen.getByTestId('token-social-links');
      expect(linksBox.querySelector('a[href="https://x.com/pourmarketsxyz"]')).not.toBeNull();
      expect(linksBox.querySelector('a[href="https://pourmarkets.xyz/"]')).not.toBeNull();
      expect(linksBox.querySelector('a[href*="t.me"]')).toBeNull();
    });
  });

  it('shows inline error and keeps Edit details modal open when signature is rejected', async () => {
    const detail: TokenDetail = {
      token: {
        address: SAMPLE_TOKEN_ADDR,
        poolId: `0x${'11'.repeat(32)}`,
        name: 'Cat Fund',
        symbol: 'CATF',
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
        priceUsd: '0.000003',
        price24hRefUsd: '0.000003',
        marketCapUsd: '3000',
        volume24hUsd: '500',
        totalDividendsUsd: '0',
        imageUrl: null,
      },
      metadata: null,
      recentSwaps: [],
      recentConversions: [],
    };

    wagmiMock.signMessageAsync.mockRejectedValueOnce(new Error('User rejected the request.'));

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const lower = String(input).toLowerCase();
      if (lower.includes(`/v1/tokens/${SAMPLE_TOKEN_ADDR.toLowerCase()}`) && !lower.includes('/candles')) {
        return Promise.resolve(
          new Response(JSON.stringify(detail), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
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
      return Promise.resolve(
        new Response(
          JSON.stringify({
            dailyPotUsd: '0',
            dailyPotHype: '0',
            totalUnclaimedXUsd: '0',
            totalDividendsPaidUsd: '0',
            totalPourBurned: '0',
            totalLaunches: 1,
            totalVolume24hUsd: '500',
            hypeUsdPrice: '60',
            hypeUsdAsOf: Math.floor(Date.now() / 1000),
            freshnessState: 'live',
            indexedBlock: 100,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = SAMPLE_CREATOR;

      renderWithProviders(<TokenDetailView address={SAMPLE_TOKEN_ADDR} />);

      fireEvent.click(await screen.findByRole('button', { name: /Edit details/i }));
      await screen.findByRole('dialog');

      fireEvent.change(screen.getByLabelText(/^Description$/i), {
        target: { value: 'Fresh description' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Save details/i }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });
});
