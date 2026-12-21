import { ELYSIUM_ADDRESSES, ERC20_ABI, ZAP_ROUTER_ABI } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  encodeErrorResult,
  getAddress,
  parseEther,
  zeroAddress,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArenaOverview } from '@/components/arena/ArenaOverview';
import { ArenaTokenTable } from '@/components/arena/ArenaTokenTable';
import { Providers } from '@/components/Providers';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { simulateZapBuy } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';
import { getPreviewArenaLeaderboard } from './fixtures/previewData';

const V5_CONTRACTS = {
  launchFactory: getAddress('0x5555000000000000000000000000000000000001'),
  launchHook: getAddress('0x55550000000000000000000000000000000020cc'),
  zapRouter: getAddress('0x5555000000000000000000000000000000000003'),
  dividendVault: getAddress('0x5555000000000000000000000000000000000004'),
  socialFeeVault: getAddress('0x5555000000000000000000000000000000000005'),
  referralVault: getAddress('0x5555000000000000000000000000000000000006'),
  dailyArena: getAddress('0x5555000000000000000000000000000000000007'),
  pourLens: getAddress('0x5555000000000000000000000000000000000008'),
};

const TRADER = getAddress('0xaaaa000000000000000000000000000000000001');
const V5_KNTQ_TOKEN: TokenSummary = {
  address: getAddress('0xcccc00000000000000000000000000000000901d'),
  poolId: `0x${'c5'.repeat(32)}`,
  name: 'Pour Content',
  symbol: 'CONTENT',
  creator: TRADER,
  quoteAsset: getAddress(ELYSIUM_ADDRESSES.KNTQ),
  vaultMode: 0,
  dividendRewardAsset: getAddress(ELYSIUM_ADDRESSES.KNTQ),
  xHandleHash: `0x${'00'.repeat(32)}`,
  xHandle: null,
  isCto: false,
  ctoOriginAddress: null,
  totalFeeBps: 100,
  feeLocked: false,
  antiSniperEnabled: false,
  launchedAt: 1_790_000_000,
  priceUsd: '0.0000028',
  price24hRefUsd: '0.0000028',
  marketCapUsd: '2800',
  volume24hUsd: '36',
  totalDividendsUsd: '0',
  imageUrl: null,
  deployment: 'v5',
};

const wagmiState = vi.hoisted(() => ({
  address: undefined as Address | undefined,
  isConnected: false,
  chainId: 99901,
  nativeBalanceWei: 5_000_000_000_000_000_000n,
  tokenBalanceWei: 1_195_937_000_000_000_000_000_000n,
  allowanceWei: 0n as bigint | undefined,
  approveTxHash: undefined as Hex | undefined,
  approveConfirmed: false,
  swapTxHash: undefined as Hex | undefined,
  swapConfirming: false,
  swapConfirmed: false,
  writeApproveAsync: vi.fn(),
  resetApprove: vi.fn(),
  writeSwapAsync: vi.fn(),
  resetSwap: vi.fn(),
  refetchAllowance: vi.fn(),
  refetchBalance: vi.fn(),
  publicClientCall: vi.fn(),
  simulateContract: vi.fn(),
  getBlockNumber: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
}));

let writeHookIndex = 0;

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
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
    useBalance: () => ({ data: { value: wagmiState.nativeBalanceWei, decimals: 18, symbol: 'HYPE' } }),
    usePublicClient: () => ({
      call: wagmiState.publicClientCall,
      simulateContract: wagmiState.simulateContract,
      getBlockNumber: wagmiState.getBlockNumber,
      waitForTransactionReceipt: wagmiState.waitForTransactionReceipt,
    }),
    useReadContract: (params: { functionName?: string }) => {
      if (params.functionName === 'balanceOf') {
        return { data: wagmiState.tokenBalanceWei, refetch: wagmiState.refetchBalance };
      }
      if (params.functionName === 'allowance') {
        return { data: wagmiState.allowanceWei, refetch: wagmiState.refetchAllowance };
      }
      if (params.functionName === 'poolKeys') {
        return {
          data: [
            V5_KNTQ_TOKEN.address,
            V5_KNTQ_TOKEN.quoteAsset,
            0,
            200,
            V5_CONTRACTS.launchHook,
          ],
          refetch: vi.fn(),
        };
      }
      return { data: undefined, refetch: vi.fn() };
    },
    useReadContracts: () => ({
      data: [
        { status: 'success', result: `0x${'0'.repeat(63)}1` },
        { status: 'success', result: `0x${'0'.repeat(63)}1` },
        { status: 'failure' },
        { status: 'failure' },
      ],
    }),
    useWriteContract: () => {
      const idx = writeHookIndex++ % 2;
      if (idx === 0) {
        return {
          writeContractAsync: wagmiState.writeApproveAsync,
          data: wagmiState.approveTxHash,
          isPending: false,
          reset: wagmiState.resetApprove,
        };
      }
      return {
        writeContractAsync: wagmiState.writeSwapAsync,
        data: wagmiState.swapTxHash,
        isPending: false,
        reset: wagmiState.resetSwap,
      };
    },
    useWaitForTransactionReceipt: (params: { hash?: Hex }) => {
      if (params.hash && params.hash === wagmiState.approveTxHash) {
        return { isLoading: false, isSuccess: wagmiState.approveConfirmed };
      }
      if (params.hash && params.hash === wagmiState.swapTxHash) {
        return { isLoading: wagmiState.swapConfirming, isSuccess: wagmiState.swapConfirmed };
      }
      return { isLoading: false, isSuccess: false };
    },
  };
});

function setV5DeploymentsEnv(overrides?: Partial<typeof V5_CONTRACTS>): void {
  const contracts = { ...V5_CONTRACTS, ...overrides };
  process.env.NEXT_PUBLIC_APP_LIVE = 'true';
  process.env.NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON = JSON.stringify([
    {
      id: 'v5',
      startBlock: '28613090',
      isDefault: true,
      supportsCto: true,
      supportsMultiAssetArena: true,
      supportsAutoPushTeamFees: true,
      contracts,
    },
  ]);
}

function renderWithQc(ui: React.ReactElement, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  writeHookIndex = 0;
  return {
    qc,
    ...render(<Providers queryClient={qc}>{ui}</Providers>),
  };
}

describe('Task 42: v5 trade panel hotfix + decoded errors + Arena copy', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    writeHookIndex = 0;
    wagmiState.address = TRADER;
    wagmiState.isConnected = true;
    wagmiState.chainId = 99901;
    wagmiState.nativeBalanceWei = parseEther('5');
    wagmiState.tokenBalanceWei = parseEther('1195937');
    wagmiState.allowanceWei = 0n;
    wagmiState.approveTxHash = undefined;
    wagmiState.approveConfirmed = false;
    wagmiState.swapTxHash = undefined;
    wagmiState.swapConfirming = false;
    wagmiState.swapConfirmed = false;
    wagmiState.refetchAllowance.mockImplementation(() => Promise.resolve({ data: wagmiState.allowanceWei }));
    wagmiState.refetchBalance.mockImplementation(() => Promise.resolve({ data: wagmiState.tokenBalanceWei }));
    wagmiState.simulateContract.mockResolvedValue({ request: {} });
    wagmiState.getBlockNumber.mockResolvedValue(28_620_000n);
    wagmiState.waitForTransactionReceipt.mockResolvedValue({ status: 'success' });
    wagmiState.writeApproveAsync.mockResolvedValue(`0x${'a1'.repeat(32)}`);
    wagmiState.writeSwapAsync.mockResolvedValue(`0x${'b2'.repeat(32)}`);
    setV5DeploymentsEnv();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('quotes non-zero buy output for a v5 KNTQ-pair token and falls back cleanly when stateOverride call drops', async () => {
    // 1. Direct unit check: if stateOverride eth_call returns empty 0x, simulateZapBuy retries without stateOverride
    let calls = 0;
    const client = {
      call: vi.fn((args: { value?: bigint; stateOverride?: unknown }) => {
        calls += 1;
        if (args.stateOverride) {
          return Promise.resolve({ data: '0x' as Hex });
        }
        const out = args.value === parseEther('0.5') ? parseEther('11829258') : parseEther('23918');
        return Promise.resolve({ data: encodeAbiParameters([{ type: 'uint256' }], [out]) });
      }),
    };
    const quote = await simulateZapBuy({
      publicClient: client,
      zapRouter: V5_CONTRACTS.zapRouter,
      poolKey: {
        currency0: getAddress(V5_KNTQ_TOKEN.address),
        currency1: getAddress(V5_KNTQ_TOKEN.quoteAsset),
        fee: 0,
        tickSpacing: 200,
        hooks: V5_CONTRACTS.launchHook,
      },
      hypeInWei: parseEther('0.5'),
      referrer: zeroAddress,
      v3FeeTier: 3_000,
      account: TRADER,
    });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(quote.amountOut).toBe(parseEther('11829258'));
    expect(quote.priceImpactPct).not.toBeNull();

    // 2. Rendered ZapTradePanel on v5 KNTQ-pair token displays non-zero quote and enables Buy
    wagmiState.publicClientCall.mockImplementation((args: { value?: bigint }) => {
      const out = args.value === parseEther('0.5') ? parseEther('11829258') : parseEther('23918');
      return Promise.resolve({ data: encodeAbiParameters([{ type: 'uint256' }], [out]) });
    });

    renderWithQc(<ZapTradePanel token={V5_KNTQ_TOKEN} />);

    await waitFor(() => {
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/11,829,258/);
    });
    expect(screen.getByTestId('zap-price-impact')).toHaveTextContent(/%/);
    expect(screen.getByRole('button', { name: 'Buy $CONTENT' })).toBeEnabled();
  });

  it('refuses to render the trade panel when any required deployment contract address is zero, and disables Buy when quote is 0/unavailable', async () => {
    setV5DeploymentsEnv({ zapRouter: zeroAddress });
    const { unmount } = renderWithQc(<ZapTradePanel token={V5_KNTQ_TOKEN} />);

    expect(screen.getByTestId('zap-contracts-unavailable')).toHaveTextContent(
      /Trading is temporarily unavailable/i,
    );
    expect(screen.queryByRole('button', { name: /Buy \$CONTENT/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Quick Buy HYPE/i })).not.toBeInTheDocument();
    unmount();

    // When contracts are configured but buy quote returns empty 0x / 0, Buy button stays disabled and shows Quote unavailable
    setV5DeploymentsEnv();
    wagmiState.publicClientCall.mockResolvedValue({ data: '0x' as Hex });
    renderWithQc(<ZapTradePanel token={V5_KNTQ_TOKEN} />);

    await waitFor(
      () => {
        expect(screen.getByTestId('zap-quote-error')).toHaveTextContent(/Quote unavailable/i);
      },
      { timeout: 3_000 },
    );
    expect(screen.getByRole('button', { name: 'Buy $CONTENT' })).toBeDisabled();
  });

  it('approves the v5 zapRouter, retries approve simulation once after a fresh block, and clears stale Swap confirmed feedback', async () => {
    wagmiState.swapTxHash = `0x${'de'.repeat(32)}`;
    wagmiState.swapConfirmed = true;
    wagmiState.publicClientCall.mockResolvedValue({
      data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('0.05')]),
    });

    let blockNum = 28_620_000n;
    wagmiState.getBlockNumber.mockImplementation(() => {
      blockNum += 1n;
      return Promise.resolve(blockNum);
    });

    let simAttempts = 0;
    wagmiState.simulateContract.mockImplementation(() => {
      simAttempts += 1;
      if (simAttempts === 1) {
        return Promise.reject(new Error('stale RPC node state'));
      }
      return Promise.resolve({ request: {} });
    });

    renderWithQc(<ZapTradePanel token={V5_KNTQ_TOKEN} />);

    // Prior Swap confirmed! banner is visible initially
    expect(screen.getByText('Swap confirmed!')).toBeInTheDocument();

    // Switching to Sell clears stale swap status immediately
    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
    expect(wagmiState.resetSwap).toHaveBeenCalled();

    // Fill 50% sell -> click Approve $CONTENT
    fireEvent.click(screen.getByRole('button', { name: '50%' }));
    const approveBtn = await screen.findByRole('button', { name: 'Approve $CONTENT' });

    act(() => {
      fireEvent.click(approveBtn);
    });

    await waitFor(() => {
      expect(wagmiState.writeApproveAsync).toHaveBeenCalledTimes(1);
    });

    expect(simAttempts).toBe(2);
    expect(wagmiState.refetchAllowance).toHaveBeenCalled();
    expect(wagmiState.writeApproveAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        address: V5_KNTQ_TOKEN.address,
        abi: ERC20_ABI,
        functionName: 'approve',
        args: [V5_CONTRACTS.zapRouter, parseEther('1195937') / 2n],
      }),
    );
  });

  it('decodes ERC20InvalidSpender, ERC20InsufficientBalance, SlippageExceeded, and preserves multi-line revert reasons', () => {
    const invalidSpenderHex = encodeErrorResult({
      abi: ERC20_ABI,
      errorName: 'ERC20InvalidSpender',
      args: [zeroAddress],
    });
    expect(
      formatWalletError(
        {
          shortMessage: `The contract function "approve" reverted with the following signature:\n${invalidSpenderHex}`,
          cause: { data: invalidSpenderHex },
        },
        'fallback',
      ),
    ).toBe('Invalid approval spender address. Refresh the page and try again.');

    const insufficientBalHex = encodeErrorResult({
      abi: ERC20_ABI,
      errorName: 'ERC20InsufficientBalance',
      args: [TRADER, 0n, 10n],
    });
    expect(formatWalletError({ data: insufficientBalHex }, 'fallback')).toBe(
      'Insufficient token balance for this trade.',
    );

    const slippageHex = encodeErrorResult({
      abi: ZAP_ROUTER_ABI,
      errorName: 'SlippageExceeded',
    });
    expect(formatWalletError({ data: slippageHex }, 'fallback')).toBe(
      'Price moved past your max slippage. Increase slippage or try again.',
    );

    // Unknown multi-line revert reason must NOT be truncated to an empty trailing colon
    expect(
      formatWalletError(
        {
          shortMessage:
            'The contract function "approve" reverted with the following reason:\nRPC state unavailable',
        },
        'fallback',
      ),
    ).toBe('The contract function "approve" reverted with the following reason: RPC state unavailable');
  });

  it('uses updated all-pair Arena copy in ArenaOverview and ArenaTokenTable', () => {
    const emptyArena = {
      ...getPreviewArenaLeaderboard(),
      tokens: [],
    };
    renderWithQc(
      <>
        <ArenaOverview
          arena={emptyArena}
          currentEpoch={emptyArena.epoch}
          selectedEpoch={undefined}
          onSelectEpoch={vi.fn()}
          status="active"
          isPreview={false}
        />
        <ArenaTokenTable arena={emptyArena} status="active" />
      </>,
    );

    expect(screen.getByText(/Every swap, on every pair, feeds today's pot\./i)).toBeInTheDocument();
    expect(
      screen.getByText(new RegExp(`No qualifying swaps recorded for Epoch #${emptyArena.epoch} yet\\.`)),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Every native HYPE swap/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/No qualifying HYPE swaps/i)).not.toBeInTheDocument();
  });
});
