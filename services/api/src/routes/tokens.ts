import type {} from '@fastify/rate-limit';
import {
  AddressSchema,
  Candle1mSchema,
  CursorPageQuerySchema,
  TokenFilterSchema,
  TokenSortSchema,
  TokenSummarySchema,
  createCursorPageSchema,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, getAddress } from 'viem';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { validateImageBuffer, verifyImageUploadSignature } from '../images.js';
import type { PourApiRepository } from '../store.js';

export interface TokenRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly now: () => number;
}

const ListTokensQuerySchema = CursorPageQuerySchema.extend({
  filter: TokenFilterSchema.default('all'),
  sort: TokenSortSchema.default('trending'),
  q: z.string().max(64).optional(),
});

const CandlesQuerySchema = z.object({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(240),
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
  app.get('/v1/tokens', async (request, reply) => {
    const query = ListTokensQuerySchema.parse(request.query);
    const page = await deps.repo.listTokens(query);
    const validated = TokenPageResponseSchema.parse(page);
    return reply.code(200).send(validated);
  });

  app.get<{ Params: { addr: string } }>('/v1/tokens/:addr', async (request, reply) => {
    const addr = parseTokenAddressParam(request.params.addr);
    const detail = await deps.repo.getTokenDetail(addr);
    if (!detail) {
      throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${addr} was not found`);
    }
    return reply.code(200).send({
      token: TokenSummarySchema.parse(detail.token),
      recentSwaps: detail.recentSwaps,
      recentConversions: detail.recentConversions,
    });
  });

  app.get<{ Params: { addr: string } }>('/v1/tokens/:addr/candles', async (request, reply) => {
    const addr = parseTokenAddressParam(request.params.addr);
    const query = CandlesQuerySchema.parse(request.query);
    if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
      throw new ApiError(400, 'INVALID_TIME_RANGE', '"from" timestamp must be less than or equal to "to"');
    }

    const result = await deps.repo.getTokenCandles(addr, query);
    if (!result) {
      throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${addr} was not found`);
    }

    return reply.code(200).send({
      token: TokenSummarySchema.parse(result.token),
      candles: z.array(Candle1mSchema).parse(result.candles),
    });
  });

  app.get<{ Params: { addr: string } }>('/v1/tokens/:addr/image', async (request, reply) => {
    const addr = parseTokenAddressParam(request.params.addr);
    const image = await deps.repo.getTokenImage(addr);
    if (!image) {
      throw new ApiError(404, 'IMAGE_NOT_FOUND', `No image uploaded for token ${addr}`);
    }

    const etag = `"${image.sha256}"`;
    reply
      .header('Content-Type', image.mimeType)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('ETag', etag)
      .header('Cache-Control', 'public, max-age=31536000, immutable');

    const ifNoneMatch =
      typeof request.headers['if-none-match'] === 'string'
        ? request.headers['if-none-match']
        : undefined;

    if (matchesIfNoneMatch(ifNoneMatch, image.sha256)) {
      return reply.code(304).send();
    }

    return reply.code(200).send(image.data);
  });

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
      const validated = validateImageBuffer(rawBuffer);

      const detail = await deps.repo.getTokenDetail(addr);
      if (!detail) {
        throw new ApiError(404, 'TOKEN_NOT_FOUND', `Token ${addr} was not found`);
      }

      const rawSignature = request.headers['x-pour-signature'];
      const rawTimestamp = request.headers['x-pour-timestamp'];
      if (typeof rawSignature !== 'string' || rawSignature.trim().length === 0) {
        throw new ApiError(401, 'MISSING_UPLOAD_SIGNATURE', 'Missing x-pour-signature header');
      }
      if (typeof rawTimestamp !== 'string' || !UINT_HEADER_PATTERN.test(rawTimestamp.trim())) {
        throw new ApiError(401, 'MISSING_UPLOAD_TIMESTAMP', 'Missing or invalid x-pour-timestamp header');
      }

      const nowSeconds = deps.now();
      await verifyImageUploadSignature({
        chainId: deps.config.chainId,
        tokenAddress: addr,
        expectedCreator: getAddress(detail.token.creator),
        sha256: validated.sha256,
        signature: rawSignature.trim(),
        timestamp: Number(rawTimestamp.trim()),
        nowSeconds,
      });

      await deps.repo.putTokenImage(addr, {
        mimeType: validated.mimeType,
        sha256: validated.sha256,
        byteSize: validated.byteSize,
        data: validated.data,
        updatedAt: nowSeconds,
      });

      return reply.code(200).send({
        token: addr,
        imageUrl: `/v1/tokens/${addr}/image`,
        mimeType: validated.mimeType,
        sha256: validated.sha256,
        byteSize: validated.byteSize,
      });
    },
  );
}
