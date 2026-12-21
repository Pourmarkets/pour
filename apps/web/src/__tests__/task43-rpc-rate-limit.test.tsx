// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ELYSIUM_ADDRESSES, ELYSIUM_MAINNET, ERC20_ABI, MULTICALL3_ABI } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  type Address,
  type Hex,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  getAddress,
  parseEther,
} from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { useDocumentVisible } from '@/hooks/useDocumentVisible';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import { getWebConfig } from '@/lib/config';
import {
  WEB_MULTICALL_BATCH,
  WEB_POLLING_INTERVAL_MS,
  createWagmiConfig,
  getSharedPublicClient,
  resetSharedPublicClientsForTests,
} from '@/lib/wagmi';
import type { TokenSummary } from '@/lib/schemas';
import { RATE_LIMIT_ERROR_MESSAGE, formatWalletError, isRateLimitError } from '@/lib/walletError';

const V5_LAUNCH_FACTORY = getAddress('0x1111000000000000000000000000000000000001');
const V5_LAUNCH_HOOK = getAddress('0x1111000000000000000000000000000000000002');
const V5_ZAP_ROUTER = getAddress('0x1111000000000000000000000000000000000003');
const V5_DIVIDEND_VAULT = getAddress('0x1111000000000000000000000000000000000004');
const V5_SOCIAL_VAULT = getAddress('0x1111000000000000000000000000000000000005');
const V5_REFERRAL_VAULT = getAddress('0x1111000000000000000000000000000000000006');
const V5_DAILY_ARENA = getAddress('0x1111000000000000000000000000000000000007');
const V5_POUR_LENS = getAddress('0x1111000000000000000000000000000000000008');
const TOKEN_ADDR = getAddress('0x222200000000000000000000000000000000901d');
const TRADER_ADDR = getAddress('0x3333000000000000000000000000000000000001');

const SAMPLE_TOKEN: TokenSummary = {
  address: TOKEN_ADDR,
  poolId: `0x${'ab'.repeat(32)}`,
  name: 'Rate Shield',
  symbol: 'SHLD',
  creator: TRADER_ADDR,
  quoteAsset: ELYSIUM_ADDRESSES.KNTQ,
  vaultMode: 0,
  dividendRewardAsset: ELYSIUM_ADDRESSES.KNTQ,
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
  connectorProviderRequest: undefined as
    | ((args: { method: string; params?: readonly unknown[] }) => Promise<unknown>)
    | undefined,
  nativeBalanceWei: 5_000_000_000_000_000_000n,
  tokenBalanceWei: 1_000_000_000_000_000_000_000_000n,
  allowanceWei: 0n as bigint | undefined,
  writeApproveAsync: vi.fn(),
  writeSwapAsync: vi.fn(),
  publicClientCall: vi.fn(),
  simulateContract: vi.fn(),
  estimateGas: vi.fn(),
  getTransactionReceipt: vi.fn(),
  useBlockNumberCalls: 0,
  readContractConfigs: [] as Array<{ functionName?: string; query?: { refetchInterval?: unknown } }>,
}));

let writeHookIndex = 0;

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiState.address,
      isConnected: wagmiState.isConnected,
      chainId: wagmiState.chainId,
      connector: wagmiState.connectorProviderRequest
        ? {
            getProvider: () => Promise.resolve({ request: wagmiState.connectorProviderRequest }),
          }
        : undefined,
    }),
    useChainId: () => wagmiState.chainId,
    useBlockNumber: () => {
      wagmiState.useBlockNumberCalls += 1;
      return { data: undefined };
    },
    useBalance: () => ({
      data: wagmiState.isConnected
        ? { value: wagmiState.nativeBalanceWei, decimals: 18, symbol: 'HYPE' }
        : undefined,
      refetch: vi.fn().mockResolvedValue({ data: { value: wagmiState.nativeBalanceWei } }),
    }),
    usePublicClient: () => ({
      call: wagmiState.publicClientCall,
      simulateContract: wagmiState.simulateContract,
      estimateGas: wagmiState.estimateGas,
      getTransactionReceipt: wagmiState.getTransactionReceipt,
    }),
    useReadContract: (config: { functionName?: string; query?: { refetchInterval?: unknown } }) => {
      wagmiState.readContractConfigs.push(config);
      if (config.functionName === 'balanceOf') {
        return {
          data: wagmiState.tokenBalanceWei,
          refetch: vi.fn().mockResolvedValue({ data: wagmiState.tokenBalanceWei }),
        };
      }
      if (config.functionName === 'allowance') {
        return {
          data: wagmiState.allowanceWei,
          refetch: vi.fn().mockResolvedValue({ data: wagmiState.allowanceWei }),
        };
      }
      return { data: undefined, refetch: vi.fn() };
    },
    useReadContracts: () => ({ data: undefined, isPending: false, refetch: vi.fn() }),
    useWriteContract: () => {
      const idx = writeHookIndex++;
      if (idx % 2 === 0) {
        return {
          writeContractAsync: wagmiState.writeApproveAsync,
          data: undefined,
          isPending: false,
          reset: vi.fn(),
        };
      }
      return {
        writeContractAsync: wagmiState.writeSwapAsync,
        data: undefined,
        isPending: false,
        reset: vi.fn(),
      };
    },
    useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
    useWaitForTransactionReceipt: () => ({
      data: undefined,
      isLoading: false,
      isSuccess: false,
      isError: false,
      error: null,
    }),
    useConnect: () => ({ connectors: [], connectAsync: vi.fn(), isPending: false, error: null }),
    useDisconnect: () => ({ disconnect: vi.fn() }),
  };
});

const ENV_KEYS = [
  'NEXT_PUBLIC_APP_LIVE',
  'NEXT_PUBLIC_API_URL',
  'NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS',
  'NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS',
  'NEXT_PUBLIC_ZAP_ROUTER_ADDRESS',
  'NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS',
  'NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS',
  'NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS',
  'NEXT_PUBLIC_DAILY_ARENA_ADDRESS',
  'NEXT_PUBLIC_POUR_LENS_ADDRESS',
] as const;

describe('Task 43: RPC rate-limit elimination, multicall batching, zero pre-sim, debounce, visibility & wallet receipts', () => {
  const envBackup = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      envBackup.set(k, process.env[k]);
    }
    process.env.NEXT_PUBLIC_APP_LIVE = 'true';
    process.env.NEXT_PUBLIC_API_URL = 'https://api.pourmarkets.xyz';
    process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = V5_LAUNCH_FACTORY;
    process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = V5_LAUNCH_HOOK;
    process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = V5_ZAP_ROUTER;
    process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = V5_DIVIDEND_VAULT;
    process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = V5_SOCIAL_VAULT;
    process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = V5_REFERRAL_VAULT;
    process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = V5_DAILY_ARENA;
    process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = V5_POUR_LENS;

    writeHookIndex = 0;
    wagmiState.address = TRADER_ADDR;
    wagmiState.isConnected = true;
    wagmiState.chainId = 99901;
    wagmiState.connectorProviderRequest = undefined;
    wagmiState.nativeBalanceWei = parseEther('5');
    wagmiState.tokenBalanceWei = parseEther('1000000');
    wagmiState.allowanceWei = 0n;
    wagmiState.writeApproveAsync.mockReset().mockResolvedValue(`0x${'aa'.repeat(32)}`);
    wagmiState.writeSwapAsync.mockReset().mockResolvedValue(`0x${'bb'.repeat(32)}`);
    wagmiState.publicClientCall.mockReset().mockResolvedValue({
      data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('11800000')]),
    });
    wagmiState.simulateContract.mockReset();
    wagmiState.estimateGas.mockReset();
    wagmiState.getTransactionReceipt.mockReset();
    wagmiState.useBlockNumberCalls = 0;
    wagmiState.readContractConfigs = [];
    resetSharedPublicClientsForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const [k, v] of envBackup.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    envBackup.clear();
  });

  it('collapses parallel readContract calls into one Multicall3 eth_call (no JSON-RPC HTTP batch) and mounts zero global block watcher', async () => {
    const rpcRequests: Array<{ body: unknown }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        id: number;
        method: string;
        params: [{ to?: string; data?: Hex }];
      };
      rpcRequests.push({ body: parsed });

      expect(Array.isArray(parsed)).toBe(false);
      expect(parsed.method).toBe('eth_call');
      const callObj = parsed.params[0]!;
      expect(getAddress(callObj.to!)).toBe(ELYSIUM_ADDRESSES.Multicall3);

      const decoded = decodeFunctionData({
        abi: MULTICALL3_ABI,
        data: callObj.data!,
      });
      expect(decoded.functionName).toBe('aggregate3');
      const calls = decoded.args[0];
      expect(calls).toHaveLength(3);

      const returnData = encodeFunctionResult({
        abi: MULTICALL3_ABI,
        functionName: 'aggregate3',
        result: [
          {
            success: true,
            returnData: encodeFunctionResult({ abi: ERC20_ABI, functionName: 'name', result: 'Rate Shield' }),
          },
          {
            success: true,
            returnData: encodeFunctionResult({ abi: ERC20_ABI, functionName: 'symbol', result: 'SHLD' }),
          },
          {
            success: true,
            returnData: encodeFunctionResult({
              abi: ERC20_ABI,
              functionName: 'balanceOf',
              result: parseEther('42'),
            }),
          },
        ],
      });

      return Promise.resolve(
        new Response(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: returnData }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });

    const client1 = getSharedPublicClient(ELYSIUM_MAINNET.id, getWebConfig());
    const client2 = getSharedPublicClient(ELYSIUM_MAINNET.id, getWebConfig());
    expect(client1).toBe(client2);

    const [name, symbol, balance] = await Promise.all([
      client1.readContract({ address: TOKEN_ADDR, abi: ERC20_ABI, functionName: 'name' }),
      client1.readContract({ address: TOKEN_ADDR, abi: ERC20_ABI, functionName: 'symbol' }),
      client1.readContract({
        address: TOKEN_ADDR,
        abi: ERC20_ABI,
        functionName: 'balanceOf',
        args: [TRADER_ADDR],
      }),
    ]);

    expect(name).toBe('Rate Shield');
    expect(symbol).toBe('SHLD');
    expect(balance).toBe(parseEther('42'));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(rpcRequests).toHaveLength(1);

    // Wagmi config uses >= 6s polling and Multicall3 batching
    const wagmiCfg = createWagmiConfig(getWebConfig());
    expect(WEB_POLLING_INTERVAL_MS).toBeGreaterThanOrEqual(6_000);
    expect(WEB_MULTICALL_BATCH).toEqual({ batchSize: 1024, wait: 32 });
    expect(wagmiCfg.chains[0]?.contracts?.multicall3?.address).toBe(ELYSIUM_ADDRESSES.Multicall3);

    // Root <Providers> does NOT mount any global useBlockNumber watcher
    render(
      <Providers queryClient={new QueryClient()}>
        <div>hello</div>
      </Providers>,
    );
    expect(wagmiState.useBlockNumberCalls).toBe(0);
  });

  it('sends buy, approve, and sell directly through wallet writeContract without public-RPC simulateContract or estimateGas', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <Providers queryClient={qc}>
        <ZapTradePanel
          token={SAMPLE_TOKEN}
          livePrice={{ priceUsd: 66.8, asOf: 1_790_000_000, ageSeconds: 1, isFresh: true }}
        />
      </Providers>,
    );

    const buyBtn = screen.getByRole('button', { name: 'Buy $SHLD' });
    await waitFor(() => {
      expect(buyBtn).toBeEnabled();
    });
    // Only 1 eth_call for the initial 0.5 HYPE quote (no second spot-probe call!)
    expect(wagmiState.publicClientCall).toHaveBeenCalledTimes(1);

    fireEvent.click(buyBtn);
    await waitFor(() => {
      expect(wagmiState.writeSwapAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: V5_ZAP_ROUTER,
          functionName: 'buyExactHype',
          value: parseEther('0.5'),
        }),
      );
    });
    expect(wagmiState.simulateContract).not.toHaveBeenCalled();
    expect(wagmiState.estimateGas).not.toHaveBeenCalled();
    // Still only 1 eth_call total — zero extra pre-submit simulation call on click
    expect(wagmiState.publicClientCall).toHaveBeenCalledTimes(1);

    // Switch to Sell -> Approve sends without simulateContract or estimateGas
    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
    fireEvent.change(screen.getByLabelText('You sell ($SHLD)'), { target: { value: '1000' } });
    const approveBtn = await screen.findByRole('button', { name: 'Approve $SHLD' });
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(wagmiState.writeApproveAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: TOKEN_ADDR,
          functionName: 'approve',
          args: [V5_ZAP_ROUTER, parseEther('1000')],
        }),
      );
    });
    expect(wagmiState.simulateContract).not.toHaveBeenCalled();
    expect(wagmiState.estimateGas).not.toHaveBeenCalled();

    // Once approved, Sell sends directly without simulateContract or estimateGas
    wagmiState.allowanceWei = parseEther('5000');
    wagmiState.writeSwapAsync.mockClear();
    rerender(
      <Providers queryClient={qc}>
        <ZapTradePanel
          token={SAMPLE_TOKEN}
          livePrice={{ priceUsd: 66.8, asOf: 1_790_000_000, ageSeconds: 1, isFresh: true }}
        />
      </Providers>,
    );
    const sellBtn = await screen.findByRole('button', { name: 'Sell $SHLD' });
    await waitFor(() => {
      expect(sellBtn).toBeEnabled();
    });
    const callsBeforeSellClick = wagmiState.publicClientCall.mock.calls.length;
    fireEvent.click(sellBtn);
    await waitFor(() => {
      expect(wagmiState.writeSwapAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address: V5_ZAP_ROUTER,
          functionName: 'sellExactMeme',
        }),
      );
    });
    expect(wagmiState.simulateContract).not.toHaveBeenCalled();
    expect(wagmiState.estimateGas).not.toHaveBeenCalled();
    expect(wagmiState.publicClientCall).toHaveBeenCalledTimes(callsBeforeSellClick);
  });

  it('debounces typed buy amounts by 250 ms and fires exactly one eth_call for the final amount', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={qc}>
        <ZapTradePanel
          token={SAMPLE_TOKEN}
          livePrice={{ priceUsd: 66.8, asOf: 1_790_000_000, ageSeconds: 1, isFresh: true }}
        />
      </Providers>,
    );

    // Flush initial default 0.5 HYPE quote
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    wagmiState.publicClientCall.mockClear();

    const input = screen.getByLabelText('You pay (HYPE)');
    fireEvent.change(input, { target: { value: '0.1' } });
    act(() => {
      vi.advanceTimersByTime(80);
    });
    fireEvent.change(input, { target: { value: '0.15' } });
    act(() => {
      vi.advanceTimersByTime(80);
    });
    fireEvent.change(input, { target: { value: '0.25' } });

    // Before 250ms debounce elapses -> zero quote calls
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(wagmiState.publicClientCall).toHaveBeenCalledTimes(0);

    // After 250ms debounce -> exactly ONE eth_call for 0.25 HYPE
    await act(async () => {
      vi.advanceTimersByTime(60);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(wagmiState.publicClientCall).toHaveBeenCalledTimes(1);
    expect(wagmiState.publicClientCall.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ value: parseEther('0.25') }),
    );
  });

  it('maps HTTP 429, -32005, -32017, and raw rate-limited revert wrappers to the plain busy message', () => {
    const rawViemRateLimit = Object.assign(
      new Error('The contract function "buyExactHype" reverted with the following reason:\nRequest is being rate limited.'),
      {
        shortMessage:
          'The contract function "buyExactHype" reverted with the following reason:\nRequest is being rate limited.',
      },
    );
    expect(isRateLimitError(rawViemRateLimit)).toBe(true);
    expect(formatWalletError(rawViemRateLimit, 'Fallback')).toBe(RATE_LIMIT_ERROR_MESSAGE);
    expect(formatWalletError(rawViemRateLimit, 'Fallback')).not.toMatch(/reverted/i);

    expect(formatWalletError({ status: 429, message: 'HTTP 429' }, 'Fallback')).toBe(
      RATE_LIMIT_ERROR_MESSAGE,
    );
    expect(formatWalletError({ cause: { code: -32005, message: 'limit' } }, 'Fallback')).toBe(
      RATE_LIMIT_ERROR_MESSAGE,
    );
    expect(formatWalletError({ cause: { code: -32017, message: 'range limit' } }, 'Fallback')).toBe(
      RATE_LIMIT_ERROR_MESSAGE,
    );
  });

  it('pauses polling when the browser tab becomes hidden and resumes when visible', () => {
    let visibility: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });

    function VisibilityProbe() {
      const visible = useDocumentVisible();
      return <span data-testid="tab-vis">{visible ? 'visible' : 'hidden'}</span>;
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Providers queryClient={qc}>
        <VisibilityProbe />
        <ZapTradePanel token={SAMPLE_TOKEN} />
      </Providers>,
    );

    expect(screen.getByTestId('tab-vis')).toHaveTextContent('visible');
    const balCfgVisible = wagmiState.readContractConfigs
      .filter((c) => c.functionName === 'balanceOf')
      .at(-1);
    expect(balCfgVisible?.query?.refetchInterval).toBe(20_000);

    // Hide browser tab -> visibility hook updates and all wallet read refetchIntervals become false
    act(() => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(screen.getByTestId('tab-vis')).toHaveTextContent('hidden');
    const balCfgHidden = wagmiState.readContractConfigs
      .filter((c) => c.functionName === 'balanceOf')
      .at(-1);
    expect(balCfgHidden?.query?.refetchInterval).toBe(false);
  });

  it('polls transaction receipts via wallet provider first and falls back to publicClient when provider fails', async () => {
    const txHash = `0x${'ef'.repeat(32)}` as Hex;
    const providerRequest = vi.fn().mockResolvedValue({
      transactionHash: txHash,
      status: '0x1',
      blockNumber: '0x10',
      logs: [],
    });
    wagmiState.connectorProviderRequest = providerRequest;

    function ReceiptProbe({ hash }: { readonly hash?: Hex }) {
      const res = useWalletFirstReceipt({ hash, pollIntervalMs: 20, timeoutMs: 500 });
      return (
        <span data-testid="receipt-state">
          {res.isSuccess ? `ok:${res.data?.status}` : res.isLoading ? 'pending' : 'idle'}
        </span>
      );
    }

    const { unmount } = render(<ReceiptProbe hash={txHash} />);
    await waitFor(() => {
      expect(screen.getByTestId('receipt-state')).toHaveTextContent('ok:success');
    });
    expect(providerRequest).toHaveBeenCalledWith({
      method: 'eth_getTransactionReceipt',
      params: [txHash],
    });
    expect(wagmiState.getTransactionReceipt).not.toHaveBeenCalled();
    unmount();

    // When wallet provider rejects, falls back to publicClient.getTransactionReceipt
    wagmiState.connectorProviderRequest = vi.fn().mockRejectedValue(new Error('provider offline'));
    wagmiState.getTransactionReceipt.mockResolvedValue({
      transactionHash: txHash,
      status: 'success',
      blockNumber: 16n,
      logs: [],
    });
    render(<ReceiptProbe hash={txHash} />);
    await waitFor(() => {
      expect(screen.getByTestId('receipt-state')).toHaveTextContent('ok:success');
    });
    expect(wagmiState.getTransactionReceipt).toHaveBeenCalledWith({ hash: txHash });
  });
});
