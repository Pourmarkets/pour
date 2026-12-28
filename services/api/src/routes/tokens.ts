import type {} from '@fastify/rate-limit';
import {
  AddressSchema,
  Candle1mSchema,
  ClaimsResponseSchema,
  CursorPageQuerySchema,
  TokenFilterSchema,
  TokenMetadataSchema,
  TokenSortSchema,
  TokenSummarySchema,
  computeTokenMetadataHash,
  createCursorPageSchema,
  normalizeTokenMetadataInput,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, getAddress } from 'viem';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { HOT_ROUTE_CACHE_CONTROL, type SingleFlightTtlCache } from '../cache.js';
import { ApiError } from '../errors.js';
import {
  IMAGE_UPLOAD_SIGNATURE_TTL_SECONDS,
  MAX_TOKEN_IMAGE_BYTES,
  validateImageBuffer,
  verifyImageUploadSignature,
  verifyMetadataUpdateSignature,
} from '../images.js';
import type { PourApiRepository } from '../store.js';

export interface TokenRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly now: () => number;
  readonly readCache?: SingleFlightTtlCache;
}

const ListTokensQuerySchema = CursorPageQuerySchema.extend({
  filter: TokenFilterSchema.default('all'),
  sort: TokenSortSchema.default('trending'),
  q: z.string().max(64).optional(),
});

const SafeTimestampSchema = z.coerce
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER)
  .refine(Number.isSafeInteger, 'Timestamp exceeds safe integer bounds');

const CandlesQuerySchema = z.object({
  from: SafeTimestampSchema.optional(),
  to: SafeTimestampSchema.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(240),
});

const ClaimsQuerySchema = z.object({
  account: AddressSchema.optional(),
  token: AddressSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const TokenPageResponseSchema = createCursorPageSchema(TokenSummarySchema);
const UINT_HEADER_PATTERN = /^\d+$/;

function parseTokenAddressParam(raw: unknown): Address {
  const parsed = AddressSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, 'INVALID_ADDRESS', 'Invalid EVM token address');
  }
  return getAddress(parsed.data);
}

function matchesIfNoneMatch(headerValue: string | undefined, etagHash: string): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  const candidates = trimmed.split(',');
  for (const rawCandidate of candidates) {
    let candidate = rawCandidate.trim();
    if (candidate.startsWith('W/')) {
      candidate = candidate.slice(2).trim();
    }
    if (candidate.startsWith('"') && candidate.endsWith('"') && candidate.length >= 2) {
      candidate = candidate.slice(1, -1);
    }
    if (candidate === etagHash) {
      return true;
    }
  }
  return false;
}

function extractBinaryBody(body: unknown): Buffer {
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Binary image payload is required');
}

/** Registers token discovery, detail, 1m OHLCV candles, and hardened image routes. */
export function registerTokenRoutes(app: FastifyInstance, deps: TokenRouteDeps): void {
  app.get('/v1/claims', async (request, reply) => {
    const query = ClaimsQuerySchema.parse(request.query);
    const account = query.account ? getAddress(query.account) : undefined;
    const token = query.token ? getAddress(query.token) : undefined;
    const cacheKey = `claims:${account ?? ''}:${token ?? ''}:${query.limit}`;
    const load = async () =>
      ClaimsResponseSchema.parse({
        items: await deps.repo.listRecentClaims({
          account,
          token,
          limit: query.limit,
        }),
      });
    const payload = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });

  app.get('/v1/tokens', async (request, reply) => {
    const query = ListTokensQuerySchema.parse(request.query);
    const allowedDeployments =
      query.filter === 'cto'
        ? deps.config.deployments.filter((d) => d.supportsCto).map((d) => d.id)
        : undefined;
    const cacheKey = `tokens:${query.filter}:${query.sort}:${query.limit}:${query.cursor ?? ''}:${query.q ?? ''}`;
    const load = async () =>
      TokenPageResponseSchema.parse(
        await deps.repo.listTokens({
          ...query,
          allowedDeployments,
        }),
      );
    const validated = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(validated);
  });

  app.get<{ Params: { addr: string } }>('/v1/tokens/:addr', async (request, reply) => {
    const addr = parseTokenAddressParam(request.params.addr);
    const load = async () => {
      const detail = await deps.repo.getTokenDetail(addr);
      if (!detail) {
        throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${addr} was not found`);
      }
      return {
        token: TokenSummarySchema.parse(detail.token),
        metadata: detail.metadata ? TokenMetadataSchema.parse(detail.metadata) : null,
        holderCount: detail.holderCount ?? 0,
        recentSwaps: detail.recentSwaps,
        recentConversions: detail.recentConversions,
      };
    };
    const payload = deps.readCache ? await deps.readCache.getOrLoad(`token:${addr}`, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });

  app.get<{ Params: { addr: string } }>('/v1/tokens/:addr/candles', async (request, reply) => {
    const addr = parseTokenAddressParam(request.params.addr);
    const query = CandlesQuerySchema.parse(request.query);
    if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
      throw new ApiError(400, 'INVALID_TIME_RANGE', '"from" timestamp must be less than or equal to "to"');
    }

    const cacheKey = `candles:${addr}:${query.from ?? ''}:${query.to ?? ''}:${query.limit}`;
    const load = async () => {
      const result = await deps.repo.getTokenCandles(addr, query);
      if (!result) {
        throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${addr} was not found`);
      }
      return {
        token: TokenSummarySchema.parse(result.token),
        candles: z.array(Candle1mSchema).parse(result.candles),
      };
    };
    const payload = deps.readCache ? await deps.readCache.getOrLoad(cacheKey, load) : await load();
    reply.header('Cache-Control', HOT_ROUTE_CACHE_CONTROL);
    return reply.code(200).send(payload);
  });

  app.get<{ Params: { addr: string }; Querystring: { v?: string } }>(
    '/v1/tokens/:addr/image',
    async (request, reply) => {
      const addr = parseTokenAddressParam(request.params.addr);
      const image = await deps.repo.getTokenImage(addr);
      if (!image) {
        throw new ApiError(404, 'IMAGE_NOT_FOUND', `No image uploaded for token ${addr}`);
      }

      const versionTag = image.sha256.slice(0, 12);
      const requestedVersion = typeof request.query?.v === 'string' ? request.query.v.trim() : undefined;
      const cacheControl =
        requestedVersion === versionTag
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=60, must-revalidate';

      const etag = `"${image.sha256}"`;
      reply
        .header('Content-Type', image.mimeType)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('ETag', etag)
        .header('Cache-Control', cacheControl);

      const ifNoneMatch =
        typeof request.headers['if-none-match'] === 'string'
          ? request.headers['if-none-match']
          : undefined;

      if (matchesIfNoneMatch(ifNoneMatch, image.sha256)) {
        return reply.code(304).send();
      }

      return reply.code(200).send(image.data);
    },
  );

  app.put<{ Params: { addr: string } }>(
    '/v1/tokens/:addr/image',
    {
      config: {
        rateLimit: {
          max: 15,
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const addr = parseTokenAddressParam(request.params.addr);
      const rawBuffer = extractBinaryBody(request.body);
      if (rawBuffer.length > MAX_TOKEN_IMAGE_BYTES) {
        throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Image payload exceeds ${MAX_TOKEN_IMAGE_BYTES} byte limit`);
      }

      // Validate auth headers and timestamp freshness before parsing/hashing image bytes or querying DB
      const rawSignature = request.headers['x-pour-signature'];
      const rawTimestamp = request.headers['x-pour-timestamp'];
      if (typeof rawSignature !== 'string' || rawSignature.trim().length === 0) {
        throw new ApiError(401, 'MISSING_UPLOAD_SIGNATURE', 'Missing x-pour-signature header');
      }
      if (typeof rawTimestamp !== 'string' || !UINT_HEADER_PATTERN.test(rawTimestamp.trim())) {
        throw new ApiError(401, 'MISSING_UPLOAD_TIMESTAMP', 'Missing or invalid x-pour-timestamp header');
      }
      const uploadTimestamp = Number(rawTimestamp.trim());
      if (!Number.isSafeInteger(uploadTimestamp) || uploadTimestamp < 0) {
        throw new ApiError(401, 'INVALID_SIGNATURE_TIMESTAMP', 'Upload timestamp must be a safe non-negative integer');
      }
      const nowSeconds = deps.now();
      if (Math.abs(nowSeconds - uploadTimestamp) > IMAGE_UPLOAD_SIGNATURE_TTL_SECONDS) {
        throw new ApiError(401, 'STALE_UPLOAD_SIGNATURE', 'Image upload signature timestamp is expired');
      }

      const validated = validateImageBuffer(rawBuffer);

      const meta = await deps.repo.getTokenImageAuthMeta(addr);
      if (!meta) {
        throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${addr} was not found`);
      }

      await verifyImageUploadSignature({
        chainId: deps.config.chainId,
        tokenAddress: addr,
        expectedCreator: meta.creator,
        sha256: validated.sha256,
        signature: rawSignature.trim(),
        timestamp: uploadTimestamp,
        nowSeconds,
      });

      // Prevent intra-window replay rollback to an older signed upload
      if (meta.lastImageUpdatedAt !== null && uploadTimestamp <= meta.lastImageUpdatedAt) {
        throw new ApiError(
          409,
          'STALE_UPLOAD_TIMESTAMP',
          'Image upload timestamp must be strictly newer than the existing image',
        );
      }

      const saved = await deps.repo.putTokenImage(addr, {
        mimeType: validated.mimeType,
        sha256: validated.sha256,
        byteSize: validated.byteSize,
        data: validated.data,
        updatedAt: uploadTimestamp,
      });
      if (!saved) {
        throw new ApiError(
          409,
          'STALE_UPLOAD_TIMESTAMP',
          'Image upload timestamp must be strictly newer than the existing image',
        );
      }

      deps.readCache?.delete(`token:${addr}`);
      deps.readCache?.deleteByPrefix('tokens:');

      const versionTag = validated.sha256.slice(0, 12);
      return reply.code(200).send({
        token: addr,
        imageUrl: `/v1/tokens/${addr}/image?v=${versionTag}`,
        mimeType: validated.mimeType,
        sha256: validated.sha256,
        byteSize: validated.byteSize,
      });
    },
  );

  const MetadataBodySchema = z.object({
    description: z.string().max(400).nullable().optional(),
    xUrl: z.string().max(320).nullable().optional(),
    websiteUrl: z.string().max(320).nullable().optional(),
    telegramUrl: z.string().max(320).nullable().optional(),
  });

  app.put<{ Params: { addr: string } }>(
    '/v1/tokens/:addr/metadata',
    {
      bodyLimit: 4096,
      config: {
        rateLimit: {
          max: 15,
          timeWindow: 60_000,
        },
      },
    },
    async (request, reply) => {
      const addr = parseTokenAddressParam(request.params.addr);

      const rawSignature = request.headers['x-pour-signature'];
      const rawTimestamp = request.headers['x-pour-timestamp'];
      if (typeof rawSignature !== 'string' || rawSignature.trim().length === 0) {
        throw new ApiError(401, 'MISSING_UPLOAD_SIGNATURE', 'Missing x-pour-signature header');
      }
      if (typeof rawTimestamp !== 'string' || !UINT_HEADER_PATTERN.test(rawTimestamp.trim())) {
        throw new ApiError(401, 'MISSING_UPLOAD_TIMESTAMP', 'Missing or invalid x-pour-timestamp header');
      }
      const updateTimestamp = Number(rawTimestamp.trim());
      if (!Number.isSafeInteger(updateTimestamp) || updateTimestamp < 0) {
        throw new ApiError(401, 'INVALID_SIGNATURE_TIMESTAMP', 'Metadata timestamp must be a safe non-negative integer');
      }
      const nowSeconds = deps.now();
      if (Math.abs(nowSeconds - updateTimestamp) > IMAGE_UPLOAD_SIGNATURE_TTL_SECONDS) {
        throw new ApiError(401, 'STALE_UPLOAD_SIGNATURE', 'Metadata signature timestamp is expired');
      }

      const parsedBody = MetadataBodySchema.parse(request.body ?? {});
      let normalized;
      try {
        normalized = normalizeTokenMetadataInput(parsedBody);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Invalid token metadata';
        throw new ApiError(400, 'INVALID_METADATA', message);
      }

      const authMeta = await deps.repo.getTokenMetadataAuthMeta(addr);
      if (!authMeta) {
        throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${addr} was not found`);
      }

      const payloadHash = computeTokenMetadataHash(normalized);
      await verifyMetadataUpdateSignature({
        chainId: deps.config.chainId,
        tokenAddress: addr,
        expectedCreator: authMeta.creator,
        payloadHash,
        signature: rawSignature.trim(),
        timestamp: updateTimestamp,
        nowSeconds,
      });

      if (authMeta.lastMetadataUpdatedAt !== null && updateTimestamp <= authMeta.lastMetadataUpdatedAt) {
        throw new ApiError(
          409,
          'STALE_UPLOAD_TIMESTAMP',
          'Metadata update timestamp must be strictly newer than the existing metadata',
        );
      }

      const stored = TokenMetadataSchema.parse({
        ...normalized,
        updatedAt: updateTimestamp,
      });
      const saved = await deps.repo.putTokenMetadata(addr, stored);
      if (!saved) {
        throw new ApiError(
          409,
          'STALE_UPLOAD_TIMESTAMP',
          'Metadata update timestamp must be strictly newer than the existing metadata',
        );
      }

      deps.readCache?.delete(`token:${addr}`);
      deps.readCache?.deleteByPrefix('tokens:');

      return reply.code(200).send({
        token: addr,
        metadata: stored,
      });
    },
  );
}
