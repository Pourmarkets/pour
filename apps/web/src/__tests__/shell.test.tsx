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
import { getPreviewStats } from './fixtures/previewData';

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
  balance: { value: 12_480_000_000_000_000_000n, decimals: 18 } as
    | { value: bigint; decimals: number }
    | undefined,
  connectors: [{ id: 'injected', uid: 'uid-injected', name: 'Injected', type: 'injected' }] as MockConnector[],
  connectAsync: vi.fn(),
  connectReset: vi.fn(),
  disconnect: vi.fn(),
  disconnectAsync: vi.fn(),
  switchChainAsync: vi.fn(),
  isSwitching: false,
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
    useBalance: () => ({
      data: wagmiMock.isConnected ? wagmiMock.balance : undefined,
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
      isPending: wagmiMock.isSwitching,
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
  wagmiMock.balance = { value: 12_480_000_000_000_000_000n, decimals: 18 };
  wagmiMock.connectors = [...DEFAULT_CONNECTORS];
  wagmiMock.connectAsync.mockReset();
  wagmiMock.connectReset.mockReset();
  wagmiMock.disconnect.mockReset();
  wagmiMock.disconnectAsync.mockReset().mockResolvedValue(undefined);
  wagmiMock.switchChainAsync.mockReset();
  wagmiMock.isSwitching = false;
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
    expect(resolveAssetMeta(ELYSIUM_ADDRESSES.XAUT0)).toEqual({
      symbol: 'XAUt0',
      label: 'Gold',
      tone: 'gold',
    });
  });

  it('resolves all special protocol and filter tags', () => {
    const expectedTags = [
      ['x-claimable', 'X-Claimable', 'x-claim'],
      ['cto', 'Migrated', 'cto'],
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

    const ctoBadge = screen.getByText('Migrated').closest('span');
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
  it('renders live Buyback Pot ticker with hydration-safe --:--:-- on SSR when stats are loaded, and renders nothing without stats', () => { return new Promise((resolve) => { resolve((() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T23:59:45Z'));

    try {
      // Without cached live stats, TopLiveStrip renders nothing (zero fabricated values)
      expect(
        renderToString(
          <Providers>
            <TopLiveStrip />
          </Providers>,
        ),
      ).toBe('');

      const queryClient = new QueryClient();
      const customStats = {
        ...getPreviewStats(),
        dailyPotUsd: '15412.50',
        dailyPotHype: (250n * 10n ** 18n).toString(),
        hypeUsdPrice: '61.65',
        hypeUsdAsOf: Math.floor(Date.now() / 1000) - 5,
      };
      queryClient.setQueryData(pourQueryKeys.stats(), {
        data: customStats,
        isPreview: false,
      });

      const ssrHtml = renderToString(
        <Providers queryClient={queryClient}>
          <TopLiveStrip />
        </Providers>,
      );
      expect(ssrHtml).toContain('Buyback Pot');
      expect(ssrHtml).toContain('--:--:--');

      render(
        <Providers queryClient={queryClient}>
          <TopLiveStrip />
        </Providers>,
      );

      expect(screen.getByText(/\$15,412\.50/)).toBeInTheDocument();
      expect(screen.getByText(/250 HYPE/)).toBeInTheDocument();
      expect(screen.getByText(/00:00:15/)).toBeInTheDocument();
      expect(screen.getByTestId('live-hype-price')).toHaveTextContent(/HYPE \$61\.65/);

      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(screen.getByText(/00:00:13/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  })()); }); });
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

  it('hides mobile deep-link tiles on desktop and shows them only on mobile when no browser extension is installed', () => {
    const originalUa = navigator.userAgent;
    try {
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
        configurable: true,
      });

      const { unmount } = render(
        <Providers>
          <WalletModal open={true} onClose={() => {}} />
        </Providers>,
      );

      fireEvent.click(screen.getByRole('button', { name: /connect browser wallet/i }));
      expect(screen.getByText(/no browser wallet extension detected/i)).toBeInTheDocument();
      expect(wagmiMock.connectAsync).not.toHaveBeenCalled();

      const installMetaMaskLink = screen.getByRole('link', { name: /install metamask extension/i });
      expect(installMetaMaskLink).toHaveAttribute('href', 'https://metamask.io/download/');
      expect(installMetaMaskLink).toHaveAttribute('rel', 'noopener noreferrer');
      expect(
        screen.getByText(/On a phone\? Open pourmarkets\.xyz inside your wallet app's browser\./i),
      ).toBeInTheDocument();

      // Desktop must NOT render mobile deep-link wallet tiles
      for (const walletName of ['MetaMask', 'Rabby', 'OKX Wallet', 'Coinbase Wallet']) {
        expect(screen.queryByRole('link', { name: new RegExp(`^${walletName}$`, 'i') })).toBeNull();
      }
      unmount();

      // Mobile user-agent renders the 4 mobile deep-link wallet tiles cleanly
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
        configurable: true,
      });

      render(
        <Providers>
          <WalletModal open={true} onClose={() => {}} />
        </Providers>,
      );

      for (const walletName of ['MetaMask', 'Rabby', 'OKX Wallet', 'Coinbase Wallet']) {
        const link = screen.getByRole('link', { name: new RegExp(`^${walletName}$`, 'i') });
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        expect(link).toHaveAttribute('target', '_blank');
        expect(link.getAttribute('href')).toMatch(/^https:\/\//);
      }
    } finally {
      Object.defineProperty(navigator, 'userAgent', {
        value: originalUa,
        configurable: true,
      });
    }
  });

  it('keeps MetaMask first in the list when another wallet announces via EIP-6963 and window.ethereum is MetaMask', () => {
    (window as Window & { ethereum?: unknown }).ethereum = {
      isMetaMask: true,
      request: vi.fn(),
    };
    const rabbyConnector = {
      id: 'io.rabby',
      uid: 'uid-rabby',
      name: 'Rabby Wallet',
      type: 'injected',
    };
    const legacyMetaMask = {
      id: 'metaMask',
      uid: 'uid-mm-legacy',
      name: 'MetaMask',
      type: 'injected',
    };
    wagmiMock.connectors = [
      legacyMetaMask,
      { id: 'injected', uid: 'uid-injected', name: 'Injected', type: 'injected' },
      rabbyConnector,
    ];

    render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    const walletButtons = screen
      .getAllByRole('button')
      .filter((btn) => btn.className.includes('pour-wl-row'));
    expect(walletButtons).toHaveLength(2);
    expect(walletButtons[0]).toHaveTextContent(/MetaMask/i);
    expect(walletButtons[1]).toHaveTextContent(/Rabby Wallet/i);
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

  it('clears the stale no-wallet alert as soon as a browser wallet announces (L-N1)', async () => {
    wagmiMock.connectors = [{ id: 'injected', uid: 'uid-injected', name: 'Injected', type: 'injected' }];

    const { rerender } = render(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    fireEvent.click(screen.getByRole('button', { name: /connect browser wallet/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/no browser wallet extension detected/i);
    });

    wagmiMock.connectors = [
      { id: 'injected', uid: 'uid-injected', name: 'Injected', type: 'injected' },
      { id: 'io.metamask', uid: 'uid-metamask', name: 'MetaMask', type: 'injected' },
    ];
    rerender(
      <Providers>
        <WalletModal open={true} onClose={() => {}} />
      </Providers>,
    );

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /metamask/i })).toBeInTheDocument();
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
  it('renders brand link, primary nav routes, Theme toggle, Launch CTA, and Connect wallet button', () => {
    navigationMock.pathname = '/arena';
    const ssrHtml = renderToString(
      <Providers>
        <Navbar />
      </Providers>,
    );
    expect(ssrHtml).toContain('Connect wallet');
    expect(ssrHtml).toContain('Launch a token');

    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    expect(screen.getByRole('link', { name: 'Pour home' })).toHaveAttribute('href', '/');

    const arenaLink = screen.getByRole('link', { name: 'Arena' });
    expect(arenaLink).toHaveAttribute('aria-current', 'page');
    expect(arenaLink).toHaveAttribute('href', '/arena');

    expect(screen.getByRole('link', { name: 'Markets' })).toHaveAttribute('href', '/markets');
    expect(screen.getByRole('link', { name: 'Swap' })).toHaveAttribute('href', '/swap');
    expect(screen.getByRole('link', { name: 'Launch' })).toHaveAttribute('href', '/launch');
    expect(screen.getByRole('link', { name: 'Fees' })).toHaveAttribute('href', '/fees');
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', '/docs');
    expect(screen.getByRole('link', { name: 'Launch a token' })).toHaveAttribute('href', '/launch');

    fireEvent.click(screen.getByRole('button', { name: /^Connect wallet$/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Connect a wallet' })).toBeInTheDocument();
  });

  it('shows connected wallet button, opens account menu with balance/copy/disconnect, and toggles 390px mobile drawer', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    wagmiMock.isConnected = true;
    wagmiMock.address = '0x000000000000000000000000000000000000901d';
    wagmiMock.chainId = 99901;
    wagmiMock.activeConnector = { id: 'io.metamask', name: 'MetaMask', type: 'injected' };

    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    const accountButton = screen.getByRole('button', { name: /0x0000…901d/i });
    expect(accountButton).toBeInTheDocument();

    fireEvent.click(accountButton);
    const menu = screen.getByRole('menu', { name: 'Wallet' });
    expect(menu).toHaveTextContent('MetaMask');
    expect(menu).toHaveTextContent('Elysium');
    expect(menu).toHaveTextContent('12.48 HYPE');
    expect(screen.getByRole('menuitem', { name: 'My tokens and dividends' })).toHaveAttribute(
      'href',
      '/portfolio',
    );

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy address' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('0x000000000000000000000000000000000000901d');
      expect(screen.getByRole('menuitem', { name: 'Copied' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('menuitem', { name: 'Disconnect' }));
    expect(wagmiMock.disconnect).toHaveBeenCalledTimes(1);

    const toggle = screen.getByRole('button', { name: /open menu/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const controlsId = toggle.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const drawer = document.getElementById(controlsId!);
    expect(drawer).not.toBeNull();
    expect(drawer).toHaveTextContent('Markets');
    expect(drawer).toHaveTextContent('Arena');

    const drawerArenaLink = drawer!.querySelector('a[href="/arena"]');
    expect(drawerArenaLink).not.toBeNull();
    drawerArenaLink!.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(drawerArenaLink!);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('shows Wrong network button and bottom pill with Switch to Elysium action when on another chain', async () => {
    wagmiMock.isConnected = true;
    wagmiMock.address = '0x000000000000000000000000000000000000901d';
    wagmiMock.chainId = 1;
    wagmiMock.accountChainId = 1;
    wagmiMock.switchChainAsync.mockResolvedValueOnce(undefined);

    render(
      <Providers>
        <Navbar />
      </Providers>,
    );

    const wrongBtn = screen.getByRole('button', { name: 'Wrong network' });
    expect(wrongBtn).toBeInTheDocument();

    const pill = screen.getByRole('status');
    expect(pill).toHaveTextContent('Your wallet is on another network');
    const switchPillBtn = screen.getByRole('button', { name: 'Switch to Elysium' });
    fireEvent.click(switchPillBtn);

    await waitFor(() => {
      expect(wagmiMock.switchChainAsync).toHaveBeenCalledWith({ chainId: 99901 });
    });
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
      'Referred by 0x3333...3333 · 0.10% of every trade (25% of the protocol fee) goes to your referrer at zero extra cost',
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
  it('renders espresso footer with display statement, sleeping cat, five links, and built-on-Elysium line', () => {
    render(<Footer />);

    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveAttribute('data-tone', 'esp');
    expect(footer).toHaveTextContent('Launch it.');
    expect(footer).toHaveTextContent('Let it purr.');
    expect(screen.getByRole('img', { name: 'Pour sleeping cat' })).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Markets' })).toHaveAttribute('href', '/markets');
    expect(screen.getByRole('link', { name: 'Swap' })).toHaveAttribute('href', '/swap');
    expect(screen.getByRole('link', { name: 'Launch' })).toHaveAttribute('href', '/launch');
    expect(screen.getByRole('link', { name: 'Arena' })).toHaveAttribute('href', '/arena');
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', '/docs');

    const xLink = screen.getByRole('link', { name: 'X' });
    expect(xLink).toHaveAttribute('href', 'https://x.com/pourmarketsxyz');
    expect(xLink).toHaveAttribute('rel', 'noopener noreferrer');

    expect(screen.getByText('pourmarkets.xyz · Built on Elysium')).toBeInTheDocument();
  });
});

describe('AppShell', () => {
  it('composes Navbar, ReferralBanner, main flex-1 with paper tone, and espresso Footer cleanly', () => {
    window.history.replaceState({}, '', '/?ref=0x3333333333333333333333333333333333333333');

    const ssrHtml = renderToString(
      <Providers>
        <AppShell>
          <div>Page Content</div>
        </AppShell>
      </Providers>,
    );
    expect(ssrHtml).toContain('Connect wallet');
    expect(ssrHtml).toContain('<main data-tone="paper" class="flex-1"><div>Page Content</div></main>');
    expect(ssrHtml).toContain('Launch it.');

    render(
      <Providers>
        <AppShell>
          <section data-testid="child-view">Foundry Main Content</section>
        </AppShell>
      </Providers>,
    );

    const main = screen.getByRole('main');
    expect(main).toHaveClass('flex-1');
    expect(main).toHaveAttribute('data-tone', 'paper');
    expect(main).toContainElement(screen.getByTestId('child-view'));
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: /referral attribution/i })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toHaveAttribute('data-tone', 'esp');
  });
});
