import {
  ELYSIUM_ADDRESSES,
  ERC20_ABI,
  POUR_PREDICT_ABI,
  PREDICT_SIDE,
  computeParimutuelQuote,
} from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  getAddress,
  parseEther,
  zeroAddress,
  zeroHash,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { ArenaBattlesTab } from '@/components/arena/ArenaBattlesTab';
import { ArenaView } from '@/components/arena/ArenaView';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { CandleChart } from '@/components/token/CandleChart';
import { PredictMarketTab } from '@/components/token/PredictMarketTab';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { getWebConfig, resolveWebDeployment } from '@/lib/config';
import {
  type EnrichedPredictMarketSummary,
  type EnrichedPredictUserPosition,
  applyPredictWsMessageToCache,
  deriveMilestoneTargetPriceUsd,
} from '@/lib/predict';
import type { TokenSummary } from '@/lib/schemas';
import { PourWsClient, type WsLike, normalizeWsChannel } from '@/lib/ws';
import { getPreviewArenaLeaderboard } from './fixtures/previewData';

const POUR_PREDICT_V5 = getAddress('0x5555000000000000000000000000000000009999');
const KNTQ_ADDRESS = getAddress(ELYSIUM_ADDRESSES.KNTQ);
const TRADER = getAddress('0xaaaa000000000000000000000000000000000001');
const TOKEN_A = getAddress('0xcccc00000000000000000000000000000000901d');
const TOKEN_B = getAddress('0xdddd00000000000000000000000000000000901d');
const TOKEN_GEN_A = getAddress('0xaaaa00000000000000000000000000000000901d');
const POOL_ID_A = `0x${'a1'.repeat(32)}` as Hex;
const POOL_ID_B = `0x${'b2'.repeat(32)}` as Hex;

const DEPLOYMENTS_WITH_PREDICT = [
  {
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
  },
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
      pourPredict: POUR_PREDICT_V5,
    },
  },
];

function makeToken(overrides: Partial<TokenSummary> = {}): TokenSummary {
  return {
    address: TOKEN_A,
    poolId: POOL_ID_A,
    name: 'Pour Official',
    symbol: 'POUR',
    creator: TRADER,
    quoteAsset: KNTQ_ADDRESS,
    vaultMode: 0,
    dividendRewardAsset: KNTQ_ADDRESS,
    xHandleHash: zeroHash,
    xHandle: null,
    isCto: false,
    ctoOriginAddress: null,
    totalFeeBps: 100,
    feeLocked: false,
    antiSniperEnabled: false,
    launchedAt: 1_790_000_000,
    priceUsd: '0.00004',
    price24hRefUsd: '0.000035',
    marketCapUsd: '40000',
    volume24hUsd: '12000',
    totalDividendsUsd: '500',
    imageUrl: null,
    deployment: 'v5',
    ...overrides,
  };
}

function makeMilestoneMarket(
  overrides: Partial<EnrichedPredictMarketSummary> = {},
): EnrichedPredictMarketSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: 'v5:14',
    marketId: '14',
    deployment: 'v5',
    kind: 'milestone',
    outcome: 'unresolved',
    tokenA: TOKEN_A,
    tokenASymbol: 'POUR',
    tokenAName: 'Pour Official',
    tokenAImageUrl: null,
    tokenACurrentTick: -12000,
    tokenAPriceUsd: '0.00004',
    tokenAMarketCapUsd: '40000',
    tokenB: null,
    tokenBSymbol: null,
    tokenBName: null,
    tokenBImageUrl: null,
    tokenBCurrentTick: null,
    tokenBPriceUsd: null,
    tokenBMarketCapUsd: null,
    poolIdA: POOL_ID_A,
    poolIdB: null,
    isToken0A: true,
    isToken0B: false,
    partnerRecipient: TRADER,
    feeBps: 300,
    createdAt: nowSec - 600,
    betCloseAt: nowSec + 1800,
    resolveAt: nowSec + 3600,
    targetTick: -5069,
    targetTickOffset: 6931,
    startTickA: -12000,
    startTickB: null,
    endTickA: null,
    endTickB: null,
    milestoneHit: false,
    hitCount: 1,
    lastHitAt: nowSec - 120,
    startLocked: false,
    startSampleCount: 0,
    lastStartSampleAt: 0,
    endLocked: false,
    endSampleCount: 0,
    lastEndSampleAt: 0,
    maxTotalPotKntq: parseEther('1500').toString(),
    yesPoolKntq: parseEther('400').toString(),
    noPoolKntq: parseEther('600').toString(),
    distributablePotKntq: '0',
    burnFeeKntq: '0',
    partnerFeeKntq: '0',
    bettorCount: 4,
    ...overrides,
  };
}

function makeDeathmatchMarket(
  overrides: Partial<EnrichedPredictMarketSummary> = {},
): EnrichedPredictMarketSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id: 'v5:8',
    marketId: '8',
    deployment: 'v5',
    kind: 'deathmatch',
    outcome: 'unresolved',
    tokenA: TOKEN_A,
    tokenASymbol: 'POUR',
    tokenAName: 'Pour Official',
    tokenAImageUrl: null,
    tokenACurrentTick: -10670,
    tokenAPriceUsd: '0.000045',
    tokenAMarketCapUsd: '45000',
    tokenB: TOKEN_B,
    tokenBSymbol: 'WINK',
    tokenBName: 'Wink Token',
    tokenBImageUrl: null,
    tokenBCurrentTick: -11200,
    tokenBPriceUsd: '0.000022',
    tokenBMarketCapUsd: '22000',
    poolIdA: POOL_ID_A,
    poolIdB: POOL_ID_B,
    isToken0A: true,
    isToken0B: true,
    partnerRecipient: TRADER,
    feeBps: 300,
    createdAt: nowSec - 600,
    betCloseAt: nowSec + 1200,
    resolveAt: nowSec + 3600,
    targetTick: null,
    targetTickOffset: null,
    startTickA: -12000,
    startTickB: -12000,
    endTickA: null,
    endTickB: null,
    milestoneHit: false,
    hitCount: 0,
    lastHitAt: 0,
    startLocked: true,
    startSampleCount: 3,
    lastStartSampleAt: nowSec - 300,
    endLocked: false,
    endSampleCount: 0,
    lastEndSampleAt: 0,
    maxTotalPotKntq: parseEther('25000').toString(),
    yesPoolKntq: parseEther('9000').toString(),
    noPoolKntq: parseEther('5000').toString(),
    distributablePotKntq: '0',
    burnFeeKntq: '0',
    partnerFeeKntq: '0',
    bettorCount: 9,
    ...overrides,
  };
}

class MockPredictSocket implements WsLike {
  static instances: MockPredictSocket[] = [];
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  readonly sent: Array<Record<string, unknown>> = [];

  constructor(readonly url: string) {
    MockPredictSocket.instances.push(this);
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
  kntqBalanceWei: 2_000_000_000_000_000_000_000n,
  kntqAllowanceWei: 0n,
  kntqAllowanceBySpender: new Map<string, bigint>(),
  walletReadsPending: false,
  writeContractAsync: vi.fn(),
  simulateContract: vi.fn(),
  publicClientCall: vi.fn(),
  receiptByHash: new Map<
    string,
    { isLoading?: boolean; isSuccess?: boolean; isError?: boolean; status?: 'success' | 'reverted'; error?: Error }
  >(),
  readContractsRefetch: vi.fn(),
  readContractsFunctionsSeen: new Set<string>(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/token',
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
      call: wagmiState.publicClientCall,
      simulateContract: wagmiState.simulateContract,
    }),
    useReadContract: (params?: { address?: Address; functionName?: string }) => {
      if (params?.functionName === 'balanceOf') {
        return { data: wagmiState.kntqBalanceWei, refetch: vi.fn() };
      }
      if (params?.functionName === 'allowance') {
        return { data: wagmiState.kntqAllowanceWei, refetch: vi.fn() };
      }
      if (params?.functionName === 'poolKeys') {
        return {
          data: [TOKEN_A, KNTQ_ADDRESS, 0, 200, DEPLOYMENTS_WITH_PREDICT[1]!.contracts.launchHook],
          refetch: vi.fn(),
        };
      }
      return { data: undefined, refetch: vi.fn() };
    },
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
        if (call.functionName) {
          wagmiState.readContractsFunctionsSeen.add(call.functionName);
        }
        if (call.functionName === 'balanceOf') {
          return { status: 'success', result: wagmiState.kntqBalanceWei };
        }
        if (call.functionName === 'allowance') {
          const spender = typeof call.args?.[1] === 'string' ? call.args[1].toLowerCase() : '';
          const mapped = wagmiState.kntqAllowanceBySpender.get(spender);
          return { status: 'success', result: mapped ?? wagmiState.kntqAllowanceWei };
        }
        if (call.functionName === 'getPool') {
          return { status: 'success', result: `0x${'0'.repeat(63)}1` };
        }
        if (call.functionName === 'getAccountPortfolio') {
          return {
            status: 'success',
            result: {
              account: wagmiState.address ?? TRADER,
              nativeBalance: parseEther('4'),
              arenaClaimablePrize: 0n,
              tokenPositions: [],
              assetClaims: [],
            },
          };
        }
        return { status: 'failure' };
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

describe('Task 6: PourPredict Web UI', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    MockPredictSocket.instances = [];
    wagmiState.address = TRADER;
    wagmiState.isConnected = true;
    wagmiState.chainId = 99901;
    wagmiState.kntqBalanceWei = parseEther('2000');
    wagmiState.kntqAllowanceWei = 0n;
    wagmiState.kntqAllowanceBySpender.clear();
    wagmiState.walletReadsPending = false;
    wagmiState.writeContractAsync.mockReset();
    wagmiState.simulateContract.mockReset();
    wagmiState.publicClientCall.mockReset().mockResolvedValue({
      data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('10000')]),
    });
    wagmiState.receiptByHash.clear();
    wagmiState.readContractsRefetch.mockReset();
    wagmiState.readContractsFunctionsSeen.clear();

    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.test';
    process.env.NEXT_PUBLIC_WS_URL = 'wss://api.pourmarkets.test/ws';
    process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON = JSON.stringify(DEPLOYMENTS_WITH_PREDICT);
    delete process.env.NEXT_PUBLIC_POUR_PREDICT_ADDRESS;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('exposes pourPredict per deployment in WebConfig, supports NEXT_PUBLIC_POUR_PREDICT_ADDRESS fallback, and gates 3rd Predict tab strictly to deployments with pourPredict !== zeroAddress', () => {
    const cfg = getWebConfig();
    expect(resolveWebDeployment(cfg, 'v5').contracts.pourPredict).toBe(POUR_PREDICT_V5);
    expect(resolveWebDeployment(cfg, 'gen-a').contracts.pourPredict).toBe(zeroAddress);

    const envFallbackCfg = getWebConfig({
      NEXT_PUBLIC_POUR_PREDICT_ADDRESS: POUR_PREDICT_V5.toLowerCase(),
    });
    expect(envFallbackCfg.contracts.pourPredict).toBe(POUR_PREDICT_V5);

    // 1. v5 token with pourPredict !== zeroAddress shows Buy | Sell | Predict
    const v5Render = renderWithQc(<ZapTradePanel token={makeToken({ deployment: 'v5' })} />);
    expect(screen.getByRole('tab', { name: 'Buy' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Sell' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Predict' })).toBeInTheDocument();
    v5Render.unmount();

    // 2. gen-a token with pourPredict === zeroAddress completely hides Predict tab
    renderWithQc(
      <ZapTradePanel token={makeToken({ address: TOKEN_GEN_A, deployment: 'gen-a' })} />,
    );
    expect(screen.getByRole('tab', { name: 'Buy' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Sell' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Predict' })).not.toBeInTheDocument();
  });

  it('computes exact parimutuel payout on YES/NO selection & stake, enforces balance & LP-depth cap disables, and renders Milestone target line on CandleChart', async () => {
    const milestone = makeMilestoneMarket();
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/predict/markets') {
        return Promise.resolve(
          new Response(JSON.stringify({ markets: [milestone] }), { status: 200 }),
        );
      }
      if (url.pathname === `/v1/predict/markets/${milestone.id}` || url.pathname === '/v1/predict/markets/14') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ market: milestone, recentBets: [], checkpoints: [] }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    // Wallet has sufficient allowance for 250 KNTQ
    wagmiState.kntqAllowanceWei = parseEther('1000');
    const onSwitchToBuy = vi.fn();

    renderWithQc(
      <PredictMarketTab
        token={makeToken()}
        pourPredictAddress={POUR_PREDICT_V5}
        deploymentId="v5"
        onSwitchToBuy={onSwitchToBuy}
      />,
    );

    const stakeInput = await screen.findByLabelText(/Stake \(KNTQ\)/i);
    fireEvent.change(stakeInput, { target: { value: '250' } });

    const expectedYesQuote = computeParimutuelQuote({
      yesPoolWei: BigInt(milestone.yesPoolKntq),
      noPoolWei: BigInt(milestone.noPoolKntq),
      side: 'yes',
      stakeWei: parseEther('250'),
      feeBps: milestone.feeBps,
    });
    const expectedYesMult = (expectedYesQuote.impliedMultiplierBps / 10_000).toFixed(2);
    expect(screen.getByTestId('predict-est-payout')).toHaveTextContent(`${expectedYesMult}x`);
    expect(screen.getByRole('button', { name: /Place YES/i })).toBeEnabled();

    // Switch to NO side -> multiplier updates dynamically
    fireEvent.click(screen.getByRole('button', { name: /^NO/i }));
    const expectedNoQuote = computeParimutuelQuote({
      yesPoolWei: BigInt(milestone.yesPoolKntq),
      noPoolWei: BigInt(milestone.noPoolKntq),
      side: 'no',
      stakeWei: parseEther('250'),
      feeBps: milestone.feeBps,
    });
    const expectedNoMult = (expectedNoQuote.impliedMultiplierBps / 10_000).toFixed(2);
    expect(screen.getByTestId('predict-est-payout')).toHaveTextContent(`${expectedNoMult}x`);

    // Remaining LP-depth cap is 1500 - 1000 = 500 KNTQ -> stake of 600 KNTQ disables CTA
    fireEvent.change(stakeInput, { target: { value: '600' } });
    expect(screen.getByTestId('predict-cap-exceeded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Place NO/i })).toBeDisabled();

    // Stake exceeding wallet balance (2000 KNTQ) disables CTA and shows balance alert
    fireEvent.change(stakeInput, { target: { value: '2500' } });
    expect(screen.getByTestId('predict-insufficient-balance')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Place NO/i })).toBeDisabled();

    // Reflexive "Switch to Buy" button invokes callback
    fireEvent.click(screen.getByRole('button', { name: /Switch to Buy/i }));
    expect(onSwitchToBuy).toHaveBeenCalledTimes(1);

    // Molten-gold Milestone target line renders on CandleChart
    const targetPriceUsd = deriveMilestoneTargetPriceUsd(milestone);
    expect(targetPriceUsd).not.toBeNull();
    render(
      <CandleChart
        symbol="POUR"
        candles={[
          { bucket: 1_790_000_000, open: '0.000038', high: '0.000042', low: '0.000037', close: '0.00004', volumeQuote: '100', volumeUsd: '2000', trades: 5 },
          { bucket: 1_790_000_060, open: '0.00004', high: '0.000045', low: '0.000039', close: '0.000043', volumeQuote: '175', volumeUsd: '3500', trades: 9 },
        ]}
        milestoneTargetPriceUsd={targetPriceUsd}
        milestoneTargetLabel="Target +100%"
        checkpointHitCount={1}
      />,
    );
    expect(screen.getByTestId('milestone-target-line')).toHaveAttribute('stroke', '#F0A81C');
    expect(screen.getByTestId('milestone-target-label')).toHaveTextContent(/Target \+100%.*1\/3 checks/i);
  });

  it('shows Approve KNTQ strictly when allowance < stake and renders red role="alert" banner (never fake green) on reverted bet()', async () => {
    const milestone = makeMilestoneMarket();
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/predict/markets') {
        return Promise.resolve(
          new Response(JSON.stringify({ markets: [milestone] }), { status: 200 }),
        );
      }
      if (url.pathname.startsWith('/v1/predict/markets/')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ market: milestone, recentBets: [], checkpoints: [] }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    // Allowance is 50 KNTQ; stake is 200 KNTQ -> Approve KNTQ shows and Place YES is disabled
    wagmiState.kntqAllowanceWei = parseEther('50');
    const approveHash = `0x${'aa'.repeat(32)}` as Hex;
    const revertedBetHash = `0x${'bb'.repeat(32)}` as Hex;
    wagmiState.writeContractAsync.mockResolvedValueOnce(approveHash);
    wagmiState.receiptByHash.set(revertedBetHash, {
      status: 'reverted',
      isSuccess: true,
      isError: false,
    });

    const { rerender, qc } = renderWithQc(
      <PredictMarketTab
        token={makeToken()}
        pourPredictAddress={POUR_PREDICT_V5}
        deploymentId="v5"
        onSwitchToBuy={vi.fn()}
      />,
    );

    const stakeInput = await screen.findByLabelText(/Stake \(KNTQ\)/i);
    fireEvent.change(stakeInput, { target: { value: '200' } });

    const approveBtn = await screen.findByRole('button', { name: /Approve KNTQ/i });
    expect(approveBtn).toBeEnabled();
    expect(screen.getByRole('button', { name: /Place YES/i })).toBeDisabled();

    fireEvent.click(approveBtn);
    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: KNTQ_ADDRESS,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [POUR_PREDICT_V5, parseEther('200')],
        }),
      );
    });
    expect(wagmiState.simulateContract).not.toHaveBeenCalled();

    // Now allowance covers stake -> Approve KNTQ disappears, bet() executes and reverts on-chain
    wagmiState.kntqAllowanceWei = parseEther('500');
    wagmiState.writeContractAsync.mockResolvedValueOnce(revertedBetHash);

    rerender(
      <Providers queryClient={qc}>
        <PredictMarketTab
          token={makeToken()}
          pourPredictAddress={POUR_PREDICT_V5}
          deploymentId="v5"
          onSwitchToBuy={vi.fn()}
        />
      </Providers>,
    );

    expect(screen.queryByRole('button', { name: /Approve KNTQ/i })).not.toBeInTheDocument();
    const betBtn = screen.getByRole('button', { name: /Place YES/i });
    expect(betBtn).toBeEnabled();
    fireEvent.click(betBtn);

    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: POUR_PREDICT_V5,
          abi: POUR_PREDICT_ABI,
          functionName: 'bet',
          args: [14n, PREDICT_SIDE.YES, parseEther('200')],
        }),
      );
    });

    // Reverted receipt MUST render red role="alert" banner and NEVER fake green confirmation
    const alertBanner = await screen.findByRole('alert');
    expect(alertBanner).toHaveTextContent(/reverted|failed/i);
    expect(screen.queryByText(/Bet confirmed/i)).not.toBeInTheDocument();
  });

  it('applies live WS predict_bet and predict_checkpoint frames to odds bar and checkpoint pills (1/3 -> 2/3 -> 3/3) without extra RPC polling', async () => {
    expect(normalizeWsChannel('predict')).toBe('predict');
    expect(normalizeWsChannel('predict:14')).toBe('predict:14');
    expect(normalizeWsChannel('predict:v5:14')).toBe('predict:v5:14');

    const milestone = makeMilestoneMarket({ hitCount: 1 });
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/predict/markets') {
        return Promise.resolve(
          new Response(JSON.stringify({ markets: [milestone] }), { status: 200 }),
        );
      }
      if (url.pathname.startsWith('/v1/predict/markets/')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ market: milestone, recentBets: [], checkpoints: [] }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    const { qc } = renderWithQc(
      <PredictMarketTab
        token={makeToken()}
        pourPredictAddress={POUR_PREDICT_V5}
        deploymentId="v5"
        onSwitchToBuy={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('predict-checkpoint-progress')).toHaveTextContent(/1\/3/);
    });
    expect(screen.getByTestId('predict-yes-pct')).toHaveTextContent('40.0%');

    const publicCallsBeforeWs = wagmiState.publicClientCall.mock.calls.length;
    const refetchesBeforeWs = wagmiState.readContractsRefetch.mock.calls.length;

    // Validate PourWsClient parses predict_bet and predict_checkpoint frames cleanly
    const wsClient = new PourWsClient('wss://api.pourmarkets.test/ws', {
      WebSocketImpl: MockPredictSocket as unknown as typeof WebSocket,
    });
    wsClient.subscribe('predict:v5:14', (msg) => {
      applyPredictWsMessageToCache(qc, msg);
    });
    const sock = MockPredictSocket.instances[0]!;
    sock.emitOpen();

    // Push live predict_bet: YES jumps from 400 -> 1400 (70.0% YES vs 30.0% NO)
    act(() => {
      sock.emitMessage({
        type: 'predict_bet',
        channel: 'predict:v5:14',
        data: {
          id: `0x${'cc'.repeat(32)}:0`,
          deployment: 'v5',
          marketKey: 'v5:14',
          marketId: '14',
          bettor: TRADER,
          side: 'yes',
          amountKntq: parseEther('1000').toString(),
          yesPoolKntq: parseEther('1400').toString(),
          noPoolKntq: parseEther('600').toString(),
          blockNumber: 501,
          blockTimestamp: Math.floor(Date.now() / 1000),
          txHash: `0x${'cc'.repeat(32)}`,
          logIndex: 0,
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('predict-yes-pct')).toHaveTextContent('70.0%');
    });

    // Push live predict_checkpoint 2/3 -> 3/3
    act(() => {
      sock.emitMessage({
        type: 'predict_checkpoint',
        channel: 'predict:v5:14',
        data: {
          id: `0x${'dd'.repeat(32)}:1`,
          deployment: 'v5',
          marketKey: 'v5:14',
          marketId: '14',
          kind: 'milestone_hit',
          sampleCount: 2,
          tickA: -5000,
          tickB: null,
          locked: false,
          actor: null,
          blockNumber: 502,
          blockTimestamp: Math.floor(Date.now() / 1000),
          txHash: `0x${'dd'.repeat(32)}`,
          logIndex: 1,
        },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('predict-checkpoint-progress')).toHaveTextContent(/2\/3/);
    });

    act(() => {
      sock.emitMessage({
        type: 'predict_checkpoint',
        channel: 'predict:v5:14',
        data: {
          id: `0x${'ee'.repeat(32)}:2`,
          deployment: 'v5',
          marketKey: 'v5:14',
          marketId: '14',
          kind: 'milestone_hit',
          sampleCount: 3,
          tickA: -4950,
          tickB: null,
          locked: true,
          actor: null,
          blockNumber: 503,
          blockTimestamp: Math.floor(Date.now() / 1000),
          txHash: `0x${'ee'.repeat(32)}`,
          logIndex: 2,
        },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('predict-checkpoint-progress')).toHaveTextContent(/3\/3/);
    });

    // Zero additional RPC polling triggered by WS updates & zero market-state RPC calls
    expect(wagmiState.publicClientCall.mock.calls.length).toBe(publicCallsBeforeWs);
    expect(wagmiState.readContractsRefetch.mock.calls.length).toBe(refetchesBeforeWs);
    expect([...wagmiState.readContractsFunctionsSeen].sort()).toEqual(['allowance', 'balanceOf']);
    wsClient.close();
  });

  it('renders live Deathmatch cards in ArenaBattlesTab + ArenaView Battles toggle, and claimable PourPredict payout/refund in PortfolioView with !== zeroAddress guard and revert alert', async () => {
    const deathmatch = makeDeathmatchMarket();
    const userPositions: EnrichedPredictUserPosition[] = [
      {
        marketId: '14',
        marketKey: 'v5:14',
        deployment: 'v5',
        user: TRADER,
        yesStakeKntq: parseEther('300').toString(),
        noStakeKntq: '0',
        claimedKntq: '0',
        claimedPayoutKntq: '0',
        claimableKntq: parseEther('415.71').toString(),
        claimed: false,
        outcome: 'yes',
      },
      {
        marketId: '9',
        marketKey: 'gen-a:9',
        deployment: 'gen-a',
        user: TRADER,
        yesStakeKntq: parseEther('100').toString(),
        noStakeKntq: '0',
        claimedKntq: '0',
        claimedPayoutKntq: '0',
        claimableKntq: parseEther('100').toString(),
        claimed: false,
        outcome: 'refund',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/predict/markets') {
        return Promise.resolve(
          new Response(JSON.stringify({ markets: [deathmatch] }), { status: 200 }),
        );
      }
      if (url.pathname.toLowerCase() === `/v1/predict/user/${TRADER.toLowerCase()}`) {
        return Promise.resolve(
          new Response(JSON.stringify({ positions: userPositions }), { status: 200 }),
        );
      }
      if (url.pathname === '/v1/tokens') {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false, limit: 100 }), {
            status: 200,
          }),
        );
      }
      if (url.pathname === '/v1/claims') {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 }),
        );
      }
      if (url.pathname === '/v1/stats') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              dailyPotUsd: '100',
              dailyPotHype: '2000000000000000000',
              totalUnclaimedXUsd: '0',
              totalDividendsPaidUsd: '0',
              totalPourBurned: '0',
              totalLaunches: 2,
              totalVolume24hUsd: '5000',
              hypeUsdPrice: '50',
              hypeUsdAsOf: Math.floor(Date.now() / 1000),
              freshnessState: 'live',
              indexedBlock: 500,
            }),
            { status: 200 },
          ),
        );
      }
      if (url.pathname === '/v1/arena/current') {
        const nowSec = Math.floor(Date.now() / 1000);
        const base = getPreviewArenaLeaderboard();
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ...base,
              epochEnd: nowSec + 3600,
              challengeWindowEnd: nowSec + 4500,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    // 1. ArenaBattlesTab renders live Deathmatch card with $POUR vs $WINK
    const battlesRender = renderWithQc(<ArenaBattlesTab />);
    await waitFor(() => {
      expect(screen.getByTestId('deathmatch-card-8')).toBeInTheDocument();
    });
    expect(screen.getByText('$POUR')).toBeInTheDocument();
    expect(screen.getByText('$WINK')).toBeInTheDocument();
    expect(screen.getByText(/14,000 KNTQ/i)).toBeInTheDocument();
    battlesRender.unmount();

    // 2. ArenaView shows Daily Arena by default and switches to Token Battles on click
    const arenaRender = renderWithQc(<ArenaView />);
    const battlesTabBtn = await screen.findByRole('tab', { name: /Token Battles/i });
    expect(screen.getByRole('tab', { name: /Daily Arena/i })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(battlesTabBtn);
    await waitFor(() => {
      expect(screen.getByTestId('deathmatch-card-8')).toBeInTheDocument();
    });
    arenaRender.unmount();

    // 3. PortfolioView renders Predict Claims, guards gen-a (pourPredict === zeroAddress), and shows red alert on reverted claim()
    const revertedClaimHash = `0x${'ff'.repeat(32)}` as Hex;
    wagmiState.writeContractAsync.mockResolvedValueOnce(revertedClaimHash);
    wagmiState.receiptByHash.set(revertedClaimHash, {
      status: 'reverted',
      isSuccess: true,
      isError: false,
    });

    renderWithQc(<PortfolioView />);
    const predictSection = await screen.findByTestId('portfolio-predict-claims');
    expect(predictSection).toHaveTextContent(/415\.71 KNTQ/i);

    // Position on gen-a (pourPredict === zeroAddress) MUST have disabled claim button
    const genAClaimBtn = screen.getByTestId('predict-claim-btn-gen-a:9');
    expect(genAClaimBtn).toBeDisabled();

    // Position on v5 (pourPredict !== zeroAddress) invokes PourPredict.claim(14n)
    const v5ClaimBtn = screen.getByTestId('predict-claim-btn-v5:14');
    expect(v5ClaimBtn).toBeEnabled();
    fireEvent.click(v5ClaimBtn);

    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: POUR_PREDICT_V5,
          abi: POUR_PREDICT_ABI,
          functionName: 'claim',
          args: [14n],
        }),
      );
    });

    const revertAlert = await screen.findByRole('alert');
    expect(revertAlert).toHaveTextContent(/reverted|failed/i);
    expect(screen.queryByText(/Claim confirmed/i)).not.toBeInTheDocument();
  });

  it('preserves Milestone target price on milestone_hit WS frames and invalidates queries instead of overwriting Deathmatch startTickA with raw sample #3 on locked deathmatch_start', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    const milestone = makeMilestoneMarket({
      targetTick: -5069,
      tokenACurrentTick: -12000,
      tokenAPriceUsd: '0.00004',
      hitCount: 0,
    });
    const deathmatch = makeDeathmatchMarket({
      id: 'v5:22',
      marketId: '22',
      startLocked: false,
      startSampleCount: 2,
      startTickA: null,
      startTickB: null,
    });

    const listKey = ['pour', 'predict', 'markets', { kind: 'all' }] as const;
    const detailKey = ['pour', 'predict', 'market', 'v5', 'v5:22'] as const;
    qc.setQueryData(listKey, { markets: [milestone, deathmatch] });
    qc.setQueryData(detailKey, { market: deathmatch, recentBets: [], checkpoints: [] });

    const targetBefore = deriveMilestoneTargetPriceUsd(milestone);
    expect(targetBefore).not.toBeNull();

    // 1. Live milestone_hit WS frame with higher tickA must NOT corrupt tokenACurrentTick / targetPriceUsd
    applyPredictWsMessageToCache(qc, {
      type: 'predict_checkpoint',
      channel: 'predict:v5:14',
      data: {
        id: `0x${'11'.repeat(32)}:0`,
        deployment: 'v5',
        marketKey: 'v5:14',
        marketId: '14',
        kind: 'milestone_hit',
        sampleCount: 1,
        tickA: -5000,
        tickB: null,
        locked: false,
        actor: null,
        blockNumber: 601,
        blockTimestamp: Math.floor(Date.now() / 1000),
        txHash: `0x${'11'.repeat(32)}`,
        logIndex: 0,
      },
    });

    const listAfterMilestone = qc.getQueryData<{ markets: EnrichedPredictMarketSummary[] }>(listKey)!;
    const updatedMilestone = listAfterMilestone.markets[0]!;
    expect(updatedMilestone.hitCount).toBe(1);
    expect(updatedMilestone.tokenACurrentTick).toBe(-12000);
    expect(deriveMilestoneTargetPriceUsd(updatedMilestone)).toBe(targetBefore);

    // 2. Locked deathmatch_start WS frame must mark startLocked=true, NOT overwrite startTickA/B with raw sample #3, and invalidate queries
    invalidateSpy.mockClear();
    applyPredictWsMessageToCache(qc, {
      type: 'predict_checkpoint',
      channel: 'predict:v5:22',
      data: {
        id: `0x${'22'.repeat(32)}:0`,
        deployment: 'v5',
        marketKey: 'v5:22',
        marketId: '22',
        kind: 'deathmatch_start',
        sampleCount: 3,
        tickA: -9999,
        tickB: -8888,
        locked: true,
        actor: null,
        blockNumber: 602,
        blockTimestamp: Math.floor(Date.now() / 1000),
        txHash: `0x${'22'.repeat(32)}`,
        logIndex: 0,
      },
    });

    const listAfterDm = qc.getQueryData<{ markets: EnrichedPredictMarketSummary[] }>(listKey)!;
    const updatedDm = listAfterDm.markets[1]!;
    expect(updatedDm.startLocked).toBe(true);
    expect(updatedDm.startTickA).toBeNull();
    expect(updatedDm.startTickB).toBeNull();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['pour', 'predict', 'markets'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['pour', 'predict', 'market'] });
  });

  it('disables bet CTA while KNTQ allowance is loading, batches per-deployment spenders in ArenaBattlesTab, derives rake split dynamically, and labels settled losing positions as Settled', async () => {
    const POUR_PREDICT_ALT = getAddress('0x6666000000000000000000000000000000008888');
    process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON = JSON.stringify([
      {
        ...DEPLOYMENTS_WITH_PREDICT[0]!,
        id: 'alt',
        contracts: {
          ...DEPLOYMENTS_WITH_PREDICT[0]!.contracts,
          pourPredict: POUR_PREDICT_ALT,
        },
      },
      DEPLOYMENTS_WITH_PREDICT[1]!,
    ]);

    const customFeeMilestone = makeMilestoneMarket({ feeBps: 450 });
    const altBattle = makeDeathmatchMarket({
      id: 'alt:31',
      marketId: '31',
      deployment: 'alt',
    });
    const settledLossPos: EnrichedPredictUserPosition = {
      marketId: '50',
      marketKey: 'v5:50',
      deployment: 'v5',
      user: TRADER,
      yesStakeKntq: parseEther('100').toString(),
      noStakeKntq: '0',
      claimedKntq: '0',
      claimedPayoutKntq: '0',
      claimableKntq: '0',
      claimed: false,
      outcome: 'no',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/predict/markets') {
        const kind = url.searchParams.get('kind');
        return Promise.resolve(
          new Response(
            JSON.stringify({ markets: kind === 'deathmatch' ? [altBattle] : [customFeeMilestone] }),
            { status: 200 },
          ),
        );
      }
      if (url.pathname.startsWith('/v1/predict/markets/')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ market: customFeeMilestone, recentBets: [], checkpoints: [] }),
            { status: 200 },
          ),
        );
      }
      if (url.pathname.toLowerCase() === `/v1/predict/user/${TRADER.toLowerCase()}`) {
        return Promise.resolve(
          new Response(JSON.stringify({ positions: [settledLossPos] }), { status: 200 }),
        );
      }
      if (url.pathname === '/v1/tokens') {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], nextCursor: null, hasMore: false, limit: 100 }), {
            status: 200,
          }),
        );
      }
      if (url.pathname === '/v1/claims') {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 }),
        );
      }
      if (url.pathname === '/v1/stats') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              dailyPotUsd: '100',
              dailyPotHype: '1000000000000000000',
              totalUnclaimedXUsd: '0',
              totalDividendsPaidUsd: '0',
              totalPourBurned: '0',
              totalLaunches: 1,
              totalVolume24hUsd: '1000',
              hypeUsdPrice: '50',
              hypeUsdAsOf: Math.floor(Date.now() / 1000),
              freshnessState: 'live',
              indexedBlock: 500,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });

    // 1. PredictMarketTab: while wallet allowance is still loading, CTA is disabled with "Checking KNTQ allowance...", and rake split reflects 450 bps (3% burn · 1.5% creator)
    wagmiState.walletReadsPending = true;
    const predictRender = renderWithQc(
      <PredictMarketTab
        token={makeToken()}
        pourPredictAddress={POUR_PREDICT_V5}
        deploymentId="v5"
        onSwitchToBuy={vi.fn()}
      />,
    );
    const stakeInput = await screen.findByLabelText(/Stake \(KNTQ\)/i);
    fireEvent.change(stakeInput, { target: { value: '100' } });
    const checkingBtn = screen.getByRole('button', { name: /Checking KNTQ allowance/i });
    expect(checkingBtn).toBeDisabled();
    expect(screen.getByText(/3% \$POUR burn · 1\.5% creator/i)).toBeInTheDocument();
    predictRender.unmount();

    // 2. ArenaBattlesTab: default v5 spender has 1000 KNTQ allowance, but battle's own `alt` spender has 0 -> Approve KNTQ MUST show targeting POUR_PREDICT_ALT!
    wagmiState.walletReadsPending = false;
    wagmiState.kntqAllowanceBySpender.set(POUR_PREDICT_V5.toLowerCase(), parseEther('1000'));
    wagmiState.kntqAllowanceBySpender.set(POUR_PREDICT_ALT.toLowerCase(), 0n);

    const battlesRender = renderWithQc(<ArenaBattlesTab />);
    await waitFor(() => {
      expect(screen.getByTestId('deathmatch-card-31')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Back \$POUR/i }));
    const battleInput = screen.getByLabelText(/Back \$POUR \(KNTQ\)/i);
    fireEvent.change(battleInput, { target: { value: '100' } });

    const approveAltBtn = await screen.findByRole('button', { name: /Approve KNTQ/i });
    expect(approveAltBtn).toBeEnabled();
    expect(screen.getByRole('button', { name: /Place Bet on \$POUR/i })).toBeDisabled();
    fireEvent.click(approveAltBtn);
    await waitFor(() => {
      expect(wagmiState.writeContractAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: KNTQ_ADDRESS,
          abi: ERC20_ABI,
          functionName: 'approve',
          args: [POUR_PREDICT_ALT, parseEther('100')],
        }),
      );
    });
    battlesRender.unmount();

    // 3. PortfolioView: settled losing position renders "Settled" (not "Pending")
    renderWithQc(<PortfolioView />);
    const settledBtn = await screen.findByTestId('predict-claim-btn-v5:50');
    expect(settledBtn).toBeDisabled();
    expect(settledBtn).toHaveTextContent('Settled');
  });
});
