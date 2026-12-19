import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { getAddress, parseEther, zeroAddress } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DocsPage from '@/app/docs/page';
import PortfolioPage from '@/app/portfolio/page';
import { Providers } from '@/components/Providers';
import { Navbar } from '@/components/layout/Navbar';
import { installFixtureApiMock } from './fixtures/mockApi';

const navigationMock = vi.hoisted(() => ({
  pathname: '/portfolio',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationMock.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  nativeBalanceWei: 0n,
  readContractByFn: new Map<string, unknown>(),
  writeContractAsync: vi.fn(),
  txHash: undefined as `0x${string}` | undefined,
  txSuccess: false,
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
    useReadContract: (config: { functionName?: string; query?: { enabled?: boolean } }) => ({
      data:
        config.query?.enabled === false
          ? undefined
          : wagmiMock.readContractByFn.get(config.functionName ?? ''),
      isLoading: false,
      refetch: vi.fn(),
    }),
    useReadContracts: () => ({
      data: undefined,
      isLoading: false,
      refetch: vi.fn(),
    }),
    useWriteContract: () => ({
      writeContractAsync: wagmiMock.writeContractAsync,
      data: wagmiMock.txHash,
      isPending: false,
      error: null,
      reset: vi.fn(),
    }),
    useWaitForTransactionReceipt: () => ({
      isLoading: false,
      isSuccess: wagmiMock.txSuccess,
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
    defaultOptions: { queries: { retry: false } },
  });
  return render(<Providers queryClient={queryClient}>{ui}</Providers>);
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  navigationMock.pathname = '/portfolio';
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.nativeBalanceWei = 0n;
  wagmiMock.readContractByFn.clear();
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.txHash = undefined;
  wagmiMock.txSuccess = false;
});

describe('ThemeProvider & Navbar Light/Dark Toggle', () => {
  it('defaults to light Porcelain theme, toggles to dark Obsidian theme, and persists to localStorage', () => {
    renderWithProviders(<Navbar />);

    const toggle = screen.getByRole('button', { name: /Switch to dark mode/i });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    fireEvent.click(toggle);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem('pour:theme')).toBe('dark');
    expect(screen.getByRole('button', { name: /Switch to light mode/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Switch to light mode/i }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem('pour:theme')).toBe('light');
  });

  it('ignores OS dark-mode preference when no stored choice exists and restores stored dark theme on reload', () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-color-scheme: dark)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      // Fresh visitor with OS dark mode still starts in light theme
      const { unmount } = renderWithProviders(<Navbar />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(document.documentElement.classList.contains('dark')).toBe(false);
      unmount();

      // Returning visitor with stored dark preference restores dark theme immediately on reload
      window.localStorage.setItem('pour:theme', 'dark');
      renderWithProviders(<Navbar />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      expect(document.documentElement.classList.contains('dark')).toBe(true);
      expect(document.documentElement.style.colorScheme).toBe('dark');
      expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
        '#17140F',
      );
      expect(screen.getByRole('button', { name: /Switch to light mode/i })).toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});

describe('Portfolio Page (/portfolio)', () => {
  it('renders hydration-safe SSR markup and opens WalletModal when disconnected', () => {
    const html = renderToString(
      <Providers>
        <PortfolioPage />
      </Providers>,
    );
    expect(html).toContain('Portfolio');
    expect(html).not.toContain('data:');

    renderWithProviders(<PortfolioPage />);
    expect(screen.getByRole('heading', { name: /^Portfolio$/i })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /Connect your wallet to view balances/i }),
    ).toBeInTheDocument();

    const connectButtons = screen.getAllByRole('button', { name: /Connect Wallet/i });
    fireEvent.click(connectButtons[0]!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('displays balances, copies pourmarkets.xyz referral URL, lists active dividend pools, and executes claim write', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const userAddr = getAddress('0x8888000000000000000000000000000000000001');
    wagmiMock.isConnected = true;
    wagmiMock.address = userAddr;
    wagmiMock.readContractByFn.set('getAccountPortfolio', {
      account: userAddr,
      nativeBalance: parseEther('4.25'),
      arenaClaimablePrize: parseEther('0.75'),
      tokenPositions: [],
      assetClaims: [
        {
          asset: zeroAddress,
          referralClaimable: parseEther('1.5'),
          pendingDeferredReferral: 0n,
          teamClaimable: parseEther('0.25'),
        },
      ],
    });
    wagmiMock.writeContractAsync.mockResolvedValueOnce(`0x${'ab'.repeat(32)}`);

    const envKeys = [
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
    const backup = new Map<string, string | undefined>();
    for (const k of envKeys) {
      backup.set(k, process.env[k]);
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

    const restoreApi = installFixtureApiMock();
    try {
      renderWithProviders(<PortfolioPage />);

      expect(screen.getByText('4.25 HYPE')).toBeInTheDocument();
      expect(screen.getByText('2.5 HYPE')).toBeInTheDocument();
      expect(screen.getByText('1.5 HYPE')).toBeInTheDocument();
      expect(screen.getByText('0.75 HYPE')).toBeInTheDocument();
      expect(screen.getByText('0.25 HYPE')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }));
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(`https://pourmarkets.xyz/?ref=${userAddr}`);
        expect(screen.getByText('Copied')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Claim Referrals/i }));
      await waitFor(() => {
        expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            address: getAddress('0x1111000000000000000000000000000000000006'),
            functionName: 'claim',
            args: [zeroAddress],
          }),
        );
      });

      expect(screen.getByText('Your Pools & Dividends')).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByText('Aurelia Bullion')).toBeInTheDocument();
      });
    } finally {
      restoreApi();
      for (const [k, v] of backup.entries()) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('Docs Page (/docs)', () => {
  it('renders route-based 22-section documentation with sticky sidebar, first section, and zero data: URIs', () => {
    const html = renderToString(<DocsPage />);
    expect(html).toContain('How Pour works');
    expect(html).toContain('The six fee modes');
    expect(html).not.toContain('data:');

    render(<DocsPage />);
    expect(screen.getByRole('heading', { name: /How Pour works/i })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: /Documentation navigation/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /What Pour is/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /The six fee modes/i })).toHaveAttribute('href', '/docs/modes');
    expect(screen.getByRole('link', { name: /Daily Arena/i })).toHaveAttribute('href', '/docs/arena');
    expect(screen.getByRole('link', { name: /Community takeover from Montra/i })).toHaveAttribute('href', '/docs/cto');
    expect(screen.getByRole('link', { name: /Launch a token/i })).toHaveAttribute('href', '/launch');
  });
});
