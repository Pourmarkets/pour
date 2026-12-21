import { ELYSIUM_ADDRESSES, hashXHandle } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement, StrictMode, useCallback, useState } from 'react';
import { renderToString } from 'react-dom/server';
import { type Address, encodeAbiParameters, getAddress, parseEther, parseUnits, zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotFound from '@/app/not-found';
import { Providers } from '@/components/Providers';
import { ArenaReferrerTable } from '@/components/arena/ArenaReferrerTable';
import { ArenaView } from '@/components/arena/ArenaView';
import { ClaimDirectory } from '@/components/claim/ClaimDirectory';
import { XClaimModal } from '@/components/claim/XClaimModal';
import { CtoVerifyFlow } from '@/components/cto/CtoVerifyFlow';
import { LaunchForm } from '@/components/launch/LaunchForm';
import { VaultModeSelector } from '@/components/launch/VaultModeSelector';
import { WalletModal } from '@/components/layout/WalletModal';
import { EditorialModal } from '@/components/motion/MotionPrimitives';
import { ReferralShareBox } from '@/components/token/ReferralShareBox';
import { XBeneficiaryCard } from '@/components/token/XBeneficiaryCard';
import { ZapTradePanel } from '@/components/token/ZapTradePanel';
import { pourQueryKeys, prependLaunchedTokenToCache } from '@/hooks/useLiveStream';
import { buildLaunchContractArgs, type TeamSplitRowInput, type VaultModeId } from '@/lib/launch';
import * as poolModule from '@/lib/pool';
import {
  MAX_LIVE_PRICE_AGE_SECONDS,
  formatPriceAge,
  formatUsdForAsset,
  getAssetDecimals,
  isQuoteUsdKnown,
  resolveLiveHypeUsdPrice,
} from '@/lib/pool';
import { createLaunchAvailabilityMulticallMock } from './fixtures/launchMulticall';
import {
  PREVIEW_TOKENS,
  getPreviewArenaLeaderboard,
  listPreviewUnclaimedXVaults,
} from './fixtures/previewData';
import { OAuthStartResponseSchema } from '@/lib/schemas';
import { formatWalletError } from '@/lib/walletError';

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
        isLoading?: boolean;
        isError?: boolean;
        refetch?: () => Promise<unknown>;
      })
    | undefined,
  readContractData: undefined as unknown,
  readContractLoading: false,
  readContractError: false,
  readContractRefetch: vi.fn().mockResolvedValue({ data: undefined }),
  readContractsData: undefined as unknown,
  readContractsHandler: undefined as
    | ((contracts: readonly { address?: Address; functionName?: string; args?: readonly unknown[] }[]) => unknown[])
    | undefined,
  writeContractAsync: vi.fn(),
  signMessageAsync: vi.fn(),
  receiptByHash: new Map<
    string,
    { data?: unknown; isLoading: boolean; isSuccess: boolean }
  >(),
  defaultReceipt: undefined as unknown,
  defaultTxSuccess: false,
  publicClientCall: vi.fn(),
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
    useBalance: () => ({ data: undefined }),
    useChainId: () => wagmiMock.chainId,
    usePublicClient: () => ({ call: wagmiMock.publicClientCall }),
    useReadContract: (config: {
      functionName?: string;
      args?: readonly unknown[];
      address?: Address;
      query?: { enabled?: boolean };
    }) => {
      if (config.query?.enabled === false) {
        return {
          data: undefined,
          isLoading: false,
          isError: false,
          refetch: wagmiMock.readContractRefetch,
        };
      }
      if (wagmiMock.readContractHandler) {
        const res = wagmiMock.readContractHandler(config);
        return {
          data: res.data,
          isLoading: res.isLoading ?? false,
          isError: res.isError ?? false,
          refetch: res.refetch ?? wagmiMock.readContractRefetch,
        };
      }
      return {
        data: wagmiMock.readContractData,
        isLoading: wagmiMock.readContractLoading,
        isError: wagmiMock.readContractError,
        refetch: wagmiMock.readContractRefetch,
      };
    },
    useReadContracts: (config?: {
      contracts?: readonly { address?: Address; functionName?: string; args?: readonly unknown[] }[];
      query?: { enabled?: boolean };
    }) => ({
      data:
        config?.query?.enabled === false
          ? undefined
          : wagmiMock.readContractsHandler && config?.contracts
            ? wagmiMock.readContractsHandler(config.contracts)
            : wagmiMock.readContractsData,
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    }),
    useWriteContract: function useMockWriteContract() {
      const [data, setData] = useState<`0x${string}` | undefined>(undefined);
      const [isPending, setIsPending] = useState(false);
      const writeContractAsync = useCallback(async (params: unknown) => {
        setIsPending(true);
        try {
          const hash = (await wagmiMock.writeContractAsync(params)) as `0x${string}`;
          setData(hash);
          return hash;
        } finally {
          setIsPending(false);
        }
      }, []);
      const reset = useCallback(() => {
        setData(undefined);
      }, []);
      return {
        writeContractAsync,
        data,
        isPending,
        error: null,
        reset,
      };
    },
    useWaitForTransactionReceipt: ({ hash }: { hash?: `0x${string}` }) => {
      if (!hash) {
        return { data: undefined, isLoading: false, isSuccess: false };
      }
      const match = wagmiMock.receiptByHash.get(hash);
      if (match) {
        return {
          data: match.data,
          isLoading: match.isLoading,
          isSuccess: match.isSuccess,
        };
      }
      return {
        data: wagmiMock.defaultReceipt,
        isLoading: false,
        isSuccess: wagmiMock.defaultTxSuccess,
      };
    },
    useSignMessage: () => ({
      signMessageAsync: wagmiMock.signMessageAsync,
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
      switchChainAsync: vi.fn(),
      isPending: false,
      error: null,
    }),
  };
});

function renderWithProviders(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return {
    queryClient,
    ...render(<Providers queryClient={queryClient}>{ui}</Providers>),
  };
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
  'NEXT_PUBLIC_API_URL',
] as const;

function withConfiguredEnv(
  fn: () => Promise<void> | void,
  overrides: Partial<Record<(typeof CONTRACT_ENV_KEYS)[number], string>> = {},
): Promise<void> {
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

  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }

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

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  navigationMock.pathname = '/launch';
  navigationMock.search = '';
  wagmiMock.address = undefined;
  wagmiMock.isConnected = false;
  wagmiMock.chainId = 99901;
  wagmiMock.readContractHandler = undefined;
  wagmiMock.readContractData = undefined;
  wagmiMock.readContractLoading = false;
  wagmiMock.readContractError = false;
  wagmiMock.readContractRefetch = vi.fn().mockResolvedValue({ data: undefined });
  wagmiMock.readContractsData = undefined;
  wagmiMock.readContractsHandler = undefined;
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.signMessageAsync.mockReset();
  wagmiMock.receiptByHash.clear();
  wagmiMock.defaultReceipt = undefined;
  wagmiMock.defaultTxSuccess = false;
  wagmiMock.publicClientCall.mockReset().mockResolvedValue({ data: '0x' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Whole-branch audit regressions', () => {
  describe('[M3] OAuthStartResponseSchema authorizeUrl origin validation', () => {
    const basePayload = {
      state: 'oauth_state_1234567890abcdef',
      expiresAt: 1_765_383_000,
    };

    it('accepts official https://x.com/ and https://twitter.com/ OAuth URLs', () => {
      expect(
        OAuthStartResponseSchema.safeParse({
          ...basePayload,
          authorizeUrl: 'https://x.com/i/oauth2/authorize?client_id=pour',
        }).success,
      ).toBe(true);

      expect(
        OAuthStartResponseSchema.safeParse({
          ...basePayload,
          authorizeUrl: 'https://twitter.com/i/oauth2/authorize?client_id=pour',
        }).success,
      ).toBe(true);
    });

    it('rejects non-X origins, lookalike subdomains, and non-HTTPS schemes', () => {
      const maliciousUrls = [
        'https://evil.com/phish',
        'https://x.com.evil.com/i/oauth2/authorize',
        'https://twitter.com.attacker.tld/login',
        'http://x.com/i/oauth2/authorize',
        'https://user@x.com/i/oauth2/authorize',
        'javascript:alert(1)',
      ];

      for (const authorizeUrl of maliciousUrls) {
        expect(
          OAuthStartResponseSchema.safeParse({
            ...basePayload,
            authorizeUrl,
          }).success,
          `expected ${authorizeUrl} to be rejected`,
        ).toBe(false);
      }
    });
  });

  describe('[H1] getAssetDecimals and live on-chain HYPE/USD freshness helpers', () => {
    it('resolves exact decimals for USDC (6), UBTC/EQSPCX/EQTSLA (8), and HYPE/kHYPE/wNVDAx (18)', () => {
      expect(getAssetDecimals(zeroAddress)).toBe(18);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.USDC)).toBe(6);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.USDC.toLowerCase())).toBe(6);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.UBTC)).toBe(8);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.EQSPCX)).toBe(8);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.EQTSLA)).toBe(8);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.KHYPE)).toBe(18);
      expect(getAssetDecimals(ELYSIUM_ADDRESSES.WNVDAX)).toBe(18);
      expect(getAssetDecimals('0x1234567890123456789012345678901234567890')).toBe(18);
    });

    it('removes DEFAULT_HYPE_USD_FALLBACK and deriveHypeUsdPrice completely', () => {
      expect('DEFAULT_HYPE_USD_FALLBACK' in poolModule).toBe(false);
      expect('deriveHypeUsdPrice' in poolModule).toBe(false);
    });

    it('resolves fresh live HYPE/USD and returns unknown/stale when missing or older than 2 minutes', () => {
      const now = 1_765_400_000;
      const fresh = resolveLiveHypeUsdPrice(
        { hypeUsdPrice: '61.651504', hypeUsdAsOf: now - 14 },
        now,
      );
      expect(fresh.isFresh).toBe(true);
      expect(fresh.priceUsd).toBeCloseTo(61.651504, 6);
      expect(fresh.ageSeconds).toBe(14);
      expect(formatPriceAge(fresh.ageSeconds)).toBe('updated 14s ago');

      const stale = resolveLiveHypeUsdPrice(
        { hypeUsdPrice: '61.651504', hypeUsdAsOf: now - (MAX_LIVE_PRICE_AGE_SECONDS + 5) },
        now,
      );
      expect(stale.isFresh).toBe(false);
      expect(stale.priceUsd).toBeNull();
      expect(formatPriceAge(stale.ageSeconds)).toBe('updated 2m ago');

      const missing = resolveLiveHypeUsdPrice({ hypeUsdPrice: null, hypeUsdAsOf: null }, now);
      expect(missing.isFresh).toBe(false);
      expect(missing.priceUsd).toBeNull();
      expect(resolveLiveHypeUsdPrice(undefined, now).isFresh).toBe(false);
    });

    it('shows "—" for unknown or stale quote USD values and formats live V4 multi-quote prices when fresh', () => {
      const now = 1_765_400_000;
      const fresh = resolveLiveHypeUsdPrice({ hypeUsdPrice: '61.65', hypeUsdAsOf: now - 5 }, now);
      const freshWithQuotes = resolveLiveHypeUsdPrice(
        {
          hypeUsdPrice: '61.65',
          hypeUsdAsOf: now - 5,
          quoteUsdPrices: {
            [ELYSIUM_ADDRESSES.UBTC]: '47091.78',
            [ELYSIUM_ADDRESSES.KHYPE]: '63.40',
          },
        },
        now,
      );
      const stale = resolveLiveHypeUsdPrice(
        {
          hypeUsdPrice: '61.65',
          hypeUsdAsOf: now - 300,
          quoteUsdPrices: { [ELYSIUM_ADDRESSES.UBTC]: '47091.78' },
        },
        now,
      );

      expect(isQuoteUsdKnown(zeroAddress, fresh)).toBe(true);
      expect(isQuoteUsdKnown(zeroAddress, stale)).toBe(false);
      expect(isQuoteUsdKnown(ELYSIUM_ADDRESSES.USDC, stale)).toBe(true);
      expect(isQuoteUsdKnown(ELYSIUM_ADDRESSES.UBTC, fresh)).toBe(false);
      expect(isQuoteUsdKnown(ELYSIUM_ADDRESSES.UBTC, freshWithQuotes)).toBe(true);
      expect(isQuoteUsdKnown(ELYSIUM_ADDRESSES.KHYPE, freshWithQuotes)).toBe(true);
      expect(isQuoteUsdKnown(ELYSIUM_ADDRESSES.UBTC, stale)).toBe(false);

      expect(formatUsdForAsset('1234.56', zeroAddress, fresh)).toBe('$1,234.56');
      expect(formatUsdForAsset('1234.56', zeroAddress, stale)).toBe('—');
      expect(formatUsdForAsset('1234.56', ELYSIUM_ADDRESSES.UBTC, fresh)).toBe('—');
      expect(formatUsdForAsset('1234.56', ELYSIUM_ADDRESSES.UBTC, freshWithQuotes)).toBe('$1,234.56');
      expect(formatUsdForAsset('1234.56', ELYSIUM_ADDRESSES.UBTC, stale)).toBe('—');
      expect(formatUsdForAsset('1234.56', ELYSIUM_ADDRESSES.USDC, stale)).toBe('$1,234.56');
    });
  });

  describe('[C4] Live Gold (XAUt0) dividend option without preview sentinels', () => {
    it('exposes live Gold (XAUt0) as a normal option in VaultModeSelector with zero Preview badge', () => {
      function Harness() {
        const [mode, setMode] = useState<VaultModeId>(0);
        const [reward, setReward] = useState<Address>(ELYSIUM_ADDRESSES.XAUT0);
        const [xHandle, setXHandle] = useState('');
        const [splits, setSplits] = useState<readonly TeamSplitRowInput[]>([
          { account: '0x1111111111111111111111111111111111111111', bps: '10000' },
        ]);
        const payableGold = new Set<string>([ELYSIUM_ADDRESSES.XAUT0.toLowerCase()]);
        return (
          <VaultModeSelector
            vaultMode={mode}
            onVaultModeChange={setMode}
            quoteAsset={ELYSIUM_ADDRESSES.XAUT0}
            dividendRewardAsset={reward}
            onDividendRewardAssetChange={setReward}
            enabledRewardAddresses={payableGold}
            payableRewardAddresses={payableGold}
            xHandle={xHandle}
            onXHandleChange={setXHandle}
            teamSplits={splits}
            onTeamSplitsChange={setSplits}
          />
        );
      }

      render(<Harness />);
      expect(
        document.querySelector<HTMLInputElement>(
          `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.XAUT0)}"]`,
        )?.checked,
      ).toBe(true);
      expect(screen.queryByText('Preview')).not.toBeInTheDocument();
      expect(screen.getByText('same as pair')).toBeInTheDocument();
    });

    it('accepts live XAUt0 Gold in buildLaunchContractArgs for live launches', () => {
      const userSalt = `0x${'ab'.repeat(32)}` as const;
      const built = buildLaunchContractArgs({
        name: 'Gold Live',
        symbol: 'GLDL',
        quoteAsset: zeroAddress,
        totalFeeBps: 200,
        antiSniperEnabled: true,
        vaultMode: 0,
        dividendRewardAsset: ELYSIUM_ADDRESSES.XAUT0,
        xHandle: '',
        teamSplits: [],
        ctoOriginAddress: null,
        userSalt,
        saltSig: '0x',
        saltDeadline: 0n,
        devBuyQuoteWei: parseEther('0.1'),
        minDevTokensOut: 1n,
      });
      expect(built.params.dividendRewardAsset).toBe(ELYSIUM_ADDRESSES.XAUT0);
    });

    it('defaults LaunchForm dividendRewardAsset to the active pair (HYPE native zeroAddress, or UBTC when Bitcoin pair selected) and hides unbacked Gold', async () => {
      await withConfiguredEnv(async () => {
        wagmiMock.isConnected = true;
        wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'memeTokenImpl') {
            return { data: getAddress('0x3333000000000000000000000000000000000001') };
          }
          if (functionName === 'assetRegistry') {
            return { data: getAddress('0x2222000000000000000000000000000000000001') };
          }
          if (functionName === 'filler') {
            return { data: getAddress('0x4444000000000000000000000000000000000001') };
          }
          return { data: undefined };
        };
        wagmiMock.readContractsHandler = createLaunchAvailabilityMulticallMock({
          enabledQuoteSymbols: ['HYPE', 'USDC'],
          livePairMarkets: ['HYPE', 'USDC'],
          enabledRewardSymbols: ['HYPE', 'USDC', 'XAUt0'],
          pairRoutes: { HYPE: ['USDC'], USDC: ['HYPE'] },
          goldTotalSupply: 0n,
        });

        renderWithProviders(<LaunchForm />);

        // Default pair is HYPE -> Pay holders in defaults to native HYPE (address(0))
        expect(
          document.querySelector<HTMLInputElement>(`input[name="asset"][value="${zeroAddress}"]`)
            ?.checked,
        ).toBe(true);

        // Gold (XAUt0) stays hidden until live supply and price source are confirmed on-chain
        expect(document.querySelector('input[name="pair"][value="XAUt0"]')).toBeNull();
        expect(
          document.querySelector(
            `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.XAUT0)}"]`,
          ),
        ).toBeNull();

        // Selecting USDC pair defaults Pay holders in to USDC with zero Preview badge
        const usdcPair = document.querySelector<HTMLInputElement>(
          'input[name="pair"][value="USDC"]',
        )!;
        fireEvent.click(usdcPair);
        expect(
          document.querySelector<HTMLInputElement>(
            `input[name="asset"][value="${getAddress(ELYSIUM_ADDRESSES.USDC)}"]`,
          )?.checked,
        ).toBe(true);
        expect(screen.queryByText('Preview')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
        await waitFor(() => {
          expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
            /^0x[0-9a-f]{36}901d$/,
          );
        });
      });
    });
  });

  describe('[C1] LaunchForm separate ERC-20 approve hook & receipt', () => {
    it('isolates ERC-20 approve from launchTxHash, refetches allowance on confirm, and never triggers launched banner or icon upload', async () => {
      await withConfiguredEnv(
        async () => {
          const creator = getAddress('0x8888000000000000000000000000000000000001');
          const impl = getAddress('0x3333000000000000000000000000000000000001');
          const approveHash = `0x${'aa'.repeat(32)}` as const;

          wagmiMock.isConnected = true;
          wagmiMock.address = creator;
          wagmiMock.receiptByHash.set(approveHash, {
            data: undefined,
            isLoading: false,
            isSuccess: true,
          });

          let allowanceValue = 0n;
          const allowanceRefetch = vi.fn(() => { return new Promise((resolve) => { resolve((() => {
            allowanceValue = parseUnits('100', 6);
            return { data: allowanceValue };
          })()); }); });

          wagmiMock.readContractHandler = ({ functionName }) => {
            if (functionName === 'memeTokenImpl') {
              return { data: impl };
            }
            if (functionName === 'assetRegistry') {
              return { data: getAddress('0x2222000000000000000000000000000000000001') };
            }
            if (functionName === 'filler') {
              return { data: getAddress('0x4444000000000000000000000000000000000001') };
            }
            if (functionName === 'allowance') {
              return { data: allowanceValue, refetch: allowanceRefetch };
            }
            return { data: undefined };
          };
          wagmiMock.readContractsHandler = createLaunchAvailabilityMulticallMock({
            enabledQuoteSymbols: ['HYPE', 'USDC'],
            livePairMarkets: ['HYPE', 'USDC'],
            enabledRewardSymbols: ['HYPE', 'USDC'],
            pairRoutes: { HYPE: ['USDC'], USDC: ['HYPE'] },
          });

          wagmiMock.writeContractAsync.mockResolvedValueOnce(approveHash);

          const { rerender, queryClient } = renderWithProviders(<LaunchForm />);

          // Select USDC quote pair & attach PNG artwork
          fireEvent.click(document.querySelector<HTMLInputElement>('input[name="pair"][value="USDC"]')!);

          // Attach valid PNG token icon so any erroneous launch confirmation would invoke signMessageAsync
          const validPng = new Uint8Array(40);
          validPng.set([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0,
            0, 0, 1, 0, 0, 0, 1,
          ]);
          const pngFile = new File([validPng], 'token.png', { type: 'image/png' });
          Object.defineProperty(pngFile, 'arrayBuffer', {
            value: () => Promise.resolve(validPng.buffer),
          });
          const fileInput = document.getElementById('launch-token-icon') as HTMLInputElement;
          fireEvent.change(fileInput, {
            target: { files: [pngFile] },
          });

          await waitFor(() => {
            expect(screen.getByText(/token\.png/i)).toBeInTheDocument();
          });

          fireEvent.change(screen.getByLabelText(/Buy at launch \(USDC\)/i), {
            target: { value: '100' },
          });

          const approveBtn = await screen.findByRole('button', {
            name: /Approve USDC for first buy/i,
          });
          fireEvent.click(approveBtn);

          await waitFor(() => {
            expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
              expect.objectContaining({
                address: ELYSIUM_ADDRESSES.USDC,
                functionName: 'approve',
                args: [
                  getAddress('0x1111000000000000000000000000000000000001'),
                  parseUnits('100', 6),
                ],
              }),
            );
          });

          await waitFor(() => {
            expect(allowanceRefetch).toHaveBeenCalledTimes(1);
          });

          // Simulate wagmi delivering the refetched allowance (100 USDC)
          rerender(
            <Providers queryClient={queryClient}>
              <LaunchForm />
            </Providers>,
          );

          expect(screen.queryByTestId('launch-success-state')).not.toBeInTheDocument();
          expect(screen.queryByText(/Open the token page/i)).not.toBeInTheDocument();
          expect(wagmiMock.signMessageAsync).not.toHaveBeenCalled();
          expect(screen.getByText(/USDC approved for first buy\./i)).toBeInTheDocument();
        },
        { NEXT_PUBLIC_API_URL: 'https://api.pourmarkets.xyz' },
      );
    });
  });

  describe('[C5] LaunchForm blocks preview or expired vanity salts on live launches', () => {
    it('blocks LaunchFactory.launch when memeTokenImpl is unloaded (vanitySalt.isPreview is true)', async () => {
      await withConfiguredEnv(async () => {
        wagmiMock.isConnected = true;
        wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'assetRegistry') {
            return { data: getAddress('0x2222000000000000000000000000000000000001') };
          }
          if (functionName === 'filler') {
            return { data: getAddress('0x4444000000000000000000000000000000000001') };
          }
          return { data: undefined }; // memeTokenImpl not resolved
        };
        wagmiMock.readContractsHandler = createLaunchAvailabilityMulticallMock({
          enabledQuoteSymbols: ['HYPE', 'USDC'],
          livePairMarkets: ['HYPE', 'USDC'],
          enabledRewardSymbols: ['HYPE', 'USDC'],
        });

        renderWithProviders(<LaunchForm />);

        fireEvent.change(screen.getByLabelText(/^Name$/i), {
          target: { value: 'Preview Salt Block' },
        });
        fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
          target: { value: 'PSBK' },
        });

        fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));

        await waitFor(() => {
          expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
            /^0x[0-9a-f]{36}901d$/,
          );
        });

        fireEvent.click(screen.getByRole('button', { name: 'Launch for gas only' }));

        await waitFor(() => {
          expect(screen.getByRole('alert')).toHaveTextContent(/901d/i);
        });
        expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
      });
    });

    it('blocks LaunchFactory.launch when a reserved API vanity salt deadline has expired', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const creator = getAddress('0x8888000000000000000000000000000000000001');
      const impl = getAddress('0x3333000000000000000000000000000000000001');
      const expiredDeadline = Math.floor(Date.now() / 1000) - 10;

      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            userSalt: `0x${'12'.repeat(32)}`,
            predictedAddress: getAddress('0x0000000000000000000000000000000000ab901d'),
            creator,
            deadline: expiredDeadline,
            signature: `0x${'cd'.repeat(65)}`,
            typedData: {
              domain: {},
              types: {},
              primaryType: 'SaltReservation',
              message: {
                userSalt: `0x${'12'.repeat(32)}`,
                creator,
                deadline: String(expiredDeadline),
              },
            },
          }),
          { status: 200 },
        ),
      );

      try {
        await withConfiguredEnv(
          async () => {
            wagmiMock.isConnected = true;
            wagmiMock.address = creator;
            wagmiMock.readContractHandler = ({ functionName }) => {
              if (functionName === 'memeTokenImpl') return { data: impl };
              if (functionName === 'assetRegistry') {
                return { data: getAddress('0x2222000000000000000000000000000000000001') };
              }
              if (functionName === 'filler') {
                return { data: getAddress('0x4444000000000000000000000000000000000001') };
              }
              return { data: undefined };
            };
            wagmiMock.readContractsHandler = createLaunchAvailabilityMulticallMock({
              enabledQuoteSymbols: ['HYPE', 'USDC'],
              livePairMarkets: ['HYPE', 'USDC'],
              enabledRewardSymbols: ['HYPE', 'USDC'],
            });

            renderWithProviders(<LaunchForm />);

            fireEvent.change(screen.getByLabelText(/^Name$/i), {
              target: { value: 'Expired Salt Token' },
            });
            fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
              target: { value: 'EXPD' },
            });

            fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
            fireEvent.click(screen.getByRole('button', { name: /Reserve signed salt/i }));
            await waitFor(() => {
              expect(screen.getByText(/^Expired$/i)).toBeInTheDocument();
            });

            fireEvent.click(screen.getByRole('button', { name: 'Launch for gas only' }));

            await waitFor(() => {
              expect(screen.getByRole('alert')).toHaveTextContent(/expired/i);
            });
            expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
          },
          { NEXT_PUBLIC_API_URL: 'https://api.pourmarkets.xyz' },
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe('[C2] ZapTradePanel active 15-minute Anti-Sniper decay & eth_call simulation quoting', () => {
    it('shows amber Anti-Sniper badge after mount, debounces eth_call quotes by 250ms, submits simulated minOut, and hides badge once decayed', async () => {
      vi.useFakeTimers();
      const baseNowMs = 1_765_400_000_000;
      vi.setSystemTime(baseNowMs);
      const nowSec = Math.floor(baseNowMs / 1000);

      const sniperToken = {
        ...PREVIEW_TOKENS[0]!,
        antiSniperEnabled: true,
        totalFeeBps: 200,
        launchedAt: nowSec - 450, // halfway through 900s decay -> 50.50%
        priceUsd: '0.01',
      };

      const ssrHtml = renderToString(
        <Providers>
          <ZapTradePanel token={sniperToken} />
        </Providers>,
      );
      expect(ssrHtml).not.toContain('Sniper Protection Active');

      await withConfiguredEnv(async () => {
        wagmiMock.isConnected = true;
        wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
        wagmiMock.writeContractAsync.mockResolvedValue(`0x${'ee'.repeat(32)}`);

        let simulatedOut = parseEther('1237.5');
        wagmiMock.publicClientCall.mockImplementation((req: { value?: bigint }) => { return new Promise((resolve) => { resolve((() => {
          const out =
            req.value === parseEther('1')
              ? simulatedOut
              : simulatedOut / 1_000n;
          return { data: encodeAbiParameters([{ type: 'uint256' }], [out]) };
        })()); }); });

        renderWithProviders(<ZapTradePanel token={sniperToken} />);

        expect(
          screen.getByText(/Sniper Protection Active: 50\.50% buy fee · decays in 07:30/i),
        ).toBeInTheDocument();

        // Click 1 HYPE -> debounces for 250ms before running eth_call
        wagmiMock.publicClientCall.mockClear();
        fireEvent.click(screen.getByRole('button', { name: '1 HYPE' }));
        expect(wagmiMock.publicClientCall).not.toHaveBeenCalled();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(260);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
        });

        expect(wagmiMock.publicClientCall).toHaveBeenCalled();
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/~1,237\.5 \$AURE/i);
        expect(screen.getByTestId('zap-price-impact')).toHaveTextContent(/Price impact/i);

        fireEvent.click(screen.getByRole('button', { name: /^Buy \$AURE$/i }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
        });

        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
        const call = wagmiMock.writeContractAsync.mock.calls[0]?.[0] as {
          functionName: string;
          args: [unknown, bigint, Address, number, bigint];
        };
        expect(call.functionName).toBe('buyExactHype');
        expect(call.args[1]).toBe(parseEther('1225.125'));

        // Advance past remaining 450s -> decay completes and fresh simulated output renders
        simulatedOut = parseEther('2450');
        await act(async () => {
          await vi.advanceTimersByTimeAsync(451_000);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
        });
        expect(screen.queryByText(/Sniper Protection Active/i)).not.toBeInTheDocument();
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/~2,450 \$AURE/i);
      });
    });
  });

  describe('[C3] ZapTradePanel quoteAsset decimals & accurate simulated keepQuote sell proceeds', () => {
    it('formats simulated keepQuote sell proceeds in USDC (6 dec), UBTC (8 dec), and kHYPE (18 dec) instead of HYPE', async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

      const usdcQuoteToken = {
        ...PREVIEW_TOKENS[3]!,
        symbol: 'ORBT',
        quoteAsset: ELYSIUM_ADDRESSES.USDC,
        antiSniperEnabled: false,
        totalFeeBps: 200,
        priceUsd: '0.01',
      };
      const ubtcQuoteToken = {
        ...usdcQuoteToken,
        quoteAsset: ELYSIUM_ADDRESSES.UBTC,
      };
      const khypeQuoteToken = {
        ...usdcQuoteToken,
        quoteAsset: ELYSIUM_ADDRESSES.KHYPE,
      };

      await withConfiguredEnv(async () => {
        wagmiMock.publicClientCall.mockResolvedValue({
          data: encodeAbiParameters([{ type: 'uint256' }], [98_000_000n]),
        });

        const { rerender } = render(
          <Providers queryClient={queryClient}>
            <ZapTradePanel token={usdcQuoteToken} />
          </Providers>,
        );

        fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
        fireEvent.click(screen.getByRole('switch', { name: /Keep Quote Asset/i }));
        fireEvent.change(screen.getByLabelText(/You sell \(\$ORBT\)/i), {
          target: { value: '1000' },
        });

        await waitFor(() => {
          expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent('~98 USDC');
          expect(screen.getByTestId('zap-min-out')).toHaveTextContent('97.02 USDC');
        });
        expect(screen.getByTestId('zap-estimated-out').textContent).not.toContain('HYPE');

        // UBTC (8 decimals): 98_000_000 raw = 0.98 UBTC
        rerender(
          <Providers queryClient={queryClient}>
            <ZapTradePanel token={ubtcQuoteToken} />
          </Providers>,
        );
        await waitFor(() => {
          expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent('~0.98 UBTC');
          expect(screen.getByTestId('zap-min-out')).toHaveTextContent('0.9702 UBTC');
        });

        // kHYPE (18 decimals)
        wagmiMock.publicClientCall.mockResolvedValue({
          data: encodeAbiParameters([{ type: 'uint256' }], [parseEther('0.98')]),
        });
        rerender(
          <Providers queryClient={queryClient}>
            <ZapTradePanel token={khypeQuoteToken} />
          </Providers>,
        );
        fireEvent.change(screen.getByLabelText(/You sell \(\$ORBT\)/i), {
          target: { value: '2000' },
        });
        await waitFor(() => {
          expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent('~0.98 kHYPE');
          expect(screen.getByTestId('zap-min-out')).toHaveTextContent('0.9702 kHYPE');
        });
      });
    });
  });

  describe('[I2] ZapTradePanel separate ERC-20 approve hook & V4 price-impact caution', () => {
    it('shows Approval confirmed! (never Swap confirmed!) and refetches allowance when ERC-20 approve confirms', async () => {
      await withConfiguredEnv(async () => {
        const userAddr = getAddress('0x8888000000000000000000000000000000000001');
        const approveHash = `0x${'12'.repeat(32)}` as const;
        const sellToken = PREVIEW_TOKENS[0]!;

        wagmiMock.isConnected = true;
        wagmiMock.address = userAddr;
        wagmiMock.receiptByHash.set(approveHash, {
          isLoading: false,
          isSuccess: true,
        });

        let currentAllowance = 0n;
        const allowanceRefetch = vi.fn(() => {
          return Promise.resolve().then(() => {
            if (wagmiMock.writeContractAsync.mock.calls.length > 0) {
              currentAllowance = parseEther('1000');
            }
            return { data: currentAllowance };
          });
        });

        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'balanceOf') return { data: parseEther('5000') };
          if (functionName === 'allowance') return { data: currentAllowance, refetch: allowanceRefetch };
          return { data: undefined };
        };
        wagmiMock.writeContractAsync.mockResolvedValueOnce(approveHash);

        renderWithProviders(<ZapTradePanel token={sellToken} />);

        fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
        fireEvent.change(screen.getByLabelText(/You sell \(\$AURE\)/i), {
          target: { value: '500' },
        });

        const approveBtn = await screen.findByRole('button', { name: /Approve \$AURE/i });
        fireEvent.click(approveBtn);

        await waitFor(() => {
          expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
            expect.objectContaining({
              address: getAddress(sellToken.address),
              functionName: 'approve',
            }),
          );
        });

        await waitFor(() => {
          expect(allowanceRefetch).toHaveBeenCalledTimes(1);
        });

        expect(screen.getByText(/Approval confirmed!/i)).toBeInTheDocument();
        expect(screen.queryByText(/Swap confirmed!/i)).not.toBeInTheDocument();
      });
    });

    it('displays Price impact X% and shows a clear warning strictly above 5%', async () => {
      await withConfiguredEnv(async () => {
        const lowLiqToken = {
          ...PREVIEW_TOKENS[0]!,
          antiSniperEnabled: false,
          totalFeeBps: 100,
          priceUsd: '0.00000297',
        };

        // 5 HYPE * $60 * 0.99 / $0.00000297 = 100M expected at spot; 80M actual => 20.00% impact (> 5% warning triggers)
        wagmiMock.publicClientCall.mockImplementation((req: { value?: bigint }) => { return new Promise((resolve) => { resolve((() => {
          const out =
            req.value === parseEther('5')
              ? parseEther('80000000')
              : parseEther('9900000');
          return { data: encodeAbiParameters([{ type: 'uint256' }], [out]) };
        })()); }); });

        renderWithProviders(
          <ZapTradePanel
            token={lowLiqToken}
            livePrice={{
              priceUsd: 60,
              asOf: Math.floor(Date.now() / 1000),
              ageSeconds: 1,
              isFresh: true,
            }}
          />,
        );

        fireEvent.click(screen.getByRole('button', { name: '5 HYPE' }));
        await waitFor(() => {
          expect(screen.getByTestId('zap-price-impact')).toHaveTextContent('Price impact 20.00%');
          expect(screen.getByTestId('zap-price-impact-warning')).toHaveTextContent(/20\.00%/);
        });
      });
    });

    it('blocks ZapTradePanel with "This pair has no Elysium market" when an existing pool pair asset has no live V4/V3 route', async () => {
      await withConfiguredEnv(() => { return new Promise((resolve) => { resolve((() => {
        wagmiMock.isConnected = true;
        wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
        // All 4 route checks return zero/uninitialized
        wagmiMock.readContractsData = [
          { status: 'success', result: `0x${'00'.repeat(32)}` },
          { status: 'success', result: `0x${'00'.repeat(32)}` },
          { status: 'failure' },
          { status: 'failure' },
        ];

        const unroutedPairToken = {
          ...PREVIEW_TOKENS[3]!,
          quoteAsset: getAddress(ELYSIUM_ADDRESSES.UBTC),
        };

        renderWithProviders(<ZapTradePanel token={unroutedPairToken} />);

        expect(screen.getByTestId('zap-pair-no-market')).toHaveTextContent(
          'This pair has no Elysium market',
        );
        const buyBtn = screen.getByRole('button', { name: /^Buy \$SLVRX$/i });
        expect(buyBtn).toBeDisabled();
        expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
      })()); }); });
    });
  });

  describe('[I1] XClaimModal React 19 StrictMode OAuth attestation', () => {
    it('completes single-use claim attestation under StrictMode and parent re-renders without discarding result or sticking attesting=true', async () => {
      const recipient = getAddress('0x8888000000000000000000000000000000000001');
      const vault = listPreviewUnclaimedXVaults({ limit: 1 }).items[0]!;
      const handleHash = hashXHandle('sample_creator');

      let resolveFetch!: (res: Response) => void;
      const deferredFetch = new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(deferredFetch);
      const onClearCallback = vi.fn();

      try {
        await withConfiguredEnv(
          async () => {
            wagmiMock.isConnected = true;
            wagmiMock.address = recipient;

            const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
            function ModalHost() {
              const [, setTick] = useState(0);
              return (
                <>
                  <button type="button" onClick={() => setTick((t) => t + 1)}>
                    Trigger Parent Render
                  </button>
                  <XClaimModal
                    open={true}
                    vault={vault}
                    oauthCallback={{ code: 'single-use-oauth-code', state: 'state-123' }}
                    onClearCallback={() => onClearCallback()}
                    onClose={() => {}}
                  />
                </>
              );
            }

            render(
              <StrictMode>
                <Providers queryClient={queryClient}>
                  <ModalHost />
                </Providers>
              </StrictMode>,
            );

            await waitFor(() => {
              expect(fetchSpy).toHaveBeenCalledTimes(1);
            });
            const reqBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body ?? '{}')) as Record<string, unknown>;
            expect(reqBody.token).toBe(getAddress(vault.token));
            expect(reqBody.quoteAsset).toBe(getAddress(vault.quoteAsset));

            // Re-render parent with fresh oauthCallback/onClearCallback identities while single-use exchange is in flight
            fireEvent.click(screen.getByRole('button', { name: /Trigger Parent Render/i }));

            resolveFetch(
              new Response(
                JSON.stringify({
                  token: vault.token,
                  quoteAsset: vault.quoteAsset,
                  handle: 'sample_creator',
                  handleHash,
                  xUserId: '123456789',
                  recipient,
                  nonce: '0',
                  deadline: Math.floor(Date.now() / 1000) + 600,
                  signature: `0x${'ab'.repeat(65)}`,
                  typedData: {
                    domain: {},
                    types: {},
                    primaryType: 'ClaimAttestation',
                    message: {
                      token: vault.token,
                      handleHash,
                      xUserId: '123456789',
                      quoteAsset: vault.quoteAsset,
                      recipient,
                      nonce: '0',
                      deadline: String(Math.floor(Date.now() / 1000) + 600),
                    },
                  },
                }),
                { status: 200 },
              ),
            );

            await waitFor(() => {
              expect(screen.getByText(/Verified as @sample_creator/i)).toBeInTheDocument();
            });
            expect(onClearCallback).toHaveBeenCalledTimes(1);
            expect(screen.getByRole('button', { name: /Link Wallet & Claim On-Chain/i })).toBeEnabled();
          },
          { NEXT_PUBLIC_API_URL: 'https://api.pourmarkets.xyz' },
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe('[M1] XBeneficiaryCard formats quoteAsset decimals and symbol', () => {
    it('formats escrowed unclaimedWei with exact quote decimals and symbol (USDC 6 dec, EQSPCX 8 dec)', async () => {
      await withConfiguredEnv(() => { return new Promise((resolve) => { resolve((() => {
        const usdcToken = {
          ...PREVIEW_TOKENS[1]!, // vaultMode 1
          quoteAsset: ELYSIUM_ADDRESSES.USDC,
        };
        const spacexToken = {
          ...PREVIEW_TOKENS[1]!,
          quoteAsset: ELYSIUM_ADDRESSES.EQSPCX,
        };

        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'getXVaultOverview') {
            return {
              data: {
                token: usdcToken.address,
                handleHash: usdcToken.xHandleHash,
                quoteAsset: usdcToken.quoteAsset,
                boundWallet: zeroAddress,
                boundXUserId: 0n,
                nonce: 0n,
                unclaimed: 2_500_000n, // 2.5 USDC (6 dec)
                firstAccruedAt: 1_765_000_000n,
                expiresAt: 1_770_184_000n,
                isExpired: false,
              },
            };
          }
          return { data: undefined };
        };

        const { rerender } = renderWithProviders(<XBeneficiaryCard token={usdcToken} />);
        expect(screen.getByText(/Escrowed: 2\.5 USDC/i)).toBeInTheDocument();

        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'getXVaultOverview') {
            return {
              data: {
                token: spacexToken.address,
                handleHash: spacexToken.xHandleHash,
                quoteAsset: spacexToken.quoteAsset,
                boundWallet: zeroAddress,
                boundXUserId: 0n,
                nonce: 0n,
                unclaimed: 150_000_000n, // 1.5 EQSPCX (8 dec)
                firstAccruedAt: 1_765_000_000n,
                expiresAt: 1_770_184_000n,
                isExpired: false,
              },
            };
          }
          return { data: undefined };
        };

        rerender(
          <Providers>
            <XBeneficiaryCard token={spacexToken} />
          </Providers>,
        );
        expect(screen.getByText(/Escrowed: 1\.5 EQSPCX/i)).toBeInTheDocument();
      })()); }); });
    });
  });

  describe('[I3] ReferralShareBox supports token.quoteAsset + native HYPE claims', () => {
    it('displays USDC referral balance with 6 decimals, claims single ERC-20 via claim(usdc), and claims dual balances via claimBatch', async () => {
      await withConfiguredEnv(async () => {
        const userAddr = getAddress('0x8888000000000000000000000000000000000001');
        const tokenAddr = PREVIEW_TOKENS[3]!.address;
        wagmiMock.isConnected = true;
        wagmiMock.address = userAddr;
        wagmiMock.writeContractAsync.mockResolvedValue(`0x${'ab'.repeat(32)}`);

        // Case 1: Only USDC claimable (0 HYPE, 12.5 USDC) -> claim(USDC)
        wagmiMock.readContractHandler = ({ args }) => {
          const asset = args?.[1] as string | undefined;
          if (asset?.toLowerCase() === ELYSIUM_ADDRESSES.USDC.toLowerCase()) {
            return { data: 12_500_000n };
          }
          return { data: 0n };
        };

        const { rerender } = renderWithProviders(
          <ReferralShareBox tokenAddress={tokenAddr} quoteAsset={ELYSIUM_ADDRESSES.USDC} />,
        );

        expect(screen.getByText('0 HYPE')).toBeInTheDocument();
        expect(screen.getByText('12.5 USDC')).toBeInTheDocument();

        const claimSingleBtn = screen.getByRole('button', { name: /Claim Referral/i });
        expect(claimSingleBtn).toBeEnabled();
        fireEvent.click(claimSingleBtn);

        await waitFor(() => {
          expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
            expect.objectContaining({
              functionName: 'claim',
              args: [getAddress(ELYSIUM_ADDRESSES.USDC)],
            }),
          );
        });

        // Case 2: Both native HYPE and EQSPCX claimable -> claimBatch([zeroAddress, EQSPCX])
        wagmiMock.writeContractAsync.mockClear();
        wagmiMock.readContractHandler = ({ args }) => {
          const asset = args?.[1] as string | undefined;
          if (asset?.toLowerCase() === zeroAddress) {
            return { data: parseEther('1.25') };
          }
          if (asset?.toLowerCase() === ELYSIUM_ADDRESSES.EQSPCX.toLowerCase()) {
            return { data: 250_000_000n }; // 2.5 EQSPCX (8 dec)
          }
          return { data: 0n };
        };

        rerender(
          <Providers>
            <ReferralShareBox tokenAddress={tokenAddr} quoteAsset={ELYSIUM_ADDRESSES.EQSPCX} />
          </Providers>,
        );

        expect(screen.getByText('1.25 HYPE')).toBeInTheDocument();
        expect(screen.getByText('2.5 EQSPCX')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Claim/i }));

        await waitFor(() => {
          expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
            expect.objectContaining({
              functionName: 'claimBatch',
              args: [[zeroAddress, getAddress(ELYSIUM_ADDRESSES.EQSPCX)]],
            }),
          );
        });
      });
    });
  });

  describe('[M2] WalletModal gates connected state behind useMounted for SSR safety', () => {
    it('renders disconnected Connect Wallet markup on SSR even when wagmi reports isConnected=true, then renders Wallet Connected on client mount', () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');

      const ssrHtml = renderToString(
        <Providers>
          <WalletModal open={true} onClose={() => {}} />
        </Providers>,
      );
      expect(ssrHtml).toContain('Connect a wallet');
      expect(ssrHtml).not.toContain('Wallet connected');
      expect(ssrHtml).not.toContain('Active account');

      renderWithProviders(<WalletModal open={true} onClose={() => {}} />);
      expect(screen.getByRole('heading', { name: /Wallet Connected/i })).toBeInTheDocument();
      expect(screen.getByText(/Active Account/i)).toBeInTheDocument();
    });
  });

  describe('[I4] CtoVerifyFlow waits for LaunchFactory.montraRegistry before eligible', () => {
    it('shows checking while montraRegistry is loading, unverified when registry fails/zero, and eligible only after isRegistered=true', async () => {
      const origin = getAddress('0x7777000000000000000000000000000000000099');
      const liveRegistry = getAddress('0x9999000000000000000000000000000000000099');

      await withConfiguredEnv(
        () => { return new Promise((resolve) => { resolve((() => {
          // 1. While montraRegistry is loading, MUST NOT return eligible even if ctoUsed=false
          wagmiMock.readContractHandler = ({ functionName }) => {
            if (functionName === 'montraRegistry') return { data: undefined, isLoading: true };
            if (functionName === 'ctoUsed') return { data: false, isLoading: false };
            return { data: undefined };
          };

          const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
          const { rerender } = render(
            <Providers queryClient={queryClient}>
              <CtoVerifyFlow />
            </Providers>,
          );

          fireEvent.change(screen.getByLabelText(/Original Token Address/i), {
            target: { value: origin },
          });

          expect(screen.queryByText(/Eligible for Verified Migration/i)).not.toBeInTheDocument();
          expect(screen.getByText(/Checking migration registry status/i)).toBeInTheDocument();

          // 2. When montraRegistry call fails -> unverified (never eligible!)
          wagmiMock.readContractHandler = ({ functionName }) => {
            if (functionName === 'montraRegistry') {
              return { data: undefined, isLoading: false, isError: true };
            }
            if (functionName === 'ctoUsed') return { data: false, isLoading: false };
            return { data: undefined };
          };
          rerender(
            <Providers queryClient={queryClient}>
              <CtoVerifyFlow />
            </Providers>,
          );

          expect(screen.queryByText(/Eligible for Verified Migration/i)).not.toBeInTheDocument();
          expect(screen.getByText(/Registry Check Unavailable/i)).toBeInTheDocument();

          // 3. Once montraRegistry resolves and isRegistered returns true -> eligible
          wagmiMock.readContractHandler = ({ functionName }) => {
            if (functionName === 'montraRegistry') return { data: liveRegistry, isLoading: false };
            if (functionName === 'ctoUsed') return { data: false, isLoading: false };
            if (functionName === 'isRegistered') return { data: true, isLoading: false };
            return { data: undefined };
          };
          rerender(
            <Providers queryClient={queryClient}>
              <CtoVerifyFlow />
            </Providers>,
          );

          expect(
            screen.getByText(/Eligible for Verified Migration · 1\.2x Day-1 Arena Ranking Boost/i),
          ).toBeInTheDocument();
        })()); }); },
        { NEXT_PUBLIC_MONTRA_REGISTRY_ADDRESS: undefined },
      );
    });
  });

  describe('[I5] ArenaReferrerTable & ArenaView permissionless proposeTopReferrer', () => {
    it('renders Propose Top Referrer buttons during challenge status and submits DailyArena.proposeTopReferrer', async () => {
      await withConfiguredEnv(async () => {
        const arena = getPreviewArenaLeaderboard(20431);
        const firstRef = getAddress(arena.referrers[0]!.referrer);
        wagmiMock.isConnected = true;
        wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
        wagmiMock.readContractData = 0n;
        wagmiMock.writeContractAsync.mockResolvedValueOnce(`0x${'fe'.repeat(32)}`);

        renderWithProviders(<ArenaReferrerTable arena={arena} status="challenge" />);

        const proposeButtons = screen.getAllByRole('button', { name: /Propose Top Referrer/i });
        expect(proposeButtons.length).toBe(arena.referrers.length);
        fireEvent.click(proposeButtons[0]!);

        await waitFor(() => {
          expect(wagmiMock.writeContractAsync).toHaveBeenCalledWith(
            expect.objectContaining({
              address: getAddress('0x1111000000000000000000000000000000000007'),
              functionName: 'proposeTopReferrer',
              args: [BigInt(arena.epoch), firstRef],
            }),
          );
        });
      });
    });

    it('passes challenge status from ArenaView into ArenaReferrerTable', () => { return new Promise((resolve) => { resolve((() => {
      vi.useFakeTimers();
      const baseEpoch = 20431;
      const arena = getPreviewArenaLeaderboard(baseEpoch);
      // Put clock right inside the 15-minute challenge window: [epochEnd, challengeWindowEnd)
      vi.setSystemTime((arena.epochEnd + 120) * 1000);

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(pourQueryKeys.arena(), {
        data: arena,
        isPreview: false,
      });

      render(
        <Providers queryClient={queryClient}>
          <ArenaView />
        </Providers>,
      );

      expect(screen.getByText('15m Challenge Open')).toBeInTheDocument();
      expect(
        screen.getAllByRole('button', { name: /Propose Top Referrer/i }).length,
      ).toBeGreaterThan(0);
    })()); }); });
  });

  describe('[Part B] Editorial 404 NotFound page', () => {
    it('renders clean 404 copy, sleeping cat, zero data URIs, and Back home CTA', () => {
      const ssrHtml = renderToString(<NotFound />);
      expect(ssrHtml).toContain('404');
      expect(ssrHtml).toContain('Back home');
      expect(ssrHtml.toLowerCase()).not.toContain('data:image');

      render(<NotFound />);

      expect(screen.getByRole('heading', { name: /This page went for a nap\./i })).toBeInTheDocument();
      const homeLink = screen.getByRole('link', { name: /Back home/i });
      expect(homeLink).toHaveAttribute('href', '/');
      expect(homeLink.className).toContain('pour-btn-solid');
    });
  });

  describe('[V2 Deep Audit] Real-time launch cache prepend, unquoted 0n trade block & decimal split entry', () => {
    it('optimistically prepends newly launched tokens into matching Markets & CTO queries without duplicates', () => {
      const qc = new QueryClient();
      const existing = PREVIEW_TOKENS[0]!;
      const freshLaunch = {
        ...PREVIEW_TOKENS[1]!,
        address: getAddress('0x0000000000000000000000000000000000ff901d'),
        symbol: 'LIVE',
        name: 'Live Real-Time Token',
        isCto: true,
        vaultMode: 1 as const,
      };

      const allKey = pourQueryKeys.tokens({ filter: 'all', sort: 'newest', limit: 12 });
      const ctoKey = pourQueryKeys.tokens({ filter: 'cto', sort: 'trending', limit: 12 });
      const goldKey = pourQueryKeys.tokens({ filter: 'gold', sort: 'trending', limit: 12 });

      qc.setQueryData(allKey, {
        pages: [{ data: { items: [existing], nextCursor: null, hasMore: false, limit: 12 }, isPreview: false }],
        pageParams: [undefined],
      });
      qc.setQueryData(ctoKey, {
        data: { items: [], nextCursor: null, hasMore: false, limit: 12 },
        isPreview: false,
      });
      qc.setQueryData(goldKey, {
        data: { items: [existing], nextCursor: null, hasMore: false, limit: 12 },
        isPreview: false,
      });

      prependLaunchedTokenToCache(qc, freshLaunch);
      // Second call must deduplicate cleanly
      prependLaunchedTokenToCache(qc, freshLaunch);

      const allData = qc.getQueryData<{ pages: { data: { items: { symbol: string }[] } }[] }>(allKey);
      expect(allData?.pages[0]?.data.items.map((t) => t.symbol)).toEqual(['LIVE', existing.symbol]);

      const ctoData = qc.getQueryData<{ data: { items: { symbol: string }[] } }>(ctoKey);
      expect(ctoData?.data.items.map((t) => t.symbol)).toEqual(['LIVE']);

      // Non-matching filter stays untouched until server refetch
      const goldData = qc.getQueryData<{ data: { items: { symbol: string }[] } }>(goldKey);
      expect(goldData?.data.items.map((t) => t.symbol)).toEqual([existing.symbol]);
    });

    it('blocks ZapTradePanel buy submission when price quote is unavailable (never submits 1-wei minOut)', async () => {
      const unpricedToken = {
        ...PREVIEW_TOKENS[0]!,
        priceUsd: '0',
      };

      await withConfiguredEnv(async () => {
        wagmiMock.isConnected = true;
        wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
        wagmiMock.readContractData = undefined; // slot0 not loaded

        renderWithProviders(<ZapTradePanel token={unpricedToken} />);
        const buyBtn = screen.getByRole('button', { name: /Buy \$AURE/i });

        await waitFor(() => {
          expect(screen.getByTestId('zap-quote-error')).toHaveTextContent(/quote unavailable/i);
        });
        expect(buyBtn).toBeDisabled();
        fireEvent.click(buyBtn);
        expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
      });
    });

    it('preserves intermediate decimal input ("33." -> "33.33") smoothly in VaultModeSelector Team Split', () => {
      function SplitHarness() {
        const [splits, setSplits] = useState<readonly TeamSplitRowInput[]>([
          { account: '0x1111111111111111111111111111111111111111', bps: '6667' },
          { account: '0x2222222222222222222222222222222222222222', bps: '3333' },
        ]);
        return (
          <VaultModeSelector
            vaultMode={4}
            onVaultModeChange={() => {}}
            quoteAsset={zeroAddress}
            dividendRewardAsset={ELYSIUM_ADDRESSES.EQSPCX}
            onDividendRewardAssetChange={() => {}}
            xHandle=""
            onXHandleChange={() => {}}
            teamSplits={splits}
            onTeamSplitsChange={setSplits}
          />
        );
      }

      render(<SplitHarness />);
      const textarea = screen.getByLabelText(/Wallets and shares/i) as HTMLTextAreaElement;
      const draftValue =
        '0x1111111111111111111111111111111111111111 66.67\n0x2222222222222222222222222222222222222222 33.';
      fireEvent.change(textarea, { target: { value: draftValue } });
      expect(textarea.value).toBe(draftValue);

      const finalValue =
        '0x1111111111111111111111111111111111111111 66.67\n0x2222222222222222222222222222222222222222 33.33';
      fireEvent.change(textarea, { target: { value: finalValue } });
      expect(textarea.value).toBe(finalValue);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('[Security & Polish] Login CSRF guard, EditorialModal focus trap, inline XClaimModal connect, and formatWalletError', () => {
    it('rejects unsolicited OAuth callbacks in ClaimDirectory without auto-opening XClaimModal', async () => {
      window.sessionStorage.clear();
      window.history.replaceState({}, '', '/claim?code=injected_code&state=forged_state');

      renderWithProviders(<ClaimDirectory />);

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/session was missing or expired/i);
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(window.location.search).toBe('');
    });

    it('renders inline Connect Wallet CTA inside XClaimModal when disconnected and opens WalletModal', () => {
      const vault = listPreviewUnclaimedXVaults({ limit: 1 }).items[0]!;
      wagmiMock.isConnected = false;
      wagmiMock.address = undefined;

      renderWithProviders(
        <XClaimModal open={true} vault={vault} onClose={() => {}} />,
      );

      const connectBtn = screen.getByRole('button', { name: /^Connect Wallet$/i });
      fireEvent.click(connectBtn);

      const dialogs = screen.getAllByRole('dialog');
      expect(dialogs).toHaveLength(2);
      expect(screen.getByRole('heading', { name: /^Connect a wallet$/i })).toBeInTheDocument();
    });

    it('traps Tab/Shift+Tab focus inside EditorialModal and restores focus to trigger on close', async () => {
      function FocusTrapHarness() {
        const [open, setOpen] = useState(false);
        return (
          <div>
            <button type="button" onClick={() => setOpen(true)}>
              Open Modal
            </button>
            <EditorialModal open={open} onClose={() => setOpen(false)} ariaLabelledBy="trap-title">
              <h2 id="trap-title">Trap Dialog</h2>
              <button type="button">First Action</button>
              <button type="button" onClick={() => setOpen(false)}>
                Last Action
              </button>
            </EditorialModal>
          </div>
        );
      }

      render(<FocusTrapHarness />);
      const trigger = screen.getByRole('button', { name: 'Open Modal' });
      trigger.focus();
      fireEvent.click(trigger);

      const firstBtn = screen.getByRole('button', { name: 'First Action' });
      const lastBtn = screen.getByRole('button', { name: 'Last Action' });

      lastBtn.focus();
      fireEvent.keyDown(window, { key: 'Tab' });
      expect(document.activeElement).toBe(firstBtn);

      fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(lastBtn);

      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(document.activeElement).toBe(trigger);
    });

    it('formats 4001 rejections, -32002 pending prompts, shortMessage, and truncates multi-line stack errors cleanly', () => {
      expect(
        formatWalletError(Object.assign(new Error('Rejected'), { code: 4001 }), 'Fallback'),
      ).toMatch(/cancelled in your wallet/i);

      expect(
        formatWalletError({ cause: { code: -32002 } }, 'Fallback'),
      ).toMatch(/already open/i);

      expect(
        formatWalletError(
          { shortMessage: 'Execution reverted: SlippageExceeded\nDetails: raw trace' },
          'Fallback',
        ),
      ).toBe('Price moved past your max slippage. Increase slippage or try again.');

      expect(
        formatWalletError(new Error('Insufficient funds\nRequest Arguments:\n  from: 0x...'), 'Fallback'),
      ).toBe('Insufficient funds');

      expect(formatWalletError(null, 'Fallback error')).toBe('Fallback error');
    });

    it('hides Quick samples buttons in CtoVerifyFlow when contracts are configured', async () => {
      await withConfiguredEnv(() => {
        renderWithProviders(<CtoVerifyFlow />);
        expect(screen.queryByText(/Quick samples:/i)).not.toBeInTheDocument();
      });
    });
  });
});
