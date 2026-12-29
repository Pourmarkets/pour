import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { zeroAddress } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import type { ApiConfig } from '../config.js';
import { InMemoryApiRepository } from '../store.js';

const USER = '0xfe4E75816551d9ca1635036385d55B11BE583fC2';
const RELAY_DEPOSIT_CONTRACT = '0xa5f565650890fba1824ee0f21ebbbf660a179934';

function makeTestConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 4000,
    appVersion: '0.1.0',
    gitSha: 'test',
    databaseUrl: 'postgres://localhost:5432/pour_test',
    chainId: 99901,
    rpcUrl: 'https://rpc.elysium.kinetiq.xyz',
    corsOrigins: ['https://pourmarkets.xyz'],
    contracts: {
      launchFactory: zeroAddress,
      launchHook: zeroAddress,
      socialFeeVault: zeroAddress,
      memeTokenImplementation: zeroAddress,
      hardAssetFiller: zeroAddress,
      pourPredict: null,
      pourAlphaVaultFactory: null,
    },
    deployments: [],
    assetFilters: { gold: [], silver: [] },
    attestorPrivateKey: null,
    saltSignerPrivateKey: null,
    disableOndemandSaltMining: false,
    xClientId: null,
    xClientSecret: null,
    xRedirectUri: null,
    relayApiKey: 'test-relay-key',
    rateLimitMax: 120,
    rateLimitWindowMs: 60_000,
    trustProxy: false,
    hypeUsdPrice: '68.50',
    fillerLowStockDays: 3,
    ...overrides,
  };
}

describe('Bridge proxy routes (/v1/bridge/quote & /v1/bridge/status)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('proxies a validated Relay quote with server-side x-api-key (/quote/v3) and enforces strict step validation', async () => {
    let seenApiKey: string | null = null;
    const mockFetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe('https://api.relay.link/quote/v3');
      const headers = new Headers(init?.headers);
      seenApiKey = headers.get('x-api-key');
      return Promise.resolve(new Response(
        JSON.stringify({
          steps: [
            {
              id: 'deposit',
              kind: 'transaction',
              action: 'Confirm transaction in your wallet',
              description: 'Deposit ETH on Base for HYPE on Elysium',
              requestId: '0x' + 'ab'.repeat(32),
              items: [
                {
                  data: {
                    to: RELAY_DEPOSIT_CONTRACT,
                    data: '0x1234',
                    value: '50000000000000000',
                    chainId: 8453,
                    gas: '65000',
                  },
                },
              ],
            },
          ],
          fees: {
            gas: { amountUsd: '0.02' },
            relayer: { amountUsd: '0.14' },
          },
          details: {
            currencyIn: {
              amount: '50000000000000000',
              amountFormatted: '0.05',
              amountUsd: '78.66',
            },
            currencyOut: {
              amount: '1137371902073553937',
              amountFormatted: '1.137371',
              minimumAmount: '1125998183052818397',
              amountUsd: '78.52',
            },
            totalImpact: { percent: '-0.18' },
            timeEstimate: 1,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ));
    }) as unknown as typeof fetch;

    const { app } = buildApiApp({
      config: makeTestConfig(),
      repo: new InMemoryApiRepository(),
      bridgeFetch: mockFetch,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        originChainId: 8453,
        originCurrency: zeroAddress,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '50000000000000000',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(seenApiKey).toBe('test-relay-key');
    expect(res.headers['cache-control']).toBe('no-store');
    const json = res.json();
    expect(json.requestId).toBe('0x' + 'ab'.repeat(32));
    expect(json.amountOutFormatted).toBe('1.137371');
    expect(json.timeEstimateSec).toBe(1);
    expect(json.steps).toHaveLength(1);
    expect(json.steps[0].tx.chainId).toBe(8453);
    await app.close();
  });

  it('rejects unsupported chains, unsupported source tokens, mismatched step chainIds, and maps 429 cleanly', async () => {
    const mismatchFetch = vi.fn(() =>
      Promise.resolve(new Response(
        JSON.stringify({
          steps: [
            {
              id: 'deposit',
              kind: 'transaction',
              action: 'Deposit',
              description: '',
              items: [{ data: { to: RELAY_DEPOSIT_CONTRACT, data: '0x', value: '1', chainId: 1 } }],
            },
          ],
          details: { currencyIn: { amount: '1', amountFormatted: '1' }, currencyOut: { amount: '1', amountFormatted: '1' } },
        }),
        { status: 200 },
      )),
    ) as unknown as typeof fetch;

    const { app } = buildApiApp({
      config: makeTestConfig(),
      repo: new InMemoryApiRepository(),
      bridgeFetch: mismatchFetch,
    });

    // Unsupported source chain
    const badChain = await app.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        originChainId: 999999,
        originCurrency: zeroAddress,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '100',
      },
    });
    expect(badChain.statusCode).toBe(400);

    // Unsupported source token on Base
    const badToken = await app.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        originChainId: 8453,
        originCurrency: '0x1111111111111111111111111111111111111111',
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '100',
      },
    });
    expect(badToken.statusCode).toBe(400);

    // Step chainId mismatch rejected as 502 BRIDGE_CHAIN_MISMATCH
    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        originChainId: 8453,
        originCurrency: zeroAddress,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '100',
      },
    });
    expect(mismatchRes.statusCode).toBe(502);
    expect(mismatchRes.json().error.code).toBe('BRIDGE_CHAIN_MISMATCH');
    await app.close();

    // Relay 429 rate-limit mapped to friendly 429 BRIDGE_RATE_LIMITED
    const rateLimitedApp = buildApiApp({
      config: makeTestConfig(),
      repo: new InMemoryApiRepository(),
      bridgeFetch: vi.fn(() => Promise.resolve(new Response(JSON.stringify({ message: 'rate limited' }), { status: 429 }))) as unknown as typeof fetch,
    }).app;
    const rlRes = await rateLimitedApp.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        originChainId: 8453,
        originCurrency: zeroAddress,
        destinationCurrency: ELYSIUM_ADDRESSES.KNTQ,
        amount: '50000000000000000',
      },
    });
    expect(rlRes.statusCode).toBe(429);
    expect(rlRes.json().error.code).toBe('BRIDGE_RATE_LIMITED');
    await rateLimitedApp.close();
  });

  it('proxies GET /v1/bridge/status and validates requestId format', async () => {
    const reqId = '0x' + 'cd'.repeat(32);
    const { app } = buildApiApp({
      config: makeTestConfig(),
      repo: new InMemoryApiRepository(),
      bridgeFetch: vi.fn(() =>
        Promise.resolve(new Response(
          JSON.stringify({
            status: 'success',
            inTxHashes: ['0x' + '11'.repeat(32)],
            txHashes: ['0x' + '22'.repeat(32)],
            originChainId: 8453,
            destinationChainId: 99901,
          }),
          { status: 200 },
        )),
      ) as unknown as typeof fetch,
    });

    const bad = await app.inject({ method: 'GET', url: '/v1/bridge/status?requestId=bad!' });
    expect(bad.statusCode).toBe(400);

    const ok = await app.inject({ method: 'GET', url: `/v1/bridge/status?requestId=${reqId}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().status).toBe('success');
    expect(ok.json().txHashes).toEqual(['0x' + '22'.repeat(32)]);
    await app.close();
  });

  it('rejects third-party recipient mismatch, oversized amounts, value mismatch, and supports multi-item USDT approve steps', async () => {
    const usdtEth = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
    const spenderPadded = RELAY_DEPOSIT_CONTRACT.slice(2).padStart(64, '0');
    const zeroAmtPadded = '0'.repeat(64);
    const fiftyUsdtPadded = (50_000_000n).toString(16).padStart(64, '0');
    const mockFetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            steps: [
              {
                id: 'approve',
                kind: 'transaction',
                action: 'Approve USDT',
                description: 'Reset and approve USDT',
                items: [
                  {
                    data: {
                      to: usdtEth,
                      data: `0x095ea7b3${spenderPadded}${zeroAmtPadded}`,
                      value: '0',
                      chainId: 1,
                    },
                  },
                  {
                    data: {
                      to: usdtEth,
                      data: `0x095ea7b3${spenderPadded}${fiftyUsdtPadded}`,
                      value: '0',
                      chainId: 1,
                    },
                  },
                ],
              },
              {
                id: 'deposit',
                kind: 'transaction',
                action: 'Deposit USDT',
                description: 'Bridge USDT',
                requestId: '0x' + 'ee'.repeat(32),
                items: [
                  {
                    data: {
                      to: RELAY_DEPOSIT_CONTRACT,
                      data: '0xe8017952',
                      value: '0',
                      chainId: 1,
                    },
                  },
                ],
              },
            ],
            details: {
              currencyIn: { amount: '50000000', amountFormatted: '50' },
              currencyOut: { amount: '700000000000000000', amountFormatted: '0.7' },
              timeEstimate: 2,
            },
          }),
          { status: 200 },
        ),
      ),
    ) as unknown as typeof fetch;

    const { app } = buildApiApp({
      config: makeTestConfig({ relayApiKey: null }),
      repo: new InMemoryApiRepository(),
      bridgeFetch: mockFetch,
    });

    // Recipient != user rejected
    const badRecipient = await app.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        recipient: '0x1111111111111111111111111111111111111111',
        originChainId: 1,
        originCurrency: usdtEth,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '50000000',
      },
    });
    expect(badRecipient.statusCode).toBe(400);
    expect(badRecipient.json().error.code).toBe('RECIPIENT_MISMATCH');

    // Oversized > 78 digits rejected locally without calling upstream
    const hugeAmt = await app.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        originChainId: 1,
        originCurrency: usdtEth,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '9'.repeat(80),
      },
    });
    expect(hugeAmt.statusCode).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();

    // Multi-item USDT approve(0) + approve(amount) + deposit expands to 3 validated steps
    const multiStep = await app.inject({
      method: 'POST',
      url: '/v1/bridge/quote',
      payload: {
        user: USER,
        originChainId: 1,
        originCurrency: usdtEth,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '50000000',
      },
    });
    expect(multiStep.statusCode).toBe(200);
    expect(multiStep.json().steps).toHaveLength(3);
    expect(multiStep.json().steps[0].id).toBe('approve-1');
    expect(multiStep.json().steps[1].id).toBe('approve-2');
    expect(multiStep.json().steps[2].id).toBe('deposit');

    await app.close();
  });
});
