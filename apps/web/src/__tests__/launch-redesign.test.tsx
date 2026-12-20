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
  DIVIDEND_CHECKING_MESSAGE,
  DIVIDEND_REWARD_OPTIONS,
  LAUNCH_PAIR_GROUPS,
  MAX_TEAM_SPLITS,
  PAIR_CHECKING_REASON,
  REWARD_UNAVAILABLE_MESSAGE,
  type BuiltLaunchContractCall,
  buildLaunchContractArgs,
  getLaunchDividendRewardOptions,
  groupLaunchDividendRewardOptions,
  isDividendAssetPayable,
  isLaunchPairOptionAvailable,
  parseTeamSplitsTextarea,
} from '@/lib/launch';
import { PREVIEW_TOKENS } from './fixtures/previewData';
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
  readContractsHandler: undefined as
    | ((
        contracts: readonly {
          address?: Address;
          functionName?: string;
          args?: readonly unknown[];
        }[],
      ) => readonly { status: 'success' | 'failure'; result?: unknown }[])
    | undefined,
  lastReadContractsBatch: undefined as
    | readonly {
        address?: Address;
        functionName?: string;
        args?: readonly unknown[];
      }[]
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
    useReadContracts: (config: {
      contracts?: readonly {
        address?: Address;
        functionName?: string;
        args?: readonly unknown[];
      }[];
      query?: { enabled?: boolean };
    }) => {
      if (config.query?.enabled === false) {
        return { data: undefined, isLoading: false };
      }
      wagmiMock.lastReadContractsBatch = config.contracts;
      if (wagmiMock.readContractsHandler && config.contracts) {
        return { data: wagmiMock.readContractsHandler(config.contracts), isLoading: false };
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
  'NEXT_PUBLIC_POUR_LENS_ADDRESS',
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
  process.env.NEXT_PUBLIC_POUR_LENS_ADDRESS = '0x1111000000000000000000000000000000000009';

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

const MOCK_V3_POOL = getAddress('0x9999000000000000000000000000000000000123');

const DEFAULT_CHAIN_TIMESTAMP = 1_800_000_000n;

function createMulticallMock(config: {
  readonly blockTimestamp?: bigint;
  readonly enabledQuoteSymbols: readonly string[];
  readonly enabledRewardSymbols: readonly string[];
  readonly pairRoutes?: Readonly<Record<string, readonly string[]>>;
  readonly fillerBalances?: Readonly<Record<string, bigint>>;
  readonly fillerRates?: Readonly<
    Record<string, Readonly<Record<string, readonly [bigint, number, number, number]>>>
  >;
  readonly goldTotalSupply?: bigint;
  readonly livePairMarkets?: readonly string[];
}) {
  const symbolByAddr = new Map<string, string>(
    DIVIDEND_REWARD_OPTIONS.map((opt) => [getAddress(opt.address).toLowerCase(), opt.symbol]),
  );
  const quoteSet = new Set(config.enabledQuoteSymbols);
  const rewardSet = new Set(config.enabledRewardSymbols);
  const liveMarkets = new Set(config.livePairMarkets ?? config.enabledQuoteSymbols);
  const blockTimestamp = config.blockTimestamp ?? DEFAULT_CHAIN_TIMESTAMP;

  return (
    contracts: readonly {
      address?: Address;
      functionName?: string;
      args?: readonly unknown[];
    }[],
  ) =>
    contracts.map((call) => {
      if (call.functionName === 'getCurrentBlockTimestamp') {
        return { status: 'success' as const, result: blockTimestamp };
      }
      if (call.functionName === 'isDirectQuoteEnabled') {
        const sym = symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        return { status: 'success' as const, result: quoteSet.has(sym) };
      }
      if (call.functionName === 'isDividendRewardEnabled') {
        const sym = symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        return { status: 'success' as const, result: rewardSet.has(sym) };
      }
      if (call.functionName === 'getPairRoute') {
        const pairSym =
          symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        const rewardSym =
          symbolByAddr.get(getAddress(call.args?.[1] as Address).toLowerCase()) ?? '';
        const routed = config.pairRoutes?.[pairSym]?.includes(rewardSym) ?? false;
        return {
          status: 'success' as const,
          result: routed ? ([MOCK_V3_POOL, 3000] as const) : ([zeroAddress, 0] as const),
        };
      }
      if (call.functionName === 'totalSupply') {
        return { status: 'success' as const, result: config.goldTotalSupply ?? 0n };
      }
      if (call.functionName === 'balanceOf') {
        const sym = call.address ? (symbolByAddr.get(getAddress(call.address).toLowerCase()) ?? '') : '';
        return { status: 'success' as const, result: config.fillerBalances?.[sym] ?? 0n };
      }
      if (call.functionName === 'rates') {
        const pairSym =
          symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        const rewardSym =
          symbolByAddr.get(getAddress(call.args?.[1] as Address).toLowerCase()) ?? '';
        const rate = config.fillerRates?.[pairSym]?.[rewardSym] ?? ([0n, 0, 0, 0] as const);
        return { status: 'success' as const, result: rate };
      }
      if (call.functionName === 'extsload') {
        return { status: 'success' as const, result: `0x${'00'.repeat(32)}` };
      }
      if (call.functionName === 'slot0') {
        const hasLiveUsdc = liveMarkets.has('USDC');
        return {
          status: 'success' as const,
          result: hasLiveUsdc
            ? ([1n << 96n, 0, 0, 0, 0, 0, true] as const)
            : ([0n, 0, 0, 0, 0, 0, false] as const),
        };
      }
      if (call.functionName === 'liquidity') {
        const hasLiveUsdc = liveMarkets.has('USDC');
        return { status: 'success' as const, result: hasLiveUsdc ? 10_000_000n : 0n };
      }
      return { status: 'failure' as const };
    });
}

beforeEach(() => {
  navigationMock.pathname = '/launch';
  navigationMock.search = '';
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.readContractHandler = undefined;
  wagmiMock.readContractsData = undefined;
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.lastReadContractsBatch = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.switchChainAsync.mockReset();
  wagmiMock.txHash = undefined;
  wagmiMock.txReceipt = undefined;
  wagmiMock.txSuccess = false;
  wagmiMock.isWritePending = false;
  wagmiMock.isConfirming = false;
});

describe('Launch params builder — dynamic reward options & LaunchFactory._validate parity', () => {
  it('exposes all 10 live V4 DIRECT_QUOTE_OPTIONS grouped as Crypto and Stocks while keeping all 22 dividend assets separate', () => {
    const symbols = DIRECT_QUOTE_OPTIONS.map((opt) => opt.symbol);
    expect(symbols).toEqual([
      'HYPE',
      'USDC',
      'kHYPE',
      'KNTQ',
      'UBTC',
      'wNVDAx',
      'EQSPCX',
      'wSPYx',
      'EQTSLA',
      'wQQQx',
    ]);
    expect(LAUNCH_PAIR_GROUPS.map((g) => g.label)).toEqual(['Crypto', 'Stocks']);
    expect(DIVIDEND_REWARD_OPTIONS).toHaveLength(22);
  });

  it('orders HYPE-pair rewards as pair first then KNTQ, Gold, Bitcoin, Ether, stocks and enforces enabled + routed gating', () => {
    const enabled = new Set<string>([
      zeroAddress.toLowerCase(),
      ELYSIUM_ADDRESSES.KNTQ.toLowerCase(),
      ELYSIUM_ADDRESSES.XAUT0.toLowerCase(),
      ELYSIUM_ADDRESSES.UBTC.toLowerCase(),
      ELYSIUM_ADDRESSES.UETH.toLowerCase(),
      ELYSIUM_ADDRESSES.WNVDAX.toLowerCase(),
      ELYSIUM_ADDRESSES.EQNVDA.toLowerCase(),
      ELYSIUM_ADDRESSES.EQSPY.toLowerCase(),
      // Enabled in AssetRegistry, but NOT routed below -> must be hidden
      ELYSIUM_ADDRESSES.EQAAPL.toLowerCase(),
    ]);
    const routable = new Set<string>([
      ELYSIUM_ADDRESSES.KNTQ.toLowerCase(),
      ELYSIUM_ADDRESSES.XAUT0.toLowerCase(),
      ELYSIUM_ADDRESSES.UBTC.toLowerCase(),
      ELYSIUM_ADDRESSES.UETH.toLowerCase(),
      ELYSIUM_ADDRESSES.WNVDAX.toLowerCase(),
      ELYSIUM_ADDRESSES.EQNVDA.toLowerCase(),
      ELYSIUM_ADDRESSES.EQSPY.toLowerCase(),
      // Routed, but NOT enabled above -> must be hidden
      ELYSIUM_ADDRESSES.EQMU.toLowerCase(),
      // Blocked WHYPE combo -> must be hidden even if enabled & routed
      ELYSIUM_ADDRESSES.WHYPE.toLowerCase(),
    ]);

    const options = getLaunchDividendRewardOptions(zeroAddress, enabled, routable);

    // Pair asset first ("same as pair"), native HYPE as address(0), exact canonical order after pair
    expect(options[0]).toMatchObject({
      address: zeroAddress,
      symbol: 'HYPE',
      isSameAsPair: true,
      sublabel: 'same as pair',
      group: 'Same as pair',
    });
    expect(options.map((opt) => opt.symbol)).toEqual([
      'HYPE',
      'KNTQ',
      'XAUt0',
      'UBTC',
      'UETH',
      'wNVDAx',
      'EQNVDA',
      'EQSPY',
    ]);

    // Enabled-without-route (EQAAPL) and routed-without-enabled (EQMU) are both hidden
    expect(options.some((opt) => opt.symbol === 'EQAAPL')).toBe(false);
    expect(options.some((opt) => opt.symbol === 'EQMU')).toBe(false);

    // Grouped into Same as pair, Crypto, Gold, Stocks
    const groups = groupLaunchDividendRewardOptions(options);
    expect(groups.map((g) => g.label)).toEqual(['Same as pair', 'Crypto', 'Gold', 'Stocks']);
    expect(groups[0]!.items.map((i) => i.symbol)).toEqual(['HYPE']);
    expect(groups[1]!.items.map((i) => i.symbol)).toEqual(['KNTQ', 'UBTC', 'UETH']);
    expect(groups[2]!.items.map((i) => i.symbol)).toEqual(['XAUt0']);
    expect(groups[3]!.items.map((i) => i.symbol)).toEqual(['wNVDAx', 'EQNVDA', 'EQSPY']);
  });

  it('blocks HYPE/WHYPE combinations in both directions even when enabled and routed', () => {
    const whype = getAddress(ELYSIUM_ADDRESSES.WHYPE);
    const enabled = new Set<string>([
      zeroAddress.toLowerCase(),
      whype.toLowerCase(),
      ELYSIUM_ADDRESSES.KNTQ.toLowerCase(),
    ]);
    const routable = new Set<string>([
      zeroAddress.toLowerCase(),
      whype.toLowerCase(),
      ELYSIUM_ADDRESSES.KNTQ.toLowerCase(),
    ]);

    const fromHype = getLaunchDividendRewardOptions(zeroAddress, enabled, routable);
    expect(fromHype.some((opt) => opt.address === whype)).toBe(false);
    expect(fromHype[0]!.address).toBe(zeroAddress);

    const fromWhype = getLaunchDividendRewardOptions(whype, enabled, routable);
    expect(fromWhype.some((opt) => opt.address === zeroAddress)).toBe(false);
    expect(fromWhype[0]!.address).toBe(whype);
  });

  it('builds valid LaunchFactory params for every pair x every Pay holders in option, sending address(0) for native HYPE reward', () => {
    const allEnabled = new Set(
      DIVIDEND_REWARD_OPTIONS.map((opt) => getAddress(opt.address).toLowerCase()),
    );
    const userSalt = `0x${'ab'.repeat(32)}` as const;
    let totalCombinationsTested = 0;

    for (const pair of DIRECT_QUOTE_OPTIONS) {
      const pairAddress = getAddress(pair.address);
      const rewardOptions = getLaunchDividendRewardOptions(
        pairAddress,
        allEnabled,
        allEnabled,
      );

      expect(rewardOptions.length).toBe(DIVIDEND_REWARD_OPTIONS.length);
      expect(rewardOptions[0]!.address).toBe(pairAddress);
      expect(rewardOptions[0]!.isSameAsPair).toBe(true);
      expect(rewardOptions[0]!.sublabel).toBe('same as pair');

      if (pairAddress === zeroAddress) {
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

          if (reward.symbol === 'HYPE') {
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

    // 12 pairs x 22 enabled+routed reward assets x 2 dividend modes = 528 combinations
    expect(totalCombinationsTested).toBe(DIRECT_QUOTE_OPTIONS.length * DIVIDEND_REWARD_OPTIONS.length * 2);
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
  it('filters Paired with and Pay holders in via a single multicall (testnet: HYPE only + routed KNTQ reward)', async () => {
    await withConfiguredContracts(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };
      wagmiMock.readContractsHandler = createMulticallMock({
        enabledQuoteSymbols: ['HYPE'],
        enabledRewardSymbols: ['HYPE', 'KNTQ', 'EQAAPL'],
        pairRoutes: { HYPE: ['KNTQ'] },
      });

      renderWithProviders(<LaunchForm />);

      await waitFor(() => {
        expect(screen.queryByText('Gold')).not.toBeInTheDocument();
        const rewardGroup = screen.getByRole('radiogroup', { name: 'Pay holders in' });
        expect(rewardGroup).not.toHaveTextContent('Stocks');
      });

      // Verify all lookup types (including block timestamp and pair market checks) were bundled into one multicall batch
      const batchFnNames = new Set(
        (wagmiMock.lastReadContractsBatch ?? []).map((call) => call.functionName),
      );
      expect(batchFnNames).toEqual(
        new Set([
          'getCurrentBlockTimestamp',
          'isDirectQuoteEnabled',
          'isDividendRewardEnabled',
          'getPairRoute',
          'totalSupply',
          'balanceOf',
          'rates',
          'extsload',
          'slot0',
          'liquidity',
        ]),
      );

      const pairRadios = Array.from(
        document.querySelectorAll<HTMLInputElement>('input[name="pair"]'),
      );
      expect(pairRadios.map((r) => r.value)).toEqual([
        'HYPE',
        'USDC',
        'kHYPE',
        'KNTQ',
        'UBTC',
        'wNVDAx',
        'EQSPCX',
        'wSPYx',
        'EQTSLA',
        'wQQQx',
      ]);
      // HYPE is enabled, while non-HYPE pairs have no live market on testnet and show disabled with "No Elysium market yet"
      expect(pairRadios.find((r) => r.value === 'HYPE')?.disabled).toBe(false);
      expect(pairRadios.find((r) => r.value === 'USDC')?.disabled).toBe(true);
      expect(pairRadios.find((r) => r.value === 'kHYPE')?.disabled).toBe(true);
      expect(screen.getAllByText('No Elysium market yet')).toHaveLength(9);

      // EQAAPL is enabled but unrouted -> hidden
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

  it('shows grouped gold/bitcoin/ether/stock rewards from routes + filler bounds, updates preview badge, and resets reward on pair change', async () => {
    await withConfiguredContracts(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };
      const chainTs = Number(DEFAULT_CHAIN_TIMESTAMP);
      wagmiMock.readContractsHandler = createMulticallMock({
        blockTimestamp: DEFAULT_CHAIN_TIMESTAMP,
        enabledQuoteSymbols: ['HYPE', 'USDC'],
        livePairMarkets: ['HYPE', 'USDC'],
        enabledRewardSymbols: ['HYPE', 'USDC', 'KNTQ', 'XAUt0', 'UBTC', 'UETH', 'EQNVDA', 'EQAAPL'],
        pairRoutes: {
          HYPE: ['KNTQ', 'UBTC', 'EQMU'],
          USDC: [],
        },
        fillerBalances: {
          XAUt0: 5_000_000n,
          UETH: 2_000_000_000_000_000_000n,
          EQNVDA: 100_000_000n,
        },
        fillerRates: {
          HYPE: {
            XAUt0: [12_500_000_000_000_000n, chainTs - 60, 3600, 50],
            UETH: [20_000_000_000_000_000n, chainTs - 60, 3600, 50],
            EQNVDA: [500_000_000n, chainTs - 60, 3600, 50],
          },
        },
        goldTotalSupply: 1_000_000_000n,
      });

      renderWithProviders(<LaunchForm />);

      await waitFor(() => {
        const rewardValues = Array.from(
          document.querySelectorAll<HTMLInputElement>('input[name="asset"]'),
        ).map((r) => r.value);
        expect(rewardValues).toEqual([
          zeroAddress,
          getAddress(ELYSIUM_ADDRESSES.KNTQ),
          getAddress(ELYSIUM_ADDRESSES.UBTC),
          getAddress(ELYSIUM_ADDRESSES.UETH),
          getAddress(ELYSIUM_ADDRESSES.XAUT0),
          getAddress(ELYSIUM_ADDRESSES.EQNVDA),
        ]);
      });

      // Group labels render under Pay holders in
      const rewardGroup = screen.getByRole('radiogroup', { name: 'Pay holders in' });
      expect(rewardGroup).toHaveTextContent('Same as pair');
      expect(rewardGroup).toHaveTextContent('Crypto');
      expect(rewardGroup).toHaveTextContent('Gold');
      expect(rewardGroup).toHaveTextContent('Stocks');

      // Select NVIDIA (EQNVDA) -> preview badge and helper copy update
      const eqnvdaRadio = document.querySelector<HTMLInputElement>(
        `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.EQNVDA)}"]`,
      )!;
      fireEvent.click(eqnvdaRadio);
      expect(screen.getByText('Pays holders in NVIDIA')).toBeInTheDocument();
      expect(
        screen.getByText('The fees buy NVIDIA first, then it goes to holders.'),
      ).toBeInTheDocument();

      // Switch pair to USDC, which has no route to EQNVDA -> resets reward to USDC
      const usdcPairRadio = document.querySelector<HTMLInputElement>(
        'input[name="pair"][value="USDC"]',
      )!;
      fireEvent.click(usdcPairRadio);

      await waitFor(() => {
        const usdcRewardRadio = document.querySelector<HTMLInputElement>(
          `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.USDC)}"]`,
        );
        expect(usdcRewardRadio?.checked).toBe(true);
      });
      expect(
        screen.getByText(
          'Paid in the pair asset, so the fees go straight to holders with no swap.',
        ),
      ).toBeInTheDocument();
      expect(screen.getByText('Pays holders in USDC')).toBeInTheDocument();
    });
  });

  it('enforces the unified payability rule using chain block timestamp: hides unstocked and stale-rate assets, shows fresh-rate, V3-routed, and pair assets, and clears selection if an open pick stops passing', async () => {
    const chainTs = Number(DEFAULT_CHAIN_TIMESTAMP);

    // Pure rule checks across all branches
    expect(
      isDividendAssetPayable(
        { isSameAsPair: true, hasPairRoute: false, fillerBalance: 0n, fillerRate: null },
        chainTs,
      ),
    ).toBe(true);
    expect(
      isDividendAssetPayable(
        { isSameAsPair: false, hasPairRoute: true, fillerBalance: 0n, fillerRate: null },
        chainTs,
      ),
    ).toBe(true);
    expect(
      isDividendAssetPayable(
        {
          isSameAsPair: false,
          hasPairRoute: false,
          fillerBalance: 0n,
          fillerRate: { rewardPerQuoteE18: 100n, updatedAt: chainTs - 10, maxAge: 3600 },
        },
        chainTs,
      ),
    ).toBe(false);
    expect(
      isDividendAssetPayable(
        {
          isSameAsPair: false,
          hasPairRoute: false,
          fillerBalance: 1_000_000n,
          fillerRate: { rewardPerQuoteE18: 100n, updatedAt: chainTs - 3601, maxAge: 3600 },
        },
        chainTs,
      ),
    ).toBe(false);
    expect(
      isDividendAssetPayable(
        {
          isSameAsPair: false,
          hasPairRoute: false,
          fillerBalance: 1_000_000n,
          fillerRate: { rewardPerQuoteE18: 100n, updatedAt: chainTs - 3600, maxAge: 3600 },
        },
        chainTs,
      ),
    ).toBe(true);
    // Gold keeps extra non-zero totalSupply check
    expect(
      isDividendAssetPayable(
        {
          isSameAsPair: false,
          hasPairRoute: true,
          fillerBalance: 1_000_000n,
          fillerRate: { rewardPerQuoteE18: 100n, updatedAt: chainTs - 10, maxAge: 3600 },
          totalSupply: 0n,
        },
        chainTs,
      ),
    ).toBe(false);

    await withConfiguredContracts(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };

      // HYPE pair:
      // - HYPE (pair asset): always shown
      // - USDC (V3 route, 0 filler balance): shown
      // - UBTC (stocked + fresh rate vs chainTs): shown
      // - EQTSLA (stocked + fresh rate vs chainTs): shown
      // - UETH (unstocked 0 balance, even with fresh rate): HIDDEN
      // - EQANT (stocked, stale rate relative to chainTs): HIDDEN
      // - XAUt0 (totalSupply 0, even with stock + fresh rate): HIDDEN
      wagmiMock.readContractsHandler = createMulticallMock({
        blockTimestamp: DEFAULT_CHAIN_TIMESTAMP,
        enabledQuoteSymbols: ['HYPE', 'USDC', 'XAUt0'],
        enabledRewardSymbols: ['HYPE', 'USDC', 'UBTC', 'EQTSLA', 'UETH', 'EQANT', 'XAUt0'],
        pairRoutes: { HYPE: ['USDC'] },
        fillerBalances: {
          USDC: 0n,
          UBTC: 5_000_000n,
          EQTSLA: 500_000_000n,
          UETH: 0n,
          EQANT: 500_000_000n,
          XAUt0: 5_000_000n,
        },
        fillerRates: {
          HYPE: {
            UBTC: [140_000n, chainTs - 30, 3600, 50],
            EQTSLA: [17_000_000n, chainTs - 30, 3600, 50],
            UETH: [20_000_000_000_000_000n, chainTs - 30, 3600, 50],
            EQANT: [5_000_000n, chainTs - 4000, 3600, 50],
            XAUt0: [12_500_000_000_000_000n, chainTs - 30, 3600, 50],
          },
        },
        goldTotalSupply: 0n,
      });

      const { rerender, queryClient } = renderWithProviders(<LaunchForm />);
      await waitFor(() => {
        const rewardValues = Array.from(
          document.querySelectorAll<HTMLInputElement>('input[name="asset"]'),
        ).map((r) => r.value);
        expect(rewardValues).toEqual([
          zeroAddress,
          getAddress(ELYSIUM_ADDRESSES.UBTC),
          getAddress(ELYSIUM_ADDRESSES.USDC),
          getAddress(ELYSIUM_ADDRESSES.EQTSLA),
        ]);
      });
      expect(document.querySelector('input[name="pair"][value="XAUt0"]')).toBeNull();
      expect(screen.queryByText('Gold')).not.toBeInTheDocument();

      // User selects EQTSLA while the form is open
      const tslaRadio = document.querySelector<HTMLInputElement>(
        `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.EQTSLA)}"]`,
      )!;
      fireEvent.click(tslaRadio);
      expect(tslaRadio.checked).toBe(true);
      expect(screen.getByText('Pays holders in Tesla')).toBeInTheDocument();

      // While form stays open, EQTSLA stock is drained to 0 -> selection clears + warning appears
      wagmiMock.readContractsHandler = createMulticallMock({
        blockTimestamp: DEFAULT_CHAIN_TIMESTAMP + 60n,
        enabledQuoteSymbols: ['HYPE', 'USDC', 'XAUt0'],
        enabledRewardSymbols: ['HYPE', 'USDC', 'UBTC', 'EQTSLA', 'UETH', 'EQANT', 'XAUt0'],
        pairRoutes: { HYPE: ['USDC'] },
        fillerBalances: {
          USDC: 0n,
          UBTC: 5_000_000n,
          EQTSLA: 0n,
          UETH: 0n,
          EQANT: 500_000_000n,
          XAUt0: 5_000_000n,
        },
        fillerRates: {
          HYPE: {
            UBTC: [140_000n, chainTs - 30, 3600, 50],
            EQTSLA: [17_000_000n, chainTs - 30, 3600, 50],
            UETH: [20_000_000_000_000_000n, chainTs - 30, 3600, 50],
            EQANT: [5_000_000n, chainTs - 4000, 3600, 50],
            XAUt0: [12_500_000_000_000_000n, chainTs - 30, 3600, 50],
          },
        },
        goldTotalSupply: 0n,
      });

      rerender(
        <Providers queryClient={queryClient}>
          <LaunchForm />
        </Providers>,
      );

      await waitFor(() => {
        expect(screen.getByText(REWARD_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
      });
      // EQTSLA option disappeared and NO reward radio is checked (selection cleared)
      expect(
        document.querySelector(
          `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.EQTSLA)}"]`,
        ),
      ).toBeNull();
      const checkedRewards = Array.from(
        document.querySelectorAll<HTMLInputElement>('input[name="asset"]'),
      ).filter((r) => r.checked);
      expect(checkedRewards).toHaveLength(0);
      expect(screen.getByText('Pick a reward asset')).toBeInTheDocument();

      // Picking another valid asset (UBTC) clears the warning immediately
      const ubtcRadio = document.querySelector<HTMLInputElement>(
        `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.UBTC)}"]`,
      )!;
      fireEvent.click(ubtcRadio);
      expect(ubtcRadio.checked).toBe(true);
      expect(screen.queryByText(REWARD_UNAVAILABLE_MESSAGE)).not.toBeInTheDocument();
      expect(screen.getByText('Pays holders in bitcoin')).toBeInTheDocument();
    });
  });

  it('switches to USDC pair, updates helper copy, and includes the Arena row on non-HYPE pairs too', async () => {
    await withConfiguredContracts(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };
      wagmiMock.readContractsHandler = createMulticallMock({
        enabledQuoteSymbols: ['HYPE', 'USDC'],
        livePairMarkets: ['HYPE', 'USDC'],
        enabledRewardSymbols: ['HYPE', 'USDC'],
        pairRoutes: { HYPE: ['USDC'], USDC: ['HYPE'] },
      });

      renderWithProviders(<LaunchForm />);

      // Default HYPE pair shows Arena row 0.06 and $POUR burn 0.14
      const splitBox = screen.getByTestId('launch-fee-split');
      expect(splitBox).toHaveTextContent('Every 100 HYPE traded pays 1 HYPE');
      expect(splitBox).toHaveTextContent('Arena');
      expect(splitBox).toHaveTextContent('0.14');
      expect(splitBox).toHaveTextContent('0.06');

      // Select USDC pair: all pairs feed the Daily Arena (0.06) and $POUR burn (0.14)
      const usdcRadio = document.querySelector<HTMLInputElement>('input[name="pair"][value="USDC"]')!;
      await waitFor(() => {
        expect(usdcRadio.disabled).toBe(false);
      });
      fireEvent.click(usdcRadio);

      expect(screen.getByLabelText('Buy at launch (USDC)')).toBeInTheDocument();
      expect(splitBox).toHaveTextContent('Every 100 USDC traded pays 1 USDC');
      expect(splitBox).toHaveTextContent('0.14');
      expect(splitBox).toHaveTextContent('0.06');
      expect(splitBox).toHaveTextContent('Arena');

      // Switch reward to HYPE -> helper text switches to swap wording
      const hypeRewardRadio = await waitFor(() => {
        const el = document.querySelector<HTMLInputElement>(
          `input[name="asset"][value="${zeroAddress}"]`,
        );
        expect(el).not.toBeNull();
        return el!;
      });
      fireEvent.click(hypeRewardRadio);
      expect(
        screen.getByText('The fees buy HYPE first, then it goes to holders.'),
      ).toBeInTheDocument();
    });
  });

  it('disables USDC pair with "No Elysium market yet" when AssetRegistry enables USDC but neither V4 nor V3 pool has liquidity', async () => {
    await withConfiguredContracts(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };
      wagmiMock.readContractsHandler = createMulticallMock({
        enabledQuoteSymbols: ['HYPE', 'USDC'],
        livePairMarkets: ['HYPE'], // USDC pool has 0 liquidity
        enabledRewardSymbols: ['HYPE', 'USDC'],
      });

      renderWithProviders(<LaunchForm />);

      await waitFor(() => {
        const usdcRadio = document.querySelector<HTMLInputElement>(
          'input[name="pair"][value="USDC"]',
        );
        expect(usdcRadio?.disabled).toBe(true);
      });
      expect(screen.getAllByText('No Elysium market yet').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('fails closed when availability is missing or partial: disables Pay holders in with Retry, disables non-HYPE pairs, and disables Launch', async () => {
    // 1. Pure helper unit checks: null availability always fails closed
    expect(getLaunchDividendRewardOptions(zeroAddress, null, new Set([zeroAddress]))).toEqual([]);
    expect(getLaunchDividendRewardOptions(zeroAddress, new Set([zeroAddress]), null)).toEqual([]);
    expect(getLaunchDividendRewardOptions(zeroAddress, undefined, undefined)).toEqual([]);
    expect(
      isLaunchPairOptionAvailable({
        address: ELYSIUM_ADDRESSES.USDC,
        enabledQuoteSet: null,
        livePairRouteSet: new Set([ELYSIUM_ADDRESSES.USDC.toLowerCase()]),
        liveGoldPairSet: new Set(),
      }),
    ).toBe(false);
    expect(
      isLaunchPairOptionAvailable({
        address: ELYSIUM_ADDRESSES.USDC,
        enabledQuoteSet: new Set([ELYSIUM_ADDRESSES.USDC.toLowerCase()]),
        livePairRouteSet: null,
        liveGoldPairSet: new Set(),
      }),
    ).toBe(false);

    // 2. Unset filler address -> Pay holders in shows checking + Retry, zero reward radios, non-HYPE pair disabled, Launch disabled
    await withConfiguredContracts(() => { return new Promise((resolve) => { resolve((() => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: zeroAddress };
        return { data: undefined };
      };

      const { unmount } = renderWithProviders(<LaunchForm />);

      const checkingBox = screen.getByTestId('dividend-availability-checking');
      expect(checkingBox).toHaveTextContent(DIVIDEND_CHECKING_MESSAGE);
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
      expect(document.querySelectorAll('input[name="asset"]').length).toBe(0);

      const usdcPair = document.querySelector<HTMLInputElement>('input[name="pair"][value="USDC"]')!;
      expect(usdcPair.disabled).toBe(true);
      expect(screen.getAllByText(PAIR_CHECKING_REASON).length).toBeGreaterThan(0);

      const launchBtn = screen.getByRole('button', { name: 'Launch for gas only' });
      expect(launchBtn).toBeDisabled();
      unmount();

      // 3. Partial multicall (Multicall3 block timestamp failed) -> still fails closed!
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };
      const baseMulticall = createMulticallMock({
        enabledQuoteSymbols: ['HYPE', 'USDC'],
        livePairMarkets: ['HYPE', 'USDC'],
        enabledRewardSymbols: ['HYPE', 'USDC', 'UBTC'],
        pairRoutes: { HYPE: ['USDC'] },
      });
      wagmiMock.readContractsHandler = (contracts) => {
        const res = baseMulticall(contracts);
        return [{ status: 'failure' as const }, ...res.slice(1)];
      };

      renderWithProviders(<LaunchForm />);
      expect(screen.getByTestId('dividend-availability-checking')).toHaveTextContent(
        DIVIDEND_CHECKING_MESSAGE,
      );
      expect(document.querySelectorAll('input[name="asset"]').length).toBe(0);
      expect(
        document.querySelector<HTMLInputElement>('input[name="pair"][value="USDC"]')?.disabled,
      ).toBe(true);
      expect(screen.getByRole('button', { name: 'Launch for gas only' })).toBeDisabled();
    })()); }); });
  });

  it('enforces uppercase alphanumeric ticker, wallet CTA states, inline missing-fields error, pending, success state, and cache prepend', async () => {
    await withConfiguredContracts(async () => {
      const registryAddr = getAddress('0x2222000000000000000000000000000000000001');
      const implAddr = getAddress('0x3333000000000000000000000000000000000001');
      const fillerAddr = getAddress('0x4444000000000000000000000000000000000001');
      wagmiMock.readContractHandler = ({ functionName }) => {
        if (functionName === 'assetRegistry') return { data: registryAddr };
        if (functionName === 'memeTokenImpl') return { data: implAddr };
        if (functionName === 'filler') return { data: fillerAddr };
        return { data: undefined };
      };
      wagmiMock.readContractsHandler = createMulticallMock({
        enabledQuoteSymbols: ['HYPE', 'USDC'],
        livePairMarkets: ['HYPE', 'USDC'],
        enabledRewardSymbols: ['HYPE', 'USDC'],
        pairRoutes: { HYPE: ['USDC'] },
      });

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
