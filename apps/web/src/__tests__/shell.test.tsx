import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { AppShell } from '@/components/layout/AppShell';
import { Footer } from '@/components/layout/Footer';
import { Navbar } from '@/components/layout/Navbar';
import { ReferralBanner } from '@/components/layout/ReferralBanner';
import { TopLiveStrip } from '@/components/layout/TopLiveStrip';
import { WalletModal } from '@/components/layout/WalletModal';
import { AssetBadge, resolveAssetMeta } from '@/components/ui/AssetBadge';
import { CopyAddress } from '@/components/ui/CopyAddress';
import { FreshnessPill } from '@/components/ui/FreshnessPill';
import { TokenAvatar } from '@/components/ui/TokenAvatar';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import { PREVIEW_GOLD_ADDRESS, PREVIEW_SILVER_ADDRESS, getPreviewStats } from '@/lib/previewData';

const navigationMock = vi.hoisted(() => ({
  pathname: '/',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationMock.pathname,
}));

interface MockConnector {
  readonly id: string;
  readonly uid?: string;
  readonly name: string;
  readonly type: string;
  readonly icon?: string;
  readonly getProvider?: () => Promise<unknown>;
}

const DEFAULT_CONNECTORS: MockConnector[] = [
  { id: 'injected', uid: 'uid-injected', name: 'Injected', type: 'injected' },
];

const wagmiMock = vi.hoisted(() => ({
  address: undefined as `0x${string}` | undefined,
  isConnected: false,
  chainId: 99901,
  accountChainId: undefined as number | undefined,
  activeConnector: undefined as MockConnector | undefined,
  connectors: [{ id: 'injected', uid: 'uid-injected', name: 'Injected', type: 'injected' }] as MockConnector[],
  connectAsync: vi.fn(),
  connectReset: vi.fn(),
  disconnect: vi.fn(),
  disconnectAsync: vi.fn(),
  switchChainAsync: vi.fn(),
}));

vi.mock('wagmi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('wagmi')>();
  return {
    ...actual,
    useAccount: () => ({
      address: wagmiMock.address,
      isConnected: wagmiMock.isConnected,
      chainId: wagmiMock.accountChainId ?? wagmiMock.chainId,
      connector: wagmiMock.activeConnector,
    }),
    useChainId: () => wagmiMock.chainId,
    useConnect: () => ({
      connectors: wagmiMock.connectors,
      connect: wagmiMock.connectAsync,
      connectAsync: wagmiMock.connectAsync,
      reset: wagmiMock.connectReset,
      isPending: false,
      error: null,
    }),
    useDisconnect: () => ({
      disconnect: wagmiMock.disconnect,
      disconnectAsync: wagmiMock.disconnectAsync,
    }),
    useSwitchChain: () => ({
      switchChain: wagmiMock.switchChainAsync,
      switchChainAsync: wagmiMock.switchChainAsync,
      isPending: false,
      error: null,
    }),
  };
});

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationMock.pathname = '/';
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.accountChainId = undefined;
  wagmiMock.activeConnector = undefined;
  wagmiMock.connectors = [...DEFAULT_CONNECTORS];
  wagmiMock.connectAsync.mockReset();
  wagmiMock.connectReset.mockReset();
  wagmiMock.disconnect.mockReset();
  wagmiMock.disconnectAsync.mockReset().mockResolvedValue(undefined);
  wagmiMock.switchChainAsync.mockReset();
});

afterEach(() => {
  delete (window as Window & { ethereum?: unknown }).ethereum;
});

describe('AssetBadge and resolveAssetMeta', () => {
  it('resolves Elysium hard asset addresses and preview bullion addresses to exact Sunlit Foundry tones', () => {
    expect(resolveAssetMeta(ELYSIUM_ADDRESSES.HYPE)).toEqual({
      symbol: 'HYPE',
      label: 'HYPE',
      tone: 'gold',
    });
    expect(resolveAssetMeta(ELYSIUM_ADDRESSES.EQSPCX.toLowerCase())).toEqual({
      symbol: 'EQSPCX',
      label: 'SpaceX',
      tone: 'spacex',
    });
    expect(resolveAssetMeta(ELYSIUM_ADDRESSES.WNVDAX)).toEqual({
      symbol: 'wNVDAx',
      label: 'NVIDIA',
      tone: 'emerald',
    });
    expect(resolveAssetMeta(ELYSIUM_ADDRESSES.KHYPE)).toEqual({
      symbol: 'kHYPE',
      label: 'kHYPE',
      tone: 'emerald',
    });
    expect(resolveAssetMeta(PREVIEW_GOLD_ADDRESS)).toEqual({
      symbol: 'GOLD',
      label: 'Gold',
      tone: 'gold',
    });
    expect(resolveAssetMeta(PREVIEW_SILVER_ADDRESS)).toEqual({
      symbol: 'SILVER',
      label: 'Silver',
      tone: 'silver',
    });
  });

  it('resolves all special protocol and filter tags', () => {
    const expectedTags = [
      ['x-claimable', 'X-Claimable', 'x-claim'],
      ['cto', 'Montra CTO', 'cto'],
      ['gold', 'Gold', 'gold'],
      ['silver', 'Silver', 'silver'],
      ['spacex', 'SpaceX', 'spacex'],
      ['nvda', 'NVIDIA', 'emerald'],
      ['tsla', 'Tesla', 'gold'],
      ['khype', 'kHYPE', 'emerald'],
      ['buyback', 'Daily Buyback', 'gold'],
      ['team', 'Team Vault', 'silver'],
    ] as const;

    for (const [tag, label, tone] of expectedTags) {
      const meta = resolveAssetMeta(tag);
      expect(meta.label).toBe(label);
      expect(meta.tone).toBe(tone);
    }
  });

  it('renders high-contrast badge-asset pill classes and safe unknown-address fallback', () => {
    render(
      <div>
        <AssetBadge address={ELYSIUM_ADDRESSES.EQSPCX} />
        <AssetBadge tag="cto" />
        <AssetBadge address="0x1234567890abcdef1234567890abcdef12345678" />
      </div>,
    );

    const spacexBadge = screen.getByText('SpaceX').closest('span');
    expect(spacexBadge).toHaveClass('badge-asset', 'badge-spacex');

    const ctoBadge = screen.getByText('Montra CTO').closest('span');
    expect(ctoBadge).toHaveClass('badge-asset', 'badge-cto');

    const unknownBadge = screen.getByText('0x1234...5678').closest('span');
    expect(unknownBadge).toHaveClass('badge-asset', 'badge-silver');
  });
});

describe('TokenAvatar', () => {
  it('renders a warm porcelain monogram fallback when imageUrl is null', () => {
    render(<TokenAvatar symbol="AURE" name="Aurelia Bullion" imageUrl={null} />);

    expect(screen.queryByRole('img', { name: 'Aurelia Bullion (AURE)' })).toBeInTheDocument();
    expect(screen.getByText('AU')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('strictly refuses data: and javascript: URIs and falls back to monogram without rendering <img>', () => {
    const { rerender } = render(
      <TokenAvatar
        symbol="ORBIT"
        name="Orbital Foundry"
        imageUrl="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"
      />,
    );

    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('OR')).toBeInTheDocument();

    rerender(
      <TokenAvatar symbol="ORBIT" name="Orbital Foundry" imageUrl="javascript:alert(1)" />,
    );
    expect(document.querySelector('img')).toBeNull();

    rerender(
      <TokenAvatar
        symbol="ORBIT"
        name="Orbital Foundry"
        imageUrl="https://cdn.pourmarkets.xyz/orbit.png"
      />,
    );
    expect(document.querySelector('img')).toHaveAttribute('src', 'https://cdn.pourmarkets.xyz/orbit.png');
  });

  it('prefixes apiUrl on relative /v1/ image URLs and falls back on image error', () => {
    render(
      <TokenAvatar
        symbol="JENSN"
        name="Jensen Compute"
        imageUrl="/v1/tokens/0x1234/image"
        apiUrl="https://api.pourmarkets.xyz/"
      />,
    );

    const img = document.querySelector('img');
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute('src', 'https://api.pourmarkets.xyz/v1/tokens/0x1234/image');

    fireEvent.error(img!);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText('JE')).toBeInTheDocument();
  });
});

describe('FreshnessPill', () => {
  it('renders live, syncing, delayed, and stale states with formatted indexedBlock and Preview indicator', () => {
    const { rerender } = render(
      <FreshnessPill state="live" indexedBlock={12_480_512} isPreview={false} />,
    );
    expect(screen.getByText('Live')).toBeInTheDocument();
    expect(screen.getByText('#12,480,512')).toBeInTheDocument();
    expect(screen.queryByText('Preview')).not.toBeInTheDocument();

    rerender(<FreshnessPill state="syncing" indexedBlock={12_480_480} isPreview={true} />);
    expect(screen.getByText('Syncing')).toBeInTheDocument();
    expect(screen.getByText('Preview')).toBeInTheDocument();
    expect(screen.getByText('#12,480,480')).toBeInTheDocument();

    rerender(<FreshnessPill state="delayed" />);
    expect(screen.getByText('Delayed')).toBeInTheDocument();

    rerender(<FreshnessPill state="stale" />);
    expect(screen.getByText('Stale')).toBeInTheDocument();
  });
});

describe('CopyAddress', () => {
  it('highlights the 901d vanity suffix in molten amber and copies checksummed address to clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const lowercaseVanity = '0x0000000000000000000000000000000000ab901d';
    const checksummedVanity = '0x0000000000000000000000000000000000AB901D';

    render(<CopyAddress address={lowercaseVanity} />);

    const suffix = screen.getByText('901D');
    expect(suffix).toHaveClass('bg-[var(--pour-accent-soft)]', 'text-[var(--pour-accent-text)]');

    const button = screen.getByRole('button', {
      name: `Copy address ${checksummedVanity}`,
    });
    expect(button).toHaveClass('font-mono', 'tabular-nums');

    fireEvent.click(button);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(checksummedVanity);
      expect(screen.getByText('Copied')).toBeInTheDocument();
    });
  });

  it('renders non-vanity addresses without a 901d highlight pill and supports full display', () => {
    const regular = '0x1111111111111111111111111111111111111111';
    const { rerender } = render(<CopyAddress address={regular} />);

    expect(screen.getByText('0x1111...1111')).toBeInTheDocument();
    expect(screen.queryByText('901d')).not.toBeInTheDocument();

    rerender(<CopyAddress address={regular} truncate={false} />);
    expect(screen.getByText(regular)).toBeInTheDocument();
  });
});

describe('TopLiveStrip', () => {
  it('renders live Buyback Pot ticker with hydration-safe --:--:-- on SSR and live UTC countdown on client', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T23:59:45Z'));

    try {
      const ssrHtml = renderToString(
        <Providers>
          <TopLiveStrip />
        </Providers>,
      );
      expect(ssrHtml).toContain('Buyback Pot');
      expect(ssrHtml).toContain('--:--:--');

      const queryClient = new QueryClient();
      const customStats = {
        ...getPreviewStats(),
        dailyPotUsd: '6250.00',
        dailyPotHype: (250n * 10n ** 18n).toString(),
      };
      queryClient.setQueryData(pourQueryKeys.stats(), {
        data: customStats,
        isPreview: false,
      });

      render(
        <Providers queryClient={queryClient}>
          <TopLiveStrip />
        </Providers>,
      );

      expect(screen.getByText(/\$6,250\.00/)).toBeInTheDocument();
      expect(screen.getByText(/250 HYPE/)).toBeInTheDocument();
      expect(screen.getByText(/00:00:15/)).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(screen.getByText(/00:00:13/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('WalletModal', () => {
  it('closes on Escape key and backdrop click when open', () => {
    const onClose = vi.fn();
    render(
      <Providers>
        <WalletModal open={true} onClose={onClose} />
      </Providers>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('shows clear feedback when no browser extension is installed and renders safe mobile wallet deep-links', () => {
    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    fireEvent.click(screen.getByRole('button', { name: /connect browser wallet/i }));
    expect(screen.getByText(/no browser wallet extension detected/i)).toBeInTheDocument();
    expect(wagmiMock.connectAsync).not.toHaveBeenCalled();

    const installMetaMaskLink = screen.getByRole('link', { name: /install browser extension/i });
    expect(installMetaMaskLink).toHaveAttribute('href', 'https://metamask.io/download/');
    expect(installMetaMaskLink).toHaveAttribute('rel', 'noopener noreferrer');

    for (const walletName of ['MetaMask', 'Rabby', 'OKX Wallet', 'Coinbase Wallet']) {
      const link = screen.getByRole('link', { name: new RegExp(`^${walletName}$`, 'i') });
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('href')).toMatch(/^https:\/\//);
    }
  });

  it('connects injected wallet when window.ethereum is present', async () => {
    (window as Window & { ethereum?: unknown }).ethereum = {
      request: vi.fn(),
    };
    wagmiMock.connectAsync.mockResolvedValueOnce(undefined);

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    fireEvent.click(screen.getByRole('button', { name: /connect browser wallet/i }));
    await waitFor(() => {
      expect(wagmiMock.connectAsync).toHaveBeenCalledTimes(1);
    });
  });

  it('renders connected vanity address, falls back to wallet_addEthereumChain on switchChain error, and disconnects', async () => {
    const ethereumRequest = vi.fn().mockResolvedValue(null);
    (window as Window & { ethereum?: unknown }).ethereum = {
      request: ethereumRequest,
    };

    wagmiMock.isConnected = true;
    wagmiMock.address = '0x000000000000000000000000000000000000901d';
    wagmiMock.chainId = 1;
    wagmiMock.switchChainAsync.mockRejectedValueOnce(new Error('Unrecognized chain ID'));

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    expect(screen.getByText('901d')).toBeInTheDocument();
    expect(screen.getByText(/Chain 1/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /switch to elysium \(99901\)/i }));
    await waitFor(() => {
      expect(wagmiMock.switchChainAsync).toHaveBeenCalledWith({ chainId: 99901 });
      expect(ethereumRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'wallet_addEthereumChain',
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /disconnect/i }));
    expect(wagmiMock.disconnect).toHaveBeenCalledTimes(1);
  });

  it('does not fallback to wallet_addEthereumChain when user rejects chain switch (code 4001)', async () => {
    const ethereumRequest = vi.fn();
    (window as Window & { ethereum?: unknown }).ethereum = {
      request: ethereumRequest,
    };
    wagmiMock.isConnected = true;
    wagmiMock.address = '0x000000000000000000000000000000000000901d';
    wagmiMock.chainId = 1;
    wagmiMock.switchChainAsync.mockRejectedValueOnce(
      Object.assign(new Error('User rejected request'), { code: 4001 }),
    );

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    fireEvent.click(screen.getByRole('button', { name: /switch to elysium \(99901\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/cancelled in your wallet/i)).toBeInTheDocument();
    });
    expect(ethereumRequest).not.toHaveBeenCalled();
  });

  it('lists EIP-6963 browser extensions with MetaMask first and connects directly even without window.ethereum', async () => {
    const rabbyConnector = {
      id: 'io.rabby',
      uid: 'uid-rabby',
      name: 'Rabby Wallet',
      type: 'injected',
      icon: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    };
    const metamaskConnector = {
      id: 'io.metamask',
      uid: 'uid-metamask',
      name: 'MetaMask',
      type: 'injected',
      icon: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    };
    wagmiMock.connectors = [
      { id: 'metaMask', uid: 'uid-mm-legacy', name: 'MetaMask', type: 'injected' },
      { id: 'injected', uid: 'uid-injected', name: 'Injected', type: 'injected' },
      rabbyConnector,
      metamaskConnector,
    ];
    wagmiMock.connectAsync.mockResolvedValueOnce(undefined);

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    // Must deduplicate MetaMask (1 button, not 2), attach no-referrer on extension icons, and show Rabby alongside it
    const mmButtons = screen.getAllByRole('button', { name: /metamask/i });
    expect(mmButtons).toHaveLength(1);
    expect(screen.getByRole('button', { name: /rabby wallet/i })).toBeInTheDocument();
    const icons = document.querySelectorAll('img');
    expect(icons.length).toBeGreaterThanOrEqual(2);
    icons.forEach((img) => {
      expect(img).toHaveAttribute('referrerpolicy', 'no-referrer');
    });

    fireEvent.click(mmButtons[0]!);
    await waitFor(() => {
      expect(wagmiMock.connectAsync).toHaveBeenCalledWith({ connector: metamaskConnector });
    });
  });

  it('shows clear guidance on pending MetaMask prompt (-32002) and auto-recovers on ConnectorAlreadyConnectedError', async () => {
    const metamaskConnector = {
      id: 'io.metamask',
      uid: 'uid-metamask',
      name: 'MetaMask',
      type: 'injected',
    };
    wagmiMock.connectors = [metamaskConnector];

    wagmiMock.connectAsync.mockRejectedValueOnce(
      Object.assign(new Error('Request already pending'), { code: -32002 }),
    );

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    fireEvent.click(screen.getByRole('button', { name: /metamask/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/already open/i);
    });

    const alreadyConnectedError = new Error('Connector already connected');
    alreadyConnectedError.name = 'ConnectorAlreadyConnectedError';
    wagmiMock.connectAsync
      .mockRejectedValueOnce(alreadyConnectedError)
      .mockResolvedValueOnce(undefined);

    fireEvent.click(screen.getByRole('button', { name: /metamask/i }));
    await waitFor(() => {
      expect(wagmiMock.disconnectAsync).toHaveBeenCalledTimes(1);
      expect(wagmiMock.connectAsync).toHaveBeenCalledTimes(3);
    });
  });

  it('uses account chainId (not default config chainId) and active connector provider for wallet_addEthereumChain', async () => {
    const activeProviderRequest = vi.fn().mockResolvedValue(null);
    const windowEthereumRequest = vi.fn().mockResolvedValue(null);
    (window as Window & { ethereum?: unknown }).ethereum = {
      request: windowEthereumRequest,
    };

    wagmiMock.isConnected = true;
    wagmiMock.address = '0x000000000000000000000000000000000000901d';
    // Config default is 99901, but MetaMask is actually on Ethereum Mainnet (1)
    wagmiMock.chainId = 99901;
    wagmiMock.accountChainId = 1;
    wagmiMock.activeConnector = {
      id: 'io.metamask',
      uid: 'uid-metamask',
      name: 'MetaMask',
      type: 'injected',
      getProvider: vi.fn().mockResolvedValue({ request: activeProviderRequest }),
    };
    wagmiMock.switchChainAsync.mockRejectedValueOnce(new Error('Unrecognized chain ID'));

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    expect(screen.getByText(/Chain 1/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /switch to elysium \(99901\)/i }));
    await waitFor(() => {
      expect(activeProviderRequest).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'wallet_addEthereumChain' }),
      );
    });
    expect(windowEthereumRequest).not.toHaveBeenCalled();
  });
});

describe('Navbar', () => {
  it('renders brand link, active route indicator, Portfolio route, Theme toggle, Launch CTA, and Connect button', () => {
    navigationMock.pathname = '/arena';
    const ssrHtml = renderToString(
      <Providers>
        <Navbar />
      </Providers>,
    );
    expect(ssrHtml).toContain('Connect');
    expect(ssrHtml).toContain('Launch');

    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    const arenaLink = screen.getByRole('link', { name: 'Arena' });
    expect(arenaLink).toHaveAttribute('aria-current', 'page');
    expect(arenaLink).toHaveAttribute('href', '/arena');

    expect(screen.getByRole('link', { name: 'Explore' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Portfolio' })).toHaveAttribute('href', '/portfolio');
    expect(screen.getByRole('link', { name: 'Claim X' })).toHaveAttribute('href', '/claim');
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', '/docs');
    expect(screen.getAllByRole('link', { name: /^Launch$/i })[0]).toHaveAttribute('href', '/launch');

    fireEvent.click(screen.getByRole('button', { name: /^Connect$/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows connected wallet pill after mount and toggles accessible 390px mobile drawer', () => {
    wagmiMock.isConnected = true;
    wagmiMock.address = '0x000000000000000000000000000000000000901d';
    wagmiMock.chainId = 99901;

    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    expect(screen.getByRole('button', { name: /0x0000\.\.\.901d/i })).toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: /open menu/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const controlsId = toggle.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const drawer = document.getElementById(controlsId!);
    expect(drawer).not.toBeNull();
    expect(drawer).toHaveTextContent('Arena');
    expect(drawer).toHaveTextContent('Portfolio');

    const drawerArenaLink = drawer!.querySelector('a[href="/arena"]');
    expect(drawerArenaLink).not.toBeNull();
    drawerArenaLink!.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(drawerArenaLink!);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('ReferralBanner', () => {
  it('renders only after mount for a valid non-self referrer and dismisses cleanly', () => {
    const refAddr = '0x3333333333333333333333333333333333333333';
    window.history.replaceState({}, '', `/?ref=${refAddr}`);

    const ssrHtml = renderToString(
      <Providers>
        <ReferralBanner />
      </Providers>,
    );
    expect(ssrHtml).toBe('');

    const { rerender } = render(
      <Providers>
        <ReferralBanner />
      </Providers>,
    );

    const banner = screen.getByRole('status', { name: /referral attribution/i });
    expect(banner).toHaveTextContent(
      'Referred by 0x3333...3333 · 25% of protocol fees go to your referrer at zero extra cost',
    );

    // Anti-self-referral check when connected account matches referrer
    wagmiMock.isConnected = true;
    wagmiMock.address = refAddr;
    rerender(
      <Providers>
        <ReferralBanner />
      </Providers>,
    );
    expect(screen.queryByText(/Referred by/i)).not.toBeInTheDocument();

    // Restore non-self connected wallet and dismiss
    wagmiMock.address = '0x4444444444444444444444444444444444444444';
    rerender(
      <Providers>
        <ReferralBanner />
      </Providers>,
    );
    fireEvent.click(screen.getByRole('button', { name: /dismiss referral banner/i }));
    expect(screen.queryByText(/Referred by/i)).not.toBeInTheDocument();
    expect(window.localStorage.getItem('pour:referrer')).toBeNull();
  });
});

describe('Footer', () => {
  it('renders brand mark, Elysium 99901 network pill, Protocol/Resources links, and non-custodial notice', () => {
    render(<Footer />);

    expect(screen.getByText('POUR')).toBeInTheDocument();
    expect(screen.getByText(/99901/)).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Explore' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Daily Arena' })).toHaveAttribute('href', '/arena');
    expect(screen.getByRole('link', { name: 'Claim X Vaults' })).toHaveAttribute('href', '/claim');
    expect(screen.getByRole('link', { name: 'Launch' })).toHaveAttribute('href', '/launch');
    expect(screen.getByRole('link', { name: 'Portfolio' })).toHaveAttribute('href', '/portfolio');
    expect(screen.getByRole('link', { name: 'Migrate from Montra' })).toHaveAttribute('href', '/cto');
    expect(screen.getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', '/docs');

    const githubLink = screen.getByRole('link', { name: /github/i });
    expect(githubLink).toHaveAttribute('href', 'https://github.com/Pourmarkets/pour');
    expect(githubLink).toHaveAttribute('rel', 'noopener noreferrer');

    const explorerLink = screen.getByRole('link', { name: /elysium explorer/i });
    expect(explorerLink).toHaveAttribute('href', 'https://explorer.elysium.kinetiq.xyz');
    expect(explorerLink).toHaveAttribute('rel', 'noopener noreferrer');

    expect(screen.getByText(/non-custodial/i)).toBeInTheDocument();
  });
});

describe('AppShell', () => {
  it('composes TopLiveStrip, Navbar, ReferralBanner, main flex-1, and Footer cleanly', () => {
    window.history.replaceState({}, '', '/?ref=0x3333333333333333333333333333333333333333');

    const ssrHtml = renderToString(
      <Providers>
        <AppShell>
          <div>Page Content</div>
        </AppShell>
      </Providers>,
    );
    expect(ssrHtml).toContain('Buyback Pot');
    expect(ssrHtml).toContain('<main class="flex-1"><div>Page Content</div></main>');

    render(
      <Providers>
        <AppShell>
          <section data-testid="child-view">Foundry Main Content</section>
        </AppShell>
      </Providers>,
    );

    const main = screen.getByRole('main');
    expect(main).toHaveClass('flex-1');
    expect(main).toContainElement(screen.getByTestId('child-view'));
    expect(screen.getByLabelText('Live market ticker')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: /referral attribution/i })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
  });
});
