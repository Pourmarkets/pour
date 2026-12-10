import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { UnclaimedVaultCard } from '@/components/claim/UnclaimedVaultCard';
import ArenaPage from '@/app/arena/page';
import ClaimPage from '@/app/claim/page';
import HomePage from '@/app/page';
import { listPreviewUnclaimedXVaults } from '@/lib/previewData';

const navigationMock = vi.hoisted(() => ({
  pathname: '/',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationMock.pathname,
}));

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  readContractData: 0n as bigint | undefined,
  writeContractAsync: vi.fn(),
  txHash: undefined as `0x${string}` | undefined,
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
      isLoading: wagmiMock.isConfirming,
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
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return render(<Providers queryClient={queryClient}>{ui}</Providers>);
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationMock.pathname = '/';
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.readContractData = 0n;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.txHash = undefined;
  wagmiMock.txSuccess = false;
  wagmiMock.isWritePending = false;
  wagmiMock.isConfirming = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Home Discovery page (/)', () => {
  it('renders Hero headline, canonical stats KPIs, and switches HeroLiveCard tabs cleanly', async () => {
    const { container } = renderWithProviders(<HomePage />);

    expect(
      screen.getByRole('heading', {
        name: /Pour Memes Into Real Gold, Silver & SpaceX\. Fees Claimable by Any X Handle\./i,
      }),
    ).toBeInTheDocument();

    expect(screen.getByRole('link', { name: /Launch Token — 0 HYPE/i })).toHaveAttribute('href', '/launch');
    expect(screen.getByRole('link', { name: /Montra CTO Migrate/i })).toHaveAttribute('href', '/cto');

    const hero = screen.getByRole('region', { name: 'Protocol overview' });
    expect(within(hero).getByText('Total Launches')).toBeInTheDocument();
    expect(within(hero).getByText('24h Volume')).toBeInTheDocument();
    expect(within(hero).getByText('$POUR Burned')).toBeInTheDocument();
    expect(within(hero).getByText('1,420,500 POUR')).toBeInTheDocument();

    // Daily Buyback War tab is active initially
    const warTab = screen.getByRole('tab', { name: /Daily Buyback War/i });
    const xTab = screen.getByRole('tab', { name: /Top Unclaimed X/i });
    expect(warTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('$4,625.00')).toBeInTheDocument();

    // Switch to Top Unclaimed X tab
    fireEvent.click(xTab);
    expect(xTab).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => {
      expect(screen.getByText('@pourmarkets')).toBeInTheDocument();
      expect(screen.getByText('$3,700.00')).toBeInTheDocument();
    });

    // Zero data: URIs anywhere in rendered output
    expect(container.innerHTML).not.toMatch(/data:image/i);
    expect(container.innerHTML).not.toContain('data:');
  });

  it('filters across asset categories, searches by ticker/name, changes sort order, and avoids nested interactive elements', async () => {
    const { container } = renderWithProviders(<HomePage />);

    await waitFor(() => {
      expect(screen.getByText('Aurelia Bullion')).toBeInTheDocument();
    });

    // Ensure no nested <a> or <button> inside <a>
    expect(container.querySelector('a a')).toBeNull();
    expect(container.querySelector('a button')).toBeNull();

    // Filter by SpaceX
    fireEvent.click(screen.getByRole('button', { name: 'SpaceX' }));
    await waitFor(() => {
      expect(screen.getByText('Orbital Foundry')).toBeInTheDocument();
      expect(screen.queryByText('Aurelia Bullion')).not.toBeInTheDocument();
    });

    // Filter by Montra CTO
    fireEvent.click(screen.getByRole('button', { name: 'Montra CTO' }));
    await waitFor(() => {
      expect(screen.getByText('Jensen Compute')).toBeInTheDocument();
      expect(screen.getByText('Kinetiq Mint')).toBeInTheDocument();
      expect(screen.queryByText('Orbital Foundry')).not.toBeInTheDocument();
    });

    // Filter by X-Claimable
    fireEvent.click(screen.getByRole('button', { name: 'X-Claimable' }));
    await waitFor(() => {
      expect(screen.getByText('Orbital Foundry')).toBeInTheDocument();
      expect(screen.getByText('Bullion Reserve')).toBeInTheDocument();
    });

    // Filter by Gold
    fireEvent.click(screen.getByRole('button', { name: 'Gold' }));
    await waitFor(() => {
      expect(screen.getByText('Aurelia Bullion')).toBeInTheDocument();
      expect(screen.getByText('Bullion Reserve')).toBeInTheDocument();
      expect(screen.queryByText('Silver Crucible')).not.toBeInTheDocument();
    });

    // Reset back to All Launches and search by ticker/name
    fireEvent.click(screen.getByRole('button', { name: 'All Launches' }));
    await waitFor(() => {
      expect(screen.getByText('Silver Crucible')).toBeInTheDocument();
    });

    const searchInput = screen.getByRole('searchbox');
    fireEvent.change(searchInput, { target: { value: 'SLVRX' } });
    await waitFor(() => {
      expect(screen.getByText('Silver Crucible')).toBeInTheDocument();
      expect(screen.queryByText('Aurelia Bullion')).not.toBeInTheDocument();
    });

    // Clear search and test sort order change (newest puts Bullion Reserve first)
    fireEvent.change(searchInput, { target: { value: '' } });
    const sortSelect = screen.getByRole('combobox', { name: /Sort tokens/i });
    fireEvent.change(sortSelect, { target: { value: 'newest' } });

    await waitFor(() => {
      const grid = screen.getByTestId('token-directory-grid');
      const headings = within(grid).getAllByRole('heading', { level: 3 });
      expect(headings[0]).toHaveTextContent('Bullion Reserve');
    });

    // Empty state + Reset Filters
    fireEvent.change(searchInput, { target: { value: 'DOES_NOT_EXIST_XYZ' } });
    await waitFor(() => {
      expect(screen.getByText(/No launches match these filters/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Reset Filters/i }));
    await waitFor(() => {
      expect(screen.getByText('Aurelia Bullion')).toBeInTheDocument();
    });
  });

  it('renders hydration-safe SSR markup for /, /arena, and /claim without data: URIs', () => {
    for (const page of [<HomePage key="home" />, <ArenaPage key="arena" />, <ClaimPage key="claim" />]) {
      const html = renderToString(<Providers>{page}</Providers>);
      expect(html).not.toContain('data:');
    }
    const homeSsr = renderToString(
      <Providers>
        <HomePage />
      </Providers>,
    );
    expect(homeSsr).toContain('--:--:--');
  });
});

describe('Daily Buyback Arena page (/arena)', () => {
  it('renders epoch pot, 4 payout rules, token contenders with CTO 1.2x boost, Top-5 referrers, and switches epochs', async () => {
    renderWithProviders(<ArenaPage />);

    expect(
      screen.getByRole('heading', { name: /Daily HYPE Buyback Arena/i }),
    ).toBeInTheDocument();

    expect(screen.getByText('$4,625.00')).toBeInTheDocument();
    expect(screen.getByText('185 HYPE')).toBeInTheDocument();
    expect(screen.getByText('Active Epoch')).toBeInTheDocument();

    // 4 economics rules cards
    expect(screen.getByText('70% Token Buyback')).toBeInTheDocument();
    expect(screen.getByText('30% Top-5 Referrers')).toBeInTheDocument();
    expect(screen.getByText('>= 15 Unique Buyers')).toBeInTheDocument();
    expect(screen.getByText('Surplus Rolls Over')).toBeInTheDocument();

    // Token leaderboard entries + CTO 1.2x badge + x/15 buyer progress
    await waitFor(() => {
      expect(screen.getByText('$AURE')).toBeInTheDocument();
      expect(screen.getByText('$JENSN')).toBeInTheDocument();
    });
    expect(screen.getAllByText('CTO 1.2x').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('64/15')).toBeInTheDocument();

    // Top-5 referrer leaderboard slots
    expect(screen.getByText('#1 · 40%')).toBeInTheDocument();
    expect(screen.getByText('#2 · 25%')).toBeInTheDocument();
    expect(screen.getByText('25/5')).toBeInTheDocument();

    // Switch to previous epoch and verify status transitions to Ready to Finalize
    const prevEpochButton = screen.getByRole('button', { name: /Epoch #20431/i });
    fireEvent.click(prevEpochButton);
    await waitFor(() => {
      expect(screen.getByText('Ready to Finalize')).toBeInTheDocument();
    });
  });

  it('displays connected referrer claimable HYPE balance in Your Referrer Arena Prizes', () => {
    wagmiMock.isConnected = true;
    wagmiMock.address = '0xb100000000000000000000000000000000000001';
    wagmiMock.readContractData = 12n * 10n ** 18n;

    renderWithProviders(<ArenaPage />);

    expect(screen.getByText('Your Referrer Arena Prizes')).toBeInTheDocument();
    expect(screen.getByText('12 HYPE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Claim HYPE Prize/i })).toBeInTheDocument();
  });
});

describe('Unclaimed X-Handle Fee Vaults page (/claim)', () => {
  it('renders canonical unclaimed X banner, filters by @handle, sorts by expiring soon, toggles expired, and opens/closes XClaimModal on Esc', async () => {
    renderWithProviders(<ClaimPage />);

    expect(
      screen.getByRole('heading', { name: /Unclaimed X-Handle Fee Vaults/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('$7,100.00')).toBeInTheDocument();

    // Active vaults visible initially; expired vault hidden by default
    await waitFor(() => {
      expect(screen.getByText('@pourmarkets')).toBeInTheDocument();
      expect(screen.getByText('@kinetiq_ai')).toBeInTheDocument();
      expect(screen.getByText('@elysium_gold')).toBeInTheDocument();
    });
    expect(screen.queryByText('@hyper_founder')).not.toBeInTheDocument();

    // Sort by expiring soonest (pourmarkets has earliest expiry among active: +5,174,400 < +5,178,600 < +5,182,200)
    fireEvent.click(screen.getByRole('button', { name: /Expiring Soon/i }));
    await waitFor(() => {
      const grid = screen.getByTestId('claim-vault-grid');
      const headings = within(grid).getAllByRole('heading', { level: 3 });
      expect(headings[0]).toHaveTextContent('@pourmarkets');
    });

    // Toggle Include Expired on to reveal @hyper_founder
    fireEvent.click(screen.getByRole('switch', { name: /Include Expired/i }));
    await waitFor(() => {
      expect(screen.getByText('@hyper_founder')).toBeInTheDocument();
    });

    // Filter by @handle
    const searchInput = screen.getByRole('searchbox');
    fireEvent.change(searchInput, { target: { value: '@kinetiq_ai' } });
    await waitFor(() => {
      expect(screen.getByText('@kinetiq_ai')).toBeInTheDocument();
      expect(screen.queryByText('@pourmarkets')).not.toBeInTheDocument();
    });

    // Open XClaimModal and dismiss with Esc
    fireEvent.click(screen.getByRole('button', { name: /Verify @handle & Claim/i }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(
      within(dialog).getByRole('button', { name: /Verify with X \(OAuth2 PKCE\)/i }),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows Preview Mode notice on X OAuth start in preview and renders Claim Bound Fees for bound wallet', async () => {
    const owner = '0x8888000000000000000000000000000000000001' as const;
    wagmiMock.isConnected = true;
    wagmiMock.address = owner;

    const previewVault = listPreviewUnclaimedXVaults({ limit: 1 }).items[0]!;
    const boundVault = { ...previewVault, boundWallet: owner, boundXUserId: '123456' };

    renderWithProviders(
      <UnclaimedVaultCard vault={boundVault} isPreview={true} onOpenClaimModal={() => {}} />,
    );
    expect(screen.getByRole('button', { name: /Claim Bound Fees/i })).toBeInTheDocument();

    // Open XClaimModal in ClaimPage while connected and trigger Preview Mode OAuth notice
    renderWithProviders(<ClaimPage />);
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /Verify @handle & Claim/i }).length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getAllByRole('button', { name: /Verify @handle & Claim/i })[0]!);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Verify with X \(OAuth2 PKCE\)/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/Preview Mode/i);
  });
});
