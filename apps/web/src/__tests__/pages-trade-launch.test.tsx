import { QueryClient } from '@tanstack/react-query';
import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { renderToString } from 'react-dom/server';
import { type Address, encodeAbiParameters, getAddress, parseEther, zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import CtoPage from '@/app/cto/page';
import LaunchPage from '@/app/launch/page';
import TokenDetailPage from '@/app/token/[address]/page';
import {
  type SelectedVanitySalt,
  VanitySaltCard,
} from '@/components/launch/VanitySaltCard';
import { VaultModeSelector } from '@/components/launch/VaultModeSelector';
import { LaunchForm } from '@/components/launch/LaunchForm';
import { CandleChart } from '@/components/token/CandleChart';
import { ClaimableDividendBox } from '@/components/token/ClaimableDividendBox';
import { ReferralShareBox } from '@/components/token/ReferralShareBox';
import { TradeAndDividendFeed } from '@/components/token/TradeAndDividendFeed';
import { XBeneficiaryCard } from '@/components/token/XBeneficiaryCard';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import type { TeamSplitRowInput, VaultModeId } from '@/lib/launch';
import { createLaunchAvailabilityMulticallMock } from './fixtures/launchMulticall';
import { installFixtureApiMock } from './fixtures/mockApi';
import {
  getPreviewTokenCandles,
  getPreviewTokenDetail,
  PREVIEW_TOKENS,
} from './fixtures/previewData';

const navigationMock = vi.hoisted(() => ({
  pathname: '/launch',
  search: '',
  push: vi.fn(),
  replace: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationMock.pathname,
  useRouter: () => ({
    push: navigationMock.push,
    replace: navigationMock.replace,
  }),
  useSearchParams: () => new URLSearchParams(navigationMock.search),
  notFound: () => navigationMock.notFound(),
}));

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  readContractData: undefined as unknown,
  readContractByFn: {} as Record<string, unknown>,
  readContractsHandler: undefined as
    | ((contracts: readonly { address?: Address; functionName?: string; args?: readonly unknown[] }[]) => unknown[])
    | undefined,
  writeContractAsync: vi.fn(),
  signMessageAsync: vi.fn(),
  txHash: undefined as `0x${string}` | undefined,
  txReceipt: undefined as unknown,
  txSuccess: false,
  isWritePending: false,
  isConfirming: false,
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
    useBalance: () => ({ data: undefined }),
    useChainId: () => wagmiMock.chainId,
    usePublicClient: () => ({ call: wagmiMock.publicClientCall }),
    useReadContract: (params?: { functionName?: string }) => ({
      data:
        params?.functionName && params.functionName in wagmiMock.readContractByFn
          ? wagmiMock.readContractByFn[params.functionName]
          : wagmiMock.readContractData,
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    }),
    useReadContracts: (params?: {
      contracts?: readonly { address?: Address; functionName?: string; args?: readonly unknown[] }[];
      query?: { enabled?: boolean };
    }) => ({
      data:
        params?.query?.enabled === false
          ? undefined
          : wagmiMock.readContractsHandler && params?.contracts
            ? wagmiMock.readContractsHandler(params.contracts)
            : undefined,
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    }),
    useWriteContract: () => ({
      writeContractAsync: wagmiMock.writeContractAsync,
      data: wagmiMock.txHash,
      isPending: wagmiMock.isWritePending,
      error: null,
      reset: vi.fn(),
    }),
    useWaitForTransactionReceipt: () => ({
      data: wagmiMock.txReceipt,
      isLoading: wagmiMock.isConfirming,
      isSuccess: wagmiMock.txSuccess,
    }),
    useSignMessage: () => ({
      signMessageAsync: wagmiMock.signMessageAsync,
      isPending: false,
    }),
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

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return render(<Providers queryClient={queryClient}>{ui}</Providers>);
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationMock.pathname = '/launch';
  navigationMock.search = '';
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.readContractData = undefined;
  wagmiMock.readContractByFn = {};
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.signMessageAsync.mockReset();
  wagmiMock.txHash = undefined;
  wagmiMock.txReceipt = undefined;
  wagmiMock.txSuccess = false;
  wagmiMock.isWritePending = false;
  wagmiMock.isConfirming = false;
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({
    data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('1000')]),
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('VanitySaltCard', () => {
  it('mines a local 0x...901d vanity salt preview and allows re-mining a fresh salt', async () => {
    const creator = getAddress('0x8888000000000000000000000000000000000001');
    function Harness() {
      const [salt, setSalt] = useState<SelectedVanitySalt | null>(null);
      return (
        <VanitySaltCard
          creator={creator}
          launchFactory={zeroAddress}
          memeTokenImpl={undefined}
          value={salt}
          onChange={setSalt}
        />
      );
    }

    renderWithProviders(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
        /^0x[0-9a-f]{36}901d$/,
      );
    });

    const firstAddr = screen.getByTestId('vanity-predicted-address').textContent;
    fireEvent.click(screen.getByRole('button', { name: /Roll new address/i }));

    await waitFor(() => {
      const secondAddr = screen.getByTestId('vanity-predicted-address').textContent;
      expect(secondAddr?.toLowerCase()).toMatch(/^0x[0-9a-f]{36}901d$/);
      expect(secondAddr).not.toBe(firstAddr);
    });
  });
});

describe('VaultModeSelector', () => {
  it('switches across modes 0-4, validates X handle and team split textarea, and hides mode 5', () => {
    function Harness() {
      const [mode, setMode] = useState<VaultModeId>(0);
      const [rewardAsset, setRewardAsset] = useState<Address>(ELYSIUM_ADDRESSES.UBTC);
      const [xHandle, setXHandle] = useState('');
      const [teamSplits, setTeamSplits] = useState<readonly TeamSplitRowInput[]>([
        { account: '0x1111111111111111111111111111111111111111', bps: '6000' },
        { account: '0x2222222222222222222222222222222222222222', bps: '3000' },
      ]);

      const enabledRewards = new Set<string>([
        ELYSIUM_ADDRESSES.UBTC.toLowerCase(),
        zeroAddress.toLowerCase(),
      ]);
      const payableRewards = new Set<string>([
        ELYSIUM_ADDRESSES.UBTC.toLowerCase(),
        zeroAddress.toLowerCase(),
      ]);

      return (
        <VaultModeSelector
          vaultMode={mode}
          onVaultModeChange={setMode}
          quoteAsset={ELYSIUM_ADDRESSES.UBTC}
          dividendRewardAsset={rewardAsset}
          onDividendRewardAssetChange={setRewardAsset}
          enabledRewardAddresses={enabledRewards}
          payableRewardAddresses={payableRewards}
          xHandle={xHandle}
          onXHandleChange={setXHandle}
          teamSplits={teamSplits}
          onTeamSplitsChange={setTeamSplits}
        />
      );
    }

    render(<Harness />);

    // Mode 0: Holder dividends picker with pair-scoped reward options
    expect(document.querySelector<HTMLInputElement>('input[name="mode"][value="0"]')?.checked).toBe(
      true,
    );
    expect(screen.getByText('same as pair')).toBeInTheDocument();
    expect(document.querySelector('input[name="mode"][value="5"]')).toBeNull();

    // Mode 1: X account vault
    fireEvent.click(document.querySelector<HTMLInputElement>('input[name="mode"][value="1"]')!);
    const handleInput = screen.getByLabelText(/X account that receives the fees/i);
    fireEvent.change(handleInput, { target: { value: '@PourMarkets' } });
    expect(screen.getByText(/Locked for @pourmarkets/i)).toBeInTheDocument();

    // Mode 2: Half and half shows both Pay holders in and X account input
    fireEvent.click(document.querySelector<HTMLInputElement>('input[name="mode"][value="2"]')!);
    expect(screen.getByLabelText(/X account that receives the fees/i)).toBeInTheDocument();
    expect(screen.getByText('Pay holders in')).toBeInTheDocument();

    // Mode 3: Buy back and burn hides dividend and X inputs
    fireEvent.click(document.querySelector<HTMLInputElement>('input[name="mode"][value="3"]')!);
    expect(screen.queryByText('Pay holders in')).not.toBeInTheDocument();

    // Mode 4: Team split textarea validates 100% sum rule
    fireEvent.click(document.querySelector<HTMLInputElement>('input[name="mode"][value="4"]')!);
    const teamInput = screen.getByLabelText(/Wallets and shares/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/100%/i);
    fireEvent.change(teamInput, {
      target: {
        value:
          '0x1111111111111111111111111111111111111111 60\n0x2222222222222222222222222222222222222222 40',
      },
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('LaunchForm (/launch single-page redesign)', () => {
  it('prefills ?cto=0x... provenance, updates live preview and fee splits, and renders vanity salt panel', async () => {
    const ctoOrigin = getAddress('0x7777000000000000000000000000000000000001');
    navigationMock.search = `cto=${ctoOrigin}`;

    renderWithProviders(<LaunchForm />);

    // Verified migration prefill + sticky preview
    expect(screen.getByText(/Migrated · 1\.2x Day-1 Boost/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Original token address/i)).toHaveValue(ctoOrigin);

    // Fill basics and watch sticky preview update live
    fireEvent.change(screen.getByLabelText(/^Name$/i), {
      target: { value: 'Aurelia Reserve' },
    });
    fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
      target: { value: 'AURE' },
    });
    expect(screen.getByText('Aurelia Reserve')).toBeInTheDocument();
    expect(screen.getByText('$AURE')).toBeInTheDocument();

    // Default 1% fee tier -> Every 100 HYPE traded pays 1 HYPE (0.60 creator)
    const splitBox = screen.getByTestId('launch-fee-split');
    expect(splitBox).toHaveTextContent('Every 100 HYPE traded pays 1 HYPE');
    expect(splitBox).toHaveTextContent('0.60');

    // Switch to 5% tier -> 4.60 to What's inside
    fireEvent.click(document.querySelector<HTMLInputElement>('input[name="fee"][value="5"]')!);
    expect(splitBox).toHaveTextContent('Every 100 HYPE traded pays 5 HYPE');
    expect(splitBox).toHaveTextContent('4.60');

    // Expand Vanity panel to inspect predicted 0x...901d address
    fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
    await waitFor(() => {
      expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
        /^0x[0-9a-f]{36}901d$/,
      );
    });

    // Disconnected CTA and 10% dev buy note
    expect(screen.getByRole('button', { name: 'Connect wallet to launch' })).toBeInTheDocument();
    expect(screen.getByText(/Capped at 10% of supply/i)).toBeInTheDocument();
  });

  it('renders /launch page cleanly inside Suspense with zero data: URIs', () => {
    const { container } = renderWithProviders(<LaunchPage />);
    expect(screen.getByRole('heading', { name: /^Launch a token$/i })).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('data:');
  });
});

describe('Verified migration page (/cto)', () => {
  it('rejects invalid EVM addresses, resolves live registry eligibility states, and links to /launch?cto=...', async () => {
    const { unmount } = renderWithProviders(<CtoPage />);

    fireEvent.click(screen.getByRole('tab', { name: 'Migrate a token' }));

    expect(
      screen.getByRole('heading', { name: /^Migrate a token$/i }),
    ).toBeInTheDocument();

    const unconfiguredInput = screen.getByLabelText(/Original Token Address/i);

    // Invalid EVM address rejection
    fireEvent.change(unconfiguredInput, { target: { value: 'not-an-address' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/valid token address/i);

    // Unconfigured contracts surface unavailable instead of fabricated status
    const migratedOrigin = getAddress('0x7777000000000000000000000000000000000001');
    fireEvent.change(unconfiguredInput, { target: { value: migratedOrigin } });
    expect(screen.getByText('Registry Check Unavailable')).toBeInTheDocument();
    unmount();

    await withConfiguredContracts(() => {
      // Already Migrated (ctoUsed == true)
      wagmiMock.readContractByFn = { ctoUsed: true, isRegistered: true };
      const { rerender } = renderWithProviders(<CtoPage />);
      fireEvent.click(screen.getByRole('tab', { name: 'Migrate a token' }));
      const input = screen.getByLabelText(/Original Token Address/i);
      fireEvent.change(input, { target: { value: migratedOrigin } });
      expect(screen.getByText('Already Migrated')).toBeInTheDocument();

      // Unregistered address (ctoUsed == false, isRegistered == false)
      wagmiMock.readContractByFn = { ctoUsed: false, isRegistered: false };
      rerender(
        <Providers>
          <CtoPage />
        </Providers>,
      );
      fireEvent.change(input, {
        target: { value: '0x000000000000000000000000000000000000dEaD' },
      });
      expect(screen.getByText('Not eligible for migration')).toBeInTheDocument();

      // Eligible migration origin (ctoUsed == false, isRegistered == true)
      wagmiMock.readContractByFn = { ctoUsed: false, isRegistered: true };
      rerender(
        <Providers>
          <CtoPage />
        </Providers>,
      );
      const eligibleOrigin = getAddress('0x7777000000000000000000000000000000000099');
      fireEvent.change(input, { target: { value: eligibleOrigin } });
      expect(
        screen.getByText(/Eligible for Verified Migration · 1\.2x Day-1 Arena Ranking Boost/i),
      ).toBeInTheDocument();
      expect(screen.getByText(/50% anti-wash cap unchanged/i)).toBeInTheDocument();

      const ctaLink = screen.getByRole('link', { name: /Launch Verified CTO/i });
      expect(ctaLink).toHaveAttribute('href', `/launch?cto=${eligibleOrigin}`);
    });
  });
});

describe('CandleChart', () => {
  it('renders OHLCV candlestick SVG with 1m/5m/15m/1h timeframe switching and hover tooltip', () => {
    const token = PREVIEW_TOKENS[0]!;
    const candleRes = getPreviewTokenCandles(token.address)!;

    render(<CandleChart candles={candleRes.candles} symbol={token.symbol} />);

    // Default 1m has 48 candles
    expect(screen.getByRole('button', { name: '1m' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByTestId('ohlcv-candle')).toHaveLength(48);

    // Focus/hover first candle updates OHLC + USD Volume + Trades tooltip
    const firstCandle = screen.getAllByTestId('ohlcv-candle')[0]!;
    fireEvent.mouseEnter(firstCandle);
    expect(screen.getByTestId('candle-ohlc-bar')).toHaveTextContent(/Trades:/i);

    // Switch to 5m -> aggregates 48 1m candles into fewer 5m bars
    fireEvent.click(screen.getByRole('button', { name: '5m' }));
    expect(screen.getByRole('button', { name: '5m' })).toHaveAttribute('aria-pressed', 'true');
    const fiveMinCount = screen.getAllByTestId('ohlcv-candle').length;
    expect(fiveMinCount).toBeLessThan(48);
    expect(fiveMinCount).toBeGreaterThan(0);

    // Switch to 15m and 1h
    fireEvent.click(screen.getByRole('button', { name: '15m' }));
    expect(screen.getAllByTestId('ohlcv-candle').length).toBeLessThanOrEqual(fiveMinCount);

    fireEvent.click(screen.getByRole('button', { name: '1h' }));
    expect(screen.getAllByTestId('ohlcv-candle').length).toBeLessThanOrEqual(3);
  });
});

describe('ZapTradePanel', () => {
  it('switches Buy/Sell tabs, applies HYPE presets & keepQuote toggle, shows active ?ref= badge, and renders mobile dock', () => {
    const prevEnv = {
      NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS,
      NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS: process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS,
      NEXT_PUBLIC_ZAP_ROUTER_ADDRESS: process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS,
      NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS: process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS,
      NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS: process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS,
      NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS: process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS,
      NEXT_PUBLIC_DAILY_ARENA_ADDRESS: process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS,
      NEXT_PUBLIC_POUR_LENS_ADDRESS: process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS,
    };
    process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
    process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
    process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
    process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
    process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
    process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
    process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
    process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000008';

    try {
      const refAddr = getAddress('0x3333000000000000000000000000000000000003');
      window.history.replaceState({}, '', `/token/${PREVIEW_TOKENS[3]!.address}?ref=${refAddr}`);

      // PREVIEW_TOKENS[3] = Silver Crucible (USDC quoteAsset)
      const usdcToken = PREVIEW_TOKENS[3]!;
      renderWithProviders(<ZapTradePanel token={usdcToken} />);

      // Active ?ref= kickback badge
      expect(screen.getByText(/0\.10% of every trade \(25% of the protocol fee\) in USDC/i)).toBeInTheDocument();

      // Buy tab active with HYPE presets
      const buyTab = screen.getByRole('tab', { name: /Buy/i });
      expect(buyTab).toHaveAttribute('aria-selected', 'true');
      fireEvent.click(screen.getByRole('button', { name: '0.5 HYPE' }));
      expect(screen.getByLabelText(/You pay \(HYPE\)/i)).toHaveValue('0.5');

      // Slippage preset
      fireEvent.click(screen.getByRole('button', { name: '2%' }));
      expect(screen.getByRole('button', { name: '2%' })).toHaveAttribute('aria-pressed', 'true');

      // Switch to Sell tab and toggle Keep Quote Asset (keepQuote)
      fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
      const keepQuoteToggle = screen.getByRole('switch', { name: /Keep Quote Asset/i });
      expect(keepQuoteToggle).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(keepQuoteToggle);
      expect(keepQuoteToggle).toHaveAttribute('aria-checked', 'true');

      // Mobile 390px quick-trade dock buttons exist
      expect(screen.getByRole('button', { name: /Quick Buy HYPE/i })).toBeInTheDocument();
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('ClaimableDividendBox', () => {
  it('displays disconnected prompt and connected claimable hard-asset dividend balance with 1-click Claim CTA', () => {
    const goldToken = PREVIEW_TOKENS[0]!; // vaultMode 0, ELYSIUM_ADDRESSES.XAUT0
    const { rerender } = renderWithProviders(<ClaimableDividendBox token={goldToken} />);

    expect(screen.getByRole('heading', { name: /What's inside/i })).toBeInTheDocument();
    expect(screen.getByText(/Connect your wallet/i)).toBeInTheDocument();

    wagmiMock.isConnected = true;
    wagmiMock.address = '0x8888000000000000000000000000000000000001';
    wagmiMock.readContractData = 25n * 10n ** 5n; // 2.5 XAUt0 (6 dec)

    rerender(
      <Providers>
        <ClaimableDividendBox token={goldToken} />
      </Providers>,
    );

    expect(screen.getByText('2.5 XAUt0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Claim 2\.5 XAUt0/i })).toBeInTheDocument();
  });
});

describe('XBeneficiaryCard', () => {
  it('renders @handle, 60-day burn window badge, and Verify & Claim on /claim CTA for X-Escrow tokens', () => {
    const xToken = PREVIEW_TOKENS[1]!; // Orbital Foundry, vaultMode: 1, xHandle: 'sample_creator'
    const { container, rerender } = renderWithProviders(<XBeneficiaryCard token={xToken} />);

    expect(screen.getByText('@sample_creator')).toBeInTheDocument();
    expect(screen.getByText(/60-Day Burn Window/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Verify & Claim on \/claim/i })).toHaveAttribute(
      'href',
      '/claim',
    );

    // Returns null cleanly for non-X vault modes (e.g. Mode A Hard-Asset only)
    rerender(
      <Providers>
        <XBeneficiaryCard token={PREVIEW_TOKENS[0]!} />
      </Providers>,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe('ReferralShareBox', () => {
  it('generates buildReferralUrl for connected account, copies to clipboard, and shows ReferralVault HYPE balance', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const userAddr = getAddress('0x8888000000000000000000000000000000000001');
    const tokenAddr = PREVIEW_TOKENS[0]!.address;
    window.history.replaceState({}, '', `/token/${tokenAddr}`);
    wagmiMock.isConnected = true;
    wagmiMock.address = userAddr;
    wagmiMock.readContractData = 15n * 10n ** 17n; // 1.5 HYPE

    renderWithProviders(<ReferralShareBox tokenAddress={tokenAddr} />);

    expect(screen.getByText('1.5 HYPE')).toBeInTheDocument();
    const copyBtn = screen.getByRole('button', {
      name: /Copy Referral Link \(0\.10% of volume\)/i,
    });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/token/${tokenAddr}?ref=${userAddr}`,
      );
      expect(screen.getByText(/Referral Link Copied/i)).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /Claim Referral HYPE/i })).toBeInTheDocument();
  });
});

describe('TradeAndDividendFeed', () => {
  it('switches between Recent Swaps and Hard-Asset Distributions tabs cleanly', () => {
    const detail = getPreviewTokenDetail(PREVIEW_TOKENS[0]!.address)!;

    renderWithProviders(
      <TradeAndDividendFeed
        token={detail.token}
        recentSwaps={detail.recentSwaps}
        recentConversions={detail.recentConversions}
      />,
    );

    const swapsTab = screen.getByRole('tab', { name: /Recent Swaps/i });
    const distTab = screen.getByRole('tab', { name: /Hard-Asset Distributions/i });
    expect(swapsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByText('Buy').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Sell').length).toBeGreaterThan(0);

    fireEvent.click(distTab);
    expect(distTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByText('Gold').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Instant Fill/i).length).toBeGreaterThan(0);
  });
});

describe('Token Detail Trading Terminal (/token/[address])', () => {
  it('calls notFound() on invalid or zero addresses and renders not-found fallback on unknown launches', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      navigationMock.notFound.mockClear();
      await expect(
        TokenDetailPage({ params: Promise.resolve({ address: 'invalid-token-address' }) }),
      ).rejects.toThrow('NEXT_NOT_FOUND');
      await expect(
        TokenDetailPage({ params: Promise.resolve({ address: zeroAddress }) }),
      ).rejects.toThrow('NEXT_NOT_FOUND');
      expect(navigationMock.notFound).toHaveBeenCalledTimes(2);

      const unknownUi = await TokenDetailPage({
        params: Promise.resolve({ address: '0x9999000000000000000000000000000000009999' }),
      });
      renderWithProviders(unknownUi);
      await waitFor(() => {
        expect(screen.getByText(/Token Not Found/i)).toBeInTheDocument();
      });
      expect(screen.getByRole('link', { name: /All markets/i })).toHaveAttribute('href', '/markets');
    } finally {
      restoreApi();
    }
  });

  it('composes full trading terminal with header, OHLCV chart, Zap panel, dividends, X card, referral box, and feed', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      // PREVIEW_TOKENS[2] = Jensen Compute (vaultMode: 2 Combo 50/50, isCto: true, xHandle: 'kinetiq_ai')
      const comboCtoToken = PREVIEW_TOKENS[2]!;
      const pageUi = await TokenDetailPage({
        params: Promise.resolve({ address: comboCtoToken.address }),
      });

      const { container } = renderWithProviders(pageUi);

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: /Jensen Compute/i })).toBeInTheDocument();
      });

      expect(screen.getAllByText(/\$JENSN/i).length).toBeGreaterThan(0);
      expect(screen.getByText('Migrated')).toBeInTheDocument();
      expect(screen.getByText('@kinetiq_ai')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /What's inside/i })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /Copy Referral Link \(0\.10% of volume\)/i }),
      ).toBeInTheDocument();
      expect(screen.getAllByTestId('ohlcv-candle').length).toBeGreaterThan(0);
      expect(screen.getByRole('tab', { name: /Recent Swaps/i })).toBeInTheDocument();
      expect(container.innerHTML).not.toContain('data:');
    } finally {
      restoreApi();
    }
  });
});

const CONTRACT_ENV_KEYS = [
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

function withConfiguredContracts(fn: () => Promise<void> | void): Promise<void> {
  const backup = new Map<string, string | undefined>();
  for (const key of CONTRACT_ENV_KEYS) {
    backup.set(key, process.env[key]);
  }
  process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS = '0x1111000000000000000000000000000000000001';
  process.env.NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS = '0x1111000000000000000000000000000000000002';
  process.env.NEXT_PUBLIC_ZAP_ROUTER_ADDRESS = '0x1111000000000000000000000000000000000003';
  process.env.NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS = '0x1111000000000000000000000000000000000004';
  process.env.NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS = '0x1111000000000000000000000000000000000005';
  process.env.NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS = '0x1111000000000000000000000000000000000006';
  process.env.NEXT_PUBLIC_DAILY_ARENA_ADDRESS = '0x1111000000000000000000000000000000000007';
  process.env.NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS = '0x1111000000000000000000000000000000000008';
  process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000009';

  return Promise.resolve(fn()).finally(() => {
    for (const [key, prev] of backup.entries()) {
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  });
}

describe('On-chain writeContract parity & SSR safety', () => {
  it('submits LaunchFactory.launch with exact tuple & devBuy value when configured', async () => {
    await withConfiguredContracts(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.readContractByFn = {
        memeTokenImpl: getAddress('0x3333000000000000000000000000000000000001'),
        assetRegistry: getAddress('0x2222000000000000000000000000000000000001'),
        filler: getAddress('0x4444000000000000000000000000000000000001'),
      };
      wagmiMock.readContractsHandler = createLaunchAvailabilityMulticallMock({
        enabledQuoteSymbols: ['HYPE', 'USDC'],
        livePairMarkets: ['HYPE', 'USDC'],
        enabledRewardSymbols: ['HYPE', 'USDC'],
        pairRoutes: { HYPE: ['USDC'] },
      });
      wagmiMock.writeContractAsync.mockResolvedValueOnce(`0x${'ab'.repeat(32)}`);

      renderWithProviders(<LaunchForm />);

      fireEvent.change(screen.getByLabelText(/^Name$/i), {
        target: { value: 'Sunlit Bullion' },
      });
      fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
        target: { value: 'SUNL' },
      });
      fireEvent.change(screen.getByLabelText(/Buy at launch \(HYPE\)/i), {
        target: { value: '0.5' },
      });

      fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
      await waitFor(() => {
        expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
          /^0x[0-9a-f]{36}901d$/,
        );
      });

      fireEvent.click(screen.getByRole('button', { name: 'Launch & buy (0.5 HYPE)' }));

      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
      });

      const call = wagmiMock.writeContractAsync.mock.calls[0]?.[0] as {
        functionName: string;
        value: bigint;
        args: [{ name: string; symbol: string; devBuyQuote: bigint; minDevTokensOut: bigint }];
      };
      expect(call.functionName).toBe('launch');
      expect(call.value).toBe(parseEther('0.5'));
      expect(call.args[0].name).toBe('Sunlit Bullion');
      expect(call.args[0].symbol).toBe('SUNL');
      expect(call.args[0].devBuyQuote).toBe(parseEther('0.5'));
      expect(call.args[0].minDevTokensOut).toBe(1n);
    });
  });

  it('submits ZapRouter.buyExactHype and sellExactMeme with exact PoolKey, keepQuote, and >= 1n minOut', async () => {
    await withConfiguredContracts(async () => {
      const refAddr = getAddress('0x3333000000000000000000000000000000000003');
      const usdcToken = PREVIEW_TOKENS[3]!;
      window.history.replaceState({}, '', `/token/${usdcToken.address}?ref=${refAddr}`);

      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.readContractData = 10n ** 26n; // sufficient ERC20 balance/allowance
      wagmiMock.writeContractAsync.mockResolvedValue(`0x${'cd'.repeat(32)}`);

      renderWithProviders(<ZapTradePanel token={usdcToken} />);

      fireEvent.click(screen.getByRole('button', { name: '1 HYPE' }));
      await waitFor(() => {
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/1,000/);
      });
      fireEvent.click(screen.getByRole('button', { name: /^Buy \$SLVRX$/i }));

      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
      });

      const buyCall = wagmiMock.writeContractAsync.mock.calls[0]?.[0] as {
        functionName: string;
        value: bigint;
        args: [unknown, bigint, Address, number, bigint];
      };
      expect(buyCall.functionName).toBe('buyExactHype');
      expect(buyCall.value).toBe(parseEther('1'));
      expect(buyCall.args[1]).toBe(parseEther('990')); // 1% slippage on 1000 simulated tokens
      expect(buyCall.args[2]).toBe(refAddr);
      expect(buyCall.args[3]).toBe(3000); // USDC canonical V4 HYPE/USDC pool tier

      // Switch to Sell with keepQuote enabled
      wagmiMock.publicClientCall.mockResolvedValue({
        data: encodeAbiParameters([{ type: 'uint256' }], [25_000_000n]), // 25 USDC
      });
      fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
      fireEvent.click(screen.getByRole('switch', { name: /Keep Quote Asset/i }));
      fireEvent.change(screen.getByLabelText(/You sell \(\$SLVRX\)/i), {
        target: { value: '1000' },
      });
      await waitFor(() => {
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/25 USDC/i);
      });
      fireEvent.click(screen.getByRole('button', { name: /^Sell \$SLVRX$/i }));

      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(2);
      });

      const sellCall = wagmiMock.writeContractAsync.mock.calls[1]?.[0] as {
        functionName: string;
        args: [unknown, bigint, bigint, Address, boolean, number, bigint];
      };
      expect(sellCall.functionName).toBe('sellExactMeme');
      expect(sellCall.args[1]).toBe(parseEther('1000'));
      expect(sellCall.args[2]).toBe(24_750_000n); // 1% slippage on 25 USDC simulated proceeds
      expect(sellCall.args[3]).toBe(refAddr);
      expect(sellCall.args[4]).toBe(true);
      expect(sellCall.args[5]).toBe(3000);
    });
  });

  it('uses a randomized initial vanity salt nonce outside test mode so repeat launches do not collide', async () => {
    await withConfiguredContracts(async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.readContractData = getAddress('0x3333000000000000000000000000000000000001');

      const { unmount } = renderWithProviders(<LaunchForm />);
      fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
      let testModeAddress = '';
      await waitFor(() => {
        testModeAddress = (screen.getByTestId('vanity-predicted-address').textContent ?? '').toLowerCase();
        expect(testModeAddress).toMatch(/^0x[0-9a-f]{36}901d$/);
      });
      unmount();

      vi.stubEnv('NODE_ENV', 'development');
      const randomSpy = vi
        .spyOn(globalThis.crypto, 'getRandomValues')
        .mockImplementation(<T extends ArrayBufferView | null>(arr: T): T => {
          if (arr instanceof Uint32Array) {
            arr[0] = 0x00000005;
            arr[1] = 0x12345678;
          }
          return arr;
        });

      try {
        renderWithProviders(<LaunchForm />);
        fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
        await waitFor(() => {
          const devAddress = (screen.getByTestId('vanity-predicted-address').textContent ?? '').toLowerCase();
          expect(devAddress).toMatch(/^0x[0-9a-f]{36}901d$/);
          expect(devAddress).not.toBe(testModeAddress);
        });
        expect(randomSpy).toHaveBeenCalled();
      } finally {
        randomSpy.mockRestore();
        vi.unstubAllEnvs();
      }
    });
  });

  it('quotes and submits buy/sell on a freshly launched pool when priceUsd is 0 via eth_call ZapRouter simulation', async () => {
    await withConfiguredContracts(async () => {
      const freshToken = {
        ...PREVIEW_TOKENS[0]!,
        address: getAddress('0xcE40a8a0e9b85939F6446C303E572F9C14bc901D'),
        name: 'Bar Cat',
        symbol: 'BCAT',
        quoteAsset: zeroAddress,
        rewardAsset: zeroAddress,
        priceUsd: '0',
      };

      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.readContractData = 10n ** 26n;
      wagmiMock.readContractByFn = {
        poolKeys: undefined,
      };
      wagmiMock.publicClientCall.mockResolvedValue({
        data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('25000000')]),
      });
      wagmiMock.writeContractAsync.mockResolvedValue(`0x${'ef'.repeat(32)}`);

      renderWithProviders(<ZapTradePanel token={freshToken} />);

      fireEvent.click(screen.getByRole('button', { name: '1 HYPE' }));
      await waitFor(() => {
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/25,000,000/);
      });
      fireEvent.click(screen.getByRole('button', { name: /^Buy \$BCAT$/i }));

      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
      });

      const buyCall = wagmiMock.writeContractAsync.mock.calls[0]?.[0] as {
        functionName: string;
        value: bigint;
        args: [unknown, bigint, Address, number, bigint];
      };
      expect(buyCall.functionName).toBe('buyExactHype');
      expect(buyCall.value).toBe(parseEther('1'));
      expect(buyCall.args[1]).toBe(parseEther('24750000'));

      wagmiMock.publicClientCall.mockResolvedValue({
        data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('0.95')]),
      });
      fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
      fireEvent.change(screen.getByLabelText(/You sell \(\$BCAT\)/i), {
        target: { value: '1000000' },
      });
      await waitFor(() => {
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/0\.95 HYPE/);
      });
      fireEvent.click(screen.getByRole('button', { name: /^Sell \$BCAT$/i }));

      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(2);
      });

      const sellCall = wagmiMock.writeContractAsync.mock.calls[1]?.[0] as {
        functionName: string;
        args: [unknown, bigint, bigint, Address, boolean, number, bigint];
      };
      expect(sellCall.functionName).toBe('sellExactMeme');
      expect(sellCall.args[2]).toBe(parseEther('0.9405'));
    });
  });

  it('renders hydration-safe SSR markup for /launch, /cto, and /token/[address] with zero data: URIs', async () => {
    const tokenUi = await TokenDetailPage({
      params: Promise.resolve({ address: PREVIEW_TOKENS[0]!.address }),
    });

    for (const page of [<LaunchPage key="launch" />, <CtoPage key="cto" />, tokenUi]) {
      const html = renderToString(<Providers>{page}</Providers>);
      expect(html).not.toContain('data:');
    }
  });
});
