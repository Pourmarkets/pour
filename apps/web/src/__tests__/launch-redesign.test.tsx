import {
  ALLOWED_FEE_TIERS,
  BPS_DENOMINATOR,
  ELYSIUM_ADDRESSES,
  LAUNCH_FACTORY_ABI,
} from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import {
  type Address,
  encodeEventTopics,
  encodeAbiParameters,
  getAddress,
  parseEther,
  zeroAddress,
  zeroHash,
} from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { LaunchForm } from '@/components/launch/LaunchForm';
import { pourQueryKeys } from '@/hooks/useLiveStream';
import {
  DIRECT_QUOTE_OPTIONS,
  LAUNCH_PAIR_GROUPS,
  MAX_TEAM_SPLITS,
  type BuiltLaunchContractCall,
  buildLaunchContractArgs,
  getLaunchDividendRewardOptions,
  parseTeamSplitsTextarea,
} from '@/lib/launch';
import { PREVIEW_TOKENS } from '@/lib/previewData';
import type { TokenSummary } from '@/lib/schemas';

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
  readContractHandler: undefined as
    | ((config: { functionName?: string; args?: readonly unknown[]; address?: Address }) => {
        data: unknown;
      })
    | undefined,
  readContractsData: undefined as
    | readonly { status: 'success' | 'failure'; result?: unknown }[]
    | undefined,
  writeContractAsync: vi.fn(),
  switchChainAsync: vi.fn(),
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
      connector: undefined,
    }),
    useChainId: () => wagmiMock.chainId,
    useReadContract: (config: {
      functionName?: string;
      args?: readonly unknown[];
      address?: Address;
      query?: { enabled?: boolean };
    }) => {
      if (config.query?.enabled === false) {
        return { data: undefined, isLoading: false, refetch: vi.fn() };
      }
      if (wagmiMock.readContractHandler) {
        return {
          ...wagmiMock.readContractHandler(config),
          isLoading: false,
          refetch: vi.fn(),
        };
      }
      return { data: undefined, isLoading: false, refetch: vi.fn() };
    },
    useReadContracts: (config: { query?: { enabled?: boolean } }) => {
      if (config.query?.enabled === false) {
        return { data: undefined, isLoading: false };
      }
      return { data: wagmiMock.readContractsData, isLoading: false };
    },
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
      signMessageAsync: vi.fn(),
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
      switchChainAsync: wagmiMock.switchChainAsync,
      isPending: false,
      error: null,
    }),
  };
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

function renderWithProviders(ui: ReactElement, queryClient?: QueryClient) {
  const qc =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return {
    queryClient: qc,
    ...render(<Providers queryClient={qc}>{ui}</Providers>),
  };
}

/**
 * Mirrors every assertion in Solidity `LaunchFactory._validateLaunchParams`
 * so any mismatch between web params builder and on-chain validation fails immediately.
 */
function assertPassesLaunchFactoryValidate(
  built: BuiltLaunchContractCall,
  registry: {
    readonly enabledQuotes: ReadonlySet<string>;
    readonly enabledRewards: ReadonlySet<string>;
  },
): void {
  const { params, value } = built;
  const whype = getAddress(ELYSIUM_ADDRESSES.WHYPE);
  const nameBytes = new TextEncoder().encode(params.name).length;
  const symbolBytes = new TextEncoder().encode(params.symbol).length;

  expect(nameBytes).toBeGreaterThan(0);
  expect(nameBytes).toBeLessThanOrEqual(64);
  expect(symbolBytes).toBeGreaterThan(0);
  expect(symbolBytes).toBeLessThanOrEqual(16);

  expect(ALLOWED_FEE_TIERS.map(Number)).toContain(params.totalFeeBps);
  expect(registry.enabledQuotes.has(getAddress(params.quoteAsset).toLowerCase())).toBe(true);

  if (params.vaultMode === 0 || params.vaultMode === 2) {
    expect(registry.enabledRewards.has(getAddress(params.dividendRewardAsset).toLowerCase())).toBe(
      true,
    );
    expect(
      (params.quoteAsset === zeroAddress && params.dividendRewardAsset === whype) ||
        (params.quoteAsset === whype && params.dividendRewardAsset === zeroAddress),
    ).toBe(false);
  }

  if (params.vaultMode === 1 || params.vaultMode === 2) {
    expect(params.xHandleHash).not.toBe(zeroHash);
  }

  if (params.vaultMode === 4) {
    expect(params.teamSplits.length).toBeGreaterThan(0);
    expect(params.teamSplits.length).toBeLessThanOrEqual(MAX_TEAM_SPLITS);
    let sumBps = 0;
    for (const split of params.teamSplits) {
      expect(split.account).not.toBe(zeroAddress);
      expect(split.bps).toBeGreaterThan(0);
      sumBps += split.bps;
    }
    expect(sumBps).toBe(Number(BPS_DENOMINATOR));
  }

  if (params.quoteAsset === zeroAddress) {
    expect(value).toBe(params.devBuyQuote);
  } else {
    expect(value).toBe(0n);
  }

  if (params.devBuyQuote === 0n) {
    expect(params.minDevTokensOut).toBe(0n);
  }
}

function buildRegistryMulticallResults(
  enabledQuoteSymbols: readonly string[],
  enabledRewardSymbols: readonly string[],
): readonly { status: 'success'; result: boolean }[] {
  const quoteSet = new Set(enabledQuoteSymbols);
  const rewardSet = new Set(enabledRewardSymbols);
  return [
    ...DIRECT_QUOTE_OPTIONS.map((opt) => ({
      status: 'success' as const,
      result: quoteSet.has(opt.symbol),
    })),
    ...DIRECT_QUOTE_OPTIONS.map((opt) => ({
      status: 'success' as const,
      result: rewardSet.has(opt.symbol),
    })),
  ];
}

beforeEach(() => {
  navigationMock.pathname = '/launch';
  navigationMock.search = '';
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.readContractHandler = undefined;
  wagmiMock.readContractsData = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.switchChainAsync.mockReset();
  wagmiMock.txHash = undefined;
  wagmiMock.txReceipt = undefined;
  wagmiMock.txSuccess = false;
  wagmiMock.isWritePending = false;
  wagmiMock.isConfirming = false;
});

describe('Launch params builder — exhaustive pair x reward parity with LaunchFactory._validate', () => {
  it('includes XAUt0 and UETH in DIRECT_QUOTE_OPTIONS covering all 12 pairs across Crypto, Gold, and Stocks', () => {
    const symbols = DIRECT_QUOTE_OPTIONS.map((opt) => opt.symbol);
    expect(symbols).toEqual([
      'HYPE',
      'kHYPE',
      'KNTQ',
      'USDC',
      'UBTC',
      'UETH',
      'XAUt0',
      'wNVDAx',
      'EQSPCX',
      'wSPYx',
      'EQTSLA',
      'wQQQx',
    ]);
    expect(LAUNCH_PAIR_GROUPS.map((g) => g.label)).toEqual(['Crypto', 'Gold', 'Stocks']);
  });

  it('builds valid LaunchFactory params for every pair x every Pay holders in option, sending address(0) for native HYPE reward', () => {
    const allEnabled = new Set(
      DIRECT_QUOTE_OPTIONS.map((opt) => getAddress(opt.address).toLowerCase()),
    );
    const userSalt = `0x${'ab'.repeat(32)}` as const;
    let totalCombinationsTested = 0;

    for (const pair of DIRECT_QUOTE_OPTIONS) {
      const pairAddress = getAddress(pair.address);
      const rewardOptions = getLaunchDividendRewardOptions(pairAddress, allEnabled);

      expect(rewardOptions.length).toBeGreaterThanOrEqual(2);
      expect(rewardOptions[0]!.address).toBe(pairAddress);
      expect(rewardOptions[0]!.isSameAsPair).toBe(true);
      expect(rewardOptions[0]!.sublabel).toBe('same as pair');

      // Native HYPE pair must never expose WHYPE as reward; HYPE reward is always address(0)
      if (pairAddress === zeroAddress) {
        expect(rewardOptions.map((r) => r.address)).toEqual([
          zeroAddress,
          getAddress(ELYSIUM_ADDRESSES.KNTQ),
          getAddress(ELYSIUM_ADDRESSES.XAUT0),
        ]);
        expect(rewardOptions[0]!.address).toBe(zeroAddress);
      }

      for (const reward of rewardOptions) {
        expect(reward.address).not.toBe(getAddress(ELYSIUM_ADDRESSES.WHYPE));

        for (const vaultMode of [0, 2] as const) {
          const built = buildLaunchContractArgs({
            name: `Cat ${pair.symbol}`,
            symbol: 'CATF',
            quoteAsset: pairAddress,
            totalFeeBps: 100,
            antiSniperEnabled: false,
            vaultMode,
            dividendRewardAsset: reward.address,
            xHandle: vaultMode === 2 ? '@pourmarkets' : '',
            teamSplits: [],
            ctoOriginAddress: null,
            userSalt,
            saltSig: '0x',
            saltDeadline: 0n,
            devBuyQuoteWei: pairAddress === zeroAddress ? parseEther('0.25') : 1_000_000n,
            minDevTokensOut: 1n,
          });

          if (pairAddress === zeroAddress && reward.symbol === 'HYPE') {
            expect(built.params.dividendRewardAsset).toBe(zeroAddress);
          }

          assertPassesLaunchFactoryValidate(built, {
            enabledQuotes: allEnabled,
            enabledRewards: allEnabled,
          });
          totalCombinationsTested += 1;
        }
      }
    }

    // 12 pairs: KNTQ has 2 options, HYPE/USDC/other 9 have 3 options (36 reward combos * 2 modes = 72)
    expect(totalCombinationsTested).toBe(72);
  });

  it('rejects native HYPE pair with WHYPE dividend reward and parses team wallets textarea accurately', () => {
    const userSalt = `0x${'ab'.repeat(32)}` as const;
    expect(() =>
      buildLaunchContractArgs({
        name: 'Bad Combo',
        symbol: 'BADC',
        quoteAsset: zeroAddress,
        totalFeeBps: 100,
        antiSniperEnabled: false,
        vaultMode: 0,
        dividendRewardAsset: ELYSIUM_ADDRESSES.WHYPE,
        xHandle: '',
        teamSplits: [],
        ctoOriginAddress: null,
        userSalt,
        saltSig: '0x',
        saltDeadline: 0n,
        devBuyQuoteWei: 0n,
        minDevTokensOut: 0n,
      }),
    ).toThrow(/Wrapped HYPE/i);

    const parsed = parseTeamSplitsTextarea(
      '0x1111111111111111111111111111111111111111 60\n0x2222222222222222222222222222222222222222 40',
    );
    expect(parsed).toEqual([
      { account: '0x1111111111111111111111111111111111111111', bps: '6000' },
      { account: '0x2222222222222222222222222222222222222222', bps: '4000' },
    ]);
  });
});

describe('LaunchForm redesign — registry filtering, preview card, validation, and success state', () => {
  it('filters Paired with and Pay holders in via AssetRegistry multicall (testnet: HYPE only + HYPE/KNTQ rewards)', async () => {
    await withConfiguredContracts(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        return { data: undefined };
      };
      wagmiMock.readContractsData = buildRegistryMulticallResults(['HYPE'], ['HYPE', 'KNTQ']);

      renderWithProviders(<LaunchForm />);

      await waitFor(() => {
        expect(screen.queryByText('Gold')).not.toBeInTheDocument();
        expect(screen.queryByText('Stocks')).not.toBeInTheDocument();
      });

      const pairRadios = document.querySelectorAll<HTMLInputElement>('input[name="pair"]');
      expect(Array.from(pairRadios).map((r) => r.value)).toEqual(['HYPE']);

      const rewardRadios = document.querySelectorAll<HTMLInputElement>('input[name="asset"]');
      expect(Array.from(rewardRadios).map((r) => r.value)).toEqual([
        zeroAddress,
        getAddress(ELYSIUM_ADDRESSES.KNTQ),
      ]);
      expect(screen.getByText('same as pair')).toBeInTheDocument();
      expect(
        screen.getByText(
          'Paid in the pair asset, so the fees go straight to holders with no swap.',
        ),
      ).toBeInTheDocument();
    });
  });

  it('switches to a stock pair (NVIDIA wNVDAx), updates helper copy, and uses non-HYPE computeLaunchFeeBreakdown (no Arena row)', () => {
    renderWithProviders(<LaunchForm />);

    // Default HYPE pair shows Arena row 0.06 and $POUR burn 0.14
    const splitBox = screen.getByTestId('launch-fee-split');
    expect(splitBox).toHaveTextContent('Every 100 HYPE traded pays 1 HYPE');
    expect(splitBox).toHaveTextContent('Arena');
    expect(splitBox).toHaveTextContent('0.14');
    expect(splitBox).toHaveTextContent('0.06');

    // Select NVIDIA (wNVDAx) pair
    const nvdaRadio = document.querySelector<HTMLInputElement>('input[name="pair"][value="wNVDAx"]')!;
    fireEvent.click(nvdaRadio);

    expect(screen.getByLabelText('Buy at launch (wNVDAx)')).toBeInTheDocument();
    expect(splitBox).toHaveTextContent('Every 100 wNVDAx traded pays 1 wNVDAx');
    expect(splitBox).toHaveTextContent('0.20');
    expect(splitBox).not.toHaveTextContent('Arena');

    // Switch reward to HYPE -> helper text switches to swap wording
    const hypeRewardRadio = document.querySelector<HTMLInputElement>(
      `input[name="asset"][value="${zeroAddress}"]`,
    )!;
    fireEvent.click(hypeRewardRadio);
    expect(
      screen.getByText('The fees buy HYPE first, then it goes to holders.'),
    ).toBeInTheDocument();
  });

  it('enforces uppercase alphanumeric ticker, wallet CTA states, inline missing-fields error, pending, success state, and cache prepend', async () => {
    await withConfiguredContracts(async () => {
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        return { data: undefined };
      };

      // 1. Disconnected -> "Connect wallet to launch" opens WalletModal
      const { rerender, queryClient } = renderWithProviders(<LaunchForm />);
      const connectBtn = screen.getByRole('button', { name: 'Connect wallet to launch' });
      fireEvent.click(connectBtn);
      expect(screen.getByRole('dialog', { name: /Connect a wallet/i })).toBeInTheDocument();

      // 2. Wrong chain -> "Switch to Elysium to launch" calls switchChainAsync
      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.chainId = 1;
      rerender(
        <Providers queryClient={queryClient}>
          <LaunchForm />
        </Providers>,
      );
      const switchBtn = screen.getByRole('button', { name: 'Switch to Elysium to launch' });
      fireEvent.click(switchBtn);
      await waitFor(() => {
        expect(wagmiMock.switchChainAsync).toHaveBeenCalledWith({ chainId: 99901 });
      });

      // 3. Connected on Elysium -> missing fields error lists only what's missing
      wagmiMock.chainId = 99901;
      rerender(
        <Providers queryClient={queryClient}>
          <LaunchForm />
        </Providers>,
      );

      // Select Half and half (mode 2) so X account is also required
      const mode2Radio = document.querySelector<HTMLInputElement>('input[name="mode"][value="2"]')!;
      fireEvent.click(mode2Radio);

      fireEvent.click(screen.getByRole('button', { name: 'Launch for gas only' }));
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Add a name, a ticker, the X account to launch.',
      );

      // Fill Name + Ticker (verifying uppercase A-Z0-9 enforcement) + X handle
      fireEvent.change(screen.getByLabelText(/^Name$/i), { target: { value: 'Cat Fund' } });
      fireEvent.change(screen.getByLabelText(/^Ticker$/i), { target: { value: 'cat-f_99!' } });
      expect(screen.getByLabelText(/^Ticker$/i)).toHaveValue('CATF99');
      fireEvent.change(screen.getByLabelText(/X account that receives the fees/i), {
        target: { value: '@catfund' },
      });

      // Mode 5 (POUR Split) is NOT shown on launch form
      expect(document.querySelector('input[name="mode"][value="5"]')).toBeNull();

      // 4. Pending state -> "Opening the pool…"
      wagmiMock.isWritePending = true;
      rerender(
        <Providers queryClient={queryClient}>
          <LaunchForm />
        </Providers>,
      );
      expect(screen.getByRole('button', { name: 'Opening the pool…' })).toBeDisabled();

      // 5. Success state -> awake cat, "It's live.", address, "Open the token page", and cache prepend
      const launchedAddr = getAddress('0x0000000000000000000000000000000000fe901d');
      const poolId = `0x${'77'.repeat(32)}` as const;
      const topics = encodeEventTopics({
        abi: LAUNCH_FACTORY_ABI,
        eventName: 'TokenLaunched',
        args: {
          token: launchedAddr,
          poolId,
          creator: wagmiMock.address,
        },
      });
      const data = encodeAbiParameters(
        [
          { name: 'quoteAsset', type: 'address' },
          { name: 'vaultMode', type: 'uint8' },
          { name: 'ctoOriginAddress', type: 'address' },
          { name: 'devTokensOut', type: 'uint256' },
        ],
        [zeroAddress, 2, zeroAddress, 0n],
      );

      // Seed /markets query cache so we verify optimistic prepend
      const marketsKey = pourQueryKeys.tokens({ filter: 'all', sort: 'trending', limit: 24 });
      type CachedTokenPage = {
        data: { items: TokenSummary[]; limit: number; nextCursor: string | null; hasMore: boolean };
        isPreview: boolean;
      };
      queryClient.setQueryData<CachedTokenPage>(marketsKey, {
        data: { items: PREVIEW_TOKENS.slice(0, 2), limit: 24, nextCursor: null, hasMore: false },
        isPreview: false,
      });

      wagmiMock.isWritePending = false;
      wagmiMock.txHash = `0x${'99'.repeat(32)}`;
      wagmiMock.txSuccess = true;
      wagmiMock.txReceipt = {
        logs: [{ address: process.env.NEXT_PUBLIC_LAUNCH_FACTORY_ADDRESS, topics, data }],
      };

      rerender(
        <Providers queryClient={queryClient}>
          <LaunchForm />
        </Providers>,
      );

      expect(screen.getByTestId('launch-success-state')).toBeInTheDocument();
      expect(screen.getByRole('img', { name: /The Pour cat, awake/i })).toBeInTheDocument();
      expect(screen.getByText("It's live.")).toBeInTheDocument();
      expect(screen.getByTestId('launched-token-address')).toHaveAttribute('title', launchedAddr);
      expect(screen.getByRole('link', { name: 'Open the token page' })).toHaveAttribute(
        'href',
        `/token/${launchedAddr}`,
      );

      const updatedCache = queryClient.getQueryData<CachedTokenPage>(marketsKey);
      expect(updatedCache?.data.items[0]?.address).toBe(launchedAddr);
      expect(updatedCache?.data.items[0]?.symbol).toBe('CATF99');
    });
  });
});
