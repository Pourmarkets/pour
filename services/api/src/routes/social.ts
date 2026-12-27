import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type {} from '@fastify/rate-limit';
import {
  AddressSchema,
  CursorPageQuerySchema,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  MAX_CLAIM_DEADLINE_WINDOW,
  SOCIAL_FEE_VAULT_ABI,
  UintStringSchema,
  UnclaimedXVaultSchema,
  buildClaimAttestationTypedData,
  createCursorPageSchema,
  getDeploymentById,
  hashXHandle,
  normalizeXHandle,
  withRetry,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  getAddress,
  http,
  zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';
import type { PourApiRepository } from '../store.js';

export const MAX_CLAIM_ATTESTATION_TTL_SECONDS = Number(MAX_CLAIM_DEADLINE_WINDOW);
export const CLAIM_ATTESTATION_CLOCK_SKEW_BUFFER_SECONDS = 15;
export const CLAIM_ATTESTATION_DEADLINE_SECONDS =
  MAX_CLAIM_ATTESTATION_TTL_SECONDS - CLAIM_ATTESTATION_CLOCK_SKEW_BUFFER_SECONDS;
export const MAX_OAUTH_STATES_PER_RECIPIENT = 5;
export const MAX_OAUTH_STATES_PER_IP = 20;
export const OAUTH_STATE_COOKIE_NAME = 'pour_oauth_state';
const DEFAULT_MAX_OAUTH_STATES = 10_000;
const MAX_UINT256 = (1n << 256n) - 1n;
const X_AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize';
const X_TOKEN_URL = 'https://api.x.com/2/oauth2/token';
const X_ME_URL = 'https://api.x.com/2/users/me';
const X_REVOKE_URL = 'https://api.x.com/2/oauth2/revoke';
const X_OAUTH_SCOPE = 'users.read tweet.read';

function parseCookieHeader(raw: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!raw) return cookies;
  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key.length > 0) {
      cookies.set(key, val);
    }
  }
  return cookies;
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Builds the OAuth state cookie: SameSite=None; Secure; Partitioned in prod so cross-site web->API fetch sends it. */
export function buildOAuthStateCookie(value: string, maxAgeSeconds: number, isProduction: boolean): string {
  const parts = [
    `${OAUTH_STATE_COOKIE_NAME}=${value}`,
    `Max-Age=${maxAgeSeconds}`,
    'Path=/',
    'HttpOnly',
    isProduction ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isProduction) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

export interface OAuthStateRecord {
  readonly recipient: Address;
  readonly ip: string;
  readonly codeVerifier: string;
  readonly expiresAt: number;
}

export interface CreatedOAuthState {
  readonly state: string;
  readonly codeChallenge: string;
  readonly expiresAt: number;
}

export interface OAuthStateStoreOptions {
  readonly ttlSeconds?: number;
  readonly maxEntries?: number;
  readonly maxPerRecipient?: number;
  readonly maxPerIp?: number;
  readonly now?: () => number;
}

/** TTL- and capacity-bounded single-use PKCE OAuth state store preventing replay and memory DoS. */
export class OAuthStateStore {
  private readonly ttlSeconds: number;
  private readonly maxEntries: number;
  private readonly maxPerRecipient: number;
  private readonly maxPerIp: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, OAuthStateRecord>();

  constructor(options: OAuthStateStoreOptions = {}) {
    this.ttlSeconds = options.ttlSeconds ?? MAX_CLAIM_ATTESTATION_TTL_SECONDS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_OAUTH_STATES;
    this.maxPerRecipient = options.maxPerRecipient ?? MAX_OAUTH_STATES_PER_RECIPIENT;
    this.maxPerIp = options.maxPerIp ?? MAX_OAUTH_STATES_PER_IP;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  private pruneExpired(nowSeconds: number): void {
    for (const [key, value] of this.entries.entries()) {
      if (value.expiresAt <= nowSeconds) {
        this.entries.delete(key);
      }
    }
  }

  create(recipient: Address, clientIp: string = 'unknown'): CreatedOAuthState {
    const nowSeconds = this.now();
    this.pruneExpired(nowSeconds);
    const normalizedRecipient = getAddress(recipient);
    const normalizedIp = clientIp.trim() || 'unknown';

    // Key per-recipient cap by (ip, recipient) so an attacker from another IP cannot lock out a victim wallet.
    let pairActive = 0;
    let ipActive = 0;
    for (const entry of this.entries.values()) {
      if (entry.ip === normalizedIp) {
        ipActive += 1;
        if (entry.recipient === normalizedRecipient) {
          pairActive += 1;
        }
      }
    }
    if (pairActive >= this.maxPerRecipient) {
      throw new ApiError(
        429,
        'OAUTH_RECIPIENT_LIMIT_EXCEEDED',
        'Too many pending OAuth sessions for this wallet; complete or wait for existing session',
      );
    }
    if (ipActive >= this.maxPerIp) {
      throw new ApiError(
        429,
        'OAUTH_IP_LIMIT_EXCEEDED',
        'Too many pending OAuth sessions from this IP; complete or wait for existing session',
      );
    }

    if (this.entries.size >= this.maxEntries) {
      throw new ApiError(429, 'OAUTH_STATE_CAPACITY_EXCEEDED', 'Too many pending OAuth sessions; retry shortly');
    }

    const state = randomBytes(32).toString('hex');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const expiresAt = nowSeconds + this.ttlSeconds;

    this.entries.set(state, {
      recipient: normalizedRecipient,
      ip: normalizedIp,
      codeVerifier,
      expiresAt,
    });

    return { state, codeChallenge, expiresAt };
  }

  consume(state: string, recipient: Address): OAuthStateRecord {
    const record = this.entries.get(state);
    this.entries.delete(state);
    if (!record) {
      throw new ApiError(401, 'INVALID_OAUTH_STATE', 'Unknown or already-consumed OAuth state');
    }
    const nowSeconds = this.now();
    if (nowSeconds > record.expiresAt) {
      throw new ApiError(401, 'OAUTH_STATE_EXPIRED', 'OAuth login session has expired');
    }
    if (getAddress(record.recipient) !== getAddress(recipient)) {
      throw new ApiError(403, 'OAUTH_RECIPIENT_MISMATCH', 'Recipient does not match OAuth session');
    }
    return record;
  }

  size(): number {
    return this.entries.size;
  }
}

export interface XOAuthIdentity {
  readonly handle: string;
  readonly xUserId: string;
}

export interface XOAuthClient {
  exchangeCode(params: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
  }): Promise<XOAuthIdentity>;
}

export interface SocialNonceReader {
  getNonce(handleHash: Hex, socialFeeVault?: Address): Promise<bigint>;
}

export interface CreateXOAuthClientOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetchImpl?: typeof fetch;
}

const XTokenResponseSchema = z.object({
  access_token: z.string().min(1),
});

const XUserMeResponseSchema = z.object({
  data: z.object({
    id: UintStringSchema.max(78),
    username: z.string().min(1),
  }),
});

function parseBoundedXUserId(raw: string): bigint {
  if (!/^\d{1,78}$/.test(raw)) {
    throw new ApiError(502, 'INVALID_X_IDENTITY', 'X returned an invalid numeric user ID');
  }
  const value = BigInt(raw);
  if (value <= 0n || value > MAX_UINT256) {
    throw new ApiError(502, 'INVALID_X_IDENTITY', 'X numeric user ID is out of uint256 range');
  }
  return value;
}

function createHttpError(message: string, status: number): Error {
  return Object.assign(new Error(message), { status });
}

/** Creates an X OAuth2 PKCE token + identity client with bounded exponential retry and 10s timeouts. */
export function createXOAuthClient(options: CreateXOAuthClientOptions): XOAuthClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const basicAuth = Buffer.from(`${options.clientId}:${options.clientSecret}`, 'utf8').toString('base64');

  return {
    async exchangeCode({ code, codeVerifier, redirectUri }): Promise<XOAuthIdentity> {
      const tokenBody = new URLSearchParams({
        code,
        grant_type: 'authorization_code',
        client_id: options.clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });

      const tokenData = await withRetry(async () => {
        const res = await fetchImpl(X_TOKEN_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${basicAuth}`,
          },
          body: tokenBody.toString(),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          throw createHttpError(`X OAuth token exchange failed with status ${res.status}`, res.status);
        }
        return XTokenResponseSchema.parse(await res.json());
      });

      const userData = await withRetry(async () => {
        const res = await fetchImpl(X_ME_URL, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${tokenData.access_token}`,
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          throw createHttpError(`X user identity lookup failed with status ${res.status}`, res.status);
        }
        return XUserMeResponseSchema.parse(await res.json());
      });

      let handle: string;
      try {
        handle = normalizeXHandle(userData.data.username);
      } catch {
        throw new ApiError(502, 'INVALID_X_IDENTITY', 'X returned an invalid handle format');
      }
      const xUserId = parseBoundedXUserId(userData.data.id);

      // Best-effort non-blocking OAuth access token revocation so short-lived X tokens are minimized
      const revokeBody = new URLSearchParams({
        token: tokenData.access_token,
        token_type_hint: 'access_token',
      });
      void Promise.resolve()
        .then(() =>
          fetchImpl(X_REVOKE_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Authorization: `Basic ${basicAuth}`,
            },
            body: revokeBody.toString(),
            signal: AbortSignal.timeout(3_000),
          }),
        )
        .catch(() => {
          // Ignore revocation failures so claim attestation never breaks
        });

      return {
        handle,
        xUserId: xUserId.toString(),
      };
    },
  };
}

/** Creates a `viem`-backed `SocialFeeVault.nonces(handleHash)` reader with retry protection. */
export function createViemSocialNonceReader(params: {
  readonly chainId: 99901 | 99801;
  readonly rpcUrl: string;
  readonly socialFeeVault: Address;
  readonly publicClient?: PublicClient;
}): SocialNonceReader {
  const chain = params.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const client =
    params.publicClient ??
    createPublicClient({
      chain,
      transport: http(params.rpcUrl, { timeout: 10_000 }),
    });

  return {
    async getNonce(handleHash: Hex, socialFeeVault?: Address): Promise<bigint> {
      const targetVault = socialFeeVault ? getAddress(socialFeeVault) : params.socialFeeVault;
      return withRetry(() =>
        client.readContract({
          address: targetVault,
          abi: SOCIAL_FEE_VAULT_ABI,
          functionName: 'nonces',
          args: [handleHash],
        }),
      );
    },
  };
}

export interface SocialRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly oauthStateStore: OAuthStateStore;
  readonly xOAuthClient: XOAuthClient | null;
  readonly socialNonceReader: SocialNonceReader | null;
  readonly now: () => number;
}

const UnclaimedQuerySchema = CursorPageQuerySchema.extend({
  q: z.string().max(64).optional(),
  includeExpired: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  sort: z.enum(['amount', 'expiring']).default('amount'),
});

const OAuthStartBodySchema = z.object({
  recipient: AddressSchema,
});

const ClaimAttestationBodySchema = z.object({
  state: z.string().min(16).max(256),
  code: z.string().min(1).max(1024),
  recipient: AddressSchema,
  token: AddressSchema,
  quoteAsset: AddressSchema,
});

const UnclaimedPageSchema = createCursorPageSchema(UnclaimedXVaultSchema);

/** Registers `/v1/social/unclaimed`, PKCE OAuth start, and EIP-712 claim attestation routes. */
export function registerSocialRoutes(app: FastifyInstance, deps: SocialRouteDeps): void {
  app.get('/v1/social/unclaimed', async (request, reply) => {
    const query = UnclaimedQuerySchema.parse(request.query);
    const page = await deps.repo.listUnclaimedXVaults(query);
    return reply.code(200).send(UnclaimedPageSchema.parse(page));
  });

  app.post(
    '/v1/social/oauth/start',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: {
          max: 20,
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const body = OAuthStartBodySchema.parse(request.body);
      const recipient = getAddress(body.recipient);
      if (recipient === zeroAddress) {
        throw new ApiError(400, 'INVALID_RECIPIENT', 'Recipient cannot be the zero address');
      }

      const hasSocialVault =
        deps.config.contracts.socialFeeVault !== zeroAddress ||
        deps.config.deployments.some((d) => d.contracts.socialFeeVault !== zeroAddress);
      if (
        !deps.config.xClientId ||
        !deps.config.xClientSecret ||
        !deps.config.xRedirectUri ||
        !deps.config.attestorPrivateKey ||
        !hasSocialVault ||
        !deps.xOAuthClient ||
        !deps.socialNonceReader
      ) {
        throw new ApiError(503, 'OAUTH_NOT_CONFIGURED', 'X OAuth2 claim attestor is not fully configured');
      }

      const { state, codeChallenge, expiresAt } = deps.oauthStateStore.create(recipient, request.ip);
      const authorizeParams = new URLSearchParams({
        response_type: 'code',
        client_id: deps.config.xClientId,
        redirect_uri: deps.config.xRedirectUri,
        scope: X_OAUTH_SCOPE,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });

      reply.header(
        'Set-Cookie',
        buildOAuthStateCookie(state, MAX_CLAIM_ATTESTATION_TTL_SECONDS, deps.config.nodeEnv === 'production'),
      );

      return reply.code(200).send({
        authorizeUrl: `${X_AUTHORIZE_URL}?${authorizeParams.toString()}`,
        state,
        expiresAt,
      });
    },
  );

  app.post(
    '/v1/social/claim-attestation',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: {
          max: 20,
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const body = ClaimAttestationBodySchema.parse(request.body);
      const recipient = getAddress(body.recipient);
      const token = getAddress(body.token);
      const quoteAsset = getAddress(body.quoteAsset);
      if (recipient === zeroAddress) {
        throw new ApiError(400, 'INVALID_RECIPIENT', 'Recipient cannot be the zero address');
      }
      if (token === zeroAddress) {
        throw new ApiError(400, 'INVALID_TOKEN', 'Token cannot be the zero address');
      }

      const tokenMeta = await deps.repo.getTokenCtoMeta(token);
      const tokenDeployment = tokenMeta
        ? getDeploymentById(deps.config.deployments, tokenMeta.deployment)
        : undefined;
      const verifyingContract =
        tokenDeployment && tokenDeployment.contracts.socialFeeVault !== zeroAddress
          ? getAddress(tokenDeployment.contracts.socialFeeVault)
          : deps.config.contracts.socialFeeVault;

      if (
        !deps.config.attestorPrivateKey ||
        verifyingContract === zeroAddress ||
        !deps.xOAuthClient ||
        !deps.socialNonceReader ||
        !deps.config.xRedirectUri
      ) {
        throw new ApiError(503, 'ATTESTOR_UNAVAILABLE', 'Social fee claim attestor is not configured');
      }

      const rawCookieHeader = typeof request.headers.cookie === 'string' ? request.headers.cookie.trim() : '';
      const cookies = parseCookieHeader(rawCookieHeader);
      const cookieState = cookies.get(OAUTH_STATE_COOKIE_NAME);
      if (!cookieState) {
        reply.header('Set-Cookie', buildOAuthStateCookie('', 0, deps.config.nodeEnv === 'production'));
        throw new ApiError(403, 'OAUTH_STATE_COOKIE_MISSING', 'Missing OAuth state cookie');
      }
      if (!timingSafeEqualStrings(cookieState, body.state)) {
        reply.header('Set-Cookie', buildOAuthStateCookie('', 0, deps.config.nodeEnv === 'production'));
        throw new ApiError(403, 'OAUTH_STATE_COOKIE_MISMATCH', 'OAuth state cookie does not match session state');
      }

      const session = deps.oauthStateStore.consume(body.state, recipient);
      reply.header('Set-Cookie', buildOAuthStateCookie('', 0, deps.config.nodeEnv === 'production'));

      let identity: XOAuthIdentity;
      try {
        identity = await deps.xOAuthClient.exchangeCode({
          code: body.code,
          codeVerifier: session.codeVerifier,
          redirectUri: deps.config.xRedirectUri,
        });
      } catch (error: unknown) {
        if (error instanceof ApiError) throw error;
        const status = (error as { status?: number } | null)?.status;
        if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
          throw new ApiError(401, 'OAUTH_CODE_EXCHANGE_FAILED', 'Invalid or expired X OAuth authorization code');
        }
        throw new ApiError(502, 'OAUTH_UPSTREAM_ERROR', 'Failed to verify X OAuth session');
      }

      let handle: string;
      try {
        handle = normalizeXHandle(identity.handle);
      } catch {
        throw new ApiError(502, 'INVALID_X_IDENTITY', 'X returned an invalid handle format');
      }
      const handleHash = hashXHandle(handle);
      const xUserIdBig = parseBoundedXUserId(identity.xUserId);

      let nonce: bigint;
      try {
        nonce = await deps.socialNonceReader.getNonce(handleHash, verifyingContract);
      } catch {
        throw new ApiError(503, 'NONCE_READ_UNAVAILABLE', 'Failed to read SocialFeeVault nonce from chain');
      }

      const nowSeconds = deps.now();
      const deadline = nowSeconds + CLAIM_ATTESTATION_DEADLINE_SECONDS;

      const typedData = buildClaimAttestationTypedData({
        chainId: deps.config.chainId,
        verifyingContract,
        token,
        handleHash,
        xUserId: xUserIdBig,
        quoteAsset,
        recipient,
        nonce,
        deadline: BigInt(deadline),
      });

      const attestor = privateKeyToAccount(deps.config.attestorPrivateKey);
      const signature = await attestor.signTypedData(typedData);

      return reply.code(200).send({
        token,
        quoteAsset,
        handle,
        handleHash,
        xUserId: xUserIdBig.toString(),
        recipient,
        nonce: nonce.toString(),
        deadline,
        signature,
        typedData: {
          domain: typedData.domain,
          types: typedData.types,
          primaryType: typedData.primaryType,
          message: {
            token: typedData.message.token,
            handleHash: typedData.message.handleHash,
            xUserId: typedData.message.xUserId.toString(),
            quoteAsset: typedData.message.quoteAsset,
            recipient: typedData.message.recipient,
            nonce: typedData.message.nonce.toString(),
            deadline: typedData.message.deadline.toString(),
          },
        },
      });
    },
  );
}
