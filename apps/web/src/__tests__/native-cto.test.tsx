import {
  CTO_MIN_APPLICANT_BALANCE_WEI,
  CTO_MIN_TOKEN_AGE_SECONDS,
  CTO_TAKEOVER_TIMELOCK_SECONDS,
  LAUNCH_HOOK_ABI,
} from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactElement } from 'react';
import { type Address, getAddress, zeroAddress, zeroHash } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CtoPage from '@/app/cto/page';
import { Providers } from '@/components/Providers';
import {
  ApiClientError,
  createApiClient,
} from '@/lib/api';
import type { CtoApplication, TokenDetail } from '@/lib/schemas';

const HOOK_ADDR = getAddress('0x1111000000000000000000000000000000000002');
const TOKEN_MODE0 = getAddress('0x123400000000000000000000000000000000901d');
const TOKEN_MODE4 = getAddress('0x234500000000000000000000000000000000901d');
const TOKEN_MODE5 = getAddress('0x345600000000000000000000000000000000901d');
const TOKEN_YOUNG = getAddress('0x456700000000000000000000000000000000901d');
const CREATOR_ADDR = getAddress('0x8888000000000000000000000000000000000001');
const APPLICANT_ADDR = getAddress('0x7777000000000000000000000000000000000001');
const TEAM_MEMBER_ADDR = getAddress('0x6666000000000000000000000000000000000002');
const GOVERNANCE_ADDR = getAddress('0x99990000000000000000000000000000000000aa');
const OTHER_ADDR = getAddress('0x5555000000000000000000000000000000000009');
const SAMPLE_SIG = `0x${'ab'.repeat(65)}` as const;

const navMock = vi.hoisted(() => ({
  search: '',
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/cto',
  useRouter: () => ({ push: navMock.push, replace: navMock.replace }),
  useSearchParams: () => new URLSearchParams(navMock.search),
}));

const wagmiMock = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  txHash: undefined as `0x${string}` | undefined,
  txConfirmed: false,
  txReceiptError: false,
  txReceiptStatus: 'success' as 'success' | 'reverted',
  readContractsRefetch: vi.fn(),
  readContractsMetas: [] as Array<Record<string, unknown> | undefined>,
  readContractHandler: undefined as
    | ((config: {
        address?: Address;
        functionName?: string;
        args?: readonly unknown[];
        query?: { enabled?: boolean };
      }) => { data: unknown; isLoading?: boolean; isError?: boolean })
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
    useBlockNumber: () => ({ data: 100n }),
    useReadContract: (config: {
      address?: Address;
      functionName?: string;
      args?: readonly unknown[];
      query?: { enabled?: boolean };
    }) => {
      if (config.query?.enabled === false) {
        return { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
      }
      if (wagmiMock.readContractHandler) {
        return {
          isLoading: false,
          isError: false,
          refetch: vi.fn(),
          ...wagmiMock.readContractHandler(config),
        };
      }
      return { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
    },
    useReadContracts: (config?: {
      contracts?: readonly {
        address?: Address;
        functionName?: string;
        args?: readonly unknown[];
      }[];
      query?: { enabled?: boolean; meta?: Record<string, unknown> };
    }) => {
      if (config?.query?.enabled === false) {
        return {
          data: undefined,
          isLoading: false,
          isError: false,
          refetch: wagmiMock.readContractsRefetch,
        };
      }
      wagmiMock.readContractsMetas.push(config?.query?.meta);
      return {
        data:
          wagmiMock.readContractsHandler && config?.contracts
            ? wagmiMock.readContractsHandler(config.contracts)
            : undefined,
        isLoading: false,
        isError: false,
        refetch: wagmiMock.readContractsRefetch,
      };
    },
    useWriteContract: () => ({
      writeContractAsync: wagmiMock.writeContractAsync,
      data: wagmiMock.txHash,
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
    useWaitForTransactionReceipt: (config?: { hash?: `0x${string}` }) => ({
      data:
        config?.hash && wagmiMock.txConfirmed
          ? { transactionHash: config.hash, status: wagmiMock.txReceiptStatus }
          : undefined,
      isLoading: false,
      isError: Boolean(config?.hash && wagmiMock.txReceiptError),
      isSuccess: Boolean(config?.hash && wagmiMock.txConfirmed),
    }),
    useSignMessage: () => ({
      signMessageAsync: wagmiMock.signMessageAsync,
      isPending: false,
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
  process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = HOOK_ADDR;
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

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function makeTokenDetail(overrides: {
  address: Address;
  name?: string;
  symbol?: string;
  vaultMode?: number;
  creator?: Address;
  launchedAt?: number;
}): TokenDetail {
  return {
    token: {
      address: overrides.address,
      poolId: `0x${'11'.repeat(32)}`,
      name: overrides.name ?? 'Pour Cat',
      symbol: overrides.symbol ?? 'PCAT',
      creator: overrides.creator ?? CREATOR_ADDR,
      quoteAsset: zeroAddress,
      vaultMode: overrides.vaultMode ?? 0,
      dividendRewardAsset: zeroAddress,
      xHandleHash: zeroHash,
      xHandle: null,
      isCto: false,
      ctoOriginAddress: null,
      totalFeeBps: 100,
      feeLocked: false,
      antiSniperEnabled: false,
      launchedAt: overrides.launchedAt ?? nowSec() - CTO_MIN_TOKEN_AGE_SECONDS - 3_600,
      priceUsd: '0.0001',
      price24hRefUsd: '0.0001',
      marketCapUsd: '100000',
      volume24hUsd: '5000',
      totalDividendsUsd: '100',
      imageUrl: null,
      pendingCto: null,
      ctoVetoCooldownUntil: null,
    },
    metadata: null,
    recentSwaps: [],
    recentConversions: [],
  };
}

function makeApplication(overrides: Partial<CtoApplication> = {}): CtoApplication {
  const ts = nowSec() - 600;
  return {
    id: overrides.id ?? 'app-1',
    tokenAddress: overrides.tokenAddress ?? TOKEN_MODE0,
    applicant: overrides.applicant ?? APPLICANT_ADDR,
    status: overrides.status ?? 'pending',
    reason:
      overrides.reason ??
      'Original creator stopped posting for three weeks and community contributors run daily spaces.',
    proofUrl: overrides.proofUrl ?? 'https://x.com/pourmarketsxyz/status/123456',
    xUrl: overrides.xUrl ?? 'https://x.com/pourcommunity',
    websiteUrl: overrides.websiteUrl ?? 'https://pourmarkets.xyz/',
    telegramUrl: overrides.telegramUrl ?? 'https://t.me/pourcommunity',
    proposedSplits: overrides.proposedSplits ?? [],
    creatorBalanceWei: overrides.creatorBalanceWei ?? '0',
    applicantBalanceWei: overrides.applicantBalanceWei ?? '2000000000000000000000000',
    creatorBalancePct: overrides.creatorBalancePct ?? '0.00%',
    applicantBalancePct: overrides.applicantBalancePct ?? '0.20%',
    reviewNote: overrides.reviewNote ?? null,
    proposeTxHash: overrides.proposeTxHash ?? null,
    executeTxHash: overrides.executeTxHash ?? null,
    executableAt: overrides.executableAt ?? null,
    createdAt: overrides.createdAt ?? ts,
    updatedAt: overrides.updatedAt ?? ts,
  };
}

function renderWithProviders(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return { ...render(<Providers queryClient={client}>{ui}</Providers>), queryClient: client };
}

function setupChainMock(options: {
  governance?: Address;
  activeCount?: bigint;
  applicantBalance?: bigint;
  creatorBalance?: bigint;
  proposalActive?: boolean;
  proposedLead?: Address;
  executableAt?: bigint;
  cooldownUntil?: bigint;
  balanceByPair?: Record<string, bigint>;
}) {
  wagmiMock.readContractsHandler = (contracts) =>
    contracts.map((call) => {
      if (call.functionName === 'governance') {
        return { status: 'success', result: options.governance ?? GOVERNANCE_ADDR };
      }
      if (call.functionName === 'activeCtoProposalCount') {
        return { status: 'success', result: options.activeCount ?? 0n };
      }
      if (call.functionName === 'getPendingCtoTakeover') {
        return {
          status: 'success',
          result: [
            {
              proposedLead: options.proposedLead ?? zeroAddress,
              proposedAt: options.proposalActive ? BigInt(nowSec() - 3_600) : 0n,
              executableAt: options.executableAt ?? 0n,
              active: options.proposalActive ?? false,
            },
            [],
            options.cooldownUntil ?? 0n,
          ],
        };
      }
      if (call.functionName === 'balanceOf') {
        const tokenLower = String(call.args?.[0] ?? '').toLowerCase();
        const key = `${String(call.address ?? '').toLowerCase()}:${tokenLower}`;
        if (options.balanceByPair && key in options.balanceByPair) {
          return { status: 'success', result: options.balanceByPair[key] };
        }
        if (tokenLower === CREATOR_ADDR.toLowerCase()) {
          return { status: 'success', result: options.creatorBalance ?? 0n };
        }
        return {
          status: 'success',
          result: options.applicantBalance ?? CTO_MIN_APPLICANT_BALANCE_WEI * 2n,
        };
      }
      return { status: 'failure' };
    });
}

function setupFetchMock(options: {
  tokens?: Record<string, TokenDetail>;
  applications?: CtoApplication[];
  onSubmit?: (init: RequestInit | undefined) => Response;
  onReject?: (id: string, init: RequestInit | undefined) => Response;
}) {
  const tokensByLower = new Map<string, TokenDetail>();
  for (const [addr, detail] of Object.entries(options.tokens ?? {})) {
    tokensByLower.set(addr.toLowerCase(), detail);
  }
  const apps = options.applications ?? [];

  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const rawUrl = String(input);
    const parsed = new URL(rawUrl);
    const lowerPath = parsed.pathname.toLowerCase();

    if (lowerPath === '/v1/cto/applications' && init?.method === 'POST') {
      if (options.onSubmit) {
        return Promise.resolve(options.onSubmit(init));
      }
      const created = makeApplication({ id: 'created-app' });
      return Promise.resolve(
        new Response(JSON.stringify({ application: created }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    const rejectMatch = parsed.pathname.match(/^\/v1\/cto\/applications\/([^/]+)\/reject$/);
    if (rejectMatch && init?.method === 'POST') {
      const appId = decodeURIComponent(rejectMatch[1]!);
      if (options.onReject) {
        return Promise.resolve(options.onReject(appId, init));
      }
      const base = apps.find((item) => item.id === appId) ?? makeApplication({ id: appId });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            application: { ...base, status: 'rejected', reviewNote: 'Rejected by governance' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }

    if (lowerPath === '/v1/cto/applications') {
      const status = parsed.searchParams.get('status');
      const token = parsed.searchParams.get('token')?.toLowerCase();
      const applicant = parsed.searchParams.get('applicant')?.toLowerCase();
      const filtered = apps.filter((item) => {
        if (status && item.status !== status) return false;
        if (token && item.tokenAddress.toLowerCase() !== token) return false;
        if (applicant && item.applicant.toLowerCase() !== applicant) return false;
        return true;
      });
      return Promise.resolve(
        new Response(JSON.stringify({ items: filtered, nextCursor: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    const tokenMatch = lowerPath.match(/^\/v1\/tokens\/(0x[0-9a-f]{40})$/);
    if (tokenMatch) {
      const detail = tokensByLower.get(tokenMatch[1]!);
      if (!detail) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(detail), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    return Promise.resolve(
      new Response(JSON.stringify({ items: [], nextCursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });
}

const VALID_REASON =
  'The original creator wallet has been inactive for weeks and community members run daily spaces and liquidity support.';

beforeEach(() => {
  navMock.search = '';
  navMock.push.mockReset();
  navMock.replace.mockReset();
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.txHash = undefined;
  wagmiMock.txConfirmed = false;
  wagmiMock.txReceiptError = false;
  wagmiMock.txReceiptStatus = 'success';
  wagmiMock.readContractsRefetch.mockReset();
  wagmiMock.readContractsMetas = [];
  wagmiMock.readContractHandler = undefined;
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.signMessageAsync.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CTO API client helpers', () => {
  it('lists, submits, and rejects CTO applications with auth headers and ApiClientError propagation', async () => {
    const sample = makeApplication();
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
    const client = createApiClient({
      apiUrl: 'https://api.pourmarkets.test',
      fetchImpl: (input, init) => {
        calls.push({
          url: String(input),
          method: init?.method,
          headers: init?.headers as Record<string, string> | undefined,
          body: init?.body ? String(init.body) : undefined,
        });
        if (String(input).includes('/reject')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ error: { code: 'UNAUTHORIZED_GOVERNANCE', message: 'Governance only' } }),
              { status: 403, headers: { 'content-type': 'application/json' } },
            ),
          );
        }
        if (init?.method === 'POST') {
          return Promise.resolve(
            new Response(JSON.stringify({ application: sample }), {
              status: 201,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ items: [sample], nextCursor: null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
    });

    const page = await client.listCtoApplications({ status: 'pending', limit: 10 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.id).toBe('app-1');

    const submitted = await client.submitCtoApplication({
      body: {
        tokenAddress: TOKEN_MODE0,
        applicant: APPLICANT_ADDR,
        reason: VALID_REASON,
        proofUrl: 'https://x.com/proof',
        xUrl: 'https://x.com/community',
      },
      signature: SAMPLE_SIG,
      timestamp: 1_800_000_000,
    });
    expect(submitted.id).toBe('app-1');
    expect(calls[1]?.headers?.['x-pour-signature']).toBe(SAMPLE_SIG);
    expect(calls[1]?.headers?.['x-pour-timestamp']).toBe('1800000000');

    await expect(
      client.rejectCtoApplication({
        applicationId: 'app-1',
        reviewNote: 'Insufficient evidence',
        signature: SAMPLE_SIG,
        timestamp: 1_800_000_000,
      }),
    ).rejects.toThrow(ApiClientError);
    expect(calls[2]?.headers?.['x-pour-signature']).toBe(SAMPLE_SIG);
    expect(calls[2]?.headers?.['x-pour-timestamp']).toBe('1800000000');
  });
});

describe('/cto 2-tab hub and query params', () => {
  it('renders both tabs, navigates to ?tab=migrate on click, opens ?tab=migrate directly, and silently redirects ?tab=montra', async () => {
    await withConfiguredEnv(() => {
      setupChainMock({});
      setupFetchMock({
        tokens: { [TOKEN_MODE0]: makeTokenDetail({ address: TOKEN_MODE0 }) },
      });

      const { unmount } = renderWithProviders(<CtoPage />);
      expect(screen.getByRole('tab', { name: 'Community takeover' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'Migrate a token' })).toHaveAttribute('aria-selected', 'false');
      expect(navMock.replace).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('tab', { name: 'Migrate a token' }));
      expect(screen.getByRole('heading', { name: /^Migrate a token$/i })).toBeInTheDocument();
      expect(navMock.replace).toHaveBeenCalledWith('/cto?tab=migrate', { scroll: false });
      expect(navMock.replace.mock.calls.flat().join(' ')).not.toMatch(/montra/i);
      unmount();

      navMock.replace.mockReset();
      navMock.search = `token=${TOKEN_MODE0}`;
      const prefilled = renderWithProviders(<CtoPage />);
      expect(screen.getByRole('tab', { name: 'Community takeover' })).toHaveAttribute('aria-selected', 'true');
      expect((screen.getByLabelText(/POUR Token Address/i) as HTMLInputElement).value).toBe(TOKEN_MODE0);
      expect(navMock.replace).not.toHaveBeenCalled();
      prefilled.unmount();

      navMock.replace.mockReset();
      navMock.search = 'tab=migrate';
      const migrateDirect = renderWithProviders(<CtoPage />);
      expect(screen.getByRole('tab', { name: 'Migrate a token' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('heading', { name: /^Migrate a token$/i })).toBeInTheDocument();
      expect(navMock.replace).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('tab', { name: 'Community takeover' }));
      expect(navMock.replace).toHaveBeenCalledWith('/cto', { scroll: false });
      migrateDirect.unmount();

      navMock.replace.mockReset();
      navMock.search = 'tab=montra';
      const legacyRedirect = renderWithProviders(<CtoPage />);
      expect(screen.getByRole('tab', { name: 'Migrate a token' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('heading', { name: /^Migrate a token$/i })).toBeInTheDocument();
      expect(navMock.replace).toHaveBeenCalledWith('/cto?tab=migrate', { scroll: false });
      legacyRedirect.unmount();

      navMock.replace.mockReset();
      navMock.search = `tab=montra&token=${TOKEN_MODE0}`;
      const legacyWithToken = renderWithProviders(<CtoPage />);
      expect(screen.getByRole('tab', { name: 'Migrate a token' })).toHaveAttribute('aria-selected', 'true');
      expect(navMock.replace).toHaveBeenCalledWith(`/cto?tab=migrate&token=${TOKEN_MODE0}`, {
        scroll: false,
      });
      legacyWithToken.unmount();
    });
  });
});

describe('NativeCtoFlow eligibility checks and submission', () => {
  it('blocks submission for young tokens, Mode 5 POUR_SPLIT, creator wallet, and <0.10% balance', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = APPLICANT_ADDR;
      setupChainMock({
        applicantBalance: CTO_MIN_APPLICANT_BALANCE_WEI * 2n,
        creatorBalance: 0n,
      });
      setupFetchMock({
        tokens: {
          [TOKEN_YOUNG]: makeTokenDetail({
            address: TOKEN_YOUNG,
            launchedAt: nowSec() - 3_600,
          }),
          [TOKEN_MODE5]: makeTokenDetail({
            address: TOKEN_MODE5,
            vaultMode: 5,
          }),
          [TOKEN_MODE0]: makeTokenDetail({
            address: TOKEN_MODE0,
            vaultMode: 0,
          }),
        },
      });

      navMock.search = `token=${TOKEN_YOUNG}`;
      const youngView = renderWithProviders(<CtoPage />);
      await waitFor(() => {
        expect(screen.getByTestId('cto-block-reason')).toHaveTextContent(/at least 7 days old/i);
      });
      expect(screen.getByRole('button', { name: /Submit CTO Application/i })).toBeDisabled();
      expect(
        screen.getByText(
          /0% creator supply alone does not prove abandonment\. Active fair-launch creators can veto any proposal during the 48h timelock\./i,
        ),
      ).toBeInTheDocument();
      youngView.unmount();

      navMock.search = `token=${TOKEN_MODE5}`;
      const mode5View = renderWithProviders(<CtoPage />);
      await waitFor(() => {
        expect(screen.getByTestId('cto-block-reason')).toHaveTextContent(/\$POUR Split.*ineligible/i);
      });
      expect(screen.getByRole('button', { name: /Submit CTO Application/i })).toBeDisabled();
      mode5View.unmount();

      wagmiMock.address = CREATOR_ADDR;
      navMock.search = `token=${TOKEN_MODE0}`;
      const creatorView = renderWithProviders(<CtoPage />);
      await waitFor(() => {
        expect(screen.getByTestId('cto-block-reason')).toHaveTextContent(/creator wallet cannot apply/i);
      });
      expect(screen.getByRole('button', { name: /Submit CTO Application/i })).toBeDisabled();
      creatorView.unmount();

      wagmiMock.address = APPLICANT_ADDR;
      setupChainMock({
        applicantBalance: CTO_MIN_APPLICANT_BALANCE_WEI - 1n,
        creatorBalance: 0n,
      });
      navMock.search = `token=${TOKEN_MODE0}`;
      renderWithProviders(<CtoPage />);
      await waitFor(() => {
        expect(screen.getByTestId('cto-block-reason')).toHaveTextContent(/at least 0\.10% of supply/i);
      });
      expect(screen.getByRole('button', { name: /Submit CTO Application/i })).toBeDisabled();
    });
  });

  it('submits valid Mode 0 application without split editor via EIP-191 signature', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = APPLICANT_ADDR;
      wagmiMock.signMessageAsync.mockResolvedValueOnce(SAMPLE_SIG);
      setupChainMock({
        applicantBalance: CTO_MIN_APPLICANT_BALANCE_WEI * 3n,
        creatorBalance: 0n,
      });
      const fetchMock = setupFetchMock({
        tokens: { [TOKEN_MODE0]: makeTokenDetail({ address: TOKEN_MODE0, vaultMode: 0 }) },
      });

      navMock.search = `token=${TOKEN_MODE0}`;
      renderWithProviders(<CtoPage />);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Submit CTO Application/i })).toBeEnabled();
      });
      expect(screen.queryByText(/Proposed Team Splits/i)).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/Reason & takeover plan/i), {
        target: { value: VALID_REASON },
      });
      fireEvent.change(screen.getByLabelText(/Public abandonment \/ community proof URL/i), {
        target: { value: 'https://x.com/pourcommunity/status/999' },
      });
      fireEvent.change(screen.getByLabelText(/X \/ Twitter/i), {
        target: { value: '@pourcommunity' },
      });

      fireEvent.click(screen.getByRole('button', { name: /Submit CTO Application/i }));

      await waitFor(() => {
        expect(screen.getByText(/CTO application submitted/i)).toBeInTheDocument();
      });

      expect(wagmiMock.signMessageAsync).toHaveBeenCalledTimes(1);
      const signedMsg = String(wagmiMock.signMessageAsync.mock.calls[0]?.[0]?.message ?? '');
      expect(signedMsg).toMatch(
        new RegExp(`^POUR:CTO_APPLICATION:99901:${TOKEN_MODE0.toLowerCase()}:${APPLICANT_ADDR.toLowerCase()}:0x[0-9a-f]{64}:\\d+$`),
      );

      const postCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/v1/cto/applications') && init?.method === 'POST',
      );
      expect(postCall).toBeDefined();
      const headers = postCall?.[1]?.headers as Record<string, string>;
      expect(headers['x-pour-signature']).toBe(SAMPLE_SIG);
      expect(headers['x-pour-timestamp']).toMatch(/^\d+$/);
      const body = JSON.parse(String(postCall?.[1]?.body)) as Record<string, unknown>;
      expect(body.tokenAddress).toBe(TOKEN_MODE0);
      expect(body.applicant).toBe(APPLICANT_ADDR);
      expect(body.xUrl).toBe('https://x.com/pourcommunity');
      expect(body.proposedTeamSplits).toBeUndefined();
    });
  });

  it('submits valid Mode 4 application with interactive proposed team splits totaling 100%', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = APPLICANT_ADDR;
      wagmiMock.signMessageAsync.mockResolvedValueOnce(SAMPLE_SIG);
      setupChainMock({
        applicantBalance: CTO_MIN_APPLICANT_BALANCE_WEI * 5n,
        creatorBalance: 0n,
      });
      const fetchMock = setupFetchMock({
        tokens: { [TOKEN_MODE4]: makeTokenDetail({ address: TOKEN_MODE4, vaultMode: 4 }) },
      });

      navMock.search = `token=${TOKEN_MODE4}`;
      renderWithProviders(<CtoPage />);

      await waitFor(() => {
        expect(screen.getByText(/Proposed Team Splits/i)).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText(/Split recipient 1 percent/i), {
        target: { value: '60' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Add recipient/i }));
      fireEvent.change(screen.getByLabelText(/Split recipient 2 address/i), {
        target: { value: TEAM_MEMBER_ADDR },
      });
      fireEvent.change(screen.getByLabelText(/Split recipient 2 percent/i), {
        target: { value: '40' },
      });

      fireEvent.change(screen.getByLabelText(/Reason & takeover plan/i), {
        target: { value: VALID_REASON },
      });
      fireEvent.change(screen.getByLabelText(/Public abandonment \/ community proof URL/i), {
        target: { value: 'https://x.com/pourteam/status/111' },
      });
      fireEvent.change(screen.getByLabelText(/Telegram/i), {
        target: { value: '@pourteam' },
      });

      fireEvent.click(screen.getByRole('button', { name: /Submit CTO Application/i }));

      await waitFor(() => {
        expect(screen.getByText(/CTO application submitted/i)).toBeInTheDocument();
      });

      const postCall = fetchMock.mock.calls.find(
        ([u, init]) => String(u).includes('/v1/cto/applications') && init?.method === 'POST',
      );
      const body = JSON.parse(String(postCall?.[1]?.body)) as {
        proposedTeamSplits?: Array<{ account: string; bps: number }>;
        telegramUrl?: string;
      };
      expect(body.telegramUrl).toBe('https://t.me/pourteam');
      expect(body.proposedTeamSplits).toEqual([
        { account: APPLICANT_ADDR, bps: 6_000 },
        { account: TEAM_MEMBER_ADDR, bps: 4_000 },
      ]);
    });
  });
});

describe('Public CTO Queue filtering', () => {
  it('filters queue by status and renders live countdown for proposed entries', async () => {
    await withConfiguredEnv(async () => {
      setupChainMock({});
      setupFetchMock({
        applications: [
          makeApplication({ id: 'q-pending', status: 'pending', tokenAddress: TOKEN_MODE0 }),
          makeApplication({
            id: 'q-proposed',
            status: 'proposed',
            tokenAddress: TOKEN_MODE4,
            executableAt: nowSec() + 7_200,
          }),
          makeApplication({
            id: 'q-rejected',
            status: 'rejected',
            tokenAddress: TOKEN_YOUNG,
            reviewNote: 'Creator still active on X',
          }),
        ],
      });

      renderWithProviders(<CtoPage />);
      await waitFor(() => {
        expect(screen.getByTestId('public-cto-app-q-pending')).toBeInTheDocument();
        expect(screen.getByTestId('public-cto-app-q-proposed')).toBeInTheDocument();
        expect(screen.getByTestId('public-cto-app-q-rejected')).toBeInTheDocument();
      });
      expect(screen.getByTestId('public-cto-app-q-rejected')).toHaveTextContent(
        'Creator still active on X',
      );
      expect(screen.getByTestId('public-cto-app-q-proposed')).toHaveTextContent(/\d{2}:\d{2}:\d{2}/);

      const filterGroup = screen.getByRole('group', { name: /Filter CTO applications by status/i });
      fireEvent.click(within(filterGroup).getByRole('button', { name: '48h Timelock' }));
      await waitFor(() => {
        expect(screen.queryByTestId('public-cto-app-q-pending')).not.toBeInTheDocument();
        expect(screen.getByTestId('public-cto-app-q-proposed')).toBeInTheDocument();
      });
    });
  });
});

describe('GovernanceCtoQueue access control and actions', () => {
  it('completely hides Governance Review Panel for non-governance wallets', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = OTHER_ADDR;
      setupChainMock({ governance: GOVERNANCE_ADDR, activeCount: 1n });
      setupFetchMock({
        applications: [makeApplication({ id: 'pending-1', status: 'pending' })],
      });

      renderWithProviders(<CtoPage />);
      await waitFor(() => {
        expect(screen.getByText(/Public CTO Queue/i)).toBeInTheDocument();
      });
      expect(screen.queryByTestId('governance-cto-panel')).not.toBeInTheDocument();
      expect(screen.queryByText(/Active Proposals:/i)).not.toBeInTheDocument();
    });
  });

  it('shows warnings, live applicant balance check, cap, and supports propose, reject, cancel, and execute for governance', async () => {
    await withConfiguredEnv(async () => {
      const now = nowSec();
      const pendingLowStake = makeApplication({
        id: 'pending-mode4',
        tokenAddress: TOKEN_MODE4,
        applicant: APPLICANT_ADDR,
        status: 'pending',
        applicantBalancePct: '0.25%',
        proposedSplits: [
          { account: APPLICANT_ADDR, bps: 7_000 },
          { account: TEAM_MEMBER_ADDR, bps: 3_000 },
        ],
      });
      const proposedWaiting = makeApplication({
        id: 'proposed-waiting',
        tokenAddress: TOKEN_MODE0,
        applicant: APPLICANT_ADDR,
        status: 'proposed',
        executableAt: now + CTO_TAKEOVER_TIMELOCK_SECONDS,
      });
      const proposedReady = makeApplication({
        id: 'proposed-ready',
        tokenAddress: TOKEN_MODE5,
        applicant: TEAM_MEMBER_ADDR,
        status: 'proposed',
        executableAt: now - 60,
      });

      wagmiMock.isConnected = true;
      wagmiMock.address = GOVERNANCE_ADDR.toLowerCase() as Address;
      wagmiMock.writeContractAsync.mockResolvedValue(`0x${'ee'.repeat(32)}`);
      wagmiMock.signMessageAsync.mockResolvedValue(SAMPLE_SIG);

      setupChainMock({
        governance: GOVERNANCE_ADDR,
        activeCount: 1n,
        balanceByPair: {
          [`${TOKEN_MODE4.toLowerCase()}:${APPLICANT_ADDR.toLowerCase()}`]: 500_000n * 10n ** 18n,
        },
      });
      const fetchMock = setupFetchMock({
        applications: [pendingLowStake, proposedWaiting, proposedReady],
      });

      renderWithProviders(<CtoPage />);

      const panel = await screen.findByTestId('governance-cto-panel');
      expect(within(panel).getByText(/Active Proposals: 1 \/ 3/i)).toBeInTheDocument();
      expect(
        within(panel).getByText(
          /0% creator supply alone does NOT prove abandonment; verify off-chain inactivity before proposing; creator retains a 48h on-chain veto\./i,
        ),
      ).toBeInTheDocument();
      expect(
        within(panel).getByText(
          /0\.10% applicant stake is checked at submission time and could be moved afterward; verify current live balance below before proposing\./i,
        ),
      ).toBeInTheDocument();

      // Live applicant balance dropped from 0.25% to 0.05%
      await waitFor(() => {
        expect(within(panel).getByText(/Snapshot: 0\.25% · Live now: 0\.05%/i)).toBeInTheDocument();
      });
      expect(within(panel).getByText(/below 0\.10%/i)).toBeInTheDocument();

      // Governance edits Mode 4 splits before proposing
      fireEvent.change(within(panel).getByLabelText(/Gov split 1 percent for pending-mode4/i), {
        target: { value: '60' },
      });
      fireEvent.change(within(panel).getByLabelText(/Gov split 2 percent for pending-mode4/i), {
        target: { value: '40' },
      });

      fireEvent.click(within(panel).getByRole('button', { name: /Propose On-Chain \(48h Timelock\)/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: HOOK_ADDR,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'proposeCtoTakeover',
            args: [
              TOKEN_MODE4,
              APPLICANT_ADDR,
              [
                { account: APPLICANT_ADDR, bps: 6_000 },
                { account: TEAM_MEMBER_ADDR, bps: 4_000 },
              ],
            ],
          }),
        );
      });

      // Reject with note signs EIP-191 and hits /reject
      fireEvent.change(within(panel).getByLabelText(/Review note for pending-mode4/i), {
        target: { value: 'Need stronger off-chain proof' },
      });
      fireEvent.click(within(panel).getByRole('button', { name: /^Reject$/i }));
      await waitFor(() => {
        const rejectCall = fetchMock.mock.calls.find(
          ([u, init]) => String(u).includes('/v1/cto/applications/pending-mode4/reject') && init?.method === 'POST',
        );
        expect(rejectCall).toBeDefined();
        const headers = rejectCall?.[1]?.headers as Record<string, string>;
        expect(headers['x-pour-signature']).toBe(SAMPLE_SIG);
        expect(headers['x-pour-timestamp']).toMatch(/^\d+$/);
        const body = JSON.parse(String(rejectCall?.[1]?.body)) as { reviewNote?: string };
        expect(body.reviewNote).toBe('Need stronger off-chain proof');
      });
      expect(wagmiMock.signMessageAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringMatching(/^POUR:CTO_REVIEW:99901:pending-mode4:reject:0x[0-9a-f]{64}:\d+$/),
        }),
      );

      // Proposed waiting row has disabled Execute and working Cancel
      const waitingCard = within(panel).getByTestId('gov-app-proposed-waiting');
      expect(within(waitingCard).getByRole('button', { name: /Execute CTO Takeover/i })).toBeDisabled();
      fireEvent.click(within(waitingCard).getByRole('button', { name: /Cancel Proposal/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: HOOK_ADDR,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'cancelCtoTakeover',
            args: [TOKEN_MODE0],
          }),
        );
      });

      // Proposed ready row enables Execute and invokes executeCtoTakeover
      const readyCard = within(panel).getByTestId('gov-app-proposed-ready');
      const executeBtn = within(readyCard).getByRole('button', { name: /Execute CTO Takeover/i });
      expect(executeBtn).toBeEnabled();
      fireEvent.click(executeBtn);
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: HOOK_ADDR,
            abi: LAUNCH_HOOK_ABI,
            functionName: 'executeCtoTakeover',
            args: [TOKEN_MODE5],
          }),
        );
      });
    });
  });

  it('disables Propose On-Chain when activeCtoProposalCount >= 3', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = GOVERNANCE_ADDR;
      setupChainMock({ governance: GOVERNANCE_ADDR, activeCount: 3n });
      setupFetchMock({
        applications: [makeApplication({ id: 'pending-capped', status: 'pending' })],
      });

      renderWithProviders(<CtoPage />);
      const panel = await screen.findByTestId('governance-cto-panel');
      expect(within(panel).getByText(/Active Proposals: 3 \/ 3/i)).toBeInTheDocument();
      const proposeBtn = await within(panel).findByRole('button', {
        name: /Propose On-Chain \(48h Timelock\)/i,
      });
      expect(proposeBtn).toBeDisabled();
    });
  });

  it('refetches strictly once per confirmed governance tx without looping across re-renders', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = GOVERNANCE_ADDR;
      wagmiMock.txConfirmed = true;
      wagmiMock.txReceiptStatus = 'success';
      wagmiMock.writeContractAsync.mockResolvedValueOnce(`0x${'fa'.repeat(32)}`);
      setupChainMock({ governance: GOVERNANCE_ADDR, activeCount: 0n });
      const fetchMock = setupFetchMock({
        applications: [makeApplication({ id: 'pending-once', status: 'pending' })],
      });

      const { rerender, queryClient } = renderWithProviders(<CtoPage />);
      const panel = await screen.findByTestId('governance-cto-panel');
      const proposeBtn = await within(panel).findByRole('button', {
        name: /Propose On-Chain \(48h Timelock\)/i,
      });

      wagmiMock.readContractsRefetch.mockClear();
      fetchMock.mockClear();
      fireEvent.click(proposeBtn);

      await waitFor(() => {
        expect(within(panel).getByText(/Confirmed on-chain\./i)).toBeInTheDocument();
      });

      // Trigger extra re-renders and confirm effect does not re-fire invalidations or refetch
      rerender(
        <Providers queryClient={queryClient}>
          <CtoPage />
        </Providers>,
      );
      rerender(
        <Providers queryClient={queryClient}>
          <CtoPage />
        </Providers>,
      );
      await new Promise((resolve) => setTimeout(resolve, 40));

      // 1 from handlePropose + 1 from confirmation effect = 2 total (never loops on re-render)
      expect(wagmiMock.readContractsRefetch).toHaveBeenCalledTimes(2);
      const getCalls = fetchMock.mock.calls.filter(
        ([u, init]) => String(u).includes('/v1/cto/applications') && (!init?.method || init.method === 'GET'),
      );
      expect(getCalls.length).toBeLessThanOrEqual(6);
    });
  });

  it('shows failure alert on reverted or failed governance tx receipts', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = GOVERNANCE_ADDR;
      wagmiMock.txConfirmed = true;
      wagmiMock.txReceiptStatus = 'reverted';
      wagmiMock.writeContractAsync.mockResolvedValueOnce(`0x${'fb'.repeat(32)}`);
      setupChainMock({ governance: GOVERNANCE_ADDR, activeCount: 0n });
      setupFetchMock({
        applications: [makeApplication({ id: 'pending-revert', status: 'pending' })],
      });

      renderWithProviders(<CtoPage />);
      const panel = await screen.findByTestId('governance-cto-panel');
      const proposeBtn = await within(panel).findByRole('button', {
        name: /Propose On-Chain \(48h Timelock\)/i,
      });
      fireEvent.click(proposeBtn);

      await waitFor(() => {
        expect(within(panel).getByRole('alert')).toHaveTextContent(/failed or reverted/i);
      });
      expect(within(panel).queryByText(/Confirmed on-chain\./i)).not.toBeInTheDocument();
      expect(within(panel).queryByText(/Transaction submitted\./i)).not.toBeInTheDocument();
    });
  });

  it('surfaces active proposals API failure with Retry and never shows false empty state', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = GOVERNANCE_ADDR;
      setupChainMock({ governance: GOVERNANCE_ADDR, activeCount: 0n });
      vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
        const parsed = new URL(String(input));
        if (parsed.searchParams.get('status') === 'proposed') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'DB error' } }), {
              status: 500,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], nextCursor: null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      });

      renderWithProviders(<CtoPage />);
      const panel = await screen.findByTestId('governance-cto-panel');
      await waitFor(() => {
        expect(within(panel).getByText(/Could not load active proposals from the API/i)).toBeInTheDocument();
      });
      expect(
        within(panel).queryByText(/No active on-chain CTO proposals right now/i),
      ).not.toBeInTheDocument();
      expect(within(panel).getByRole('button', { name: /^Retry$/i })).toBeInTheDocument();
    });
  });

  it('disables Propose and displays Unavailable when activeCtoProposalCount fails, and reports applicant balance RPC failure clearly', async () => {
    await withConfiguredEnv(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = GOVERNANCE_ADDR;
      wagmiMock.readContractsHandler = (contracts) =>
        contracts.map((call) => {
          if (call.functionName === 'governance') {
            return { status: 'success', result: GOVERNANCE_ADDR };
          }
          if (call.functionName === 'activeCtoProposalCount') {
            return { status: 'failure' };
          }
          if (call.functionName === 'balanceOf') {
            return { status: 'failure' };
          }
          return {
            status: 'success',
            result: [{ proposedLead: zeroAddress, proposedAt: 0n, executableAt: 0n, active: false }, [], 0n],
          };
        });
      setupFetchMock({
        tokens: { [TOKEN_MODE0]: makeTokenDetail({ address: TOKEN_MODE0 }) },
        applications: [makeApplication({ id: 'pending-count-fail', status: 'pending' })],
      });

      navMock.search = `token=${TOKEN_MODE0}`;
      renderWithProviders(<CtoPage />);

      const panel = await screen.findByTestId('governance-cto-panel');
      expect(within(panel).getByText(/Active Proposals: Unavailable/i)).toBeInTheDocument();
      const proposeBtn = await within(panel).findByRole('button', {
        name: /Propose On-Chain \(48h Timelock\)/i,
      });
      expect(proposeBtn).toBeDisabled();

      await waitFor(() => {
        expect(screen.getByTestId('cto-block-reason')).toHaveTextContent(
          /Could not verify your live token balance right now\. Please retry\./i,
        );
      });
      expect(within(screen.getByTestId('cto-block-reason')).getByRole('button', { name: /^Retry$/i })).toBeInTheDocument();

      // Verify skipBlockRefresh: true was passed on all useReadContracts queries
      expect(wagmiMock.readContractsMetas.length).toBeGreaterThanOrEqual(2);
      for (const meta of wagmiMock.readContractsMetas) {
        expect(meta).toEqual({ skipBlockRefresh: true });
      }
    });
  });

  it('unlocks Execute CTO Takeover via GovernanceCtoQueue own countdown even when Public Queue hides proposed items', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      await withConfiguredEnv(async () => {
        const start = nowSec();
        wagmiMock.isConnected = true;
        wagmiMock.address = GOVERNANCE_ADDR;
        setupChainMock({ governance: GOVERNANCE_ADDR, activeCount: 1n });
        setupFetchMock({
          applications: [
            makeApplication({
              id: 'proposed-live-unlock',
              tokenAddress: TOKEN_MODE0,
              status: 'proposed',
              executableAt: start + 2,
            }),
          ],
        });

        renderWithProviders(<CtoPage />);
        const filterGroup = screen.getByRole('group', { name: /Filter CTO applications by status/i });
        fireEvent.click(within(filterGroup).getByRole('button', { name: 'Rejected' }));

        const panel = await screen.findByTestId('governance-cto-panel');
        const card = await within(panel).findByTestId('gov-app-proposed-live-unlock');
        expect(within(card).getByRole('button', { name: /Execute CTO Takeover/i })).toBeDisabled();

        vi.advanceTimersByTime(3_000);
        await waitFor(() => {
          expect(within(card).getByRole('button', { name: /Execute CTO Takeover/i })).toBeEnabled();
        });
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
