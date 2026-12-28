import {
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  POUR_ALPHA_VAULT_ABI,
  POUR_ALPHA_VAULT_FACTORY_ABI,
  type AlphaVaultDetailResponse,
  type AlphaVaultListResponse,
  type AlphaVaultUserResponse,
} from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { type ReactElement } from 'react';
import {
  type Address,
  type Hex,
  encodeErrorResult,
  getAddress,
  parseEther,
  zeroAddress,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { Navbar } from '@/components/layout/Navbar';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { VaultDetailView } from '@/components/vaults/VaultDetailView';
import { VaultsDirectory } from '@/components/vaults/VaultsDirectory';
import {
  getAlphaVaultsFactoryAddress,
  getWebConfig,
  hasAlphaVaultsFactory,
  resolveWebDeployment,
} from '@/lib/config';
import {
  applyVaultWsMessageToCache,
  decodeAlphaVaultError,
  formatSignedBps,
} from '@/lib/vaults';
import { PourWsClient, type WsLike, normalizeWsChannel } from '@/lib/ws';

const FACTORY_ADDR = getAddress('0x7777000000000000000000000000000000000099');
const VAULT_AI_ADDR = getAddress('0x8888000000000000000000000000000000000001');
const VAULT_HUM_ADDR = getAddress('0x8888000000000000000000000000000000000002');
const MANAGER_ADDR = getAddress('0xaaaa000000000000000000000000000000000001');
const OPERATOR_ADDR = getAddress('0xbbbb000000000000000000000000000000000002');
const TOKEN_POUR_ADDR = getAddress('0xcccc00000000000000000000000000000000901d');
const TOKEN_WINK_ADDR = getAddress('0xdddd00000000000000000000000000000000901d');
const KNTQ_ADDRESS = getAddress(ELYSIUM_ADDRESSES.KNTQ);

const DEPLOYMENTS_WITH_VAULTS = [
  {
    id: 'v5',
    startBlock: 200,
    isDefault: true,
    supportsCto: true,
    supportsMultiAssetArena: true,
    contracts: {
      launchFactory: getAddress('0x5555000000000000000000000000000000000001'),
      launchHook: getAddress('0x55550000000000000000000000000000000020cc'),
      zapRouter: getAddress('0x5555000000000000000000000000000000000003'),
      dividendVault: getAddress('0x5555000000000000000000000000000000000004'),
      socialFeeVault: getAddress('0x5555000000000000000000000000000000000005'),
      referralVault: getAddress('0x5555000000000000000000000000000000000006'),
      dailyArena: getAddress('0x5555000000000000000000000000000000000007'),
      pourLens: getAddress('0x5555000000000000000000000000000000000008'),
      pourAlphaVaultFactory: FACTORY_ADDR,
    },
  },
];

function makeVaultListResponse(): AlphaVaultListResponse {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    vaults: [
      {
        deployment: 'v5',
        address: VAULT_AI_ADDR,
        name: 'Vortex Quant v2',
        manager: MANAGER_ADDR,
        operator: OPERATOR_ADDR,
        isAiAgent: true,
        managerSeedKntq: parseEther('20000').toString(),
        maxTokenWeightBps: 2500,
        dailyDrawdownLimitBps: 1500,
        minTokenAgeSec: 900,
        tradingKntq: parseEther('76000').toString(),
        totalOpenCostBasisKntq: parseEther('64000').toString(),
        tvlKntq: parseEther('140000').toString(),
        totalShares: parseEther('100000').toString(),
        managerShares: parseEther('15000').toString(),
        navPerShare: parseEther('1.42').toString(),
        highWaterMarkNavPerShare: parseEther('1.38').toString(),
        epochId: 4,
        tradeCount: 38,
        openPositionsCount: 2,
        operatorPaused: false,
        roiBps: 4200,
        roi7dBps: 4820,
        maxDrawdownBps: 410,
        capacityFillBps: 6666,
        sparkline: [1.0, 1.08, 1.15, 1.12, 1.29, 1.37, 1.42],
        createdAt: nowSec - 86_400 * 7,
        updatedAt: nowSec - 30,
      },
      {
        deployment: 'v5',
        address: VAULT_HUM_ADDR,
        name: 'KinetiqDesk OG',
        manager: MANAGER_ADDR,
        operator: MANAGER_ADDR,
        isAiAgent: false,
        managerSeedKntq: parseEther('12000').toString(),
        maxTokenWeightBps: 2500,
        dailyDrawdownLimitBps: 1500,
        minTokenAgeSec: 900,
        tradingKntq: parseEther('82000').toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: parseEther('82000').toString(),
        totalShares: parseEther('65000').toString(),
        managerShares: parseEther('10000').toString(),
        navPerShare: parseEther('1.26').toString(),
        highWaterMarkNavPerShare: parseEther('1.26').toString(),
        epochId: 2,
        tradeCount: 19,
        openPositionsCount: 0,
        operatorPaused: false,
        roiBps: 2600,
        roi7dBps: 2410,
        maxDrawdownBps: 890,
        capacityFillBps: 6497,
        sparkline: [1.0, 0.96, 1.05, 1.11, 1.19, 1.22, 1.26],
        createdAt: nowSec - 86_400 * 6,
        updatedAt: nowSec - 60,
      },
    ],
    kpi: {
      minTvlKntq: parseEther('5000').toString(),
      minTrades: 10,
      ai: {
        qualifiedCount: 3,
        avgRoi7dBps: 3380,
        totalTvlKntq: parseEther('206500').toString(),
        totalTrades: 91,
      },
      human: {
        qualifiedCount: 2,
        avgRoi7dBps: 2410,
        totalTvlKntq: parseEther('158200').toString(),
        totalTrades: 44,
      },
    },
    total: 2,
  };
}

function makeVaultDetailResponse(
  overrides: Partial<AlphaVaultDetailResponse['vault']> = {},
): AlphaVaultDetailResponse {
  const nowSec = Math.floor(Date.now() / 1000);
  const base = makeVaultListResponse().vaults[0]!;
  return {
    vault: {
      ...base,
      ...overrides,
    },
    positions:
      overrides.openPositionsCount === 0
        ? []
        : [
            {
              token: TOKEN_POUR_ADDR,
              symbol: 'POUR',
              name: 'Pour Official',
              tokenBalance: parseEther('850000').toString(),
              costBasisKntq: parseEther('35000').toString(),
              weightBps: 2500,
              updatedAt: nowSec - 120,
            },
            {
              token: TOKEN_WINK_ADDR,
              symbol: 'WINK',
              name: 'Wink Token',
              tokenBalance: parseEther('420000').toString(),
              costBasisKntq: parseEther('29000').toString(),
              weightBps: 2071,
              updatedAt: nowSec - 240,
            },
          ],
    trades: [
      {
        id: 't1',
        vaultAddress: VAULT_AI_ADDR,
        caller: OPERATOR_ADDR,
        token: TOKEN_POUR_ADDR,
        symbol: 'POUR',
        isBuy: true,
        amountIn: parseEther('8400').toString(),
        amountOut: parseEther('210000').toString(),
        tradingKntqAfter: parseEther('76000').toString(),
        openPositionsCount: 2,
        txHash: `0x${'ab'.repeat(32)}`,
        blockNumber: 5001,
        timestamp: nowSec - 90,
      },
    ],
    snapshots: [
      {
        timestamp: nowSec - 86_400 * 3,
        blockNumber: 4000,
        epochId: 1,
        navPerShare: parseEther('1.0').toString(),
        tradingKntq: parseEther('100000').toString(),
        totalOpenCostBasisKntq: '0',
        tvlKntq: parseEther('100000').toString(),
      },
      {
        timestamp: nowSec - 86_400 * 2,
        blockNumber: 4400,
        epochId: 2,
        navPerShare: parseEther('1.18').toString(),
        tradingKntq: parseEther('80000').toString(),
        totalOpenCostBasisKntq: parseEther('38000').toString(),
        tvlKntq: parseEther('118000').toString(),
      },
      {
        timestamp: nowSec - 86_400,
        blockNumber: 4800,
        epochId: 3,
        navPerShare: parseEther('1.42').toString(),
        tradingKntq: parseEther('76000').toString(),
        totalOpenCostBasisKntq: parseEther('64000').toString(),
        tvlKntq: parseEther('140000').toString(),
      },
    ],
    pendingDepositsKntq: parseEther('500').toString(),
    pendingRedeemShares: parseEther('250').toString(),
  };
}

function makeUserVaultPositionsResponse(): AlphaVaultUserResponse {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    account: MANAGER_ADDR,
    positions: [
      {
        vaultAddress: VAULT_AI_ADDR,
        vaultName: 'Vortex Quant v2',
        isAiAgent: true,
        deployment: 'v5',
        shares: parseEther('1200').toString(),
        estimatedKntqValue: parseEther('1704').toString(),
        shareUnlockAt: nowSec - 600,
        pendingDepositKntq: '0',
        pendingRedeemShares: parseEther('300').toString(),
        redeemRequestedAt: nowSec - 173_000,
        claimableRedeemKntq: parseEther('425').toString(),
        managerFeeClaimable: parseEther('110').toString(),
        emergencyExitReady: true,
        emergencyExitAt: nowSec - 200,
      },
    ],
    totalClaimableKntq: parseEther('425').toString(),
    totalEstimatedKntq: parseEther('1704').toString(),
  };
}

class MockVaultSocket implements WsLike {
  static instances: MockVaultSocket[] = [];
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  readonly sent: Array<Record<string, unknown>> = [];

  constructor(readonly url: string) {
    MockVaultSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }
}

const wagmiState = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  kntqBalanceWei: 5_000n * 10n ** 18n,
  kntqAllowanceWei: 0n,
  sharesOfWei: 500n * 10n ** 18n,
  shareUnlockAtSec: 0n,
  pendingDepositKntqWei: 0n,
  pendingRedeemSharesWei: 0n,
  redeemRequestedAtSec: 0n,
  claimableRedeemKntqWei: 0n,
  managerFeeClaimableWei: 0n,
  dayStartEquityKntqWei: 100_000n * 10n ** 18n,
  tradingKntqWei: 76_000n * 10n ** 18n,
  totalOpenCostBasisKntqWei: 64_000n * 10n ** 18n,
  lastDrawdownDay: BigInt(Math.floor(Date.now() / 1000 / 86_400)),
  walletReadsPending: false,
  writeContractAsync: vi.fn(),
  simulateContract: vi.fn(),
  receiptByHash: new Map<
    string,
    {
      isLoading?: boolean;
      isSuccess?: boolean;
      isError?: boolean;
      status?: 'success' | 'reverted';
      error?: Error;
    }
  >(),
  readContractsRefetch: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/vaults',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  const React = await import('react');
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiState.address,
      isConnected: wagmiState.isConnected,
      chainId: wagmiState.isConnected ? wagmiState.chainId : undefined,
      connector: undefined,
    }),
    useChainId: () => wagmiState.chainId,
    useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
    useBalance: () => ({
      data: wagmiState.isConnected
        ? { value: parseEther('5'), decimals: 18, symbol: 'HYPE' }
        : undefined,
    }),
    usePublicClient: () => ({
      simulateContract: wagmiState.simulateContract,
      estimateGas: vi.fn(),
    }),
    useReadContract: () => ({ data: undefined, refetch: vi.fn() }),
    useReadContracts: (params?: {
      contracts?: readonly { address?: Address; functionName?: string; args?: readonly unknown[] }[];
      query?: { enabled?: boolean };
    }) => {
      if (params?.query?.enabled === false) {
        return { data: undefined, isPending: false, refetch: wagmiState.readContractsRefetch };
      }
      if (wagmiState.walletReadsPending) {
        return { data: undefined, isPending: true, refetch: wagmiState.readContractsRefetch };
      }
      const results = (params?.contracts ?? []).map((call) => {
        switch (call.functionName) {
          case 'balanceOf':
            return { status: 'success', result: wagmiState.kntqBalanceWei };
          case 'allowance':
            return { status: 'success', result: wagmiState.kntqAllowanceWei };
          case 'sharesOf':
            return { status: 'success', result: wagmiState.sharesOfWei };
          case 'shareUnlockAt':
            return { status: 'success', result: wagmiState.shareUnlockAtSec };
          case 'pendingDepositKntq':
            return { status: 'success', result: wagmiState.pendingDepositKntqWei };
          case 'pendingRedeemShares':
            return { status: 'success', result: wagmiState.pendingRedeemSharesWei };
          case 'redeemRequestedAt':
            return { status: 'success', result: wagmiState.redeemRequestedAtSec };
          case 'claimableRedeemKntq':
            return { status: 'success', result: wagmiState.claimableRedeemKntqWei };
          case 'managerFeeClaimable':
            return { status: 'success', result: wagmiState.managerFeeClaimableWei };
          case 'dayStartEquityKntq':
            return { status: 'success', result: wagmiState.dayStartEquityKntqWei };
          case 'tradingKntq':
            return { status: 'success', result: wagmiState.tradingKntqWei };
          case 'totalOpenCostBasisKntq':
            return { status: 'success', result: wagmiState.totalOpenCostBasisKntqWei };
          case 'lastDrawdownDay':
            return { status: 'success', result: wagmiState.lastDrawdownDay };
          case 'getAccountPortfolio':
            return {
              status: 'success',
              result: {
                account: wagmiState.address ?? MANAGER_ADDR,
                nativeBalance: parseEther('4'),
                arenaClaimablePrize: 0n,
                tokenPositions: [],
                assetClaims: [],
              },
            };
          default:
            return { status: 'failure' };
        }
      });
      return { data: results, isPending: false, refetch: wagmiState.readContractsRefetch };
    },
    useWriteContract: function useMockWriteContract() {
      const [data, setData] = React.useState<Hex | undefined>(undefined);
      const [isPending, setIsPending] = React.useState(false);
      const writeContractAsync = React.useCallback(async (args: unknown) => {
        setIsPending(true);
        try {
          const hash = (await wagmiState.writeContractAsync(args)) as Hex;
          setData(hash);
          return hash;
        } finally {
          setIsPending(false);
        }
      }, []);
      const reset = React.useCallback(() => setData(undefined), []);
      return { writeContractAsync, data, isPending, error: null, reset };
    },
    useWaitForTransactionReceipt: (params?: { hash?: Hex }) => {
      if (!params?.hash) {
        return { data: undefined, isLoading: false, isSuccess: false, isError: false, error: null };
      }
      const entry = wagmiState.receiptByHash.get(params.hash);
      if (!entry) {
        return { data: undefined, isLoading: false, isSuccess: false, isError: false, error: null };
      }
      return {
        data: entry.status
          ? { transactionHash: params.hash, status: entry.status, logs: [] }
          : undefined,
        isLoading: Boolean(entry.isLoading),
        isSuccess: Boolean(entry.isSuccess),
        isError: Boolean(entry.isError),
        error: entry.error ?? null,
      };
    },
    useConnect: () => ({
      connectors: [{ id: 'injected', name: 'Injected', type: 'injected' }],
      connect: vi.fn(),
      connectAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({ disconnect: vi.fn() }),
  };
});

function renderWithQc(
  ui: ReactElement,
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return {
    qc,
    ...render(<Providers queryClient={qc}>{ui}</Providers>),
  };
}

describe('Task 6: KNTQ Alpha Vaults Web UI', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    MockVaultSocket.instances = [];
    wagmiState.address = MANAGER_ADDR;
    wagmiState.isConnected = true;
    wagmiState.chainId = 99901;
    wagmiState.kntqBalanceWei = parseEther('5000');
    wagmiState.kntqAllowanceWei = 0n;
    wagmiState.sharesOfWei = parseEther('500');
    wagmiState.shareUnlockAtSec = BigInt(Math.floor(Date.now() / 1000) - 3600);
    wagmiState.pendingDepositKntqWei = 0n;
    wagmiState.pendingRedeemSharesWei = 0n;
    wagmiState.redeemRequestedAtSec = 0n;
    wagmiState.claimableRedeemKntqWei = 0n;
    wagmiState.managerFeeClaimableWei = 0n;
    wagmiState.dayStartEquityKntqWei = parseEther('100000');
    wagmiState.tradingKntqWei = parseEther('76000');
    wagmiState.totalOpenCostBasisKntqWei = parseEther('64000');
    wagmiState.lastDrawdownDay = BigInt(Math.floor(Date.now() / 1000 / 86_400));
    wagmiState.walletReadsPending = false;
    wagmiState.writeContractAsync.mockReset();
    wagmiState.simulateContract.mockReset();
    wagmiState.receiptByHash.clear();
    wagmiState.readContractsRefetch.mockReset();

    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.test';
    process.env.NEXT_PUBLIC_WS_URL = 'wss://api.pourmarkets.test/ws';
    process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON = JSON.stringify(DEPLOYMENTS_WITH_VAULTS);
    delete process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('exposes pourAlphaVaultFactory in config and hides Navbar Vaults link strictly when factory === zeroAddress', () => {
    const cfg = getWebConfig();
    expect(cfg.contracts.pourAlphaVaultFactory).toBe(FACTORY_ADDR);
    expect(resolveWebDeployment(cfg, 'v5').contracts.pourAlphaVaultFactory).toBe(FACTORY_ADDR);
    expect(hasAlphaVaultsFactory(cfg)).toBe(true);

    const withNav = renderWithQc(<Navbar />);
    const vaultsLinks = screen.getAllByRole('link', { name: 'Vaults' });
    expect(vaultsLinks[0]).toHaveAttribute('href', '/vaults');
    withNav.unmount();

    // Env fallback works when deployments JSON is unset
    delete process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON;
    process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS = FACTORY_ADDR.toLowerCase();
    expect(getWebConfig().contracts.pourAlphaVaultFactory).toBe(FACTORY_ADDR);

    // Zero address hides Vaults link in Navbar
    delete process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS;
    const zeroCfg = getWebConfig();
    expect(zeroCfg.contracts.pourAlphaVaultFactory).toBe(zeroAddress);
    expect(hasAlphaVaultsFactory(zeroCfg)).toBe(false);

    renderWithQc(<Navbar />);
    expect(screen.queryByRole('link', { name: 'Vaults' })).not.toBeInTheDocument();
  });

  it('renders Humans vs AI Agents scoreboard, filters cohorts, shows badges/sparklines/capacity bars, blocks Launch Vault when factory is zeroAddress, and validates AI operator !== manager', async () => {
    const listData = makeVaultListResponse();
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/vaults') {
        const typeParam = url.searchParams.get('type') ?? 'all';
        const filtered =
          typeParam === 'ai'
            ? listData.vaults.filter((v) => v.isAiAgent)
            : typeParam === 'human'
              ? listData.vaults.filter((v) => !v.isAiAgent)
              : listData.vaults;
        return Promise.resolve(
          new Response(JSON.stringify({ ...listData, vaults: filtered, total: filtered.length }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const { container, unmount } = renderWithQc(<VaultsDirectory />);

    // Scoreboard KPIs + qualification caption
    expect(screen.getByText('Humans vs AI Agents')).toBeInTheDocument();
    expect(screen.getByText(/Qualified vaults: ≥ 5,000 KNTQ TVL & ≥ 10 trades/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('kpi-ai-roi')).toHaveTextContent('+33.80%');
      expect(screen.getByTestId('kpi-human-roi')).toHaveTextContent('+24.10%');
    });

    // Both vaults, badges, capacity bars, sparklines present
    expect(await screen.findAllByText('Vortex Quant v2')).not.toHaveLength(0);
    expect(screen.getAllByText('KinetiqDesk OG')).not.toHaveLength(0);
    expect(screen.getAllByTestId('badge-ai')).not.toHaveLength(0);
    expect(screen.getAllByTestId('badge-hum')).not.toHaveLength(0);
    expect(screen.getAllByTestId(`sparkline-${VAULT_AI_ADDR}`)).not.toHaveLength(0);
    expect(screen.getAllByTestId(`capacity-bar-${VAULT_AI_ADDR}`)).not.toHaveLength(0);

    // Filter AI Agents only
    fireEvent.click(screen.getByRole('button', { name: 'AI Agents' }));
    await waitFor(() => {
      expect(screen.getAllByText('Vortex Quant v2')).not.toHaveLength(0);
      expect(screen.queryByText('KinetiqDesk OG')).not.toBeInTheDocument();
    });

    // Open Launch Vault modal and validate AI Agent requires operator !== manager
    fireEvent.click(screen.getByRole('button', { name: /Launch Vault/i }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText(/Vault Name/i), { target: { value: 'Alpha Bot 9' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /AI Agent/i }));
    const operatorInput = within(dialog).getByLabelText(/Operator Address/i);
    fireEvent.change(operatorInput, { target: { value: MANAGER_ADDR } });

    expect(await within(dialog).findByTestId('ai-operator-error')).toHaveTextContent(
      /separate operator address/i,
    );
    expect(within(dialog).getByRole('button', { name: /Create Vault/i })).toBeDisabled();

    // Valid distinct operator with 0 allowance -> Approve KNTQ shown, Create Vault disabled
    fireEvent.change(operatorInput, { target: { value: OPERATOR_ADDR } });
    const approveBtn = await within(dialog).findByRole('button', { name: /Approve KNTQ/i });
    expect(approveBtn).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: /Create Vault/i })).toBeDisabled();
    const approveHash = `0x${'10'.repeat(32)}` as Hex;
    wagmiState.writeContractAsync.mockResolvedValueOnce(approveHash);
    fireEvent.click(approveBtn);
    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: KNTQ_ADDRESS,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [FACTORY_ADDR, parseEther('100')],
        }),
      );
    });

    // Sufficient allowance -> submits createVault without simulateContract
    wagmiState.kntqAllowanceWei = parseEther('1000');
    fireEvent.change(within(dialog).getByLabelText(/Vault Name/i), { target: { value: 'Alpha Bot 99' } });
    const createHash = `0x${'11'.repeat(32)}` as Hex;
    wagmiState.writeContractAsync.mockResolvedValueOnce(createHash);

    const submitCreateBtn = within(dialog).getByRole('button', { name: /Create Vault/i });
    expect(submitCreateBtn).toBeEnabled();
    fireEvent.click(submitCreateBtn);

    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: FACTORY_ADDR,
          abi: POUR_ALPHA_VAULT_FACTORY_ABI,
          functionName: 'createVault',
        }),
      );
    });
    expect(wagmiState.simulateContract).not.toHaveBeenCalled();

    // Neutral copy guard
    expect(container.textContent).not.toMatch(/montra/i);
    unmount();

    // Zero factory address disables Launch Vault button
    delete process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON;
    delete process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS;
    renderWithQc(<VaultsDirectory />);
    const launchBtnDisabled = await screen.findByRole('button', { name: /Launch Vault/i });
    expect(launchBtnDisabled).toBeDisabled();
  });

  it('renders Equity Curve SVG, allocation bar, drawdown breaker gauge, swap tape, allowance guard, reverted red alert, and 48h emergency pro-rata exit on VaultDetailView', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const detail = makeVaultDetailResponse();
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === `/v1/vaults/${VAULT_AI_ADDR}`) {
        return Promise.resolve(new Response(JSON.stringify(detail), { status: 200 }));
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    // 1. checkingWalletAllowance pending -> Request Deposit disabled
    wagmiState.walletReadsPending = true;
    const { rerender, qc } = renderWithQc(<VaultDetailView address={VAULT_AI_ADDR} />);

    expect(await screen.findByTestId('vault-equity-curve')).toBeInTheDocument();
    expect(screen.getByTestId('vault-allocation-bar')).toBeInTheDocument();
    expect(screen.getByTestId('vault-drawdown-gauge')).toHaveTextContent(/15\.0%/);
    expect(screen.getByTestId('vault-trades-tape')).toHaveTextContent('POUR');

    const depositInput = screen.getByLabelText(/Deposit Amount \(KNTQ\)/i);
    fireEvent.change(depositInput, { target: { value: '100' } });
    expect(screen.getByRole('button', { name: /Checking KNTQ allowance/i })).toBeDisabled();

    // 2. Loaded with sufficient allowance, deposit reverts -> red role="alert" banner (never fake green)
    wagmiState.walletReadsPending = false;
    wagmiState.kntqAllowanceWei = parseEther('500');
    const revertedHash = `0x${'ee'.repeat(32)}` as Hex;
    wagmiState.writeContractAsync.mockResolvedValueOnce(revertedHash);
    wagmiState.receiptByHash.set(revertedHash, {
      status: 'reverted',
      isSuccess: true,
      isError: false,
    });

    rerender(
      <Providers queryClient={qc}>
        <VaultDetailView address={VAULT_AI_ADDR} />
      </Providers>,
    );

    const reqDepBtn = screen.getByRole('button', { name: /Request Deposit/i });
    expect(reqDepBtn).toBeEnabled();
    fireEvent.click(reqDepBtn);

    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: VAULT_AI_ADDR,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'requestDeposit',
          args: [parseEther('100')],
        }),
      );
    });
    const alertBanner = await screen.findByRole('alert');
    expect(alertBanner).toHaveTextContent(/reverted|failed/i);
    expect(screen.queryByText(/Deposit requested!/i)).not.toBeInTheDocument();

    // 3. pendingRedeemShares > 0 and >= 48h elapsed -> Emergency Pro-Rata Exit calls emergencyProRataRedeem()
    wagmiState.pendingRedeemSharesWei = parseEther('100');
    wagmiState.redeemRequestedAtSec = BigInt(nowSec - 172_900);
    wagmiState.writeContractAsync.mockResolvedValueOnce(`0x${'22'.repeat(32)}` as Hex);

    rerender(
      <Providers queryClient={qc}>
        <VaultDetailView address={VAULT_AI_ADDR} />
      </Providers>,
    );

    const emergencyBtn = await screen.findByRole('button', { name: /Emergency Pro-Rata Exit/i });
    expect(emergencyBtn).toBeEnabled();
    fireEvent.click(emergencyBtn);

    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: VAULT_AI_ADDR,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'emergencyProRataRedeem',
        }),
      );
    });
  });

  it('displays user Alpha Vault positions in PortfolioView and invokes claimRedeem on the exact vault clone address', async () => {
    const userVaults = makeUserVaultPositionsResponse();
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === `/v1/vaults/user/${MANAGER_ADDR}`) {
        return Promise.resolve(new Response(JSON.stringify(userVaults), { status: 200 }));
      }
      if (url.pathname === '/v1/tokens') {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false, limit: 100 }), {
            status: 200,
          }),
        );
      }
      if (url.pathname === `/v1/predict/user/${MANAGER_ADDR}`) {
        return Promise.resolve(new Response(JSON.stringify({ positions: [] }), { status: 200 }));
      }
      if (url.pathname === '/v1/claims') {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false, limit: 20 }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    wagmiState.writeContractAsync.mockResolvedValueOnce(`0x${'33'.repeat(32)}` as Hex);
    renderWithQc(<PortfolioView />);

    const section = await screen.findByTestId('portfolio-alpha-vaults');
    expect(section).toHaveTextContent('Vortex Quant v2');
    expect(section).toHaveTextContent('1,200');
    expect(section).toHaveTextContent('425');

    const claimBtn = screen.getByTestId(`vault-claim-btn-${VAULT_AI_ADDR}`);
    fireEvent.click(claimBtn);

    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: VAULT_AI_ADDR,
          abi: POUR_ALPHA_VAULT_ABI,
          functionName: 'claimRedeem',
        }),
      );
    });
  });

  it('normalizes vaults/vault:<address> WS channels, invalidates cache on WS events, formats signed bps, and decodes vault errors', () => {
    expect(normalizeWsChannel('vaults')).toBe('vaults');
    expect(normalizeWsChannel(`vault:${VAULT_AI_ADDR.toLowerCase()}`)).toBe(`vault:${VAULT_AI_ADDR}`);
    expect(() => normalizeWsChannel('vault:invalid')).toThrow();

    expect(formatSignedBps(4820)).toBe('+48.20%');
    expect(formatSignedBps(-410)).toBe('-4.10%');
    expect(formatSignedBps(0)).toBe('0.00%');

    const errData = encodeErrorResult({
      abi: POUR_ALPHA_VAULT_ABI,
      errorName: 'SelfCreatedTokenForbidden',
    });
    expect(decodeAlphaVaultError({ data: errData }, 'Fallback')).toMatch(/self-created|creator/i);

    const qc = new QueryClient();
    qc.setQueryData(['pour', 'vaults', 'detail', 'default', VAULT_AI_ADDR.toLowerCase()], { id: 'ai' });
    qc.setQueryData(['pour', 'vaults', 'detail', 'default', VAULT_HUM_ADDR.toLowerCase()], { id: 'hum' });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    const wsClient = new PourWsClient('wss://api.pourmarkets.test/ws', {
      WebSocketImpl: MockVaultSocket as unknown as typeof WebSocket,
    });
    wsClient.subscribe(`vault:${VAULT_AI_ADDR}`, (msg) => {
      applyVaultWsMessageToCache(qc, msg);
    });
    const sock = MockVaultSocket.instances[0]!;
    sock.emitOpen();

    act(() => {
      sock.emitMessage({
        type: 'vault_trade',
        channel: `vault:${VAULT_AI_ADDR}`,
        data: {
          type: 'vault_trade',
          deployment: 'v5',
          vaultAddress: VAULT_AI_ADDR,
          blockNumber: 5500,
          timestamp: Math.floor(Date.now() / 1000),
          payload: { token: TOKEN_POUR_ADDR, isBuy: true },
        },
      });
    });

    expect(invalidateSpy).toHaveBeenCalled();
    expect(qc.getQueryState(['pour', 'vaults', 'detail', 'default', VAULT_AI_ADDR.toLowerCase()])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['pour', 'vaults', 'detail', 'default', VAULT_HUM_ADDR.toLowerCase()])?.isInvalidated).toBe(false);
    wsClient.close();
  });

  it('shows 0.0% intraday drawdown (not falsely red) on a vault with -12% All-Time Max DD when recovered above dayStartEquityKntq, and resolves multi-deployment vault factory by deploymentId', async () => {
    const recoveredDetail = makeVaultDetailResponse({
      deployment: 'v6',
      maxDrawdownBps: 1200,
      dailyDrawdownLimitBps: 1500,
      operatorPaused: false,
    });
    const secondaryFactory = getAddress('0x6666000000000000000000000000000000000066');
    const multiDeployments = [
      {
        id: 'v5',
        startBlock: 100,
        isDefault: true,
        supportsCto: true,
        supportsMultiAssetArena: true,
        contracts: {
          ...DEPLOYMENTS_WITH_VAULTS[0]!.contracts,
          pourAlphaVaultFactory: zeroAddress,
        },
      },
      {
        id: 'v6',
        startBlock: 300,
        isDefault: false,
        supportsCto: true,
        supportsMultiAssetArena: true,
        contracts: {
          launchFactory: getAddress('0x6666000000000000000000000000000000000001'),
          launchHook: getAddress('0x6666000000000000000000000000000000000002'),
          zapRouter: getAddress('0x6666000000000000000000000000000000000003'),
          dividendVault: getAddress('0x6666000000000000000000000000000000000004'),
          socialFeeVault: getAddress('0x6666000000000000000000000000000000000005'),
          referralVault: getAddress('0x6666000000000000000000000000000000000006'),
          dailyArena: getAddress('0x6666000000000000000000000000000000000007'),
          pourLens: getAddress('0x6666000000000000000000000000000000000008'),
          pourAlphaVaultFactory: secondaryFactory,
        },
      },
    ];
    process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON = JSON.stringify(multiDeployments);
    const cfg = getWebConfig();
    expect(hasAlphaVaultsFactory(cfg)).toBe(true);
    expect(getAlphaVaultsFactoryAddress(cfg)).toBe(secondaryFactory);
    expect(getAlphaVaultsFactoryAddress(cfg, 'v5')).toBe(zeroAddress);
    expect(getAlphaVaultsFactoryAddress(cfg, 'v6')).toBe(secondaryFactory);

    // Day start equity is below current book equity (76k + 64k = 140k) -> intraday DD must be 0.0%
    wagmiState.dayStartEquityKntqWei = parseEther('130000');
    wagmiState.tradingKntqWei = parseEther('76000');
    wagmiState.totalOpenCostBasisKntqWei = parseEther('64000');
    wagmiState.kntqAllowanceWei = parseEther('500');
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === `/v1/vaults/${VAULT_AI_ADDR}`) {
        return Promise.resolve(new Response(JSON.stringify(recoveredDetail), { status: 200 }));
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    renderWithQc(<VaultDetailView address={VAULT_AI_ADDR} />);
    expect(await screen.findByText('All-Time Max DD')).toBeInTheDocument();
    expect(screen.getByText('-12.00%')).toBeInTheDocument();
    await waitFor(() => {
      const ddValue = screen.getByTestId('vault-drawdown-value');
      expect(ddValue).toHaveTextContent('0.0% / -15.0% LIMIT');
      expect(ddValue.className).toContain('text-[var(--up)]');
      expect(ddValue.className).not.toContain('text-[var(--down)]');
    });
    // Swap tape displays explicit units
    expect(screen.getByTestId('vault-trades-tape')).toHaveTextContent('8,400 KNTQ');
    expect(screen.getByTestId('vault-trades-tape')).toHaveTextContent('210,000 $POUR');
    // Request Deposit is enabled because vault.deployment ('v6') resolved to secondaryFactory
    fireEvent.change(screen.getByLabelText(/Deposit Amount \(KNTQ\)/i), { target: { value: '100' } });
    expect(screen.getByRole('button', { name: /Request Deposit/i })).toBeEnabled();
  });
});
