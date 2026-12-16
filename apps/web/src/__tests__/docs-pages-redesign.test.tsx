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

vi.mock('next/navigation', () => ({
  usePathname: () => '/docs',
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

describe('DocsView (/docs) — 22 sections in 7 groups, search, links, and dynamic contracts', () => {
  it('renders all 7 groups, 22 anchored sections, internal links (/launch, /markets, /claim), and reference contracts fallback', () => {
    const { container } = render(<DocsPage />);

    expect(DOC_GROUPS).toHaveLength(7);
    const allItems = DOC_GROUPS.flatMap((g) => g.items);
    expect(allItems).toHaveLength(22);

    expect(screen.getByRole('heading', { name: 'How Pour works' })).toBeInTheDocument();
    for (const item of allItems) {
      expect(container.querySelector(`section#${item.id}`)).not.toBeNull();
    }

    // Internal links to /launch, /markets, and /claim
    expect(screen.getByRole('link', { name: 'Launch' })).toHaveAttribute('href', '/launch');
    expect(screen.getByRole('link', { name: 'Markets' })).toHaveAttribute('href', '/markets');
    expect(screen.getByRole('link', { name: 'the Claim page' })).toHaveAttribute('href', '/claim');
    expect(screen.getByRole('link', { name: 'Launch a token' })).toHaveAttribute('href', '/launch');

    // Reference fallback copy when deployed addresses aren't configured
    expect(
      screen.getByText(/Pour's contract addresses will be listed here after mainnet deployment/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Network: Elysium mainnet, chain ID 99901.')).toBeInTheDocument();
    expect(
      screen.getByText(/After a sweep, the 60-day timer resets so any new fees start their own 60-day claim window/i),
    ).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('data:');
  });

  it('filters sidebar links by link label and section body text, hides empty groups, jumps on Enter, and shows empty state', () => {
    render(<DocsView />);
    const search = screen.getByPlaceholderText('Search the docs');

    // Search by body text ("wash trading" appears in #d-arena)
    fireEvent.change(search, { target: { value: 'wash trading' } });
    expect(screen.getByRole('link', { name: 'Daily Arena' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'What Pour is' })).not.toBeInTheDocument();
    expect(screen.queryByText('Start here')).not.toBeInTheDocument();

    // Press Enter jumps to first match (#d-arena)
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(window.location.hash).toBe('#d-arena');

    // Non-matching query displays exact empty message
    fireEvent.change(search, { target: { value: 'zzzz-unmatched-term' } });
    expect(screen.getByText('Nothing matches that. Try another word.')).toBeInTheDocument();
  });

  it('lists deployed Pour contracts with explorer links when configured in webConfig', () => {
    withConfiguredContracts(() => {
      render(<DocsView />);
      const table = screen.getByTestId('docs-deployed-contracts');
      expect(table).toHaveTextContent('LaunchFactory');
      expect(table).toHaveTextContent('0x1111…0001');
      const link = table.querySelector('a[href*="/address/0x1111000000000000000000000000000000000001"]');
      expect(link).not.toBeNull();
    });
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
