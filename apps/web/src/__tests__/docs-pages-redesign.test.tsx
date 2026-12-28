import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ArenaPage from '@/app/arena/page';
import ClaimPage from '@/app/claim/page';
import CtoPage from '@/app/cto/page';
import DocsPage from '@/app/docs/page';
import NotFound from '@/app/not-found';
import PortfolioPage from '@/app/portfolio/page';
import { Providers } from '@/components/Providers';
import { DOC_GROUPS, DocsView } from '@/components/docs/DocsView';

const navMock = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
}));

const wagmiMock = vi.hoisted(() => ({
  readContractsOverride: undefined as
    | ((config?: {
        contracts?: readonly unknown[];
        query?: { enabled?: boolean; meta?: unknown };
      }) => {
        data: readonly { status: 'success' | 'failure'; result?: unknown }[] | undefined;
        isPending: boolean;
        isLoading: boolean;
      })
    | undefined,
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useReadContracts: (config?: {
      contracts?: readonly unknown[];
      query?: { enabled?: boolean; meta?: unknown };
    }) => {
      if (wagmiMock.readContractsOverride) {
        return wagmiMock.readContractsOverride(config);
      }
      return actual.useReadContracts(config as never);
    },
  };
});

vi.mock('next/navigation', () => ({
  usePathname: () => '/docs',
  useRouter: () => ({
    push: navMock.push,
    replace: navMock.replace,
  }),
  useSearchParams: () => new URLSearchParams(),
}));

function renderWithProviders(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<Providers queryClient={qc}>{ui}</Providers>);
}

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

function withConfiguredContracts(fn: () => void): void {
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

  try {
    fn();
  } finally {
    for (const [key, prev] of backup.entries()) {
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
  }
}

describe('DocsView (/docs) — 25 section routes in 7 groups, search, roadmap, links, and dynamic contracts', () => {
  it('renders all 7 groups, 25 section links without hashes, internal links (/launch, /markets, /claim, /vaults), and reference contracts fallback', () => {
    const { container, rerender } = render(<DocsPage />);

    expect(DOC_GROUPS).toHaveLength(7);
    const allItems = DOC_GROUPS.flatMap((g) => g.items);
    expect(allItems).toHaveLength(25);

    expect(screen.getByRole('heading', { name: 'How Pour works' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What Pour is' })).toBeInTheDocument();
    for (const item of allItems) {
      expect(screen.getByRole('link', { name: item.label })).toHaveAttribute(
        'href',
        `/docs/${item.slug}`,
      );
    }

    // Internal links to /launch, /markets, and /claim across sections
    rerender(<DocsView activeSlug="quick-start" />);
    expect(screen.getByRole('link', { name: 'Launch' })).toHaveAttribute('href', '/launch');
    expect(screen.getByRole('link', { name: 'Markets' })).toHaveAttribute('href', '/markets');
    expect(screen.getByRole('link', { name: 'Launch a token' })).toHaveAttribute('href', '/launch');

    rerender(<DocsView activeSlug="x-vault" />);
    expect(screen.getByRole('link', { name: 'the Claim page' })).toHaveAttribute('href', '/claim');
    expect(
      screen.getByText(/After a sweep, the 60-day timer resets so any new fees start their own 60-day claim window/i),
    ).toBeInTheDocument();

    // v5 $POUR buyback and team fee delivery copy (while CTO keeps its 48-hour timelock)
    rerender(<DocsView activeSlug="burn" />);
    expect(screen.getByText(/setPourPoolOnce/i)).toBeInTheDocument();
    expect(screen.getByText(/15-second cooldown/i)).toBeInTheDocument();
    expect(screen.queryByText(/48-hour/i)).not.toBeInTheDocument();

    rerender(<DocsView activeSlug="control" />);
    expect(screen.getByText(/setPourPoolOnce/i)).toBeInTheDocument();
    expect(screen.getByText(/pushTeamFees/i)).toBeInTheDocument();
    expect(screen.getByText(/claimTeamFees/i)).toBeInTheDocument();
    expect(screen.getByText(/after a 48-hour timelock/i)).toBeInTheDocument();

    // Reference fallback copy when deployed addresses aren't configured
    rerender(<DocsView activeSlug="contracts" />);
    expect(
      screen.getByText(/Pour's contract addresses will be listed here after mainnet deployment/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Network: Kinetiq Elysium, chain ID 99901.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ask on X.' })).toHaveAttribute(
      'href',
      'https://x.com/pourmarketsxyz',
    );
    expect(container.innerHTML).not.toContain('data:');
  });

  it('renders interactive /docs/roadmap with live, in-progress, and upcoming filters plus /docs/predict and /docs/alpha-vaults', () => {
    const { container, rerender } = render(<DocsView activeSlug="roadmap" />);
    expect(screen.getByRole('heading', { name: 'Protocol roadmap' })).toBeInTheDocument();
    expect(container.querySelectorAll('[data-roadmap-phase]')).toHaveLength(8);
    expect(container.querySelectorAll('[data-roadmap-status="live"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-roadmap-status="in-progress"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-roadmap-status="upcoming"]')).toHaveLength(4);

    fireEvent.click(screen.getByRole('tab', { name: /In Progress/i }));
    expect(container.querySelectorAll('[data-roadmap-phase]')).toHaveLength(1);
    expect(screen.getByText(/Official \$POUR TGE/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Upcoming/i }));
    expect(container.querySelectorAll('[data-roadmap-phase]')).toHaveLength(4);
    expect(screen.getByText(/Pour Credit/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /All phases/i }));
    expect(container.querySelectorAll('[data-roadmap-phase]')).toHaveLength(8);
    expect(container.innerHTML).not.toContain('data:');

    rerender(<DocsView activeSlug="predict" />);
    expect(screen.getByRole('heading', { name: 'PourPredict' })).toBeInTheDocument();
    expect(screen.getByText(/3-checkpoint sustained hold/i)).toBeInTheDocument();

    rerender(<DocsView activeSlug="alpha-vaults" />);
    expect(screen.getByRole('heading', { name: 'KNTQ Alpha Vaults' })).toBeInTheDocument();
    expect(screen.getByText(/emergencyProRataRedeem/i)).toBeInTheDocument();
  });

  it('filters sidebar links by link label and section keywords, hides empty groups, navigates on Enter without hashes, and shows empty state', () => {
    navMock.push.mockReset();
    render(<DocsView activeSlug="what" />);
    const search = screen.getByPlaceholderText('Search the docs');

    // Search by body text ("wash trading" appears in Daily Arena)
    fireEvent.change(search, { target: { value: 'wash trading' } });
    expect(screen.getByRole('link', { name: 'Daily Arena' })).toHaveAttribute('href', '/docs/arena');
    expect(screen.queryByRole('link', { name: 'What Pour is' })).not.toBeInTheDocument();
    expect(screen.queryByText('Start here')).not.toBeInTheDocument();

    // Press Enter navigates to first match (/docs/arena) without hash
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(navMock.push).toHaveBeenCalledWith('/docs/arena');

    // Non-matching query displays exact empty message
    fireEvent.change(search, { target: { value: 'zzzz-unmatched-term' } });
    expect(screen.getByText('Nothing matches that. Try another word.')).toBeInTheDocument();
  });

  it('lists deployed Pour contracts including PourPredict and PourAlphaVaultFactory with explorer links when configured', () => {
    const prevPredict = process.env.NEXT_PUBLIC_POUR_PREDICT_ADDRESS;
    const prevVaultFactory = process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS;
    process.env.NEXT_PUBLIC_POUR_PREDICT_ADDRESS = '0x111100000000000000000000000000000000000a';
    process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS =
      '0x111100000000000000000000000000000000000b';
    try {
      withConfiguredContracts(() => {
        render(<DocsView activeSlug="contracts" />);
        const table = screen.getByTestId('docs-deployed-contracts');
        expect(table).toHaveTextContent('LaunchFactory');
        expect(table).toHaveTextContent('0x1111…0001');
        expect(table).toHaveTextContent('PourPredict');
        expect(table).toHaveTextContent('PourAlphaVaultFactory');
        const link = table.querySelector(
          'a[href*="/address/0x1111000000000000000000000000000000000001"]',
        );
        expect(link).not.toBeNull();
        expect(
          table.querySelector('a[href*="/address/0x111100000000000000000000000000000000000a"]'),
        ).not.toBeNull();
        expect(
          table.querySelector('a[href*="/address/0x111100000000000000000000000000000000000b"]'),
        ).not.toBeNull();
      });
    } finally {
      if (prevPredict === undefined) delete process.env.NEXT_PUBLIC_POUR_PREDICT_ADDRESS;
      else process.env.NEXT_PUBLIC_POUR_PREDICT_ADDRESS = prevPredict;
      if (prevVaultFactory === undefined)
        delete process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS;
      else process.env.NEXT_PUBLIC_POUR_ALPHA_VAULT_FACTORY_ADDRESS = prevVaultFactory;
    }
  });

  it('batches on-chain contract lookups on /docs/contracts and displays all 13 contracts linked to Blockscout', () => {
    let seenMeta: unknown;
    let seenCount = 0;
    wagmiMock.readContractsOverride = (config) => {
      seenMeta = config?.query?.meta;
      seenCount = config?.contracts?.length ?? 0;
      return {
        data: [
          { status: 'success', result: '0x2222000000000000000000000000000000000010' },
          { status: 'success', result: '0x2222000000000000000000000000000000000011' },
          { status: 'success', result: '0x2222000000000000000000000000000000000012' },
          { status: 'success', result: '0x2222000000000000000000000000000000000013' },
        ],
        isPending: false,
        isLoading: false,
      };
    };
    try {
      withConfiguredContracts(() => {
        renderWithProviders(<DocsView activeSlug="contracts" />);
        expect(seenCount).toBe(4);
        expect(seenMeta).toEqual({ skipBlockRefresh: true });
        const table = screen.getByTestId('docs-deployed-contracts');
        expect(table.querySelectorAll('tbody tr')).toHaveLength(13);
        for (const [label, addr] of [
          ['PourBuybackVault', '0x2222000000000000000000000000000000000010'],
          ['AssetRegistry', '0x2222000000000000000000000000000000000011'],
          ['HardAssetFiller', '0x2222000000000000000000000000000000000012'],
          ['MemeToken (Impl)', '0x2222000000000000000000000000000000000013'],
        ] as const) {
          expect(table).toHaveTextContent(label);
          expect(table.querySelector(`a[href*="/address/${addr}"]`)).not.toBeNull();
        }
      });
    } finally {
      wagmiMock.readContractsOverride = undefined;
    }
  });
});

describe('Restyled remaining pages (not-found, portfolio, arena, claim, cto)', () => {
  it('renders NotFound with sleeping cat, exact nap copy, and home link', () => {
    const { container } = render(<NotFound />);
    expect(screen.getByRole('heading', { name: 'This page went for a nap.' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back home/i })).toHaveAttribute('href', '/');
    expect(container.querySelector('[data-tone="paper"]')).not.toBeNull();
    expect(container.innerHTML).not.toContain('data:');
  });

  it('renders Portfolio, Arena, Claim, and CTO pages with data-tone="paper", .pour-ph header, and zero data: URIs', () => {
    for (const page of [
      <PortfolioPage key="portfolio" />,
      <ArenaPage key="arena" />,
      <ClaimPage key="claim" />,
      <CtoPage key="cto" />,
    ]) {
      const html = renderToString(<Providers>{page}</Providers>);
      expect(html).toContain('data-tone="paper"');
      expect(html).toContain('pour-ph');
      expect(html).not.toContain('data:');
    }

    renderWithProviders(<PortfolioPage />);
    expect(screen.getByRole('heading', { name: 'Portfolio' })).toBeInTheDocument();
  });
});
