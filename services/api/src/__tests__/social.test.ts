import { createHash } from 'node:crypto';
import {
  buildClaimAttestationTypedData,
  hashXHandle,
} from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Address, type Hex, getAddress, verifyTypedData, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import {
  MAX_CLAIM_ATTESTATION_TTL_SECONDS,
  OAUTH_STATE_COOKIE_NAME,
  OAuthStateStore,
  buildOAuthStateCookie,
  createXOAuthClient,
} from '../routes/social.js';
import { InMemoryApiRepository } from '../store.js';

const ATTESTOR_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
const ATTESTOR_ACCOUNT = privateKeyToAccount(ATTESTOR_PK);
const SOCIAL_VAULT = getAddress('0x4444444444444444444444444444444444444444');
const RECIPIENT = getAddress('0x6666666666666666666666666666666666666666');
const ATTACKER = getAddress('0x7777777777777777777777777777777777777777');
const TOKEN_A = getAddress('0x100000000000000000000000000000000000901d');
const TOKEN_B = getAddress('0x200000000000000000000000000000000000901d');

function createSocialTestHarness(initialNow: number = 1_700_000_000) {
  let nowSeconds = initialNow;
  const now = () => nowSeconds;
  const setNow = (ts: number) => {
    nowSeconds = ts;
  };

  const config = loadApiConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    SOCIAL_FEE_VAULT_ADDRESS: SOCIAL_VAULT,
    ATTESTOR_PRIVATE_KEY: ATTESTOR_PK,
    X_CLIENT_ID: 'pour-x-client',
    X_CLIENT_SECRET: 'pour-x-secret',
    X_REDIRECT_URI: 'https://pourmarkets.xyz/social/callback',
  });

  const repo = new InMemoryApiRepository({ hypeUsdPrice: '25', now });
  repo.seedToken({ address: TOKEN_A, poolId: `0x${'01'.repeat(32)}`, name: 'Alpha', symbol: 'ALPH' });
  repo.seedToken({ address: TOKEN_B, poolId: `0x${'02'.repeat(32)}`, name: 'Beta', symbol: 'BETA' });
  repo.xVaults.push(
    {
      handleHash: hashXHandle('@pour_kol'),
      xHandle: 'pour_kol',
      boundWallet: null,
      boundXUserId: null,
      tokenAddress: TOKEN_A,
      quoteAsset: zeroAddress,
      unclaimedAmount: (5n * 10n ** 18n).toString(),
      firstAccruedAt: initialNow - 1_000,
      expiresAt: initialNow + 50_000,
    },
    {
      handleHash: hashXHandle('@second_kol'),
      xHandle: 'second_kol',
      boundWallet: null,
      boundXUserId: null,
      tokenAddress: TOKEN_B,
      quoteAsset: zeroAddress,
      unclaimedAmount: (2n * 10n ** 18n).toString(),
      firstAccruedAt: initialNow - 500,
      expiresAt: initialNow + 10_000,
    },
    {
      handleHash: hashXHandle('@expired_kol'),
      xHandle: 'expired_kol',
      boundWallet: null,
      boundXUserId: null,
      tokenAddress: TOKEN_A,
      quoteAsset: zeroAddress,
      unclaimedAmount: (9n * 10n ** 18n).toString(),
      firstAccruedAt: initialNow - 5_200_000,
      expiresAt: initialNow - 10,
    },
  );

  const oauthStateStore = new OAuthStateStore({ now });
  const xOAuthClient = {
    exchangeCode: vi.fn(
      (_params: { code: string; codeVerifier: string; redirectUri: string }) => Promise.resolve({
        handle: '@Pour_Kol',
        xUserId: '144291883101',
      }),
    ),
  };
  const socialNonceReader = {
    getNonce: vi.fn(() => Promise.resolve(7n)),
  };

  const { app } = buildApiApp({
    config,
    repo,
    now,
    oauthStateStore,
    xOAuthClient,
    socialNonceReader,
  });

  return { app, setNow, xOAuthClient, socialNonceReader };
}

describe('Social X vaults & PKCE OAuth2 EIP-712 claim attestor', () => {
  it('lists and cursor-paginates unclaimed X vaults with expiry filtering and search', async () => {
    const { app } = createSocialTestHarness();

    const p1 = await app.inject({ method: 'GET', url: '/v1/social/unclaimed?limit=1&sort=amount' });
    expect(p1.statusCode).toBe(200);
    const b1 = p1.json<{
      items: Array<{ xHandle: string; tokenSymbol: string; unclaimedUsd: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    }>();
    expect(b1.items).toHaveLength(1);
    expect(b1.items[0]?.xHandle).toBe('pour_kol');
    expect(b1.items[0]?.tokenSymbol).toBe('ALPH');
    expect(b1.items[0]?.unclaimedUsd).toBe('125');
    expect(b1.hasMore).toBe(true);

    const p2 = await app.inject({
      method: 'GET',
      url: `/v1/social/unclaimed?limit=1&sort=amount&cursor=${b1.nextCursor}`,
    });
    expect(p2.statusCode).toBe(200);
    expect(p2.json<{ items: Array<{ xHandle: string }>; hasMore: boolean }>().items[0]?.xHandle).toBe('second_kol');
    expect(p2.json<{ hasMore: boolean }>().hasMore).toBe(false);

    const withExpired = await app.inject({
      method: 'GET',
      url: '/v1/social/unclaimed?includeExpired=true&sort=expiring',
    });
    expect(withExpired.statusCode).toBe(200);
    expect(withExpired.json<{ items: Array<{ xHandle: string }> }>().items.map((v) => v.xHandle)).toEqual([
      'expired_kol',
      'second_kol',
      'pour_kol',
    ]);
    await app.close();
  });

  it('completes PKCE oauth/start -> claim-attestation with viem.verifyTypedData parity', async () => {
    const now = 1_700_000_000;
    const { app, xOAuthClient } = createSocialTestHarness(now);

    const startRes = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    expect(startRes.statusCode).toBe(200);
    const startBody = startRes.json<{ authorizeUrl: string; state: string; expiresAt: number }>();
    expect(startBody.state).toMatch(/^[0-9a-f]{64}$/);
    expect(startBody.expiresAt).toBe(now + MAX_CLAIM_ATTESTATION_TTL_SECONDS);

    const authUrl = new URL(startBody.authorizeUrl);
    expect(authUrl.searchParams.get('state')).toBe(startBody.state);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const challenge = authUrl.searchParams.get('code_challenge')!;

    const claimRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${startBody.state}` },
      payload: {
        state: startBody.state,
        code: 'oauth-auth-code-123',
        recipient: RECIPIENT,
        token: TOKEN_A,
        quoteAsset: zeroAddress,
      },
    });
    expect(claimRes.statusCode).toBe(200);
    const claimBody = claimRes.json<{
      token: Address;
      quoteAsset: Address;
      handle: string;
      handleHash: Hex;
      xUserId: string;
      recipient: Address;
      nonce: string;
      deadline: number;
      signature: Hex;
    }>();

    // Verify PKCE codeVerifier passed to X matches S256 codeChallenge
    const callArgs = xOAuthClient.exchangeCode.mock.calls[0]?.[0];
    expect(callArgs).toBeDefined();
    const computedChallenge = createHash('sha256').update(callArgs!.codeVerifier).digest('base64url');
    expect(computedChallenge).toBe(challenge);

    expect(claimBody.token).toBe(TOKEN_A);
    expect(claimBody.quoteAsset).toBe(zeroAddress);
    expect(claimBody.handle).toBe('pour_kol');
    expect(claimBody.handleHash).toBe(hashXHandle('pour_kol'));
    expect(claimBody.xUserId).toBe('144291883101');
    expect(claimBody.nonce).toBe('7');
    expect(claimBody.deadline).toBe(now + MAX_CLAIM_ATTESTATION_TTL_SECONDS - 15);
    expect(claimBody.deadline).toBeLessThanOrEqual(now + MAX_CLAIM_ATTESTATION_TTL_SECONDS);

    const typedData = buildClaimAttestationTypedData({
      chainId: 99901,
      verifyingContract: SOCIAL_VAULT,
      token: claimBody.token,
      handleHash: claimBody.handleHash,
      xUserId: BigInt(claimBody.xUserId),
      quoteAsset: claimBody.quoteAsset,
      recipient: claimBody.recipient,
      nonce: BigInt(claimBody.nonce),
      deadline: BigInt(claimBody.deadline),
    });

    const verified = await verifyTypedData({
      ...typedData,
      address: ATTESTOR_ACCOUNT.address,
      signature: claimBody.signature,
    });
    expect(verified).toBe(true);

    // Signature bound to TOKEN_A must not verify for TOKEN_B
    const crossTokenTypedData = buildClaimAttestationTypedData({
      chainId: 99901,
      verifyingContract: SOCIAL_VAULT,
      token: TOKEN_B,
      handleHash: claimBody.handleHash,
      xUserId: BigInt(claimBody.xUserId),
      quoteAsset: claimBody.quoteAsset,
      recipient: claimBody.recipient,
      nonce: BigInt(claimBody.nonce),
      deadline: BigInt(claimBody.deadline),
    });
    expect(
      await verifyTypedData({
        ...crossTokenTypedData,
        address: ATTESTOR_ACCOUNT.address,
        signature: claimBody.signature,
      }),
    ).toBe(false);

    // Single-use state replay MUST fail
    const replayRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${startBody.state}` },
      payload: {
        state: startBody.state,
        code: 'oauth-auth-code-123',
        recipient: RECIPIENT,
        token: TOKEN_A,
        quoteAsset: zeroAddress,
      },
    });
    expect(replayRes.statusCode).toBe(401);

    // Zero token address rejected with 400
    const zeroTokRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${startBody.state}` },
      payload: {
        state: startBody.state,
        code: 'oauth-auth-code-123',
        recipient: RECIPIENT,
        token: zeroAddress,
        quoteAsset: zeroAddress,
      },
    });
    expect(zeroTokRes.statusCode).toBe(400);
    await app.close();
  });

  it('rejects CSRF recipient mismatch, expired state, and enforces OAuth state capacity cap', async () => {
    const now = 1_700_000_000;
    const { app, setNow } = createSocialTestHarness(now);

    const start1 = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    const state1 = start1.json<{ state: string }>().state;

    // CSRF mismatch rejected (403) and state burned
    const csrfRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${state1}` },
      payload: { state: state1, code: 'code', recipient: ATTACKER, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(csrfRes.statusCode).toBe(403);

    const postBurn = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${state1}` },
      payload: { state: state1, code: 'code', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(postBurn.statusCode).toBe(401);

    // Expired state rejected (401)
    const start2 = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    const state2 = start2.json<{ state: string }>().state;
    setNow(now + 301);
    const expiredRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${state2}` },
      payload: { state: state2, code: 'code', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(expiredRes.statusCode).toBe(401);

    // Per-recipient and global capacity bound checks on OAuthStateStore
    const cappedStore = new OAuthStateStore({ maxEntries: 2, maxPerRecipient: 2, now: () => now });
    cappedStore.create(RECIPIENT);
    cappedStore.create(RECIPIENT);
    expect(() => cappedStore.create(RECIPIENT)).toThrowError(/too many pending oauth/i);

    const perWalletStore = new OAuthStateStore({ maxEntries: 100, maxPerRecipient: 1, now: () => now });
    perWalletStore.create(RECIPIENT);
    expect(() => perWalletStore.create(RECIPIENT)).toThrowError(/wallet/i);
    // Different wallet is unaffected by per-recipient cap
    expect(perWalletStore.create(ATTACKER).state).toHaveLength(64);
    await app.close();
  });

  it('rejects out-of-range uint256 xUserId with 502 and RPC nonce failures with 503', async () => {
    const now = 1_700_000_000;
    const { app, xOAuthClient, socialNonceReader } = createSocialTestHarness(now);

    const start1 = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    const state1 = start1.json<{ state: string }>().state;
    xOAuthClient.exchangeCode.mockResolvedValueOnce({
      handle: 'pour_kol',
      xUserId: (1n << 256n).toString(),
    });
    const overflowRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${state1}` },
      payload: { state: state1, code: 'c1', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(overflowRes.statusCode).toBe(502);

    const start2 = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    const state2 = start2.json<{ state: string }>().state;
    socialNonceReader.getNonce.mockRejectedValueOnce(new Error('rpc down'));
    const rpcErrRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${state2}` },
      payload: { state: state2, code: 'c2', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(rpcErrRes.statusCode).toBe(503);

    await app.close();
  });

  it('retries transient 5xx in createXOAuthClient and stops immediately on 401', async () => {
    let attempts = 0;
    const okFetch = vi.fn((url: string | URL | Request) => { return new Promise((resolve) => { resolve((() => {
      const urlStr = String(url);
      if (urlStr.includes('/token')) {
        attempts += 1;
        if (attempts === 1) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(JSON.stringify({ access_token: 'tok-xyz' }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { id: '42', username: 'PourUser' } }), { status: 200 });
    })()); }); });

    const client = createXOAuthClient({
      clientId: 'cid',
      clientSecret: 'csec',
      fetchImpl: okFetch as unknown as typeof fetch,
    });
    const identity = await client.exchangeCode({
      code: 'c',
      codeVerifier: 'v',
      redirectUri: 'https://pourmarkets.xyz/cb',
    });
    expect(identity).toEqual({ handle: 'pouruser', xUserId: '42' });
    expect(attempts).toBe(2);

    const failFetch = vi.fn(() => Promise.resolve(new Response('unauthorized', { status: 401 })));
    const failingClient = createXOAuthClient({
      clientId: 'cid',
      clientSecret: 'csec',
      fetchImpl: failFetch as unknown as typeof fetch,
    });
    await expect(
      failingClient.exchangeCode({ code: 'bad', codeVerifier: 'v', redirectUri: 'https://pourmarkets.xyz/cb' }),
    ).rejects.toThrow();
    expect(failFetch).toHaveBeenCalledTimes(1);
  });

  it('binds OAuth state to an HttpOnly SameSite=Lax cookie and rejects mismatched cookies on claim', async () => {
    const now = 1_700_000_000;
    const { app } = createSocialTestHarness(now);

    const startRes = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    expect(startRes.statusCode).toBe(200);
    expect(startRes.headers['cache-control']).toBe('no-store');
    const setCookie = String(startRes.headers['set-cookie'] ?? '');
    const { state } = startRes.json<{ state: string }>();
    expect(setCookie).toContain(`${OAUTH_STATE_COOKIE_NAME}=${state}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');

    // Missing cookie header is rejected with 403 (audit M14)
    const missingCookieRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      payload: { state, code: 'oauth-auth-code', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(missingCookieRes.statusCode).toBe(403);
    expect(missingCookieRes.json<{ error: { code: string } }>().error.code).toBe('OAUTH_STATE_COOKIE_MISSING');

    // Cookie header without the OAuth state cookie is also rejected with 403
    const unrelatedCookieRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: 'other_cookie=1' },
      payload: { state, code: 'oauth-auth-code', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(unrelatedCookieRes.statusCode).toBe(403);
    expect(unrelatedCookieRes.json<{ error: { code: string } }>().error.code).toBe('OAUTH_STATE_COOKIE_MISSING');

    // Mismatched cookie is rejected with 403
    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=wrong-state-value` },
      payload: { state, code: 'oauth-auth-code', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(mismatchRes.statusCode).toBe(403);
    expect(mismatchRes.json<{ error: { code: string } }>().error.code).toBe('OAUTH_STATE_COOKIE_MISMATCH');

    // Matching cookie succeeds and clears cookie
    const matchedRes = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${state}` },
      payload: { state, code: 'oauth-auth-code', recipient: RECIPIENT, token: TOKEN_A, quoteAsset: zeroAddress },
    });
    expect(matchedRes.statusCode).toBe(200);
    expect(String(matchedRes.headers['set-cookie'] ?? '')).toContain('Max-Age=0');

    // Production uses SameSite=None; Secure; Partitioned so cross-site pourmarkets.xyz -> Railway API works
    const prodCookie = buildOAuthStateCookie('abc123', 600, true);
    expect(prodCookie).toContain('HttpOnly');
    expect(prodCookie).toContain('SameSite=None');
    expect(prodCookie).toContain('Secure');
    expect(prodCookie).toContain('Partitioned');

    await app.close();
  });

  it('fires best-effort non-blocking OAuth token revocation after /2/users/me and ignores revoke errors', async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn((url: string | URL | Request) => { return new Promise((resolve) => { resolve((() => {
      const urlStr = String(url);
      calledUrls.push(urlStr);
      if (urlStr.includes('/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'secret-tok' }), { status: 200 });
      }
      if (urlStr.endsWith('/me')) {
        return new Response(JSON.stringify({ data: { id: '99', username: 'RevokeTest' } }), { status: 200 });
      }
      if (urlStr.includes('/oauth2/revoke')) {
        throw new Error('revoke endpoint timeout');
      }
      return new Response('not found', { status: 404 });
    })()); }); });

    const client = createXOAuthClient({
      clientId: 'cid',
      clientSecret: 'csec',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const identity = await client.exchangeCode({
      code: 'c',
      codeVerifier: 'v',
      redirectUri: 'https://pourmarkets.xyz/claim',
    });
    expect(identity).toEqual({ handle: 'revoketest', xUserId: '99' });
    await new Promise((r) => setTimeout(r, 10));
    expect(calledUrls.some((u) => u.includes('/2/oauth2/revoke'))).toBe(true);
  });

  it('keys per-recipient OAuth session limit by (ip, recipient) so an attacker cannot lock out a victim wallet (BK-H6)', async () => {
    const now = 1_700_000_000;
    const { app } = createSocialTestHarness(now);

    // Attacker at IP 1 exhausts the 5-session cap for RECIPIENT
    for (let i = 0; i < 5; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/social/oauth/start',
        remoteAddress: '198.51.100.1',
        payload: { recipient: RECIPIENT },
      });
      expect(res.statusCode).toBe(200);
    }

    // 6th attempt from attacker IP 1 is rate-limited (429)
    const blockedAttacker = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      remoteAddress: '198.51.100.1',
      payload: { recipient: RECIPIENT },
    });
    expect(blockedAttacker.statusCode).toBe(429);
    expect(blockedAttacker.json<{ error: { code: string } }>().error.code).toBe('OAUTH_RECIPIENT_LIMIT_EXCEEDED');

    // Legitimate victim at IP 2 can still start OAuth for RECIPIENT cleanly!
    const victimRes = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      remoteAddress: '198.51.100.2',
      payload: { recipient: RECIPIENT },
    });
    expect(victimRes.statusCode).toBe(200);
    expect(victimRes.json<{ state: string }>().state).toHaveLength(64);
    await app.close();
  });

  it('resolves per-deployment socialFeeVault for nonces and EIP-712 verifyingContract and enforces 4096-byte bodyLimit', async () => {
    const now = 1_700_000_000;
    const vaultDefault = getAddress('0x2222222222222222222222222222222222222222');
    const vaultV5 = getAddress('0x7777777777777777777777777777777777777777');
    const tokenV5 = getAddress('0x555555555555555555555555555555555555901d');
    const tokenUnknown = getAddress('0x666666666666666666666666666666666666901d');

    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      SOCIAL_FEE_VAULT_ADDRESS: vaultDefault,
      X_CLIENT_ID: 'pour-x-client',
      X_CLIENT_SECRET: 'pour-x-secret',
      X_REDIRECT_URI: 'https://pourmarkets.xyz/claim/callback',
      OAUTH_ATTESTOR_PRIVATE_KEY: ATTESTOR_PK,
      POUR_DEPLOYMENTS_JSON: JSON.stringify([
        {
          id: 'v4',
          isDefault: true,
          startBlock: 100,
          supportsCto: true,
          contracts: {
            launchFactory: getAddress('0x1000000000000000000000000000000000000001'),
            launchHook: getAddress('0x10000000000000000000000000000000000020cc'),
            zapRouter: getAddress('0x1000000000000000000000000000000000000003'),
            dividendVault: getAddress('0x1000000000000000000000000000000000000004'),
            socialFeeVault: vaultDefault,
            referralVault: getAddress('0x1000000000000000000000000000000000000006'),
            dailyArena: getAddress('0x1000000000000000000000000000000000000007'),
          },
        },
        {
          id: 'v5',
          isDefault: false,
          startBlock: 200,
          supportsCto: true,
          contracts: {
            launchFactory: getAddress('0x2000000000000000000000000000000000000001'),
            launchHook: getAddress('0x20000000000000000000000000000000000020cc'),
            zapRouter: getAddress('0x2000000000000000000000000000000000000003'),
            dividendVault: getAddress('0x2000000000000000000000000000000000000004'),
            socialFeeVault: vaultV5,
            referralVault: getAddress('0x2000000000000000000000000000000000000006'),
            dailyArena: getAddress('0x2000000000000000000000000000000000000007'),
          },
        },
      ]),
    });

    const repo = new InMemoryApiRepository({ now: () => now });
    repo.seedToken({
      address: tokenV5,
      deployment: 'v5',
      poolId: `0x${'55'.repeat(32)}`,
      name: 'V5 Social Token',
      symbol: 'V5SOC',
    });

    const xOAuthClient = {
      exchangeCode: vi.fn().mockResolvedValue({ handle: 'kol_v5', xUserId: '12345' }),
    };
    const socialNonceReader = {
      getNonce: vi.fn((_handleHash: `0x${string}`, vault?: `0x${string}`) =>
        Promise.resolve(vault === vaultV5 ? 7n : 2n),
      ),
    };

    const { app } = buildApiApp({
      config,
      repo,
      xOAuthClient,
      socialNonceReader,
      now: () => now,
    });

    // Claim for token on v5 deployment must read nonce from vaultV5 and sign EIP-712 with vaultV5
    const startV5 = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    const stateV5 = startV5.json<{ state: string }>().state;
    const claimV5 = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateV5}` },
      payload: { state: stateV5, code: 'code-v5', recipient: RECIPIENT, token: tokenV5, quoteAsset: zeroAddress },
    });
    expect(claimV5.statusCode).toBe(200);
    const bodyV5 = claimV5.json<{
      nonce: string;
      typedData: { domain: { verifyingContract: string } };
    }>();
    expect(bodyV5.nonce).toBe('7');
    expect(bodyV5.typedData.domain.verifyingContract).toBe(vaultV5);
    expect(socialNonceReader.getNonce).toHaveBeenCalledWith(hashXHandle('kol_v5'), vaultV5);

    // Unknown token falls back cleanly to default deployment's socialFeeVault
    const startFallback = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT },
    });
    const stateFallback = startFallback.json<{ state: string }>().state;
    const claimFallback = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      headers: { cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateFallback}` },
      payload: {
        state: stateFallback,
        code: 'code-def',
        recipient: RECIPIENT,
        token: tokenUnknown,
        quoteAsset: zeroAddress,
      },
    });
    expect(claimFallback.statusCode).toBe(200);
    const bodyFallback = claimFallback.json<{
      nonce: string;
      typedData: { domain: { verifyingContract: string } };
    }>();
    expect(bodyFallback.nonce).toBe('2');
    expect(bodyFallback.typedData.domain.verifyingContract).toBe(vaultDefault);

    // Oversized JSON payloads (>4096 bytes) are rejected with 413 PAYLOAD_TOO_LARGE
    const hugeStart = await app.inject({
      method: 'POST',
      url: '/v1/social/oauth/start',
      payload: { recipient: RECIPIENT, pad: 'x'.repeat(5000) },
    });
    expect(hugeStart.statusCode).toBe(413);

    const hugeClaim = await app.inject({
      method: 'POST',
      url: '/v1/social/claim-attestation',
      payload: { state: 'a'.repeat(5000), code: 'c', recipient: RECIPIENT, token: tokenV5, quoteAsset: zeroAddress },
    });
    expect(hugeClaim.statusCode).toBe(413);

    await app.close();
  });
});
