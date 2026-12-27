import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { type ReactElement } from 'react';
import { getAddress } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ArenaPage, { metadata as arenaMetadata } from '@/app/arena/page';
import { metadata as claimMetadata } from '@/app/claim/page';
import CtoPage, { metadata as ctoMetadata } from '@/app/cto/page';
import { metadata as docsMetadata } from '@/app/docs/page';
import { generateMetadata as generateDocSlugMetadata } from '@/app/docs/[slug]/page';
import { metadata as feesMetadata } from '@/app/fees/page';
import LaunchPage, { metadata as launchMetadata } from '@/app/launch/page';
import { metadata as rootMetadata } from '@/app/layout';
import MarketsPage, { metadata as marketsMetadata } from '@/app/markets/page';
import { metadata as portfolioMetadata } from '@/app/portfolio/page';
import { Providers } from '@/components/Providers';
import { ArenaOverview } from '@/components/arena/ArenaOverview';
import { DocsView } from '@/components/docs/DocsView';
import { TokenDirectory } from '@/components/home/TokenDirectory';
import { AssetBadge } from '@/components/ui/AssetBadge';
import { ALL_DOC_SECTIONS } from '@/lib/docs';
import { getPreviewArenaLeaderboard } from './fixtures/previewData';

const ALLOWED_INFO_LINE = 'Works with tokens launched on Montra.';

const navMock = vi.hoisted(() => ({
  search: '',
  push: vi.fn(),
  replace: vi.fn(),
}));

const wagmiMock = vi.hoisted(() => ({
  readContractByFn: {} as Record<string, unknown>,
  readContractLoadingByFn: {} as Record<string, boolean>,
  readContractErrorByFn: {} as Record<string, boolean>,
}));

vi.mock('next/font/local', () => ({
  default: () => ({ variable: 'mock-font' }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/cto',
  useRouter: () => ({
    push: navMock.push,
    replace: navMock.replace,
  }),
  useSearchParams: () => new URLSearchParams(navMock.search),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: undefined,
      isConnected: false,
      chainId: 99901,
      connector: undefined,
    }),
    useBalance: () => ({ data: undefined, isLoading: false }),
    useReadContract: (params?: { functionName?: string }) => {
      const fn = params?.functionName ?? '';
      return {
        data: wagmiMock.readContractByFn[fn],
        isLoading: wagmiMock.readContractLoadingByFn[fn] ?? false,
        isError: wagmiMock.readContractErrorByFn[fn] ?? false,
        refetch: vi.fn(),
      };
    },
    useReadContracts: () => ({
      data: undefined,
      isLoading: false,
      isPending: false,
      refetch: vi.fn(),
    }),
    useWriteContract: () => ({
      writeContractAsync: vi.fn(),
      isPending: false,
    }),
    useWaitForTransactionReceipt: () => ({
      isLoading: false,
      isSuccess: false,
      isError: false,
    }),
    useSwitchChain: () => ({
      switchChainAsync: vi.fn(),
      isPending: false,
    }),
    useSignMessage: () => ({
      signMessageAsync: vi.fn(),
    }),
  };
});

const CONTRACT_ENV_KEYS = [
  'NEXT_PUBLIC_APP_LIVE',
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

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const backup = new Map<string, string | undefined>();
  for (const key of CONTRACT_ENV_KEYS) {
    backup.set(key, process.env[key]);
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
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

const LIVE_CONTRACTS_ENV: Record<string, string> = {
  NEXT_PUBLIC_APP_LIVE: 'true',
  NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS: '0x1111000000000000000000000000000000000001',
  NEXT_PUBLIC_LAUNCH_HOOK_ADDRESS: '0x1111000000000000000000000000000000000002',
  NEXT_PUBLIC_ZAP_ROUTER_ADDRESS: '0x1111000000000000000000000000000000000003',
  NEXT_PUBLIC_DIVIDEND_VAULT_ADDRESS: '0x1111000000000000000000000000000000000004',
  NEXT_PUBLIC_SOCIAL_FEE_VAULT_ADDRESS: '0x1111000000000000000000000000000000000005',
  NEXT_PUBLIC_REFERRAL_VAULT_ADDRESS: '0x1111000000000000000000000000000000000006',
  NEXT_PUBLIC_DAILY_ARENA_ADDRESS: '0x1111000000000000000000000000000000000007',
  NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS: '0x1111000000000000000000000000000000000008',
  NEXT_PUBLIC_POUR_LENS_ADDRESS: '0x1111000000000000000000000000000000000009',
};

function renderWithProviders(ui: ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<Providers queryClient={qc}>{ui}</Providers>);
}

function collectVisibleAndAriaText(container: HTMLElement): string {
  const parts: string[] = [container.textContent ?? ''];
  for (const el of container.querySelectorAll('[aria-label], [title], [placeholder]')) {
    const aria = el.getAttribute('aria-label');
    const title = el.getAttribute('title');
    const placeholder = el.getAttribute('placeholder');
    if (aria) parts.push(aria);
    if (title) parts.push(title);
    if (placeholder) parts.push(placeholder);
  }
  return parts.join('\n');
}

afterEach(() => {
  navMock.search = '';
  navMock.push.mockReset();
  navMock.replace.mockReset();
  wagmiMock.readContractByFn = {};
  wagmiMock.readContractLoadingByFn = {};
  wagmiMock.readContractErrorByFn = {};
});

describe('Neutral migration copy regression guard', () => {
  it('contains zero competitor references in route metadata and docs catalog/keywords', async () => {
    const staticMetas = [
      rootMetadata,
      ctoMetadata,
      launchMetadata,
      arenaMetadata,
      marketsMetadata,
      docsMetadata,
      feesMetadata,
      claimMetadata,
      portfolioMetadata,
    ];

    for (const meta of staticMetas) {
      expect(JSON.stringify(meta)).not.toMatch(/montra/i);
    }

    for (const section of ALL_DOC_SECTIONS) {
      const slugMeta = await generateDocSlugMetadata({
        params: Promise.resolve({ slug: section.slug }),
      });
      expect(JSON.stringify(slugMeta)).not.toMatch(/montra/i);
      expect(section.label).not.toMatch(/montra/i);
      expect(section.summary).not.toMatch(/montra/i);
      expect(section.keywords).not.toMatch(/montra/i);
    }
  });

  it('renders the single allowed info line inside /cto Migrate a token and zero other mentions across all /cto states', () => {
    // Gate view when appLive=false
    withEnv({ NEXT_PUBLIC_APP_LIVE: 'false' }, () => {
      const { container, unmount } = renderWithProviders(<CtoPage />);
      expect(collectVisibleAndAriaText(container)).not.toMatch(/montra/i);
      unmount();
    });

    // Live /cto page — both tabs & every migration verification state
    withEnv(LIVE_CONTRACTS_ENV, () => {
      const { container, rerender, unmount } = renderWithProviders(<CtoPage />);

      // Native tab ("Community takeover") must have zero mentions
      expect(screen.getByRole('tab', { name: 'Community takeover' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'Migrate a token' })).toHaveAttribute('aria-selected', 'false');
      expect(collectVisibleAndAriaText(container)).not.toMatch(/montra/i);

      // Switch to Migrate tab ("Migrate a token") — URL must use ?tab=migrate, never ?tab=montra
      fireEvent.click(screen.getByRole('tab', { name: 'Migrate a token' }));
      expect(navMock.replace).toHaveBeenCalledWith('/cto?tab=migrate', { scroll: false });
      expect(screen.getByText(ALLOWED_INFO_LINE)).toBeInTheDocument();

      const assertOnlySingleAllowedLine = () => {
        const text = collectVisibleAndAriaText(container);
        const matches = text.match(/montra/gi) ?? [];
        expect(matches).toHaveLength(1);
        const stripped = text.replace(ALLOWED_INFO_LINE, '');
        expect(stripped).not.toMatch(/montra/i);
      };

      // State: empty
      assertOnlySingleAllowedLine();

      const input = screen.getByLabelText(/Original Token Address/i);
      const sampleOrigin = getAddress('0x7777000000000000000000000000000000000042');

      // State: invalid
      fireEvent.change(input, { target: { value: 'invalid' } });
      assertOnlySingleAllowedLine();

      // State: checking
      wagmiMock.readContractLoadingByFn = { ctoUsed: true };
      fireEvent.change(input, { target: { value: sampleOrigin } });
      rerender(
        <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <CtoPage />
        </Providers>,
      );
      assertOnlySingleAllowedLine();

      // State: unverified (error)
      wagmiMock.readContractLoadingByFn = {};
      wagmiMock.readContractErrorByFn = { ctoUsed: true };
      rerender(
        <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <CtoPage />
        </Providers>,
      );
      assertOnlySingleAllowedLine();

      // State: eligible
      wagmiMock.readContractErrorByFn = {};
      wagmiMock.readContractByFn = { ctoUsed: false, isRegistered: true };
      rerender(
        <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <CtoPage />
        </Providers>,
      );
      assertOnlySingleAllowedLine();

      // State: already-migrated
      wagmiMock.readContractByFn = { ctoUsed: true, isRegistered: true };
      rerender(
        <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <CtoPage />
        </Providers>,
      );
      assertOnlySingleAllowedLine();

      // State: not-registered
      wagmiMock.readContractByFn = { ctoUsed: false, isRegistered: false };
      rerender(
        <Providers queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <CtoPage />
        </Providers>,
      );
      expect(screen.getByText('Not eligible for migration')).toBeInTheDocument();
      assertOnlySingleAllowedLine();

      unmount();

      // Direct ?tab=migrate opens Migrate tab without redirect; legacy ?tab=montra silently replaces to ?tab=migrate
      navMock.replace.mockReset();
      navMock.search = 'tab=migrate';
      const directMigrate = renderWithProviders(<CtoPage />);
      expect(screen.getByRole('tab', { name: 'Migrate a token' })).toHaveAttribute('aria-selected', 'true');
      expect(navMock.replace).not.toHaveBeenCalled();
      expect(screen.getByText(ALLOWED_INFO_LINE)).toBeInTheDocument();
      directMigrate.unmount();

      navMock.replace.mockReset();
      navMock.search = 'tab=montra';
      const legacyRedirect = renderWithProviders(<CtoPage />);
      expect(screen.getByRole('tab', { name: 'Migrate a token' })).toHaveAttribute('aria-selected', 'true');
      expect(navMock.replace).toHaveBeenCalledWith('/cto?tab=migrate', { scroll: false });
      expect(screen.getByText(ALLOWED_INFO_LINE)).toBeInTheDocument();
      legacyRedirect.unmount();
    });
  });

  it('has zero competitor mentions across /launch, /arena, /markets, TokenDirectory, AssetBadge, and all /docs sections', () => {
    withEnv(LIVE_CONTRACTS_ENV, () => {
      // /launch with ?cto=... prefilled
      navMock.search = `cto=${getAddress('0x7777000000000000000000000000000000000001')}`;
      const launchRender = renderWithProviders(<LaunchPage />);
      expect(screen.getByText(/Relaunch an abandoned token/i)).toBeInTheDocument();
      expect(screen.getByText(/Migrated · 1\.2x Day-1 Boost/i)).toBeInTheDocument();
      expect(collectVisibleAndAriaText(launchRender.container)).not.toMatch(/montra/i);
      launchRender.unmount();
      navMock.search = '';

      // /arena + ArenaOverview
      const arenaPageRender = renderWithProviders(<ArenaPage />);
      expect(collectVisibleAndAriaText(arenaPageRender.container)).not.toMatch(/montra/i);
      arenaPageRender.unmount();

      const arenaOverviewRender = renderWithProviders(
        <ArenaOverview
          arena={getPreviewArenaLeaderboard(20431)}
          currentEpoch={20431}
          selectedEpoch={undefined}
          onSelectEpoch={() => {}}
          status="active"
          isPreview
        />,
      );
      expect(
        screen.getByText(/Day-1 migrations receive a 1\.2x rank boost\./i),
      ).toBeInTheDocument();
      expect(collectVisibleAndAriaText(arenaOverviewRender.container)).not.toMatch(/montra/i);
      arenaOverviewRender.unmount();

      // /markets + TokenDirectory
      const marketsRender = renderWithProviders(<MarketsPage />);
      expect(collectVisibleAndAriaText(marketsRender.container)).not.toMatch(/montra/i);
      marketsRender.unmount();

      const dirRender = renderWithProviders(<TokenDirectory />);
      expect(screen.getByRole('button', { name: 'Migrated' })).toBeInTheDocument();
      expect(collectVisibleAndAriaText(dirRender.container)).not.toMatch(/montra/i);
      dirRender.unmount();

      // AssetBadge
      const badgeRender = render(
        <div>
          <AssetBadge tag="cto" />
          <AssetBadge tag="community-cto" />
        </div>,
      );
      expect(screen.getByText('Migrated')).toBeInTheDocument();
      expect(screen.getByText('Community CTO')).toBeInTheDocument();
      expect(collectVisibleAndAriaText(badgeRender.container)).not.toMatch(/montra/i);
      badgeRender.unmount();

      // All /docs sections including /docs/cto, /docs/contracts, /docs/glossary
      for (const section of ALL_DOC_SECTIONS) {
        const docsRender = renderWithProviders(<DocsView activeSlug={section.slug} />);
        expect(collectVisibleAndAriaText(docsRender.container)).not.toMatch(/montra/i);
        if (section.slug === 'contracts') {
          expect(screen.getByText('Migration adapter')).toBeInTheDocument();
          expect(screen.getByText('Migration registry')).toBeInTheDocument();
        }
        docsRender.unmount();
      }
    });
  });
});
