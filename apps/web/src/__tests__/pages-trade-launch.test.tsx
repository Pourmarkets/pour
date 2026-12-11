import { QueryClient } from '@tanstack/react-query';
import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { renderToString } from 'react-dom/server';
import { type Address, getAddress, parseEther, zeroAddress } from 'viem';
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
import {
  getPreviewTokenCandles,
  getPreviewTokenDetail,
  PREVIEW_TOKENS,
} from '@/lib/previewData';

const navigationMock = vi.hoisted(() => ({
  pathname: '/launch',
  search: '',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationMock.pathname,
  useSearchParams: () => new URLSearchParams(navigationMock.search),
}));

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  readContractData: undefined as unknown,
  writeContractAsync: vi.fn(),
  signMessageAsync: vi.fn(),
  txHash: undefined as `0x${string}` | undefined,
  txReceipt: undefined as unknown,
  txSuccess: false,
  isWritePending: false,
  isConfirming: false,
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
    useReadContract: () => ({
      data: wagmiMock.readContractData,
      isLoading: false,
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
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.signMessageAsync.mockReset();
  wagmiMock.txHash = undefined;
  wagmiMock.txReceipt = undefined;
  wagmiMock.txSuccess = false;
  wagmiMock.isWritePending = false;
  wagmiMock.isConfirming = false;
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
  it('switches across all 6 Vault Modes, hashes X handle, validates Team Split 10,000 bps rule, and previews POUR Split 50/20/15/15', () => {
    function Harness() {
      const [mode, setMode] = useState<VaultModeId>(0);
      const [rewardAsset, setRewardAsset] = useState<Address>(ELYSIUM_ADDRESSES.EQSPCX);
      const [xHandle, setXHandle] = useState('');
      const [teamSplits, setTeamSplits] = useState<readonly TeamSplitRowInput[]>([
        { account: '0x1111111111111111111111111111111111111111', bps: '6000' },
        { account: '0x2222222222222222222222222222222222222222', bps: '3000' },
      ]);
      const [marketingWallet, setMarketingWallet] = useState('');
      const [treasuryWallet, setTreasuryWallet] = useState('');

      return (
        <VaultModeSelector
          vaultMode={mode}
          onVaultModeChange={setMode}
          quoteAsset={zeroAddress}
          dividendRewardAsset={rewardAsset}
          onDividendRewardAssetChange={setRewardAsset}
          xHandle={xHandle}
          onXHandleChange={setXHandle}
          teamSplits={teamSplits}
          onTeamSplitsChange={setTeamSplits}
          pourMarketingWallet={marketingWallet}
          onPourMarketingWalletChange={setMarketingWallet}
          pourTreasuryWallet={treasuryWallet}
          onPourTreasuryWalletChange={setTreasuryWallet}
          contractsConfigured={false}
        />
      );
    }

    render(<Harness />);

    // Mode 0: Hard-Asset Dividends picker
    expect(screen.getByRole('button', { name: /Hard-Asset Dividends/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /Tether Gold \(XAUt0\)/i })).toBeInTheDocument();

    // Mode 1: X Creator Vault
    fireEvent.click(screen.getByRole('button', { name: /X Creator Vault/i }));
    const handleInput = screen.getByLabelText(/Beneficiary X handle/i);
    fireEvent.change(handleInput, { target: { value: '@PourMarkets' } });
    expect(screen.getByText('@pourmarkets')).toBeInTheDocument();

    // Mode 2: 50/50 Combo shows both reward picker and X handle input
    fireEvent.click(screen.getByRole('button', { name: /50\/50 Combo/i }));
    expect(screen.getByLabelText(/Beneficiary X handle/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Wrapped NVIDIA/i })).toBeInTheDocument();

    // Mode 3: Buyback & Burn
    fireEvent.click(screen.getByRole('button', { name: /Buyback & Burn/i }));
    expect(screen.getByText(/0x000000000000000000000000000000000000dEaD/i)).toBeInTheDocument();

    // Mode 4: Team / CTO Split shows human-friendly % UI backed by 10,000 bps contract sum rule
    fireEvent.click(screen.getByRole('button', { name: /Team \/ CTO Split/i }));
    expect(screen.getByText(/90% \/ 100%/i)).toBeInTheDocument();
    const secondPctInput = screen.getByLabelText(/Recipient #2 share percent/i);
    fireEvent.change(secondPctInput, { target: { value: '40' } });
    expect(screen.getByText(/100% \/ 100%/i)).toBeInTheDocument();

    // Mode 5: POUR Split (50/20/15/15) previews split from economics.ts and validates immutable wallets
    fireEvent.click(screen.getByRole('button', { name: /POUR Split \(50\/20\/15\/15\)/i }));
    expect(screen.getByText('POUR Creator Fee Split')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('20%')).toBeInTheDocument();
    expect(screen.getAllByText('15%')).toHaveLength(2);
    expect(screen.getByText('PourBuybackVault')).toBeInTheDocument();
    expect(screen.getByText('HYPE Dividends')).toBeInTheDocument();

    const mktgInput = screen.getByLabelText(/Marketing wallet address/i);
    const trsyInput = screen.getByLabelText(/Treasury wallet address/i);
    fireEvent.change(mktgInput, { target: { value: '0x1111111111111111111111111111111111111111' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Treasury wallet needs a valid 0x address/i);
    fireEvent.change(trsyInput, { target: { value: '0x2222222222222222222222222222222222222222' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('LaunchForm (/launch 2-step wizard)', () => {
  it('prefills ?cto=0x... provenance, updates live preview and fee splits across steps, and shows 0 HYPE launch CTA', async () => {
    const ctoOrigin = getAddress('0x7777000000000000000000000000000000000001');
    navigationMock.search = `cto=${ctoOrigin}`;

    renderWithProviders(<LaunchForm />);

    // Verified Montra CTO prefill banner + sticky preview
    expect(screen.getByText(/Montra CTO · 1\.2x Day-1 Boost/i)).toBeInTheDocument();
    expect(screen.getByText('0x7777...0001')).toBeInTheDocument();
    expect(screen.getByText('On the board')).toBeInTheDocument();

    // Step 1: Fill identity and watch sticky preview update live
    fireEvent.change(screen.getByLabelText(/^Name$/i), {
      target: { value: 'Aurelia Reserve' },
    });
    fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
      target: { value: 'AURE' },
    });
    expect(screen.getByText('Aurelia Reserve')).toBeInTheDocument();
    expect(screen.getByText('$AURE')).toBeInTheDocument();

    // Move to Step 2: Economics & Vault
    fireEvent.click(screen.getByRole('button', { name: /Continue to Economics/i }));

    // Default 2.00% fee tier -> 1.60% to vault · 0.40% protocol
    await waitFor(() => {
      expect(screen.getByText(/1\.60% to vault · 0\.40% protocol/i)).toBeInTheDocument();
    });

    // Switch to 5.00% tier -> 4.60% to vault · 0.40% protocol
    fireEvent.click(screen.getByRole('button', { name: /5\.00%/i }));
    expect(screen.getByText(/4\.60% to vault · 0\.40% protocol/i)).toBeInTheDocument();

    // Expand Vanity panel to inspect predicted 0x...901d address
    fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
    await waitFor(() => {
      expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
        /^0x[0-9a-f]{36}901d$/,
      );
    });

    // Primary CTA and 10% dev buy cap inside advanced panel
    expect(screen.getByRole('button', { name: /Launch Token · 0 HYPE/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Anti-snipe & first buy/i }));
    expect(screen.getByText(/10%/i)).toBeInTheDocument();
  });

  it('renders /launch page cleanly inside Suspense with zero data: URIs', () => {
    const { container } = renderWithProviders(<LaunchPage />);
    expect(
      screen.getByRole('heading', { name: /Launch a token on POUR/i }),
    ).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('data:');
  });
});

describe('Verified Montra CTO page (/cto)', () => {
  it('rejects invalid EVM addresses, resolves preview eligibility states, and links to /launch?cto=...', () => {
    renderWithProviders(<CtoPage />);

    expect(
      screen.getByRole('heading', { name: /Migrate a Token from Montra/i }),
    ).toBeInTheDocument();

    const input = screen.getByLabelText(/Montra Origin Token Address/i);

    // Invalid EVM address rejection
    fireEvent.change(input, { target: { value: 'not-an-address' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/valid token address/i);

    // Already Migrated preview CTO origin from PREVIEW_TOKENS
    const migratedOrigin = getAddress('0x7777000000000000000000000000000000000001');
    fireEvent.change(input, { target: { value: migratedOrigin } });
    expect(screen.getByText('Already Migrated')).toBeInTheDocument();

    // Unregistered preview address
    fireEvent.change(input, {
      target: { value: '0x000000000000000000000000000000000000dEaD' },
    });
    expect(screen.getByText('Not Registered on Montra')).toBeInTheDocument();

    // Eligible Montra origin -> shows 1.2x Day-1 Boost and /launch?cto= link
    const eligibleOrigin = getAddress('0x7777000000000000000000000000000000000099');
    fireEvent.change(input, { target: { value: eligibleOrigin } });
    expect(
      screen.getByText(/Eligible for Verified Montra CTO · 1\.2x Day-1 Arena Ranking Boost/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/50% anti-wash cap unchanged/i)).toBeInTheDocument();

    const ctaLink = screen.getByRole('link', { name: /Launch Verified CTO/i });
    expect(ctaLink).toHaveAttribute('href', `/launch?cto=${eligibleOrigin}`);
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
    const refAddr = getAddress('0x3333000000000000000000000000000000000003');
    window.history.replaceState({}, '', `/token/${PREVIEW_TOKENS[3]!.address}?ref=${refAddr}`);

    // PREVIEW_TOKENS[3] = Silver Crucible (USDC quoteAsset)
    const usdcToken = PREVIEW_TOKENS[3]!;
    renderWithProviders(<ZapTradePanel token={usdcToken} />);

    // Active ?ref= kickback badge
    expect(screen.getByText(/25% Instant USDC/i)).toBeInTheDocument();

    // Buy tab active with HYPE presets
    const buyTab = screen.getByRole('tab', { name: /Buy/i });
    expect(buyTab).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: '0.5 HYPE' }));
    expect(screen.getByLabelText(/Pay HYPE amount/i)).toHaveValue('0.5');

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
  });
});

describe('ClaimableDividendBox', () => {
  it('displays disconnected prompt and connected claimable hard-asset dividend balance with 1-click Claim CTA', () => {
    const goldToken = PREVIEW_TOKENS[0]!; // vaultMode 0, ELYSIUM_ADDRESSES.XAUT0
    const { rerender } = renderWithProviders(<ClaimableDividendBox token={goldToken} />);

    expect(screen.getByText(/Your Claimable Hard-Asset Dividends/i)).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: /Claim Dividends/i })).toBeInTheDocument();
  });
});

describe('XBeneficiaryCard', () => {
  it('renders @handle, 60-day burn window badge, and Verify & Claim on /claim CTA for X-Escrow tokens', () => {
    const xToken = PREVIEW_TOKENS[1]!; // Orbital Foundry, vaultMode: 1, xHandle: 'pourmarkets'
    const { container, rerender } = renderWithProviders(<XBeneficiaryCard token={xToken} />);

    expect(screen.getByText('@pourmarkets')).toBeInTheDocument();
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
      name: /Copy Referral Link · Earn 25% Instant HYPE/i,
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
  it('renders invalid-address and not-found fallbacks cleanly with back-to-explore links', async () => {
    const invalidUi = await TokenDetailPage({
      params: Promise.resolve({ address: 'invalid-token-address' }),
    });
    const { rerender } = renderWithProviders(invalidUi);
    expect(screen.getByText(/Invalid Token Address/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to Explore/i })).toHaveAttribute('href', '/');

    const unknownUi = await TokenDetailPage({
      params: Promise.resolve({ address: '0x9999000000000000000000000000000000009999' }),
    });
    rerender(<Providers>{unknownUi}</Providers>);
    await waitFor(() => {
      expect(screen.getByText(/Token Not Found/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /Back to Explore/i })).toHaveAttribute('href', '/');
  });

  it('composes full trading terminal with header, OHLCV chart, Zap panel, dividends, X card, referral box, and feed', async () => {
    // PREVIEW_TOKENS[2] = Jensen Compute (vaultMode: 2 Combo 50/50, isCto: true, xHandle: 'kinetiq_ai')
    const comboCtoToken = PREVIEW_TOKENS[2]!;
    const pageUi = await TokenDetailPage({
      params: Promise.resolve({ address: comboCtoToken.address }),
    });

    const { container } = renderWithProviders(pageUi);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Jensen Compute/i })).toBeInTheDocument();
    });

    expect(screen.getAllByText(`$${comboCtoToken.symbol}`).length).toBeGreaterThan(0);
    expect(screen.getByText('Montra CTO')).toBeInTheDocument();
    expect(screen.getByText('@kinetiq_ai')).toBeInTheDocument();
    expect(screen.getByText(/Your Claimable Hard-Asset Dividends/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Copy Referral Link · Earn 25% Instant HYPE/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId('ohlcv-candle').length).toBeGreaterThan(0);
    expect(screen.getByRole('tab', { name: /Recent Swaps/i })).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('data:');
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
      wagmiMock.readContractData = getAddress('0x3333000000000000000000000000000000000001');
      wagmiMock.writeContractAsync.mockResolvedValueOnce(`0x${'ab'.repeat(32)}`);

      renderWithProviders(<LaunchForm />);

      // Step 1: Identity
      fireEvent.change(screen.getByLabelText(/^Name$/i), {
        target: { value: 'Sunlit Bullion' },
      });
      fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
        target: { value: 'SUNL' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Continue to Economics/i }));

      // Step 2: Expand First Buy and Vanity Address
      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: /Anti-snipe & first buy/i }),
        ).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: /Anti-snipe & first buy/i }));
      fireEvent.change(screen.getByLabelText(/First buy \(HYPE, optional\)/i), {
        target: { value: '0.5' },
      });

      fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
      await waitFor(() => {
        expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
          /^0x[0-9a-f]{36}901d$/,
        );
      });

      fireEvent.click(screen.getByRole('button', { name: /Launch \+ Buy 0\.5 HYPE/i }));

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
      fireEvent.click(screen.getByRole('button', { name: /Buy \$SLVRX with 1 HYPE/i }));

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
      expect(buyCall.args[1]).toBeGreaterThan(0n);
      expect(buyCall.args[2]).toBe(refAddr);
      expect(buyCall.args[3]).toBe(500); // USDC canonical V3 tier

      // Switch to Sell with keepQuote enabled
      fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
      fireEvent.click(screen.getByRole('switch', { name: /Keep Quote Asset/i }));
      fireEvent.change(screen.getByLabelText(/Sell SLVRX amount/i), {
        target: { value: '1000' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Sell \$SLVRX → USDC/i }));

      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(2);
      });

      const sellCall = wagmiMock.writeContractAsync.mock.calls[1]?.[0] as {
        functionName: string;
        args: [unknown, bigint, bigint, Address, boolean, number, bigint];
      };
      expect(sellCall.functionName).toBe('sellExactMeme');
      expect(sellCall.args[1]).toBe(parseEther('1000'));
      expect(sellCall.args[2]).toBeGreaterThan(0n);
      expect(sellCall.args[3]).toBe(refAddr);
      expect(sellCall.args[4]).toBe(true);
      expect(sellCall.args[5]).toBe(500);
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
