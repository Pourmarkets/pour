import { type Address, type Hex, getAddress, isAddress, zeroAddress } from 'viem';
import type { z } from 'zod';
import { getWebConfig } from './config';
import {
  ApiErrorPayloadSchema,
  type ArenaLeaderboard,
  ArenaLeaderboardSchema,
  type CanonicalStats,
  CanonicalStatsSchema,
  type ClaimAttestationResponse,
  ClaimAttestationResponseSchema,
  type ClaimsResponse,
  ClaimsResponseSchema,
  type CtoApplication,
  type CtoApplicationPage,
  CtoApplicationPageSchema,
  CtoApplicationResponseSchema,
  type CtoApplicationStatus,
  type OAuthStartResponse,
  OAuthStartResponseSchema,
  type ReserveSaltResponse,
  ReserveSaltResponseSchema,
  type SaltPoolStats,
  SaltPoolStatsSchema,
  type TokenCandles,
  TokenCandlesSchema,
  type TokenDetail,
  TokenDetailSchema,
  type TokenFilter,
  type TokenPage,
  TokenPageSchema,
  type TokenSort,
  type UnclaimedXVaultPage,
  UnclaimedXVaultPageSchema,
  type UpdateTokenMetadataResponse,
  UpdateTokenMetadataResponseSchema,
  type UploadTokenImageResponse,
  UploadTokenImageResponseSchema,
} from './schemas';

export interface TokensQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly filter?: TokenFilter;
  readonly sort?: TokenSort;
  readonly q?: string;
}

export interface CandlesQuery {
  readonly from?: number;
  readonly to?: number;
  readonly limit?: number;
}

export interface UnclaimedXVaultsQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly q?: string;
  readonly includeExpired?: boolean;
  readonly sort?: 'amount' | 'expiring';
}

export interface ClaimsQuery {
  readonly account?: Address | string;
  readonly token?: Address | string;
  readonly limit?: number;
}

const READ_TIMEOUT_MS = 8_000;
const WRITE_TIMEOUT_MS = 20_000;

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export interface ApiReadResult<T> {
  readonly data: T;
  readonly isPreview: boolean;
}

export interface ApiClientOptions {
  readonly apiUrl?: string | null;
  readonly fetchImpl?: typeof fetch;
}

export interface ClaimAttestationInput {
  readonly state: string;
  readonly code: string;
  readonly recipient: Address | string;
  readonly token: Address | string;
  readonly quoteAsset: Address | string;
}

export interface UploadTokenImageInput {
  readonly tokenAddress: Address | string;
  readonly file: Blob | Uint8Array;
  readonly signature: string;
  readonly timestamp: number;
}

export interface UpdateTokenMetadataInput {
  readonly tokenAddress: Address | string;
  readonly description?: string | null;
  readonly xUrl?: string | null;
  readonly websiteUrl?: string | null;
  readonly telegramUrl?: string | null;
  readonly signature: string;
  readonly timestamp: number;
}

export interface CtoApplicationsQuery {
  readonly token?: Address | string;
  readonly status?: CtoApplicationStatus | string;
  readonly applicant?: Address | string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface SubmitCtoApplicationBody {
  readonly tokenAddress: Address | string;
  readonly applicant: Address | string;
  readonly reason: string;
  readonly proofUrl: string;
  readonly xUrl?: string | null;
  readonly websiteUrl?: string | null;
  readonly telegramUrl?: string | null;
  readonly proposedTeamSplits?: readonly { account: string; bps: number }[];
}

export interface SubmitCtoApplicationInput {
  readonly body: SubmitCtoApplicationBody;
  readonly signature: Hex;
  readonly timestamp: number;
}

export interface RejectCtoApplicationInput {
  readonly applicationId: string;
  readonly reviewNote?: string;
  readonly signature: Hex;
  readonly timestamp: number;
}

function normalizeNonZeroAddress(raw: Address | string, label: string): Address {
  if (!isAddress(raw)) {
    throw new ApiClientError(400, 'INVALID_ADDRESS', `Invalid EVM ${label} address`);
  }
  const normalized = getAddress(raw);
  if (normalized === zeroAddress) {
    throw new ApiClientError(400, 'INVALID_ADDRESS', `${label} cannot be the zero address`);
  }
  return normalized;
}

function buildUrl(baseUrl: string, path: string, params?: URLSearchParams): string {
  const query = params?.toString();
  return query && query.length > 0 ? `${baseUrl}${path}?${query}` : `${baseUrl}${path}`;
}

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  try {
    const json: unknown = await res.json();
    const parsed = ApiErrorPayloadSchema.safeParse(json);
    if (parsed.success) {
      return new ApiClientError(res.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Fall through to generic HTTP error when body is non-JSON
  }
  return new ApiClientError(res.status, `HTTP_${res.status}`, res.statusText || `HTTP error ${res.status}`);
}

function parseWithSchema<T>(schema: z.ZodType<T>, payload: unknown, context: string): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', `Malformed ${context} payload from API`);
  }
  return parsed.data;
}

async function readJsonBody(res: Response, context: string): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new ApiClientError(502, 'INVALID_API_RESPONSE', `Invalid JSON in ${context} response from API`);
  }
}

function resolveUploadMimeType(file: Blob | Uint8Array): string {
  if (typeof Blob !== 'undefined' && file instanceof Blob && file.type.length > 0) {
    return file.type;
  }
  return 'application/octet-stream';
}

function createBodyPayload(file: Blob | Uint8Array): BodyInit {
  if (file instanceof Uint8Array) {
    return new Uint8Array(file);
  }
  return file;
}

/** Creates a Zod-validated POUR REST API client that surfaces errors explicitly without fabricated fallbacks. */
export function createApiClient(options: ApiClientOptions = {}) {
  const resolveBaseUrl = (): string | null => {
    if (options.apiUrl === undefined) {
      const cfg = getWebConfig();
      if (!cfg.appLive) return null;
      return cfg.apiUrl ? cfg.apiUrl.replace(/\/+$/, '') : null;
    }
    return options.apiUrl ? options.apiUrl.replace(/\/+$/, '') : null;
  };
  const fetchFn: typeof fetch = (input, init) => (options.fetchImpl ?? fetch)(input, init);

  async function readJson<T>(params: {
    readonly path: string;
    readonly search?: URLSearchParams;
    readonly schema: z.ZodType<T>;
    readonly context: string;
    readonly allowNotFound?: boolean;
  }): Promise<ApiReadResult<T | null>> {
    const baseUrl = resolveBaseUrl();
    if (!baseUrl) {
      throw new ApiClientError(503, 'API_UNAVAILABLE', 'Live data is unavailable right now.');
    }

    let res: Response;
    try {
      res = await fetchFn(buildUrl(baseUrl, params.path, params.search), {
        method: 'GET',
        cache: 'no-store',
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
    } catch {
      throw new ApiClientError(503, 'NETWORK_ERROR', 'Live data is unavailable right now.');
    }

    if (params.allowNotFound && res.status === 404) {
      return { data: null, isPreview: false };
    }
    if (!res.ok) {
      throw await parseErrorResponse(res);
    }

    const json = await readJsonBody(res, params.context);
    return {
      data: parseWithSchema(params.schema, json, params.context),
      isPreview: false,
    };
  }

  function requireLiveBaseUrl(): string {
    const baseUrl = resolveBaseUrl();
    if (!baseUrl) {
      throw new ApiClientError(
        503,
        'API_UNAVAILABLE',
        'This action requires a live POUR API connection',
      );
    }
    return baseUrl;
  }

  return {
    async fetchStats(): Promise<ApiReadResult<CanonicalStats>> {
      const result = await readJson({
        path: '/v1/stats',
        schema: CanonicalStatsSchema,
        context: 'canonical stats',
      });
      return { data: result.data!, isPreview: false };
    },

    async fetchTokens(query: TokensQuery = {}): Promise<ApiReadResult<TokenPage>> {
      const search = new URLSearchParams();
      if (query.cursor) search.set('cursor', query.cursor);
      if (query.limit !== undefined) search.set('limit', String(query.limit));
      if (query.filter) search.set('filter', query.filter);
      if (query.sort) search.set('sort', query.sort);
      if (query.q && query.q.trim().length > 0) search.set('q', query.q.trim());

      const result = await readJson({
        path: '/v1/tokens',
        search,
        schema: TokenPageSchema,
        context: 'token page',
      });
      return { data: result.data!, isPreview: false };
    },

    async fetchTokenDetail(address: Address | string): Promise<ApiReadResult<TokenDetail | null>> {
      const normalized = normalizeNonZeroAddress(address, 'token');
      return readJson({
        path: `/v1/tokens/${normalized}`,
        schema: TokenDetailSchema,
        context: 'token detail',
        allowNotFound: true,
      });
    },

    async fetchTokenCandles(
      address: Address | string,
      query: CandlesQuery = {},
    ): Promise<ApiReadResult<TokenCandles | null>> {
      const normalized = normalizeNonZeroAddress(address, 'token');
      const search = new URLSearchParams();
      if (query.from !== undefined) search.set('from', String(query.from));
      if (query.to !== undefined) search.set('to', String(query.to));
      if (query.limit !== undefined) search.set('limit', String(query.limit));

      return readJson({
        path: `/v1/tokens/${normalized}/candles`,
        search,
        schema: TokenCandlesSchema,
        context: 'token candles',
        allowNotFound: true,
      });
    },

    async fetchArenaLeaderboard(epoch?: number): Promise<ApiReadResult<ArenaLeaderboard>> {
      const path = epoch !== undefined ? `/v1/arena/${epoch}` : '/v1/arena/current';
      const result = await readJson({
        path,
        schema: ArenaLeaderboardSchema,
        context: 'arena leaderboard',
      });
      return { data: result.data!, isPreview: false };
    },

    async fetchUnclaimedXVaults(
      query: UnclaimedXVaultsQuery = {},
    ): Promise<ApiReadResult<UnclaimedXVaultPage>> {
      const search = new URLSearchParams();
      if (query.cursor) search.set('cursor', query.cursor);
      if (query.limit !== undefined) search.set('limit', String(query.limit));
      if (query.q && query.q.trim().length > 0) search.set('q', query.q.trim());
      if (query.includeExpired !== undefined) {
        search.set('includeExpired', query.includeExpired ? 'true' : 'false');
      }
      if (query.sort) search.set('sort', query.sort);

      const result = await readJson({
        path: '/v1/social/unclaimed',
        search,
        schema: UnclaimedXVaultPageSchema,
        context: 'unclaimed X vaults',
      });
      return { data: result.data!, isPreview: false };
    },

    async fetchSaltStats(): Promise<ApiReadResult<SaltPoolStats>> {
      const result = await readJson({
        path: '/v1/salts/stats',
        schema: SaltPoolStatsSchema,
        context: 'salt pool stats',
      });
      return { data: result.data!, isPreview: false };
    },

    async fetchClaims(query: ClaimsQuery = {}): Promise<ApiReadResult<ClaimsResponse>> {
      const search = new URLSearchParams();
      if (query.account) {
        search.set('account', normalizeNonZeroAddress(query.account, 'account'));
      }
      if (query.token) {
        search.set('token', normalizeNonZeroAddress(query.token, 'token'));
      }
      if (query.limit !== undefined) search.set('limit', String(query.limit));

      const result = await readJson({
        path: '/v1/claims',
        search,
        schema: ClaimsResponseSchema,
        context: 'claim history',
      });
      return { data: result.data!, isPreview: false };
    },

    async startSocialOAuth(recipient: Address | string): Promise<OAuthStartResponse> {
      const normalized = normalizeNonZeroAddress(recipient, 'recipient');
      const liveUrl = requireLiveBaseUrl();
      const res = await fetchFn(buildUrl(liveUrl, '/v1/social/oauth/start'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: normalized }),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      return parseWithSchema(OAuthStartResponseSchema, await readJsonBody(res, 'OAuth start'), 'OAuth start');
    },

    async requestClaimAttestation(payload: ClaimAttestationInput): Promise<ClaimAttestationResponse> {
      const normalizedRecipient = normalizeNonZeroAddress(payload.recipient, 'recipient');
      const normalizedToken = normalizeNonZeroAddress(payload.token, 'token');
      if (!isAddress(payload.quoteAsset)) {
        throw new ApiClientError(400, 'INVALID_ADDRESS', 'Invalid EVM quoteAsset address');
      }
      const normalizedQuoteAsset = getAddress(payload.quoteAsset);
      const liveUrl = requireLiveBaseUrl();
      const res = await fetchFn(buildUrl(liveUrl, '/v1/social/claim-attestation'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: payload.state,
          code: payload.code,
          recipient: normalizedRecipient,
          token: normalizedToken,
          quoteAsset: normalizedQuoteAsset,
        }),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      return parseWithSchema(
        ClaimAttestationResponseSchema,
        await readJsonBody(res, 'claim attestation'),
        'claim attestation',
      );
    },

    async reserveVanitySalt(creator: Address | string): Promise<ReserveSaltResponse> {
      const normalized = normalizeNonZeroAddress(creator, 'creator');
      const liveUrl = requireLiveBaseUrl();
      const res = await fetchFn(buildUrl(liveUrl, '/v1/salts/reserve'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ creator: normalized }),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      return parseWithSchema(
        ReserveSaltResponseSchema,
        await readJsonBody(res, 'vanity salt reservation'),
        'vanity salt reservation',
      );
    },

    async uploadTokenImage(input: UploadTokenImageInput): Promise<UploadTokenImageResponse> {
      const normalized = normalizeNonZeroAddress(input.tokenAddress, 'token');
      const liveUrl = requireLiveBaseUrl();
      const res = await fetchFn(buildUrl(liveUrl, `/v1/tokens/${normalized}/image`), {
        method: 'PUT',
        headers: {
          'Content-Type': resolveUploadMimeType(input.file),
          'x-pour-signature': input.signature,
          'x-pour-timestamp': String(input.timestamp),
        },
        body: createBodyPayload(input.file),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      return parseWithSchema(
        UploadTokenImageResponseSchema,
        await readJsonBody(res, 'token image upload'),
        'token image upload',
      );
    },

    async updateTokenMetadata(input: UpdateTokenMetadataInput): Promise<UpdateTokenMetadataResponse> {
      const normalized = normalizeNonZeroAddress(input.tokenAddress, 'token');
      const liveUrl = requireLiveBaseUrl();
      const res = await fetchFn(buildUrl(liveUrl, `/v1/tokens/${normalized}/metadata`), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-pour-signature': input.signature,
          'x-pour-timestamp': String(input.timestamp),
        },
        body: JSON.stringify({
          description: input.description ?? null,
          xUrl: input.xUrl ?? null,
          websiteUrl: input.websiteUrl ?? null,
          telegramUrl: input.telegramUrl ?? null,
        }),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      return parseWithSchema(
        UpdateTokenMetadataResponseSchema,
        await readJsonBody(res, 'token metadata update'),
        'token metadata update',
      );
    },

    async listCtoApplications(query: CtoApplicationsQuery = {}): Promise<CtoApplicationPage> {
      const search = new URLSearchParams();
      if (query.token) {
        search.set('token', normalizeNonZeroAddress(query.token, 'token'));
      }
      if (query.status && query.status.trim().length > 0) {
        search.set('status', query.status.trim());
      }
      if (query.applicant) {
        search.set('applicant', normalizeNonZeroAddress(query.applicant, 'applicant'));
      }
      if (query.cursor && query.cursor.trim().length > 0) {
        search.set('cursor', query.cursor.trim());
      }
      if (query.limit !== undefined) {
        search.set('limit', String(query.limit));
      }

      const result = await readJson({
        path: '/v1/cto/applications',
        search,
        schema: CtoApplicationPageSchema,
        context: 'CTO applications',
      });
      return result.data!;
    },

    async submitCtoApplication(input: SubmitCtoApplicationInput): Promise<CtoApplication> {
      const tokenAddress = normalizeNonZeroAddress(input.body.tokenAddress, 'tokenAddress');
      const applicant = normalizeNonZeroAddress(input.body.applicant, 'applicant');
      const liveUrl = requireLiveBaseUrl();
      const payload: Record<string, unknown> = {
        tokenAddress,
        applicant,
        reason: input.body.reason,
        proofUrl: input.body.proofUrl,
      };
      if (input.body.xUrl !== undefined) payload.xUrl = input.body.xUrl;
      if (input.body.websiteUrl !== undefined) payload.websiteUrl = input.body.websiteUrl;
      if (input.body.telegramUrl !== undefined) payload.telegramUrl = input.body.telegramUrl;
      if (input.body.proposedTeamSplits !== undefined) {
        payload.proposedTeamSplits = input.body.proposedTeamSplits;
      }

      const res = await fetchFn(buildUrl(liveUrl, '/v1/cto/applications'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-pour-signature': input.signature,
          'x-pour-timestamp': String(input.timestamp),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      const parsed = parseWithSchema(
        CtoApplicationResponseSchema,
        await readJsonBody(res, 'CTO application submit'),
        'CTO application submit',
      );
      return parsed.application;
    },

    async rejectCtoApplication(input: RejectCtoApplicationInput): Promise<CtoApplication> {
      const id = input.applicationId.trim();
      if (id.length === 0) {
        throw new ApiClientError(400, 'INVALID_APPLICATION_ID', 'Application id is required');
      }
      const liveUrl = requireLiveBaseUrl();
      const trimmedNote = input.reviewNote?.trim();
      const res = await fetchFn(
        buildUrl(liveUrl, `/v1/cto/applications/${encodeURIComponent(id)}/reject`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-pour-signature': input.signature,
            'x-pour-timestamp': String(input.timestamp),
          },
          body: JSON.stringify(trimmedNote ? { reviewNote: trimmedNote } : {}),
          signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
        },
      );
      if (!res.ok) {
        throw await parseErrorResponse(res);
      }
      const parsed = parseWithSchema(
        CtoApplicationResponseSchema,
        await readJsonBody(res, 'CTO application reject'),
        'CTO application reject',
      );
      return parsed.application;
    },
  };
}

const defaultApiClient = createApiClient();

export const fetchStats = () => defaultApiClient.fetchStats();
export const fetchTokens = (query?: TokensQuery) => defaultApiClient.fetchTokens(query);
export const fetchTokenDetail = (address: Address | string) => defaultApiClient.fetchTokenDetail(address);
export const fetchTokenCandles = (address: Address | string, query?: CandlesQuery) =>
  defaultApiClient.fetchTokenCandles(address, query);
export const fetchArenaLeaderboard = (epoch?: number) => defaultApiClient.fetchArenaLeaderboard(epoch);
export const fetchUnclaimedXVaults = (query?: UnclaimedXVaultsQuery) =>
  defaultApiClient.fetchUnclaimedXVaults(query);
export const fetchSaltStats = () => defaultApiClient.fetchSaltStats();
export const fetchClaims = (query?: ClaimsQuery) => defaultApiClient.fetchClaims(query);
export const startSocialOAuth = (recipient: Address | string) => defaultApiClient.startSocialOAuth(recipient);
export const requestClaimAttestation = (payload: ClaimAttestationInput) =>
  defaultApiClient.requestClaimAttestation(payload);
export const reserveVanitySalt = (creator: Address | string) => defaultApiClient.reserveVanitySalt(creator);
export const uploadTokenImage = (input: UploadTokenImageInput) =>
  defaultApiClient.uploadTokenImage(input);
export const updateTokenMetadata = (input: UpdateTokenMetadataInput) =>
  defaultApiClient.updateTokenMetadata(input);
export const listCtoApplications = (query?: CtoApplicationsQuery) =>
  defaultApiClient.listCtoApplications(query);
export const submitCtoApplication = (input: SubmitCtoApplicationInput) =>
  defaultApiClient.submitCtoApplication(input);
export const rejectCtoApplication = (input: RejectCtoApplicationInput) =>
  defaultApiClient.rejectCtoApplication(input);
