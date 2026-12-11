import { ELYSIUM_ADDRESSES, hashXHandle } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement, StrictMode, useCallback, useState } from 'react';
import { renderToString } from 'react-dom/server';
import { type Address, getAddress, parseEther, parseUnits, zeroAddress } from 'viem';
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
import { deriveHypeUsdPrice, getAssetDecimals } from '@/lib/pool';
import {
  PREVIEW_GOLD_ADDRESS,
  PREVIEW_SILVER_ADDRESS,
  PREVIEW_TOKENS,
  getPreviewArenaLeaderboard,
  getPreviewStats,
  listPreviewUnclaimedXVaults,
} from '@/lib/previewData';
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
  writeContractAsync: vi.fn(),
  signMessageAsync: vi.fn(),
  receiptByHash: new Map<
    string,
    { data?: unknown; isLoading: boolean; isSuccess: boolean }
  >(),
  defaultReceipt: undefined as unknown,
  defaultTxSuccess: false,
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
  return render(<Providers queryClient={queryClient}>{ui}</Providers>);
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
  wagmiMock.writeContractAsync.mockReset();
  wagmiMock.signMessageAsync.mockReset();
  wagmiMock.receiptByHash.clear();
  wagmiMock.defaultReceipt = undefined;
  wagmiMock.defaultTxSuccess = false;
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

  describe('[C3 helper] getAssetDecimals and deriveHypeUsdPrice', () => {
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

    it('derives live HYPE USD price from /v1/stats dailyPotUsd / dailyPotHype and falls back to 25 when unavailable', () => {
      expect(
        deriveHypeUsdPrice({
          dailyPotUsd: '7200.00',
          dailyPotHype: (200n * 10n ** 18n).toString(),
        }),
      ).toBe(36);

      expect(deriveHypeUsdPrice(undefined)).toBe(25);
      expect(deriveHypeUsdPrice({ dailyPotUsd: '0', dailyPotHype: '0' })).toBe(25);
      expect(deriveHypeUsdPrice({ dailyPotUsd: '100', dailyPotHype: '0' })).toBe(25);
      expect(deriveHypeUsdPrice({ dailyPotUsd: 'NaN', dailyPotHype: '1000000000000000000' })).toBe(25);
    });
  });

  describe('[C4] Preview GOLD/SILVER sentinel blocking on live contracts', () => {
    it('filters out preview GOLD and SILVER sentinels in VaultModeSelector when contractsConfigured is true', () => {
      function Harness({ configured }: { readonly configured: boolean }) {
        const [mode, setMode] = useState<VaultModeId>(0);
        const [reward, setReward] = useState<Address>(ELYSIUM_ADDRESSES.EQSPCX);
        const [xHandle, setXHandle] = useState('');
        const [splits, setSplits] = useState<readonly TeamSplitRowInput[]>([
          { account: '0x1111111111111111111111111111111111111111', bps: '10000' },
        ]);
        return (
          <VaultModeSelector
            vaultMode={mode}
            onVaultModeChange={setMode}
            quoteAsset={zeroAddress}
            dividendRewardAsset={reward}
            onDividendRewardAssetChange={setReward}
            xHandle={xHandle}
            onXHandleChange={setXHandle}
            teamSplits={splits}
            onTeamSplitsChange={setSplits}
            contractsConfigured={configured}
          />
        );
      }

      const { rerender } = render(<Harness configured={false} />);
      expect(screen.getByRole('button', { name: /Tokenized Gold Bullion/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Tokenized Silver Bullion/i })).toBeInTheDocument();

      rerender(<Harness configured={true} />);
      expect(screen.queryByRole('button', { name: /Tokenized Gold Bullion/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Tokenized Silver Bullion/i })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /SpaceX Pre-IPO/i })).toBeInTheDocument();
    });

    it('rejects preview GOLD/SILVER sentinels in buildLaunchContractArgs for live launches', () => {
      const userSalt = `0x${'ab'.repeat(32)}` as const;
      expect(() =>
        buildLaunchContractArgs({
          name: 'Gold Sentinel',
          symbol: 'GSNT',
          quoteAsset: zeroAddress,
          totalFeeBps: 200,
          antiSniperEnabled: true,
          vaultMode: 0,
          dividendRewardAsset: PREVIEW_GOLD_ADDRESS,
          xHandle: '',
          teamSplits: [],
          ctoOriginAddress: null,
          userSalt,
          saltSig: '0x',
          saltDeadline: 0n,
          devBuyQuoteWei: parseEther('0.1'),
          minDevTokensOut: 1n,
          contractsConfigured: true,
        }),
      ).toThrow(/preview/i);

      expect(() =>
        buildLaunchContractArgs({
          name: 'Silver Sentinel',
          symbol: 'SSNT',
          quoteAsset: zeroAddress,
          totalFeeBps: 200,
          antiSniperEnabled: true,
          vaultMode: 2,
          dividendRewardAsset: PREVIEW_SILVER_ADDRESS,
          xHandle: 'pourmarkets',
          teamSplits: [],
          ctoOriginAddress: null,
          userSalt,
          saltSig: '0x',
          saltDeadline: 0n,
          devBuyQuoteWei: 0n,
          minDevTokensOut: 0n,
          contractsConfigured: true,
        }),
      ).toThrow(/preview/i);
    });

    it('defaults LaunchForm dividendRewardAsset to an on-chain asset when contracts are configured and blocks preview bullion if injected', async () => {
      await withConfiguredEnv(async () => {
        wagmiMock.isConnected = true;
        wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
        wagmiMock.readContractData = getAddress('0x3333000000000000000000000000000000000001');

        renderWithProviders(<LaunchForm />);

        // Move to Step 2 (Economics & Vault) and expand Vanity address panel
        fireEvent.click(screen.getByRole('button', { name: /Economics & Vault/i }));

        const spacexBtn = await screen.findByRole('button', { name: /SpaceX Pre-IPO/i });
        expect(screen.queryByRole('button', { name: /Tokenized Gold Bullion/i })).not.toBeInTheDocument();
        expect(spacexBtn).toHaveAttribute('aria-pressed', 'true');

        fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
        await waitFor(() => {
          expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
            /^0x[0-9a-f]{36}901d$/,
          );
        });
      });
    });

    it('blocks LaunchForm submission if a preview bullion sentinel was selected before contracts became configured', async () => {
      wagmiMock.isConnected = true;
      wagmiMock.address = getAddress('0x8888000000000000000000000000000000000001');
      wagmiMock.readContractData = getAddress('0x3333000000000000000000000000000000000001');

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { rerender } = render(
        <Providers queryClient={queryClient}>
          <LaunchForm />
        </Providers>,
      );

      // Fill Step 1 identity, then move to Step 2 where dividendRewardAsset defaults to PREVIEW_GOLD_ADDRESS
      fireEvent.change(screen.getByLabelText(/^Name$/i), {
        target: { value: 'Preview Sentinel Test' },
      });
      fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
        target: { value: 'PREV' },
      });
      fireEvent.click(screen.getByRole('button', { name: /Continue to Economics/i }));

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Tokenized Gold Bullion/i })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
      });

      await withConfiguredEnv(async () => {
        rerender(
          <Providers queryClient={queryClient}>
            <LaunchForm />
          </Providers>,
        );

        fireEvent.click(await screen.findByRole('button', { name: /Launch Token · 0 HYPE/i }));

        await waitFor(() => {
          expect(screen.getByRole('alert')).toHaveTextContent(
            /Preview GOLD\/SILVER placeholders are unavailable on live contracts/i,
          );
        });
        expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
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
          const allowanceRefetch = vi.fn(async () => {
            allowanceValue = parseUnits('100', 6);
            return { data: allowanceValue };
          });

          wagmiMock.readContractHandler = ({ functionName }) => {
            if (functionName === 'memeTokenImpl') {
              return { data: impl };
            }
            if (functionName === 'allowance') {
              return { data: allowanceValue, refetch: allowanceRefetch };
            }
            return { data: undefined };
          };

          wagmiMock.writeContractAsync.mockResolvedValueOnce(approveHash);

          renderWithProviders(<LaunchForm />);

          // Step 1: Select USDC quote pair & attach PNG artwork
          fireEvent.click(screen.getByRole('button', { name: /^USDC$/i }));

          // Attach valid PNG token icon so any erroneous launch confirmation would invoke signMessageAsync
          const validPng = new Uint8Array(40);
          validPng.set([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0,
            0, 0, 1, 0, 0, 0, 1,
          ]);
          const pngFile = new File([validPng], 'token.png', { type: 'image/png' });
          Object.defineProperty(pngFile, 'arrayBuffer', {
            value: async () => validPng.buffer,
          });
          const fileInput = document.getElementById('launch-token-icon') as HTMLInputElement;
          fireEvent.change(fileInput, {
            target: { files: [pngFile] },
          });

          await waitFor(() => {
            expect(screen.getByText(/token\.png/i)).toBeInTheDocument();
          });

          // Move to Step 2 and expand Anti-snipe & first buy accordion
          fireEvent.click(screen.getByRole('button', { name: /Economics & Vault/i }));
          const advancedBtn = await screen.findByRole('button', { name: /Anti-snipe & first buy/i });
          fireEvent.click(advancedBtn);
          fireEvent.change(screen.getByLabelText(/First buy \(USDC, optional\)/i), {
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

          expect(screen.queryByText(/Live on Kinetiq Elysium/i)).not.toBeInTheDocument();
          expect(screen.queryByText(/Open Trading Terminal/i)).not.toBeInTheDocument();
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
        wagmiMock.readContractData = undefined; // memeTokenImpl not resolved

        renderWithProviders(<LaunchForm />);

        fireEvent.change(screen.getByLabelText(/^Name$/i), {
          target: { value: 'Preview Salt Block' },
        });
        fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
          target: { value: 'PSBK' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Continue to Economics/i }));

        await waitFor(() => {
          expect(
            screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }),
          ).toBeInTheDocument();
        });
        fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));

        await waitFor(() => {
          expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
            /^0x[0-9a-f]{36}901d$/,
          );
        });

        fireEvent.click(screen.getByRole('button', { name: /Launch Token · 0 HYPE/i }));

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
            wagmiMock.readContractHandler = ({ functionName }) =>
              functionName === 'memeTokenImpl' ? { data: impl } : { data: undefined };

            renderWithProviders(<LaunchForm />);

            fireEvent.change(screen.getByLabelText(/^Name$/i), {
              target: { value: 'Expired Salt Token' },
            });
            fireEvent.change(screen.getByLabelText(/^Ticker$/i), {
              target: { value: 'EXPD' },
            });
            fireEvent.click(screen.getByRole('button', { name: /Continue to Economics/i }));

            await waitFor(() => {
              expect(
                screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }),
              ).toBeInTheDocument();
            });
            fireEvent.click(screen.getByRole('button', { name: /Vanity address \(0x\.\.\.901d\)/i }));
            fireEvent.click(screen.getByRole('button', { name: /Reserve signed salt/i }));
            await waitFor(() => {
              expect(screen.getByText(/^Expired$/i)).toBeInTheDocument();
            });

            fireEvent.click(screen.getByRole('button', { name: /Launch Token · 0 HYPE/i }));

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

  describe('[C2] ZapTradePanel active 15-minute Anti-Sniper decay quoting', () => {
    it('shows amber Anti-Sniper badge after mount, quotes with decayed fee bps, updates minOut on submit, and hides badge once decayed', async () => {
      vi.useFakeTimers();
      const baseNowMs = 1_765_400_000_000;
      vi.setSystemTime(baseNowMs);
      const nowSec = Math.floor(baseNowMs / 1000);

      const sniperToken = {
        ...PREVIEW_TOKENS[0]!,
        antiSniperEnabled: true,
        totalFeeBps: 200,
        launchedAt: nowSec - 450, // halfway through 900s decay -> (9900 - 200) * 450 / 900 + 200 = 5050 bps (50.50%)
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

        renderWithProviders(<ZapTradePanel token={sniperToken} />);

        expect(
          screen.getByText(/Sniper Protection Active: 50\.50% buy fee · decays in 07:30/i),
        ).toBeInTheDocument();

        // At 1 HYPE ($25) and $0.01 price: 25 / 0.01 = 2500 raw -> with 50.50% fee => 1237.5 tokens (vs 2450 at 2% fee)
        fireEvent.click(screen.getByRole('button', { name: '1 HYPE' }));
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/~1,237\.5 \$AURE/i);

        fireEvent.click(screen.getByRole('button', { name: /Buy \$AURE with 1 HYPE/i }));
        await act(async () => {
          await Promise.resolve();
        });

        expect(wagmiMock.writeContractAsync).toHaveBeenCalledTimes(1);
        const call = wagmiMock.writeContractAsync.mock.calls[0]?.[0] as {
          functionName: string;
          args: [unknown, bigint, Address, number, bigint];
        };
        expect(call.functionName).toBe('buyExactHype');
        // 1% slippage on 1237.5 tokens = 1225.125 tokens (must be strictly <= 1237.5 ether, not ~2425 ether!)
        expect(call.args[1]).toBe(parseEther('1225.125'));

        // Advance past remaining 450s -> decay completes
        act(() => {
          vi.advanceTimersByTime(451_000);
        });
        expect(screen.queryByText(/Sniper Protection Active/i)).not.toBeInTheDocument();
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/~2,450 \$AURE/i);
      });
    });
  });

  describe('[C3] ZapTradePanel quoteAsset decimals, symbol, and live HYPE USD rate', () => {
    it('derives hypeUsdPrice from /v1/stats and formats keepQuote outputs in EQSPCX/UBTC (8 dec) and kHYPE (18 dec) instead of HYPE', async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(pourQueryKeys.stats(), {
        data: {
          ...getPreviewStats(),
          dailyPotUsd: '10000.00',
          dailyPotHype: (200n * 10n ** 18n).toString(), // 50 USD / HYPE
        },
        isPreview: false,
      });

      const sqrtPriceX96 = 1n << 96n; // 1 raw token = 1 raw quote unit
      const slot0Hex = `0x${'00'.repeat(24)}${sqrtPriceX96.toString(16).padStart(40, '0')}` as const;

      const spacexQuoteToken = {
        ...PREVIEW_TOKENS[3]!,
        symbol: 'ORBT',
        quoteAsset: ELYSIUM_ADDRESSES.EQSPCX,
        antiSniperEnabled: false,
        totalFeeBps: 200,
        priceUsd: '0.01',
      };

      const { rerender } = render(
        <Providers queryClient={queryClient}>
          <ZapTradePanel token={spacexQuoteToken} />
        </Providers>,
      );

      // Buy 1 HYPE at derived $50 HYPE/USD and $0.01 token price, 2% fee -> 4,900 tokens (vs 2,450 at hardcoded $25)
      fireEvent.click(screen.getByRole('button', { name: '1 HYPE' }));
      expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent(/~4,900 \$ORBT/i);

      // Now verify Sell keepQuote with on-chain slot0 sqrtPriceX96 = 2^96 for 8-decimal EQSPCX
      wagmiMock.readContractHandler = ({ functionName }) =>
        functionName === 'extsload' ? { data: slot0Hex } : { data: undefined };

      // Amount 10^-10 * 10^18 = 10^8 raw tokens -> 1:1 net 0.98 * 10^8 = 98_000_000 (0.98 EQSPCX in 8 decimals!)
      const ubtcQuoteToken = {
        ...spacexQuoteToken,
        quoteAsset: ELYSIUM_ADDRESSES.UBTC,
      };
      const khypeQuoteToken = {
        ...spacexQuoteToken,
        quoteAsset: ELYSIUM_ADDRESSES.KHYPE,
      };

      await withConfiguredEnv(() => {
        rerender(
          <Providers queryClient={queryClient}>
            <ZapTradePanel token={spacexQuoteToken} />
          </Providers>,
        );

        fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
        fireEvent.click(screen.getByRole('switch', { name: /Keep Quote Asset/i }));
        fireEvent.change(screen.getByLabelText(/Sell ORBT amount/i), {
          target: { value: '0.0000000001' }, // 10^8 wei -> 98_000_000 raw EQSPCX -> 0.98 EQSPCX
        });

        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent('~0.98 EQSPCX');
        expect(screen.getByTestId('zap-min-out')).toHaveTextContent('0.9702 EQSPCX');
        expect(screen.getByTestId('zap-estimated-out').textContent).not.toContain('HYPE');

        // UBTC (8 decimals)
        rerender(
          <Providers queryClient={queryClient}>
            <ZapTradePanel token={ubtcQuoteToken} />
          </Providers>,
        );
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent('~0.98 UBTC');
        expect(screen.getByTestId('zap-min-out')).toHaveTextContent('0.9702 UBTC');

        // kHYPE (18 decimals)
        rerender(
          <Providers queryClient={queryClient}>
            <ZapTradePanel token={khypeQuoteToken} />
          </Providers>,
        );
        fireEvent.change(screen.getByLabelText(/Sell ORBT amount/i), {
          target: { value: '1' },
        });
        expect(screen.getByTestId('zap-estimated-out')).toHaveTextContent('~0.98 kHYPE');
        expect(screen.getByTestId('zap-min-out')).toHaveTextContent('0.9702 kHYPE');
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
        const allowanceRefetch = vi.fn(async () => {
          currentAllowance = parseEther('1000');
          return { data: currentAllowance };
        });

        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'balanceOf') return { data: parseEther('5000') };
          if (functionName === 'allowance') return { data: currentAllowance, refetch: allowanceRefetch };
          return { data: undefined };
        };
        wagmiMock.writeContractAsync.mockResolvedValueOnce(approveHash);

        renderWithProviders(<ZapTradePanel token={sellToken} />);

        fireEvent.click(screen.getByRole('tab', { name: /Sell/i }));
        fireEvent.change(screen.getByLabelText(/Sell AURE amount/i), {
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

    it('displays V4 price-impact caution recommending >= 2% slippage on large or low-liquidity orders', () => {
      const lowLiqToken = {
        ...PREVIEW_TOKENS[0]!,
        marketCapUsd: '5000',
        antiSniperEnabled: false,
      };

      renderWithProviders(<ZapTradePanel token={lowLiqToken} />);

      fireEvent.click(screen.getByRole('button', { name: '5 HYPE' }));
      expect(screen.getByTestId('zap-price-impact-warning')).toHaveTextContent(/2%\+/i);
    });
  });

  describe('[I1] XClaimModal React 19 StrictMode OAuth attestation', () => {
    it('completes single-use claim attestation under StrictMode and parent re-renders without discarding result or sticking attesting=true', async () => {
      const recipient = getAddress('0x8888000000000000000000000000000000000001');
      const vault = listPreviewUnclaimedXVaults({ limit: 1 }).items[0]!;
      const handleHash = hashXHandle('pourmarkets');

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

            // Re-render parent with fresh oauthCallback/onClearCallback identities while single-use exchange is in flight
            fireEvent.click(screen.getByRole('button', { name: /Trigger Parent Render/i }));

            resolveFetch(
              new Response(
                JSON.stringify({
                  handle: 'pourmarkets',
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
                      handleHash,
                      xUserId: '123456789',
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
              expect(screen.getByText(/Verified as @pourmarkets/i)).toBeInTheDocument();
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
      await withConfiguredEnv(async () => {
        const usdcToken = {
          ...PREVIEW_TOKENS[1]!, // vaultMode 1
          quoteAsset: ELYSIUM_ADDRESSES.USDC,
        };
        const spacexToken = {
          ...PREVIEW_TOKENS[1]!,
          quoteAsset: ELYSIUM_ADDRESSES.EQSPCX,
        };

        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'boundWallet') return { data: zeroAddress };
          if (functionName === 'unclaimed') return { data: 2_500_000n }; // 2.5 USDC (6 dec)
          return { data: undefined };
        };

        const { rerender } = renderWithProviders(<XBeneficiaryCard token={usdcToken} />);
        expect(screen.getByText(/Escrowed: 2\.5 USDC/i)).toBeInTheDocument();

        wagmiMock.readContractHandler = ({ functionName }) => {
          if (functionName === 'boundWallet') return { data: zeroAddress };
          if (functionName === 'unclaimed') return { data: 150_000_000n }; // 1.5 EQSPCX (8 dec)
          return { data: undefined };
        };

        rerender(
          <Providers>
            <XBeneficiaryCard token={spacexToken} />
          </Providers>,
        );
        expect(screen.getByText(/Escrowed: 1\.5 EQSPCX/i)).toBeInTheDocument();
      });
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
      expect(ssrHtml).toContain('Connect Wallet');
      expect(ssrHtml).not.toContain('Wallet Connected');
      expect(ssrHtml).not.toContain('Active Account');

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
        async () => {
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

          fireEvent.change(screen.getByLabelText(/Montra Origin Token Address/i), {
            target: { value: origin },
          });

          expect(screen.queryByText(/Eligible for Verified Montra CTO/i)).not.toBeInTheDocument();
          expect(screen.getByText(/Checking Montra registry status/i)).toBeInTheDocument();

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

          expect(screen.queryByText(/Eligible for Verified Montra CTO/i)).not.toBeInTheDocument();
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
            screen.getByText(/Eligible for Verified Montra CTO · 1\.2x Day-1 Arena Ranking Boost/i),
          ).toBeInTheDocument();
        },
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

    it('passes challenge status from ArenaView into ArenaReferrerTable', async () => {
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
    });
  });

  describe('[Part B] Editorial 404 NotFound page', () => {
    it('renders clean 404 copy, pourmarkets.xyz reference, zero data URIs, and Back to Explore CTA', () => {
      const ssrHtml = renderToString(<NotFound />);
      expect(ssrHtml).toContain('404');
      expect(ssrHtml).toContain('Back to Explore');
      expect(ssrHtml.toLowerCase()).not.toContain('data:image');

      render(<NotFound />);

      expect(screen.getByRole('heading', { name: /This page doesn't exist\./i })).toBeInTheDocument();
      expect(screen.getByText(/pourmarkets\.xyz/i)).toBeInTheDocument();

      const exploreLink = screen.getByRole('link', { name: /Back to Explore/i });
      expect(exploreLink).toHaveAttribute('href', '/');
      expect(exploreLink.className).toContain('btn-editorial-primary');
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
        fireEvent.click(screen.getByRole('button', { name: /Buy \$AURE/i }));

        await waitFor(() => {
          expect(screen.getByRole('alert')).toHaveTextContent(/quote unavailable/i);
        });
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
            contractsConfigured={true}
          />
        );
      }

      render(<SplitHarness />);
      const input = screen.getByLabelText(/Recipient #2 share percent/i) as HTMLInputElement;
      fireEvent.change(input, { target: { value: '33.' } });
      expect(input.value).toBe('33.');

      fireEvent.change(input, { target: { value: '33.33' } });
      expect(input.value).toBe('33.33');
      expect(screen.getByText(/100% \/ 100%/i)).toBeInTheDocument();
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
      expect(screen.getByRole('heading', { name: /^Connect Wallet$/i })).toBeInTheDocument();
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
      ).toBe('Execution reverted: SlippageExceeded');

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
