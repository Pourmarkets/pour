import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement, useCallback, useState } from 'react';
import { type Address, getAddress, parseEther, parseUnits, zeroAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/components/Providers';
import { LaunchForm } from '@/components/launch/LaunchForm';
import { VaultModeSelector } from '@/components/launch/VaultModeSelector';
import { buildLaunchContractArgs, type TeamSplitRowInput, type VaultModeId } from '@/lib/launch';
import { deriveHypeUsdPrice, getAssetDecimals } from '@/lib/pool';
import { PREVIEW_GOLD_ADDRESS, PREVIEW_SILVER_ADDRESS } from '@/lib/previewData';
import { OAuthStartResponseSchema } from '@/lib/schemas';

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

        expect(screen.queryByRole('button', { name: /Tokenized Gold Bullion/i })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /SpaceX Pre-IPO/i })).toHaveAttribute(
          'aria-pressed',
          'true',
        );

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

      // Initially in preview mode, dividendRewardAsset defaults to PREVIEW_GOLD_ADDRESS
      expect(screen.getByRole('button', { name: /Tokenized Gold Bullion/i })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      await withConfiguredEnv(async () => {
        rerender(
          <Providers queryClient={queryClient}>
            <LaunchForm />
          </Providers>,
        );

        fireEvent.change(screen.getByLabelText(/Token Name/i), {
          target: { value: 'Preview Sentinel Test' },
        });
        fireEvent.change(screen.getByLabelText(/Ticker Symbol/i), {
          target: { value: 'PREV' },
        });

        fireEvent.click(screen.getByRole('button', { name: /Launch Token — 0 HYPE/i }));

        await waitFor(() => {
          expect(screen.getByRole('alert')).toHaveTextContent(
            /Preview GOLD\/SILVER sentinels are unavailable on live contracts/i,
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

          fireEvent.change(screen.getByLabelText(/Pool Quote Currency/i), {
            target: { value: ELYSIUM_ADDRESSES.USDC },
          });
          fireEvent.change(screen.getByLabelText(/Optional Atomic Dev Buy/i), {
            target: { value: '100' },
          });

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
          fireEvent.change(screen.getByLabelText(/Token Icon/i), {
            target: { files: [pngFile] },
          });

          await waitFor(() => {
            expect(screen.getByText(/Ready: token\.png/i)).toBeInTheDocument();
          });

          const approveBtn = await screen.findByRole('button', {
            name: /Approve USDC for Dev Buy/i,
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

          expect(screen.queryByText(/Token launched on Elysium!/i)).not.toBeInTheDocument();
          expect(screen.queryByText(/Open Terminal/i)).not.toBeInTheDocument();
          expect(wagmiMock.signMessageAsync).not.toHaveBeenCalled();
          expect(screen.getByText(/USDC approved for LaunchFactory!/i)).toBeInTheDocument();
        },
        { NEXT_PUBLIC_API_URL: 'https://api.pour.sh' },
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

        fireEvent.change(screen.getByLabelText(/Token Name/i), {
          target: { value: 'Preview Salt Block' },
        });
        fireEvent.change(screen.getByLabelText(/Ticker Symbol/i), {
          target: { value: 'PSBK' },
        });

        await waitFor(() => {
          expect(screen.getByTestId('vanity-predicted-address').textContent?.toLowerCase()).toMatch(
            /^0x[0-9a-f]{36}901d$/,
          );
        });

        fireEvent.click(screen.getByRole('button', { name: /Launch Token — 0 HYPE/i }));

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

            fireEvent.click(screen.getByRole('button', { name: /Reserve Signed 901d Salt/i }));
            await waitFor(() => {
              expect(screen.getByText(/Reservation Expired/i)).toBeInTheDocument();
            });

            fireEvent.change(screen.getByLabelText(/Token Name/i), {
              target: { value: 'Expired Salt Token' },
            });
            fireEvent.change(screen.getByLabelText(/Ticker Symbol/i), {
              target: { value: 'EXPD' },
            });
            fireEvent.click(screen.getByRole('button', { name: /Launch Token — 0 HYPE/i }));

            await waitFor(() => {
              expect(screen.getByRole('alert')).toHaveTextContent(/expired/i);
            });
            expect(wagmiMock.writeContractAsync).not.toHaveBeenCalled();
          },
          { NEXT_PUBLIC_API_URL: 'https://api.pour.sh' },
        );
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });
});
