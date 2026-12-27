import { ELYSIUM_ADDRESSES, type UnclaimedXVault } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement, useCallback, useState } from 'react';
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
import { XClaimModal } from '@/components/claim/XClaimModal';
import { FeesSection } from '@/components/home/FeesSection';
import { HomeArenaSection } from '@/components/home/HomeArenaSection';
import { TokenCard } from '@/components/home/TokenCard';
import { PortfolioView } from '@/components/portfolio/PortfolioView';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { useWalletFirstReceipt } from '@/hooks/useWalletFirstReceipt';
import * as webConfigModule from '@/lib/config';
import type { PourLensAccountPortfolio } from '@/lib/lens';
import type { LiveHypeUsdStatus } from '@/lib/pool';
import type { TokenSummary } from '@/lib/schemas';

const wagmiMock = vi.hoisted(() => ({
  address: '0x8888000000000000000000000000000000000001' as Address | undefined,
  isConnected: true,
  chainId: 99901,
  connectorProviderRequest: null as
    | ((args: { readonly method: string; readonly params?: readonly unknown[] }) => Promise<unknown>)
    | null,
  getTransactionReceipt: vi.fn(),
  publicClientCall: vi.fn(),
  balanceWei: 0n as bigint | undefined,
  allowanceWei: 0n as bigint | undefined,
  portfolioData: undefined as PourLensAccountPortfolio | undefined,
  readContractsData: undefined as
    | readonly { readonly status: 'success' | 'failure'; readonly result?: unknown }[]
    | undefined,
  refetchBalance: vi.fn().mockResolvedValue({ data: 0n }),
  refetchAllowance: vi.fn().mockResolvedValue({ data: 0n }),
  writeContractAsync: vi.fn(),
  receiptByHash: new Map<
    string,
    {
      data?: { status: 'success' | 'reverted' };
      isLoading: boolean;
      isSuccess: boolean;
      isError?: boolean;
      error?: Error | null;
    }
  >(),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiMock.address,
      isConnected: wagmiMock.isConnected,
      chainId: wagmiMock.chainId,
      connector: wagmiMock.connectorProviderRequest
        ? {
            id: 'mock-wallet',
            name: 'Mock Wallet',
            getProvider: () =>
              Promise.resolve({
                request: wagmiMock.connectorProviderRequest!,
              }),
          }
        : undefined,
    }),
    useBalance: () => ({ data: { value: parseEther('10') }, refetch: vi.fn() }),
    useChainId: () => wagmiMock.chainId,
    usePublicClient: () => ({
      call: wagmiMock.publicClientCall,
      getTransactionReceipt: wagmiMock.getTransactionReceipt,
    }),
    useReadContract: (config?: { functionName?: string; query?: { enabled?: boolean } }) => {
      if (config?.query?.enabled === false) {
        return { data: undefined, isLoading: false, refetch: vi.fn() };
      }
      if (config?.functionName === 'balanceOf') {
        return { data: wagmiMock.balanceWei, isLoading: false, refetch: wagmiMock.refetchBalance };
      }
      if (config?.functionName === 'allowance') {
        return {
          data: wagmiMock.allowanceWei,
          isLoading: false,
          refetch: wagmiMock.refetchAllowance,
        };
      }
      if (config?.functionName === 'getAccountPortfolio') {
        return { data: wagmiMock.portfolioData, isLoading: false, refetch: vi.fn() };
      }
      return { data: undefined, isLoading: false, refetch: vi.fn() };
    },
    useReadContracts: () => ({ data: wagmiMock.readContractsData, isLoading: false, refetch: vi.fn() }),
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
      const reset = useCallback(() => setData(undefined), []);
      return { writeContractAsync, data, isPending, error: null, reset };
    },
    useWaitForTransactionReceipt: ({ hash }: { hash?: Hex }) => {
      if (!hash) {
        return { data: undefined, isLoading: false, isSuccess: false, isError: false, error: null };
      }
      const match = wagmiMock.receiptByHash.get(hash);
      return {
        data: match?.data,
        isLoading: match?.isLoading ?? false,
        isSuccess: match?.isSuccess ?? false,
        isError: match?.isError ?? false,
        error: match?.error ?? null,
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
  'NEXT_PUBLIC_POUR_DEPLOYMENTS_JSON',
] as const;

let envBackup = new Map<string, string | undefined>();
const originalMatchMedia = window.matchMedia;
const originalFetch = globalThis.fetch;

function renderWithQueryClient(ui: ReactElement, queryClient?: QueryClient) {
  const qc =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return { qc, ...render(<Providers queryClient={qc}>{ui}</Providers>) };
}

const SAMPLE_KNTQ_TOKEN: TokenSummary = {
  address: getAddress('0x200000000000000000000000000000000000901d'),
  poolId: `0x${'22'.repeat(32)}`,
  name: 'Pour Protocol',
  symbol: 'POUR',
  creator: getAddress('0x8888000000000000000000000000000000000001'),
  quoteAsset: getAddress(ELYSIUM_ADDRESSES.KNTQ),
  vaultMode: 5,
  dividendRewardAsset: getAddress(ELYSIUM_ADDRESSES.KNTQ),
  xHandleHash: zeroHash,
  xHandle: null,
  isCto: false,
  ctoOriginAddress: null,
  totalFeeBps: 200,
  feeLocked: false,
  antiSniperEnabled: false,
  launchedAt: 1_790_000_000,
  priceUsd: '1.0',
  marketCapUsd: '1000000',
  volume24hUsd: '50000',
  totalDividendsUsd: '1200',
  imageUrl: null,
};

beforeEach(() => {
  envBackup = new Map(CONTRACT_ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.NEXT_PUBLIC_APP_LIVE = 'true';
  process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
  process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
  process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
  process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
  process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
  process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
  process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
  process.env.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS = '0x1111000000000000000000000000000000000008';
  process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000009';

  wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
  wagmiMock.isConnected = true;
  wagmiMock.chainId = 99901;
  wagmiMock.connectorProviderRequest = null;
  wagmiMock.getTransactionReceipt.mockReset();
  wagmiMock.publicClientCall.mockReset();
  wagmiMock.balanceWei = 0n;
  wagmiMock.allowanceWei = 0n;
  wagmiMock.portfolioData = undefined;
  wagmiMock.readContractsData = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.receiptByHash.clear();
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  globalThis.fetch = originalFetch;
  for (const [k, v] of envBackup.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('Pre-TGE Audit Hardening — useWalletFirstReceipt', () => {
  function ReceiptProbe({ hash, timeoutMs = 500 }: { readonly hash?: Hex; readonly timeoutMs?: number }) {
    const res = useWalletFirstReceipt({ hash, pollIntervalMs: 10, timeoutMs });
    return (
      <div>
        <span data-testid="receipt-success">{String(res.isSuccess)}</span>
        <span data-testid="receipt-error">{String(res.isError)}</span>
        <span data-testid="receipt-loading">{String(res.isLoading)}</span>
        <span data-testid="receipt-status">{res.data?.status ?? 'none'}</span>
        <span data-testid="receipt-msg">{res.error?.message ?? ''}</span>
      </div>
    );
  }

  it('marks reverted receipts as isError: true and isSuccess: false', async () => {
    const txHash = `0x${'ab'.repeat(32)}` as Hex;
    wagmiMock.connectorProviderRequest = vi.fn().mockResolvedValue({
      transactionHash: txHash,
      status: '0x0',
      blockNumber: '0x10',
      logs: [],
    });

    render(<ReceiptProbe hash={txHash} />);

    await waitFor(() => {
      expect(screen.getByTestId('receipt-error')).toHaveTextContent('true');
    });
    expect(screen.getByTestId('receipt-success')).toHaveTextContent('false');
    expect(screen.getByTestId('receipt-loading')).toHaveTextContent('false');
    expect(screen.getByTestId('receipt-status')).toHaveTextContent('reverted');
    expect(screen.getByTestId('receipt-msg')).toHaveTextContent('Transaction reverted on-chain.');
  });

  it('falls back to publicClient.getTransactionReceipt after 2 empty wallet receipt polls', async () => {
    const txHash = `0x${'cd'.repeat(32)}` as Hex;
    const walletRequest = vi.fn().mockResolvedValue(null);
    wagmiMock.connectorProviderRequest = walletRequest;
    wagmiMock.getTransactionReceipt.mockResolvedValue({
      transactionHash: txHash,
      status: 'success',
      blockNumber: 42n,
      logs: [],
    });

    render(<ReceiptProbe hash={txHash} />);

    await waitFor(() => {
      expect(screen.getByTestId('receipt-success')).toHaveTextContent('true');
    });
    // Attempts 0 and 1 only poll wallet provider; attempt 2 falls back to publicClient.
    expect(walletRequest).toHaveBeenCalledTimes(3);
    expect(wagmiMock.getTransactionReceipt).toHaveBeenCalledTimes(1);
    expect(wagmiMock.getTransactionReceipt).toHaveBeenCalledWith({ hash: txHash });
    expect(screen.getByTestId('receipt-error')).toHaveTextContent('false');
  });

  it('surfaces a clear error message when polling times out', async () => {
    const txHash = `0x${'ef'.repeat(32)}` as Hex;
    wagmiMock.connectorProviderRequest = vi.fn().mockResolvedValue(null);
    wagmiMock.getTransactionReceipt.mockResolvedValue(null);

    render(<ReceiptProbe hash={txHash} timeoutMs={35} />);

    await waitFor(() => {
      expect(screen.getByTestId('receipt-error')).toHaveTextContent('true');
    });
    expect(screen.getByTestId('receipt-success')).toHaveTextContent('false');
    expect(screen.getByTestId('receipt-msg')).toHaveTextContent(
      'Transaction still pending or replaced in wallet. Check your wallet activity.',
    );
  });
});

describe('Pre-TGE Audit Hardening — ZapTradePanel', () => {
  it('does not deadlock sell quoting when switching tabs while a prior buy confirms', async () => {
    const buyHash = `0x${'12'.repeat(32)}` as Hex;
    const sellBalance = parseEther('1000');
    wagmiMock.balanceWei = sellBalance;
    wagmiMock.allowanceWei = sellBalance;
    wagmiMock.publicClientCall.mockResolvedValue({
      data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('5')]),
    });
    wagmiMock.writeContractAsync.mockResolvedValueOnce(buyHash);
    let resolveBuyReceipt: ((value: unknown) => void) | null = null;
    wagmiMock.getTransactionReceipt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBuyReceipt = resolve;
        }),
    );

    renderWithQueryClient(
      <ZapTradePanel token={{ ...SAMPLE_KNTQ_TOKEN, quoteAsset: zeroAddress }} />,
    );

    fireEvent.change(screen.getByLabelText('You pay (HYPE)'), { target: { value: '1' } });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy $POUR' })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Buy $POUR' }));
    await waitFor(() => {
      expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(resolveBuyReceipt).not.toBeNull();
    });

    // Switch to Sell and enter a sell amount while Buy tx is still confirming
    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
    fireEvent.change(screen.getByLabelText('You sell ($POUR)'), { target: { value: '100' } });
    await waitFor(() => {
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/5 HYPE/i);
    });

    // Prior Buy confirms -> must NOT reset debouncedWei to 0n while on Sell side
    resolveBuyReceipt!({
      transactionHash: buyHash,
      status: 'success',
      blockNumber: 10n,
      logs: [],
    });

    await waitFor(() => {
      expect(screen.getByText('Swap confirmed!')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/5 HYPE/i);
    });
    expect(screen.getByTestId('zap-estimated-out')).not.toHaveTextContent(/Quoting/i);
  });

  it('computes KNTQ keep-quote sell price impact and shows high-impact warning when >5%', async () => {
    const balance = parseEther('1000');
    wagmiMock.balanceWei = balance;
    wagmiMock.allowanceWei = balance;
    // Selling 100 POUR ($100 at priceUsd=1.0) returning 40 KNTQ ($80 at KNTQ=$2.0 -> 20% gross impact, ~18% net of 2% fee)
    wagmiMock.publicClientCall.mockResolvedValue({
      data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('40')]),
    });

    const livePrice: LiveHypeUsdStatus = {
      priceUsd: 40,
      asOf: 1_790_000_000,
      ageSeconds: 5,
      isFresh: true,
      quoteUsdPrices: {
        [ELYSIUM_ADDRESSES.KNTQ.toLowerCase()]: '2.0',
      },
    };

    renderWithQueryClient(<ZapTradePanel token={SAMPLE_KNTQ_TOKEN} livePrice={livePrice} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Sell' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Keep Quote Asset' }));
    fireEvent.change(screen.getByLabelText('You sell ($POUR)'), { target: { value: '100' } });

    await waitFor(() => {
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/40 KNTQ/i);
    });
    expect(screen.getByTestId('zap-price-impact')).toHaveTextContent(/18\.37%/);
    expect(screen.getByText(/High price impact/i)).toBeInTheDocument();
  });

  it('renders a red alert banner when a swap transaction reverts on-chain', async () => {
    const swapHash = `0x${'34'.repeat(32)}` as Hex;
    wagmiMock.publicClientCall.mockResolvedValue({
      data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('10')]),
    });
    wagmiMock.writeContractAsync.mockResolvedValueOnce(swapHash);
    wagmiMock.getTransactionReceipt.mockResolvedValue({
      transactionHash: swapHash,
      status: 'reverted',
      blockNumber: 10n,
      logs: [],
    });

    renderWithQueryClient(
      <ZapTradePanel token={{ ...SAMPLE_KNTQ_TOKEN, quoteAsset: zeroAddress }} />,
    );
    fireEvent.change(screen.getByLabelText('You pay (HYPE)'), { target: { value: '1' } });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Buy $POUR' })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buy $POUR' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Transaction reverted on-chain.');
    });
    expect(screen.queryByText('Swap confirmed!')).not.toBeInTheDocument();
    expect(screen.queryByText('Swap pending...')).not.toBeInTheDocument();
  });
});

describe('Pre-TGE Audit Hardening — TokenCard, FeesSection & HomeArenaSection', () => {
  it('renders KNTQ reward badge on Mode 5 POUR Split TokenCard instead of HYPE', () => {
    const { unmount } = render(<TokenCard token={SAMPLE_KNTQ_TOKEN} />);
    expect(screen.getByText('POUR Split')).toBeInTheDocument();
    expect(screen.getByText('KNTQ')).toBeInTheDocument();
    expect(screen.queryByText('HYPE')).not.toBeInTheDocument();
    unmount();

    // Falls back to quoteAsset (KNTQ) if dividendRewardAsset is zeroAddress
    render(<TokenCard token={{ ...SAMPLE_KNTQ_TOKEN, dividendRewardAsset: zeroAddress }} />);
    expect(screen.getByText('KNTQ')).toBeInTheDocument();
    expect(screen.queryByText('HYPE')).not.toBeInTheDocument();
  });

  it('displays accurate all-pair Daily Arena copy in FeesSection and HomeArenaSection with small-pot precision', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { unmount } = render(<FeesSection />);
    expect(
      screen.getByText(/All pairs feed the Daily Arena pot \(non-HYPE pairs convert to HYPE on-chain\)\./i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/routes into \$POUR buyback and burn instead/i),
    ).not.toBeInTheDocument();
    unmount();

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(pourQueryKeys.arena(), {
      data: {
        epoch: 20450,
        epochStart: 1_790_000_000,
        epochEnd: 1_790_086_400,
        challengeWindowEnd: 1_790_087_300,
        potHype: '700000000000000', // 0.0007 HYPE
        potUsd: '0.03',
        finalized: false,
        leadingToken: null,
        tokens: [],
        referrers: [],
      },
      isPreview: false,
    });
    qc.setQueryData(pourQueryKeys.stats(), {
      data: {
        dailyPotHype: '700000000000000',
        dailyPotUsd: '0.03',
        totalUnclaimedXUsd: '0',
        totalDividendsPaidUsd: '0',
        totalPourBurned: '0',
        totalLaunches: 1,
        totalVolume24hUsd: '10',
        hypeUsdPrice: '40',
        hypeUsdAsOf: 1_790_000_000,
        freshnessState: 'live',
        indexedBlock: 100,
      },
      isPreview: false,
    });

    renderWithQueryClient(<HomeArenaSection />, qc);
    expect(screen.getByText(/the top token and the day's top 5 referrers/i)).toBeInTheDocument();
    expect(screen.queryByText(/the top HYPE token/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('home-arena-pot')).toHaveTextContent(/0\.0007\s*HYPE/);
  });
});

describe('Pre-TGE Audit Hardening — PortfolioView & XClaimModal', () => {
  it('blocks claims with a clear error when the target claim contract is zeroAddress', async () => {
    const baseConfig = webConfigModule.getWebConfig();
    const zeroRefContracts = { ...baseConfig.contracts, referralVault: zeroAddress };
    const configSpy = vi.spyOn(webConfigModule, 'getWebConfig').mockReturnValue({
      ...baseConfig,
      contractsConfigured: true,
      contracts: zeroRefContracts,
      deployments: baseConfig.deployments.map((dep) => ({
        ...dep,
        contracts: zeroRefContracts,
      })),
    });

    try {
      wagmiMock.portfolioData = {
        account: wagmiMock.address!,
        nativeBalance: parseEther('1'),
        arenaClaimablePrize: 0n,
        tokenPositions: [],
        assetClaims: [
          {
            asset: zeroAddress,
            referralClaimable: parseEther('0.5'),
            pendingDeferredReferral: 0n,
            teamClaimable: 0n,
          },
        ],
      };

      renderWithQueryClient(<PortfolioView />);

      const claimBtn = await screen.findByRole('button', { name: 'Claim Referrals' });
      expect(claimBtn).toBeEnabled();
      fireEvent.click(claimBtn);

      await waitFor(() => {
        expect(
          screen.getByText('Claim contract is not configured for this deployment.'),
        ).toBeInTheDocument();
      });
      expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
    } finally {
      configSpy.mockRestore();
    }
  });

  it('preserves X attestation when switching to a vault with a matching handleHash and clears on mismatch', async () => {
    process.env.NEXT_PUBLIC_API_URL = 'https://api.example.test';
    const handleHashA = `0x${'aa'.repeat(32)}` as Hex;
    const handleHashB = `0x${'bb'.repeat(32)}` as Hex;
    const tokenA = getAddress('0x100000000000000000000000000000000000901d');
    const tokenB = getAddress('0x200000000000000000000000000000000000901d');

    const vaultWrong: UnclaimedXVault = {
      handleHash: handleHashB,
      xHandle: 'other',
      token: tokenA,
      tokenSymbol: 'ONE',
      quoteAsset: zeroAddress,
      unclaimedAmount: parseEther('1').toString(),
      unclaimedUsd: '40',
      firstAccruedAt: 1_790_000_000,
      expiresAt: 1_900_000_000,
      expired: false,
      boundWallet: null,
      boundXUserId: null,
    };
    const vaultMatching: UnclaimedXVault = {
      ...vaultWrong,
      handleHash: handleHashA,
      xHandle: 'alice',
      token: tokenA,
    };
    const vaultDifferent: UnclaimedXVault = {
      ...vaultWrong,
      handleHash: handleHashB,
      xHandle: 'bob',
      token: tokenB,
    };

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          handle: 'alice',
          handleHash: handleHashA,
          xUserId: '12345',
          recipient: wagmiMock.address,
          token: tokenA,
          quoteAsset: zeroAddress,
          nonce: '1',
          deadline: 1_999_999_999,
          signature: `0x${'cc'.repeat(65)}`,
          typedData: {
            domain: {},
            types: {},
            primaryType: 'ClaimAttestation',
            message: {
              token: tokenA,
              handleHash: handleHashA,
              xUserId: '12345',
              quoteAsset: zeroAddress,
              recipient: wagmiMock.address,
              nonce: '1',
              deadline: '1999999999',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as typeof fetch;

    const onSelectVaultByHandleHash = vi.fn();
    const { rerender, qc } = renderWithQueryClient(
      <XClaimModal
        open
        vault={vaultWrong}
        oauthCallback={{ code: 'code-1', state: 'state-1', expectedRecipient: wagmiMock.address }}
        onSelectVaultByHandleHash={onSelectVaultByHandleHash}
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(onSelectVaultByHandleHash).toHaveBeenCalledWith(handleHashA);
    });

    // Switch to the matching vault -> attestation MUST be preserved!
    rerender(
      <Providers queryClient={qc}>
        <XClaimModal open vault={vaultMatching} onClose={() => {}} />
      </Providers>,
    );
    expect(screen.getByText('Verified @alice')).toBeInTheDocument();

    // Switch to a different handleHash vault -> attestation MUST be cleared
    rerender(
      <Providers queryClient={qc}>
        <XClaimModal open vault={vaultDifferent} onClose={() => {}} />
      </Providers>,
    );
    expect(screen.queryByText('Verified @alice')).not.toBeInTheDocument();
  });
});
