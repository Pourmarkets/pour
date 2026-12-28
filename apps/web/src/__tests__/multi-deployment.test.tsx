import { CTO_MIN_TOKEN_AGE_SECONDS, ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactElement, useCallback, useState } from 'react';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  getAddress,
  parseEther,
  parseUnits,
  zeroAddress,
  zeroHash,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { UnclaimedVaultCard } from '@/components/claim/UnclaimedVaultCard';
import { NativeCtoFlow } from '@/components/cto/NativeCtoFlow';
import { TokenDirectory } from '@/components/home/TokenDirectory';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { TokenDetailView } from '@/components/token/TokenDetailView';
import {
  getWebConfig,
  isDeploymentCtoSupported,
  resolveWebDeployment,
} from '@/lib/config';
import type { PourLensAccountPortfolio, PourLensTokenOverview } from '@/lib/lens';
import type { TokenDetail, TokenSummary, UnclaimedXVault } from '@/lib/schemas';

vi.mock('next/navigation', () => ({
  usePathname: () => '/portfolio',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const DEPLOYMENT_GEN_A = {
  id: 'gen-a',
  startBlock: 100,
  isDefault: false,
  supportsCto: false,
  supportsMultiAssetArena: false,
  contracts: {
    launchFactory: getAddress('0x1a00000000000000000000000000000000000001'),
    launchHook: getAddress('0x1a00000000000000000000000000000000000002'),
    zapRouter: getAddress('0x1a00000000000000000000000000000000000003'),
    dividendVault: getAddress('0x1a00000000000000000000000000000000000004'),
    socialFeeVault: getAddress('0x1a00000000000000000000000000000000000005'),
    referralVault: getAddress('0x1a00000000000000000000000000000000000006'),
    dailyArena: getAddress('0x1a00000000000000000000000000000000000007'),
    pourLens: getAddress('0x1a00000000000000000000000000000000000009'),
  },
} as const;

const DEPLOYMENT_GEN_B = {
  id: 'gen-b',
  startBlock: 200,
  isDefault: false,
  supportsCto: false,
  supportsMultiAssetArena: false,
  contracts: {
    launchFactory: getAddress('0x1b00000000000000000000000000000000000001'),
    launchHook: getAddress('0x1b00000000000000000000000000000000000002'),
    zapRouter: getAddress('0x1b00000000000000000000000000000000000003'),
    dividendVault: getAddress('0x1b00000000000000000000000000000000000004'),
    socialFeeVault: getAddress('0x1b00000000000000000000000000000000000005'),
    referralVault: getAddress('0x1b00000000000000000000000000000000000006'),
    dailyArena: getAddress('0x1b00000000000000000000000000000000000007'),
    pourLens: getAddress('0x1b00000000000000000000000000000000000009'),
  },
} as const;

const DEPLOYMENT_V4 = {
  id: 'v4',
  startBlock: 300,
  isDefault: true,
  supportsCto: true,
  supportsMultiAssetArena: true,
  contracts: {
    launchFactory: getAddress('0x1400000000000000000000000000000000000001'),
    launchHook: getAddress('0x1400000000000000000000000000000000000002'),
    zapRouter: getAddress('0x1400000000000000000000000000000000000003'),
    dividendVault: getAddress('0x1400000000000000000000000000000000000004'),
    socialFeeVault: getAddress('0x1400000000000000000000000000000000000005'),
    referralVault: getAddress('0x1400000000000000000000000000000000000006'),
    dailyArena: getAddress('0x1400000000000000000000000000000000000007'),
    montraRegistry: getAddress('0x1400000000000000000000000000000000000008'),
    pourLens: getAddress('0x1400000000000000000000000000000000000009'),
  },
} as const;

const MULTI_DEPLOYMENTS_JSON = JSON.stringify([DEPLOYMENT_GEN_A, DEPLOYMENT_GEN_B, DEPLOYMENT_V4]);

const TOKEN_GEN_A = getAddress('0xaa0000000000000000000000000000000000901d');
const TOKEN_V4 = getAddress('0x440000000000000000000000000000000000901d');
const POOL_ID_GEN_A = `0x${'aa'.repeat(32)}` as Hex;
const POOL_ID_V4 = `0x${'44'.repeat(32)}` as Hex;
const CREATOR_ADDR = getAddress('0x8888000000000000000000000000000000000001');
const TRADER_ADDR = getAddress('0x7777000000000000000000000000000000000002');
const LEAD_ADDR = getAddress('0x6666000000000000000000000000000000000003');
const TREASURY_ADDR = getAddress('0x9999000000000000000000000000000000000009');

const FORBIDDEN_DEPLOYMENT_WORDS =
  /\b(gen-a|gen-b|v2|v3|v4|legacy|old|generation|previous)\b/i;

function collectVisibleAndAriaText(container: HTMLElement): string {
  const parts: string[] = [container.textContent ?? ''];
  for (const el of container.querySelectorAll('[aria-label], [title], [placeholder]')) {
    const aria = el.getAttribute('aria-label');
    const title = el.getAttribute('title');
    const placeholder = el.getAttribute('placeholder');
    if (aria) parts.push(aria);
    if (title) parts.push(title);
    if (placeholder) parts.push(placeholder);
  }
  return parts
    .join('\n')
    .replace(/Uniswap V4/g, '')
    .replace(/\b7 days old\b/gi, '');
}

interface ReadContractCall {
  readonly address?: Address;
  readonly functionName?: string;
  readonly args?: readonly unknown[];
}

const wagmiMock = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  nativeBalanceWei: 10_000_000_000_000_000_000n,
  readContractCalls: [] as ReadContractCall[],
  readContractHandler: undefined as ((call: ReadContractCall) => unknown) | undefined,
  readContractsCalls: [] as (readonly ReadContractCall[])[],
  readContractsHandler: undefined as
    | ((contracts: readonly ReadContractCall[]) => readonly { status: 'success' | 'failure'; result?: unknown }[])
    | undefined,
  writeContractAsync: vi.fn(),
  publicClientCall: vi.fn(),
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
    useBalance: () => ({
      data: wagmiMock.isConnected
        ? { value: wagmiMock.nativeBalanceWei, decimals: 18, symbol: 'HYPE' }
        : undefined,
    }),
    useBlockNumber: () => ({ data: 100n }),
    usePublicClient: () => ({ call: wagmiMock.publicClientCall }),
    useReadContract: (config: ReadContractCall & { query?: { enabled?: boolean } }) => {
      if (config.query?.enabled === false) {
        return { data: undefined, isLoading: false, isPending: false, refetch: vi.fn() };
      }
      wagmiMock.readContractCalls.push({
        address: config.address,
        functionName: config.functionName,
        args: config.args,
      });
      return {
        data: wagmiMock.readContractHandler ? wagmiMock.readContractHandler(config) : undefined,
        isLoading: false,
        isPending: false,
        refetch: vi.fn().mockResolvedValue({ data: undefined }),
      };
    },
    useReadContracts: (config?: {
      contracts?: readonly ReadContractCall[];
      query?: { enabled?: boolean };
    }) => {
      if (config?.query?.enabled === false) {
        return { data: undefined, isPending: false, isLoading: false, refetch: vi.fn() };
      }
      if (config?.contracts) {
        wagmiMock.readContractsCalls.push(config.contracts);
      }
      return {
        data:
          wagmiMock.readContractsHandler && config?.contracts
            ? wagmiMock.readContractsHandler(config.contracts)
            : undefined,
        isPending: false,
        isLoading: false,
        refetch: vi.fn().mockResolvedValue({ data: undefined }),
      };
    },
    useWriteContract: function useMockWriteContract() {
      const [data, setData] = useState<Hex | undefined>(undefined);
      const [isPending, setIsPending] = useState(false);
      const writeContractAsync = useCallback(async (params: unknown) => {
        setIsPending(true);
        try {
          const hash = (await wagmiMock.writeContractAsync(params)) as Hex;
          setData(hash);
          return hash;
        } finally {
          setIsPending(false);
        }
      }, []);
      const reset = useCallback(() => {
        setData(undefined);
      }, []);
      return { writeContractAsync, data, isPending, error: null, reset };
    },
    useWaitForTransactionReceipt: () => ({
      data: undefined,
      isLoading: false,
      isSuccess: false,
      isError: false,
      error: null,
    }),
    useSwitchChain: () => ({
      switchChain: vi.fn(),
      switchChainAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
    useConnect: () => ({
      connectors: [{ id: 'injected', name: 'Injected', type: 'injected' }],
      connect: vi.fn(),
      connectAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({ disconnect: vi.fn() }),
    useSignMessage: () => ({ signMessageAsync: wagmiMock.signMessageAsync, isPending: false }),
  };
});

const ENV_KEYS = [
  'NEXT_PUBLIC_APP_LIVE',
  'NEXT_PUBLIC_API_URL',
  'NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON',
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

async function withMultiDeploymentEnv<T>(fn: () => Promise<T> | T): Promise<T> {
  const backup = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    backup.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.NEXT_PUBLIC_APP_LIVE = 'true';
  process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.test';
  process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON = MULTI_DEPLOYMENTS_JSON;
  try {
    return await fn();
  } finally {
    for (const [key, prev] of backup.entries()) {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
}

function renderWithProviders(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(<Providers queryClient={qc}>{ui}</Providers>), queryClient: qc };
}

function makeToken(overrides: Partial<TokenSummary> = {}): TokenSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    address: TOKEN_V4,
    poolId: POOL_ID_V4,
    name: 'Amber Gold',
    symbol: 'AMBR',
    creator: CREATOR_ADDR,
    quoteAsset: zeroAddress,
    vaultMode: 0,
    dividendRewardAsset: ELYSIUM_ADDRESSES.USDC,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 100,
    feeLocked: false,
    antiSniperEnabled: false,
    launchedAt: nowSec - CTO_MIN_TOKEN_AGE_SECONDS - 7_200,
    priceUsd: '0.00005',
    price24hRefUsd: '0.00004',
    marketCapUsd: '50000',
    volume24hUsd: '12000',
    totalDividendsUsd: '120',
    imageUrl: null,
    deployment: 'v4',
    pendingCto: null,
    ctoVetoCooldownUntil: null,
    ...overrides,
  };
}

function makeLensOverview(token: TokenSummary, hookAddress: Address): PourLensTokenOverview {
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
      tickSpacing: 200,
      hooks: hookAddress,
    },
    sqrtPriceX96: 1n << 96n,
    tick: 0,
    liquidity: 1_000_000n,
    effectiveBuyFeeBps: token.totalFeeBps,
    totalSupply: 1_000_000_000n * 10n ** 18n,
    deadBalance: 0n,
    totalTokenBurned: 0n,
    tokenBuybackPending: 0n,
    lastTokenBuybackAt: 0,
    pendingPoolCreatorFees: 0n,
    ctoOriginAddress: zeroAddress,
    dividend: {
      registered: true,
      quoteAsset: quoteAddr,
      rewardAsset: getAddress(token.dividendRewardAsset),
      accRewardPerShare: 10n ** 18n,
      eligibleSupply: 100_000_000n * 10n ** 18n,
      pendingQuote: parseEther('0.1'),
      totalConverted: 50_000_000n,
      totalClaimed: 10_000_000n,
      lastConvertAt: Math.floor(Date.now() / 1000) - 600,
      firstPendingSince: 0,
      emergencyReady: false,
    },
    teamSplits: [],
  };
}

function installApiMock(options: {
  tokens: readonly TokenSummary[];
  detailsByAddress?: Record<string, TokenDetail>;
}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const detailsMap = new Map<string, TokenDetail>();
  for (const t of options.tokens) {
    detailsMap.set(t.address.toLowerCase(), {
      token: t,
      metadata: null,
      recentSwaps: [],
      recentConversions: [],
    });
  }
  for (const [addr, detail] of Object.entries(options.detailsByAddress ?? {})) {
    detailsMap.set(addr.toLowerCase(), detail);
  }

  return vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(String(input));
    const lowerPath = url.pathname.toLowerCase();

    if (lowerPath === '/v1/tokens') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: options.tokens,
            nextCursor: null,
            hasMore: false,
            limit: 24,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }

    if (lowerPath.endsWith('/candles')) {
      const addrMatch = lowerPath.match(/\/v1\/tokens\/(0x[0-9a-f]{40})\/candles$/);
      const token = addrMatch ? detailsMap.get(addrMatch[1]!)?.token : options.tokens[0];
      return Promise.resolve(
        new Response(JSON.stringify({ token, candles: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    const tokenMatch = lowerPath.match(/^\/v1\/tokens\/(0x[0-9a-f]{40})$/);
    if (tokenMatch) {
      const detail = detailsMap.get(tokenMatch[1]!);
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

    if (lowerPath === '/v1/stats') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            dailyPotUsd: '100',
            dailyPotHype: '2000000000000000000',
            totalUnclaimedXUsd: '0',
            totalDividendsPaidUsd: '240',
            totalPourBurned: '0',
            totalLaunches: options.tokens.length,
            totalVolume24hUsd: '24000',
            hypeUsdPrice: '50',
            hypeUsdAsOf: nowSec,
            freshnessState: 'live',
            indexedBlock: 500,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }

    if (lowerPath === '/v1/claims' || lowerPath === '/v1/cto/applications') {
      return Promise.resolve(
        new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }

    return Promise.resolve(new Response('{}', { status: 404 }));
  });
}

beforeEach(() => {
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.nativeBalanceWei = parseEther('10');
  wagmiMock.readContractCalls = [];
  wagmiMock.readContractHandler = undefined;
  wagmiMock.readContractsCalls = [];
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.writeContractAsync.mockReset().mockResolvedValue(`0x${'ab'.repeat(32)}`);
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({
    data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('50000')]),
  });
  wagmiMock.signMessageAsync.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Multi-deployment Web Config', () => {
  it('parses NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON, routes default contracts to v4, and resolves capabilities cleanly', () => {
    const cfg = getWebConfig({
      NEXT_PUBLIC_APP_LIVE: 'true',
      NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON: MULTI_DEPLOYMENTS_JSON,
    });

    expect(cfg.deployments).toHaveLength(3);
    expect(cfg.contracts).toEqual({
      ...DEPLOYMENT_V4.contracts,
      pourPredict: zeroAddress,
      pourAlphaVaultFactory: zeroAddress,
    });
    expect(cfg.contractsConfigured).toBe(true);

    const genA = resolveWebDeployment(cfg, 'gen-a');
    expect(genA.id).toBe('gen-a');
    expect(genA.isDefault).toBe(false);
    expect(genA.supportsCto).toBe(false);
    expect(genA.supportsMultiAssetArena).toBe(false);
    expect(genA.contracts.zapRouter).toBe(DEPLOYMENT_GEN_A.contracts.zapRouter);
    expect(genA.contracts.montraRegistry).toBe(zeroAddress);

    const v4 = resolveWebDeployment(cfg, 'v4');
    expect(v4.id).toBe('v4');
    expect(v4.isDefault).toBe(true);
    expect(v4.supportsCto).toBe(true);
    expect(v4.supportsMultiAssetArena).toBe(true);

    // Unknown or missing deployment falls back to default (v4)
    expect(resolveWebDeployment(cfg, undefined).id).toBe('v4');
    expect(resolveWebDeployment(cfg, 'unknown-id').id).toBe('v4');
    expect(isDeploymentCtoSupported(cfg, 'gen-a')).toBe(false);
    expect(isDeploymentCtoSupported(cfg, 'gen-b')).toBe(false);
    expect(isDeploymentCtoSupported(cfg, 'v4')).toBe(true);
  });

  it('synthesizes a single default v4 deployment from legacy NEXT_PUBLIC_*_ADDRESS env vars when JSON is absent', () => {
    const cfg = getWebConfig({
      NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: DEPLOYMENT_V4.contracts.launchFactory,
      NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS: DEPLOYMENT_V4.contracts.launchHook,
      NEXT_PUBLIC_ZAP_ROUTER_ADDRESS: DEPLOYMENT_V4.contracts.zapRouter,
      NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS: DEPLOYMENT_V4.contracts.dividendVault,
      NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS: DEPLOYMENT_V4.contracts.socialFeeVault,
      NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS: DEPLOYMENT_V4.contracts.referralVault,
      NEXT_PUBLIC_DAILY_ARENA_ADDRESS: DEPLOYMENT_V4.contracts.dailyArena,
      NEXT_PUBLIC_POUR_LENS_ADDRESS: DEPLOYMENT_V4.contracts.pourLens,
    });

    expect(cfg.deployments).toHaveLength(1);
    expect(cfg.deployments[0]?.id).toBe('v4');
    expect(cfg.deployments[0]?.isDefault).toBe(true);
    expect(cfg.deployments[0]?.supportsCto).toBe(true);
    expect(cfg.contractsConfigured).toBe(true);
  });
});

describe('TokenDetailView multi-deployment routing & CTO gating', () => {
  it('renders identical core UI for gen-a and v4 tokens, hides all CTO controls on gen-a, has zero legacy text, and routes all reads/writes to each token deployment', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const genAToken = makeToken({
      address: TOKEN_GEN_A,
      poolId: POOL_ID_GEN_A,
      name: 'Alpha Bullion',
      symbol: 'ALPH',
      deployment: 'gen-a',
      // Even if an API payload accidentally carried pendingCto, gen-a must hide CTO controls completely
      pendingCto: {
        proposedLead: LEAD_ADDR,
        executableAt: nowSec + 3_600,
        proposedSplits: [],
      },
    });
    const v4Token = makeToken({
      address: TOKEN_V4,
      poolId: POOL_ID_V4,
      name: 'Omega Bullion',
      symbol: 'OMEG',
      deployment: 'v4',
    });

    installApiMock({ tokens: [genAToken, v4Token] });

    const setupTokenLensMock = (token: TokenSummary, depContracts: typeof DEPLOYMENT_GEN_A.contracts | typeof DEPLOYMENT_V4.contracts) => {
      const overview = makeLensOverview(token, depContracts.launchHook);
      wagmiMock.readContractsHandler = (contracts) =>
        contracts.map((call) => {
          if (call.functionName === 'getTokenOverview') {
            return { status: 'success', result: overview };
          }
          if (call.functionName === 'name') return { status: 'success', result: token.name };
          if (call.functionName === 'symbol') return { status: 'success', result: token.symbol };
          if (call.functionName === 'slot0') return { status: 'success', result: [1n << 96n, 0] };
          if (call.functionName === 'getAccountPortfolio') {
            const portfolio: PourLensAccountPortfolio = {
              account: wagmiMock.address ?? TRADER_ADDR,
              nativeBalance: parseEther('10'),
              arenaClaimablePrize: 0n,
              tokenPositions: [
                {
                  token: getAddress(token.address),
                  balance: parseEther('500000'),
                  pendingDividend: parseUnits('25', 6),
                  dividendRewardAsset: ELYSIUM_ADDRESSES.USDC,
                  dividendExcluded: false,
                },
              ],
              assetClaims: [
                {
                  asset: zeroAddress,
                  referralClaimable: parseEther('0.4'),
                  pendingDeferredReferral: 0n,
                  teamClaimable: 0n,
                },
              ],
            };
            return { status: 'success', result: portfolio };
          }
          if (call.functionName === 'getPendingCtoTakeover') {
            return {
              status: 'success',
              result: [
                { proposedLead: zeroAddress, proposedAt: 0n, executableAt: 0n, active: false },
                [],
                0n,
              ],
            };
          }
          return { status: 'failure' };
        });

      wagmiMock.readContractHandler = (call) => {
        if (call.functionName === 'balanceOf') return parseEther('500000');
        if (call.functionName === 'allowance') return 0n;
        return undefined;
      };
    };

    await withMultiDeploymentEnv(async () => {
      // --- 1. Render gen-a token as trader ---
      wagmiMock.isConnected = true;
      wagmiMock.address = TRADER_ADDR;
      setupTokenLensMock(genAToken, DEPLOYMENT_GEN_A.contracts);

      const genARender = renderWithProviders(<TokenDetailView address={TOKEN_GEN_A} />);
      await waitFor(() => {
        expect(screen.getByRole('heading', { level: 1, name: 'Alpha Bullion' })).toBeInTheDocument();
      });

      // Identical core sections exist
      expect(screen.getByLabelText('Trade ALPH')).toBeInTheDocument();
      expect(screen.getByLabelText("What's inside")).toBeInTheDocument();
      expect(screen.getByLabelText('Referral link and rewards')).toBeInTheDocument();

      // CTO controls are 100% hidden on gen-a
      expect(screen.queryByRole('link', { name: /Apply for CTO/i })).not.toBeInTheDocument();
      expect(screen.queryByTestId('cto-challenge-banner')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Veto CTO/i })).not.toBeInTheDocument();

      // Zero forbidden deployment / legacy words anywhere in DOM
      expect(collectVisibleAndAriaText(genARender.container)).not.toMatch(FORBIDDEN_DEPLOYMENT_WORDS);

      // PourLens wallet portfolio read targeted gen-a pourLens and did NOT call getPendingCtoTakeover
      const genABatch = wagmiMock.readContractsCalls.find((batch) =>
        batch.some((c) => c.functionName === 'getAccountPortfolio'),
      );
      expect(genABatch).toBeDefined();
      expect(
        genABatch?.find((c) => c.functionName === 'getAccountPortfolio')?.address,
      ).toBe(DEPLOYMENT_GEN_A.contracts.pourLens);
      expect(genABatch?.some((c) => c.functionName === 'getPendingCtoTakeover')).toBe(false);

      // ZapTradePanel poolKeys read targeted gen-a launchHook
      expect(
        wagmiMock.readContractCalls.some(
          (c) =>
            c.functionName === 'poolKeys' &&
            c.address === DEPLOYMENT_GEN_A.contracts.launchHook,
        ),
      ).toBe(true);

      // Buy writes to gen-a zapRouter
      const buyAlphBtn = screen.getByRole('button', { name: /Buy \$ALPH/i });
      await waitFor(() => {
        expect(buyAlphBtn).toBeEnabled();
      });
      fireEvent.click(buyAlphBtn);
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.zapRouter,
            functionName: 'buyExactHype',
          }),
        );
      });

      // Sell approve targets gen-a zapRouter as spender
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('tab', { name: /^Sell$/i }));
      fireEvent.change(screen.getByLabelText(/You sell/i), { target: { value: '100' } });
      const approveBtn = await screen.findByRole('button', { name: /Approve \$ALPH/i });
      fireEvent.click(approveBtn);
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: TOKEN_GEN_A,
            functionName: 'approve',
            args: [DEPLOYMENT_GEN_A.contracts.zapRouter, parseEther('100')],
          }),
        );
      });

      // Sell swap targets gen-a zapRouter once allowance is sufficient
      wagmiMock.writeContractAsync.mockClear();
      wagmiMock.readContractHandler = (call) => {
        if (call.functionName === 'balanceOf') return parseEther('500000');
        if (call.functionName === 'allowance') return parseEther('500000');
        return undefined;
      };
      genARender.rerender(
        <Providers queryClient={genARender.queryClient}>
          <TokenDetailView address={TOKEN_GEN_A} />
        </Providers>,
      );
      const sellBtn = await screen.findByRole('button', { name: /Sell \$ALPH/i });
      await waitFor(() => {
        expect(sellBtn).toBeEnabled();
      });
      fireEvent.click(sellBtn);
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.zapRouter,
            functionName: 'sellExactMeme',
          }),
        );
      });

      // Dividend claim writes to gen-a dividendVault
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: /Claim 25 USDC/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.dividendVault,
            functionName: 'claim',
            args: [TOKEN_GEN_A],
          }),
        );
      });

      // Referral claim writes to gen-a referralVault
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: /Claim Referral HYPE/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.referralVault,
            functionName: 'claim',
            args: [zeroAddress],
          }),
        );
      });

      genARender.unmount();

      // --- 2. Render gen-a token as creator to verify LaunchHook fee controls route to gen-a ---
      wagmiMock.address = CREATOR_ADDR;
      wagmiMock.writeContractAsync.mockClear();
      setupTokenLensMock(genAToken, DEPLOYMENT_GEN_A.contracts);
      const genACreatorRender = renderWithProviders(<TokenDetailView address={TOKEN_GEN_A} />);
      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Edit details/i })).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: /Edit details/i }));
      fireEvent.click(await screen.findByRole('button', { name: /Lower swap fee/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.launchHook,
            functionName: 'lowerTotalFee',
            args: [POOL_ID_GEN_A, 50],
          }),
        );
      });

      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByLabelText(/cannot be undone/i));
      fireEvent.click(screen.getByRole('button', { name: /Lock fee permanently/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.launchHook,
            functionName: 'lockFeePermanently',
            args: [POOL_ID_GEN_A],
          }),
        );
      });
      genACreatorRender.unmount();

      // --- 3. Render v4 token as trader and verify CTO controls ARE present + routed to v4 ---
      wagmiMock.address = TRADER_ADDR;
      wagmiMock.readContractsCalls = [];
      wagmiMock.readContractCalls = [];
      wagmiMock.writeContractAsync.mockClear();
      setupTokenLensMock(v4Token, DEPLOYMENT_V4.contracts);

      const v4Render = renderWithProviders(<TokenDetailView address={TOKEN_V4} />);
      await waitFor(() => {
        expect(screen.getByRole('heading', { level: 1, name: 'Omega Bullion' })).toBeInTheDocument();
      });

      expect(screen.getByLabelText('Trade OMEG')).toBeInTheDocument();
      expect(screen.getByLabelText("What's inside")).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Apply for CTO/i })).toHaveAttribute(
        'href',
        `/cto?token=${TOKEN_V4}`,
      );
      expect(collectVisibleAndAriaText(v4Render.container)).not.toMatch(FORBIDDEN_DEPLOYMENT_WORDS);

      const v4Batch = wagmiMock.readContractsCalls.find((batch) =>
        batch.some((c) => c.functionName === 'getAccountPortfolio'),
      );
      expect(
        v4Batch?.find((c) => c.functionName === 'getAccountPortfolio')?.address,
      ).toBe(DEPLOYMENT_V4.contracts.pourLens);
      expect(
        v4Batch?.find((c) => c.functionName === 'getPendingCtoTakeover')?.address,
      ).toBe(DEPLOYMENT_V4.contracts.launchHook);

      // Buy on v4 writes to v4 zapRouter
      const buyOmegBtn = screen.getByRole('button', { name: /Buy \$OMEG/i });
      await waitFor(() => {
        expect(buyOmegBtn).toBeEnabled();
      });
      fireEvent.click(buyOmegBtn);
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_V4.contracts.zapRouter,
            functionName: 'buyExactHype',
          }),
        );
      });

      // Dividend claim on v4 writes to v4 dividendVault
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: /Claim 25 USDC/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_V4.contracts.dividendVault,
            functionName: 'claim',
            args: [TOKEN_V4],
          }),
        );
      });
      v4Render.unmount();
    });
  });
});

describe('PortfolioView multi-deployment aggregation & Treasury claims', () => {
  it('aggregates holdings, dividends, referrals, arena prizes, and Treasury teamClaimable across gen-a, gen-b, and v4 with exact contract routing and zero legacy copy', async () => {
    const genAToken = makeToken({
      address: TOKEN_GEN_A,
      poolId: POOL_ID_GEN_A,
      name: 'Alpha Bullion',
      symbol: 'ALPH',
      deployment: 'gen-a',
    });
    const v4Token = makeToken({
      address: TOKEN_V4,
      poolId: POOL_ID_V4,
      name: 'Omega Bullion',
      symbol: 'OMEG',
      deployment: 'v4',
    });
    installApiMock({ tokens: [genAToken, v4Token] });

    wagmiMock.isConnected = true;
    wagmiMock.address = TREASURY_ADDR;

    const portfoliosByLens = new Map<string, PourLensAccountPortfolio>([
      [
        DEPLOYMENT_GEN_A.contracts.pourLens.toLowerCase(),
        {
          account: TREASURY_ADDR,
          nativeBalance: parseEther('10'),
          arenaClaimablePrize: 0n,
          tokenPositions: [
            {
              token: TOKEN_GEN_A,
              balance: parseEther('100000'),
              pendingDividend: parseUnits('15', 6),
              dividendRewardAsset: ELYSIUM_ADDRESSES.USDC,
              dividendExcluded: false,
            },
          ],
          assetClaims: [
            {
              asset: zeroAddress,
              referralClaimable: parseEther('0.25'),
              pendingDeferredReferral: 0n,
              teamClaimable: parseEther('0.000595'),
            },
            {
              asset: ELYSIUM_ADDRESSES.KNTQ,
              referralClaimable: 0n,
              pendingDeferredReferral: 0n,
              teamClaimable: parseEther('0.1229'),
            },
          ],
        },
      ],
      [
        DEPLOYMENT_GEN_B.contracts.pourLens.toLowerCase(),
        {
          account: TREASURY_ADDR,
          nativeBalance: parseEther('10'),
          arenaClaimablePrize: parseEther('0.3'),
          tokenPositions: [],
          assetClaims: [
            {
              asset: zeroAddress,
              referralClaimable: 0n,
              pendingDeferredReferral: 0n,
              teamClaimable: parseEther('0.0012'),
            },
            {
              asset: ELYSIUM_ADDRESSES.USDC,
              referralClaimable: 0n,
              pendingDeferredReferral: 0n,
              teamClaimable: parseUnits('5', 6),
            },
          ],
        },
      ],
      [
        DEPLOYMENT_V4.contracts.pourLens.toLowerCase(),
        {
          account: TREASURY_ADDR,
          nativeBalance: parseEther('10'),
          arenaClaimablePrize: 0n,
          tokenPositions: [
            {
              token: TOKEN_V4,
              balance: parseEther('250000'),
              pendingDividend: parseUnits('40', 6),
              dividendRewardAsset: ELYSIUM_ADDRESSES.USDC,
              dividendExcluded: false,
            },
          ],
          assetClaims: [
            {
              asset: zeroAddress,
              referralClaimable: parseEther('0.5'),
              pendingDeferredReferral: 0n,
              teamClaimable: parseEther('0.0025'),
            },
            {
              asset: ELYSIUM_ADDRESSES.KNTQ,
              referralClaimable: 0n,
              pendingDeferredReferral: 0n,
              teamClaimable: parseEther('0.25'),
            },
          ],
        },
      ],
    ]);

    wagmiMock.readContractsHandler = (contracts) =>
      contracts.map((call) => {
        if (call.functionName === 'getAccountPortfolio' && call.address) {
          const found = portfoliosByLens.get(call.address.toLowerCase());
          if (found) return { status: 'success', result: found };
        }
        return { status: 'failure' };
      });

    await withMultiDeploymentEnv(async () => {
      const rendered = renderWithProviders(<PortfolioView />);

      // Unified balances & totals across all 3 deployments (formatHypeFromWei truncates at 4dp)
      await waitFor(() => {
        expect(screen.getByTestId('portfolio-native-balance')).toHaveTextContent('10 HYPE');
        expect(screen.getByText('1.0542 HYPE')).toBeInTheDocument(); // 0.75 + 0.30 + 0.004295
        expect(screen.getByText('0.75 HYPE')).toBeInTheDocument(); // referrals: 0.25 + 0.50
        expect(screen.getByText('0.3 HYPE')).toBeInTheDocument(); // arena: 0.30
        expect(screen.getByText('0.0042 HYPE')).toBeInTheDocument(); // team: 0.000595 + 0.0012 + 0.0025
        expect(screen.getByText(/Team: 0\.3729 KNTQ/i)).toBeInTheDocument();
        expect(screen.getByText(/Team: 5 USDC/i)).toBeInTheDocument();
      });

      // Zero forbidden deployment/version/legacy words anywhere in PortfolioView
      expect(collectVisibleAndAriaText(rendered.container)).not.toMatch(FORBIDDEN_DEPLOYMENT_WORDS);

      // 1. Claim gen-a dividend -> gen-a dividendVault
      fireEvent.click(await screen.findByTestId(`portfolio-claim-dividend-${TOKEN_GEN_A.toLowerCase()}`));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.dividendVault,
            functionName: 'claim',
            args: [TOKEN_GEN_A],
          }),
        );
      });

      // 2. Claim v4 dividend -> v4 dividendVault
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(await screen.findByTestId(`portfolio-claim-dividend-${TOKEN_V4.toLowerCase()}`));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_V4.contracts.dividendVault,
            functionName: 'claim',
            args: [TOKEN_V4],
          }),
        );
      });

      // 3. Claim gen-a and v4 referral buckets -> exact referralVault addresses
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim 0.25 HYPE' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.referralVault,
            functionName: 'claim',
            args: [zeroAddress],
          }),
        );
      });

      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim 0.5 HYPE' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_V4.contracts.referralVault,
            functionName: 'claim',
            args: [zeroAddress],
          }),
        );
      });

      // 4. Claim gen-b arena prize -> gen-b dailyArena
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim Arena Prize' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_B.contracts.dailyArena,
            functionName: 'claimPrize',
          }),
        );
      });

      // 5. Claim Treasury HYPE team fees from gen-a, gen-b, and v4 -> exact launchHook addresses
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim 0.000595 HYPE' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.launchHook,
            functionName: 'claimTeamFees',
            args: [zeroAddress],
          }),
        );
      });

      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim 0.0012 HYPE' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_B.contracts.launchHook,
            functionName: 'claimTeamFees',
            args: [zeroAddress],
          }),
        );
      });

      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim 0.0025 HYPE' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_V4.contracts.launchHook,
            functionName: 'claimTeamFees',
            args: [zeroAddress],
          }),
        );
      });

      // 6. Claim Treasury ERC-20 team fees (KNTQ across gen-a & v4, USDC on gen-b)
      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim 0.1229 KNTQ Team' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.launchHook,
            functionName: 'claimTeamFees',
            args: [ELYSIUM_ADDRESSES.KNTQ],
          }),
        );
      });

      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim 0.25 KNTQ Team' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_V4.contracts.launchHook,
            functionName: 'claimTeamFees',
            args: [ELYSIUM_ADDRESSES.KNTQ],
          }),
        );
      });

      wagmiMock.writeContractAsync.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Claim USDC Team' }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_B.contracts.launchHook,
            functionName: 'claimTeamFees',
            args: [ELYSIUM_ADDRESSES.USDC],
          }),
        );
      });

      rendered.unmount();
    });
  });
});

describe('CTO hub, directory filter, and /claim multi-deployment routing', () => {
  it('excludes non-CTO deployment tokens from TokenDirectory CTO filter and blocks them cleanly in NativeCtoFlow', async () => {
    const genAToken = makeToken({
      address: TOKEN_GEN_A,
      poolId: POOL_ID_GEN_A,
      name: 'Alpha Bullion',
      symbol: 'ALPH',
      deployment: 'gen-a',
      isCto: true,
    });
    const v4Token = makeToken({
      address: TOKEN_V4,
      poolId: POOL_ID_V4,
      name: 'Omega Bullion',
      symbol: 'OMEG',
      deployment: 'v4',
      isCto: true,
    });
    installApiMock({ tokens: [genAToken, v4Token] });

    await withMultiDeploymentEnv(async () => {
      // TokenDirectory: both visible under "All", only v4 visible under "Migrated" (filter === 'cto')
      const dir = renderWithProviders(<TokenDirectory />);
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Alpha Bullion')).toBeInTheDocument();
        expect(within(grid).getByText('Omega Bullion')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Migrated' }));
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).queryByText('Alpha Bullion')).not.toBeInTheDocument();
        expect(within(grid).getByText('Omega Bullion')).toBeInTheDocument();
      });
      dir.unmount();

      // NativeCtoFlow: pasting a gen-a token blocks cleanly with neutral copy & zero forbidden words
      wagmiMock.isConnected = true;
      wagmiMock.address = TRADER_ADDR;
      wagmiMock.readContractsCalls = [];
      const ctoRender = renderWithProviders(<NativeCtoFlow initialToken={TOKEN_GEN_A} />);
      await waitFor(() => {
        expect(screen.getByTestId('cto-unsupported-token')).toHaveTextContent(
          /not eligible for community takeover/i,
        );
      });
      expect(screen.queryByTestId('cto-eligibility-card')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Submit CTO Application/i })).toBeDisabled();
      expect(collectVisibleAndAriaText(ctoRender.container)).not.toMatch(FORBIDDEN_DEPLOYMENT_WORDS);
      ctoRender.unmount();
    });
  });

  it('routes bound X vault claim in UnclaimedVaultCard to the vault deployment socialFeeVault', async () => {
    const boundVault: UnclaimedXVault = {
      deployment: 'gen-a',
      handleHash: `0x${'22'.repeat(32)}`,
      xHandle: 'creatorhandle',
      boundWallet: CREATOR_ADDR,
      boundXUserId: '12345',
      token: TOKEN_GEN_A,
      tokenSymbol: 'ALPH',
      quoteAsset: zeroAddress,
      unclaimedAmount: parseEther('1.5').toString(),
      unclaimedUsd: '75.00',
      firstAccruedAt: Math.floor(Date.now() / 1000) - 3_600,
      expiresAt: Math.floor(Date.now() / 1000) + 86_400 * 50,
      expired: false,
    };

    wagmiMock.isConnected = true;
    wagmiMock.address = CREATOR_ADDR;

    await withMultiDeploymentEnv(async () => {
      renderWithProviders(
        <UnclaimedVaultCard vault={boundVault} onOpenClaimModal={() => {}} />,
      );
      fireEvent.click(screen.getByRole('button', { name: /Claim Linked Fees/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: DEPLOYMENT_GEN_A.contracts.socialFeeVault,
            functionName: 'claimBound',
            args: [TOKEN_GEN_A, boundVault.handleHash, zeroAddress],
          }),
        );
      });
    });
  });
});
