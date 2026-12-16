import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { UnclaimedVaultCard, computeVaultExpiryState } from '@/components/claim/UnclaimedVaultCard';
import { TokenDirectory } from '@/components/home/TokenDirectory';
import ArenaPage from '@/app/arena/page';
import ClaimPage from '@/app/claim/page';
import HomePage from '@/app/page';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { installFixtureApiMock } from './fixtures/mockApi';
import {
  getPreviewArenaLeaderboard,
  getPreviewStats,
  listPreviewUnclaimedXVaults,
} from './fixtures/previewData';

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
  it('renders all redesigned home sections in exact tone order with live API data and zero data: URIs', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      const { container } = renderWithProviders(<HomePage />);

      expect(
        screen.getByRole('heading', {
          level: 1,
          name: /Memes with something real inside\./i,
        }),
      ).toBeInTheDocument();

      expect(screen.getByRole('link', { name: 'Launch a token' })).toHaveAttribute('href', '/launch');
      expect(screen.getByRole('link', { name: 'See live markets' })).toHaveAttribute('href', '/markets');

      await waitFor(() => {
        expect(screen.getByLabelText('Latest activity')).toBeInTheDocument();
        expect(screen.getByTestId('home-arena-pot')).toHaveTextContent(/185\.0\s*HYPE/);
        expect(within(screen.getByTestId('pouring-now-list')).getAllByRole('link')).toHaveLength(5);
      });

      const tonedSections = Array.from(container.querySelectorAll<HTMLElement>('section[data-tone]')).map(
        (section) => [section.id, section.dataset.tone],
      );
      expect(tonedSections).toEqual([
        ['top', 'paper'],
        ['inside', 'gold'],
        ['steps', 'paper'],
        ['fees', 'esp'],
        ['pouring', 'paper'],
        ['arena', 'gold'],
      ]);

      expect(screen.getByRole('tablist', { name: 'Reward asset' })).toBeInTheDocument();
      expect(screen.getByTestId('steps-example-badge')).toHaveTextContent('Example');
      expect(screen.getByText('Name it.')).toBeInTheDocument();
      expect(screen.getByText('Pair it, then fill it.')).toBeInTheDocument();
      expect(screen.getByText("Sign. It's live.")).toBeInTheDocument();
      expect(screen.getByText('Holders get paid.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Start a launch' })).toHaveAttribute('href', '/launch');

      expect(screen.getByText("To the creator's choice")).toBeInTheDocument();
      expect(screen.getByText('0.60')).toBeInTheDocument();
      expect(screen.getByText('0.14')).toBeInTheDocument();
      expect(screen.getByText('0.06')).toBeInTheDocument();

      expect(screen.getByRole('link', { name: 'All markets' })).toHaveAttribute('href', '/markets');
      expect(screen.getByRole('img', { name: 'The Pour cat, winning' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /View Arena leaderboard/i })).toHaveAttribute('href', '/arena');

      // No placeholder banner copy and zero data: URIs in rendered markup
      expect(container.textContent?.toLowerCase()).not.toContain('sample ' + 'data');
      expect(container.innerHTML).not.toMatch(/data:image/i);
      expect(container.innerHTML).not.toContain('data:');
      expect(container.querySelector('a a')).toBeNull();
      expect(container.querySelector('a button')).toBeNull();
    } finally {
      restoreApi();
    }
  });

  it('TokenDirectory filters across asset categories, searches by ticker/name, toggles Grid/Table view, changes sort order, and avoids nested interactive elements', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      const { container } = renderWithProviders(<TokenDirectory />);

      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Aurelia Bullion')).toBeInTheDocument();
      });

      // Ensure no nested <a> or <button> inside <a>
      expect(container.querySelector('a a')).toBeNull();
      expect(container.querySelector('a button')).toBeNull();

      // Toggle to Table view (with honest Activity column) and back to Grid view
      fireEvent.click(screen.getByRole('button', { name: 'Table view' }));
      const table = screen.getByRole('table');
      expect(table).toBeInTheDocument();
      expect(within(table).getByRole('columnheader', { name: 'Activity' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
      expect(screen.getByTestId('token-directory-grid')).toBeInTheDocument();

      // Filter by SpaceX
      fireEvent.click(screen.getByRole('button', { name: 'SpaceX' }));
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Orbital Foundry')).toBeInTheDocument();
        expect(within(grid).queryByText('Aurelia Bullion')).not.toBeInTheDocument();
      });

      // Filter by Montra CTO
      fireEvent.click(screen.getByRole('button', { name: 'Montra CTO' }));
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Jensen Compute')).toBeInTheDocument();
        expect(within(grid).getByText('Kinetiq Mint')).toBeInTheDocument();
        expect(within(grid).queryByText('Orbital Foundry')).not.toBeInTheDocument();
      });

      // Filter by X Vaults
      fireEvent.click(screen.getByRole('button', { name: 'X Vaults' }));
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Orbital Foundry')).toBeInTheDocument();
        expect(within(grid).getByText('Bullion Reserve')).toBeInTheDocument();
      });

      // Silver chip is hidden while catalog has no silver asset; KNTQ chip is rendered alongside kHYPE
      expect(screen.queryByRole('button', { name: 'Silver' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'KNTQ' })).toBeInTheDocument();

      // Filter by Gold
      fireEvent.click(screen.getByRole('button', { name: 'Gold' }));
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Aurelia Bullion')).toBeInTheDocument();
        expect(within(grid).getByText('Bullion Reserve')).toBeInTheDocument();
        expect(within(grid).queryByText('Silver Crucible')).not.toBeInTheDocument();
      });

      // Reset back to All and search by ticker/name
      fireEvent.click(screen.getByRole('button', { name: 'All' }));
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Silver Crucible')).toBeInTheDocument();
      });

      const searchInput = screen.getByRole('searchbox');
      fireEvent.change(searchInput, { target: { value: 'SLVRX' } });
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Silver Crucible')).toBeInTheDocument();
        expect(within(grid).queryByText('Aurelia Bullion')).not.toBeInTheDocument();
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
        expect(screen.getByText(/No markets match your filter/i)).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: /Reset Filters/i }));
      await waitFor(() => {
        const grid = screen.getByTestId('token-directory-grid');
        expect(within(grid).getByText('Aurelia Bullion')).toBeInTheDocument();
      });
    } finally {
      restoreApi();
    }
  });

  it('renders hydration-safe SSR markup for /, /arena, and /claim without data: URIs', () => {
    for (const page of [<HomePage key="home" />, <ArenaPage key="arena" />, <ClaimPage key="claim" />]) {
      const html = renderToString(<Providers>{page}</Providers>);
      expect(html).not.toContain('data:');
    }
    const hydratedQc = new QueryClient();
    hydratedQc.setQueryData(pourQueryKeys.arena(), {
      data: getPreviewArenaLeaderboard(),
      isPreview: false,
    });
    hydratedQc.setQueryData(pourQueryKeys.stats(), {
      data: getPreviewStats(),
      isPreview: false,
    });
    const homeSsr = renderToString(
      <Providers queryClient={hydratedQc}>
        <HomePage />
      </Providers>,
    );
    expect(homeSsr).toContain('<b>--</b><span>hours</span>');
    expect(homeSsr).toContain('<b>--</b><span>minutes</span>');
    expect(homeSsr).toContain('<b>--</b><span>seconds</span>');
  });
});

describe('Daily Buyback Arena page (/arena)', () => {
  it('renders epoch pot, 4 payout rules, token contenders with CTO 1.2x boost, Top-5 referrers, and switches epochs', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      renderWithProviders(<ArenaPage />);

      await waitFor(() => {
        expect(screen.getByText('$4,625.00')).toBeInTheDocument();
      });

      expect(
        screen.getByRole('heading', { name: /Daily HYPE Buyback Arena/i }),
      ).toBeInTheDocument();
      expect(screen.getByText('185 HYPE')).toBeInTheDocument();
      expect(screen.getByText('Active Epoch')).toBeInTheDocument();

      // 4 economics rules cards
      expect(screen.getByText('70% Token Buyback')).toBeInTheDocument();
      expect(screen.getByText('30% Top-5 Referrers')).toBeInTheDocument();
      expect(screen.getByText('≥ 15 Unique Buyers')).toBeInTheDocument();
      expect(screen.getByText('Surplus Rolls Over')).toBeInTheDocument();

      // Token leaderboard entries + CTO 1.2x badge + x/15 buyer progress
      expect(screen.getByText('$AURE')).toBeInTheDocument();
      expect(screen.getByText('$JENSN')).toBeInTheDocument();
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
    } finally {
      restoreApi();
    }
  });

  it('displays connected referrer claimable HYPE balance in Your Referrer Arena Prizes', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      wagmiMock.isConnected = true;
      wagmiMock.address = '0xb100000000000000000000000000000000000001';
      wagmiMock.readContractData = 12n * 10n ** 18n;

      renderWithProviders(<ArenaPage />);

      await waitFor(() => {
        expect(screen.getByText('Your Referrer Arena Prizes')).toBeInTheDocument();
      });
      expect(screen.getByText('12 HYPE')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Claim HYPE Prize/i })).toBeInTheDocument();
    } finally {
      restoreApi();
    }
  });
});

describe('Unclaimed X-Handle Fee Vaults page (/claim)', () => {
  it('renders canonical unclaimed X banner, filters by @handle, sorts by expiring soon, toggles expired, and opens/closes XClaimModal on Esc', async () => {
    const restoreApi = installFixtureApiMock();
    try {
      renderWithProviders(<ClaimPage />);

      expect(
        screen.getByRole('heading', { name: /Unclaimed X-Handle Fee Vaults/i }),
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByText('$7,100.00')).toBeInTheDocument();
        expect(screen.getByText('@sample_creator')).toBeInTheDocument();
        expect(screen.getByText('@kinetiq_ai')).toBeInTheDocument();
        expect(screen.getByText('@elysium_gold')).toBeInTheDocument();
      });
      expect(screen.queryByText('@hyper_founder')).not.toBeInTheDocument();

      // Sort by expiring soonest (sample_creator has earliest expiry among active: +5,174,400 < +5,178,600 < +5,182,200)
      fireEvent.click(screen.getByRole('button', { name: /Expiring Soon/i }));
      await waitFor(() => {
        const grid = screen.getByTestId('claim-vault-grid');
        const headings = within(grid).getAllByRole('heading', { level: 3 });
        expect(headings[0]).toHaveTextContent('@sample_creator');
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
        expect(screen.queryByText('@sample_creator')).not.toBeInTheDocument();
      });

      // Open XClaimModal and dismiss with Esc
      fireEvent.click(screen.getByRole('button', { name: /Verify @handle & Claim/i }));
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(
        within(dialog).getByRole('button', { name: /Sign in with X/i }),
      ).toBeInTheDocument();

      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
    } finally {
      restoreApi();
    }
  });

  it('shows unavailable API notice on X OAuth start when API URL is unset and renders Claim Linked Fees for bound wallet', async () => {
    const owner = '0x8888000000000000000000000000000000000001' as const;
    wagmiMock.isConnected = true;
    wagmiMock.address = owner;

    const sampleVault = listPreviewUnclaimedXVaults({ limit: 1 }).items[0]!;
    const boundVault = { ...sampleVault, boundWallet: owner, boundXUserId: '123456' };

    renderWithProviders(
      <UnclaimedVaultCard vault={boundVault} onOpenClaimModal={() => {}} />,
    );
    expect(screen.getByRole('button', { name: /Claim Linked Fees/i })).toBeInTheDocument();

    const restoreApi = installFixtureApiMock();
    try {
      renderWithProviders(<ClaimPage />);
      await waitFor(() => {
        expect(screen.getAllByRole('button', { name: /Verify @handle & Claim/i }).length).toBeGreaterThan(0);
      });
      // Simulate API offline before triggering Sign in with X
      restoreApi();
      fireEvent.click(screen.getAllByRole('button', { name: /Verify @handle & Claim/i })[0]!);
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: /Sign in with X/i }));
      expect(within(dialog).getByRole('alert')).toHaveTextContent(/live POUR API connection/i);
    } finally {
      restoreApi();
    }
  });

  it('formats active X vault tranche countdown as "Burns in X days if unclaimed" and preserves bound/reset states (H11)', () => {
    const now = 1_750_000_000;
    const active = computeVaultExpiryState(
      { expiresAt: now + 14 * 86_400 + 3_600, expired: false, boundWallet: null },
      { mounted: true, nowSeconds: now },
    );
    expect(active.expired).toBe(false);
    expect(active.label).toBe('Burns in 15 days if unclaimed');

    const lastDay = computeVaultExpiryState(
      { expiresAt: now + 3_600, expired: false, boundWallet: null },
      { mounted: true, nowSeconds: now },
    );
    expect(lastDay.label).toBe('Burns in 1 day if unclaimed');

    const expired = computeVaultExpiryState(
      { expiresAt: now - 10, expired: true, boundWallet: null },
      { mounted: true, nowSeconds: now },
    );
    expect(expired.expired).toBe(true);
    expect(expired.label).toBe('Expired — Sweepable');

    const resetAfterSweep = computeVaultExpiryState(
      { expiresAt: 0, expired: false, boundWallet: null },
      { mounted: true, nowSeconds: now },
    );
    expect(resetAfterSweep.expired).toBe(false);
    expect(resetAfterSweep.label).toContain('New 60-day window');

    const bound = computeVaultExpiryState(
      {
        expiresAt: now - 100,
        expired: false,
        boundWallet: '0x8888000000000000000000000000000000000001',
      },
      { mounted: true, nowSeconds: now },
    );
    expect(bound.expired).toBe(false);
    expect(bound.label).toBe('Linked · Never expires');

    // Rendered UnclaimedVaultCard displays the active tranche countdown.
    const sampleVault = listPreviewUnclaimedXVaults({ limit: 1 }).items[0]!;
    const activeVault = {
      ...sampleVault,
      boundWallet: null,
      expired: false,
      expiresAt: Math.floor(Date.now() / 1000) + 12 * 86_400,
    };
    renderWithProviders(
      <UnclaimedVaultCard vault={activeVault} onOpenClaimModal={() => {}} />,
    );
    expect(screen.getByText(/Burns in \d+ days? if unclaimed/i)).toBeInTheDocument();
  });
});
