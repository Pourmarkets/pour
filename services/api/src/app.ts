import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { DEFAULT_DEPLOYMENT_ID, type DeploymentHealth, getDefaultDeployment, sanitizeErrorMessage } from '@pour/shared';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { ZodError } from 'zod';
import type { ApiConfig } from './config.js';
import { DEFAULT_HOT_ROUTE_CACHE_TTL_MS, SingleFlightTtlCache } from './cache.js';
import { ApiError } from './errors.js';
import { MAX_TOKEN_IMAGE_BYTES } from './images.js';
import { registerArenaRoutes } from './routes/arena.js';
import { registerBridgeRoutes } from './routes/bridge.js';
import { type CtoOnChainReader, registerCtoRoutes } from './routes/cto.js';
import { type FillerOnChainReader, registerFillerRoutes } from './routes/filler.js';
import { registerPredictRoutes } from './routes/predict.js';
import { registerVaultRoutes } from './routes/vaults.js';
import { type UsedSaltChecker, registerSaltRoutes } from './routes/salts.js';
import {
  OAuthStateStore,
  type SocialNonceReader,
  type XOAuthClient,
  registerSocialRoutes,
} from './routes/social.js';
import { registerStatsRoutes } from './routes/stats.js';
import { registerTokenRoutes } from './routes/tokens.js';
import type { PourApiRepository } from './store.js';
import { MAX_WS_MESSAGE_BYTES, type WsHub, createWsHub } from './ws.js';

export const DEFAULT_HEALTHZ_CACHE_TTL_MS = 5_000;

export interface RpcHealthCheckResult {
  readonly ok: boolean;
  readonly blockNumber?: string;
}

export interface BuildApiAppDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly wsHub?: WsHub;
  readonly oauthStateStore?: OAuthStateStore;
  readonly xOAuthClient?: XOAuthClient | null;
  readonly socialNonceReader?: SocialNonceReader | null;
  readonly usedSaltChecker?: UsedSaltChecker | null;
  readonly fillerOnChainReader?: FillerOnChainReader | null;
  readonly ctoOnChainReader?: CtoOnChainReader | null;
  readonly bridgeFetch?: typeof fetch;
  readonly rpcHealthCheck?: () => Promise<RpcHealthCheckResult>;
  readonly healthCacheTtlMs?: number;
  readonly healthzCacheTtlMs?: number;
  readonly readCacheTtlMs?: number;
  readonly now?: () => number;
  readonly logger?: FastifyServerOptions['logger'];
}

export interface BuiltApiApp {
  readonly app: FastifyInstance;
  readonly wsHub: WsHub;
  readonly readCache: SingleFlightTtlCache;
}

function isFastifyError(error: unknown): error is FastifyError {
  return typeof error === 'object' && error !== null && 'code' in error && 'statusCode' in error;
}

/** Builds and configures the Fastify 5 REST + WebSocket application instance. */
export function buildApiApp(deps: BuildApiAppDeps): BuiltApiApp {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const defaultDeploymentId =
    deps.config.deployments.length > 0
      ? getDefaultDeployment(deps.config.deployments).id
      : DEFAULT_DEPLOYMENT_ID;
  const wsHub =
    deps.wsHub ??
    createWsHub({
      allowedOrigins: deps.config.corsOrigins,
      nodeEnv: deps.config.nodeEnv,
      defaultDeploymentId,
      tokenExists: async (address) => (await deps.repo.getTokenImageAuthMeta(address)) !== null,
    });
  const oauthStateStore = deps.oauthStateStore ?? new OAuthStateStore({ now });

  const trustProxyOption: boolean | string | string[] | ((address: string, hop: number) => boolean) =
    typeof deps.config.trustProxy === 'number'
      ? (_address: string, hop: number) => hop <= (deps.config.trustProxy as number)
      : Array.isArray(deps.config.trustProxy)
        ? [...deps.config.trustProxy]
        : (deps.config.trustProxy as boolean | string);

  const app = Fastify({
    logger: deps.logger ?? false,
    trustProxy: trustProxyOption,
    bodyLimit: MAX_TOKEN_IMAGE_BYTES + 4096,
  });

  app.addContentTypeParser(
    ['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream'],
    { parseAs: 'buffer', bodyLimit: MAX_TOKEN_IMAGE_BYTES + 4096 },
    (_request, payload, done) => {
      done(null, payload);
    },
  );

  const allowAllOrigins =
    deps.config.nodeEnv !== 'production' && deps.config.corsOrigins.includes('*');
  const allowedOrigins = new Set(deps.config.corsOrigins);

  app.register(cors, {
    origin: allowAllOrigins
      ? true
      : (origin, callback) => {
          if (!origin) {
            callback(null, false);
            return;
          }
          callback(null, allowedOrigins.has(origin));
        },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'x-pour-signature', 'x-pour-timestamp'],
    maxAge: 86_400,
  });

  app.register(rateLimit, {
    global: true,
    max: deps.config.rateLimitMax,
    timeWindow: deps.config.rateLimitWindowMs,
    errorResponseBuilder: (_request, context) =>
      new ApiError(
        context.statusCode,
        'RATE_LIMIT_EXCEEDED',
        `Rate limit exceeded; retry after ${context.after}`,
      ),
  });

  app.register(websocket, {
    options: {
      maxPayload: MAX_WS_MESSAGE_BYTES,
    },
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
        },
      });
    }

    if (error instanceof ZodError) {
      const detail = error.issues
        .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
        .join('; ');
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: detail,
        },
      });
    }

    if (isFastifyError(error)) {
      if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply.code(413).send({
          error: {
            code: 'PAYLOAD_TOO_LARGE',
            message: 'Request body exceeds maximum allowed size',
          },
        });
      }
      if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
        return reply.code(415).send({
          error: {
            code: 'UNSUPPORTED_MEDIA_TYPE',
            message: 'Unsupported Content-Type for this endpoint',
          },
        });
      }
      if (typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
        return reply.code(error.statusCode).send({
          error: {
            code: error.code || 'BAD_REQUEST',
            message: error.message,
          },
        });
      }
    }

    request.log.error({ err: sanitizeErrorMessage(error) }, 'unhandled request error');
    return reply.code(500).send({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message:
          deps.config.nodeEnv === 'production'
            ? 'Internal server error'
            : sanitizeErrorMessage(error),
      },
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
      },
    });
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
    if (!reply.getHeader('content-security-policy')) {
      reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    }
    const urlPath = request.url.split('?')[0] ?? request.url;
    if (
      request.method !== 'GET' ||
      urlPath.startsWith('/v1/social/') ||
      urlPath.startsWith('/v1/salts/')
    ) {
      if (!reply.getHeader('cache-control')) {
        reply.header('Cache-Control', 'no-store');
      }
    }
    return payload;
  });

  app.addHook('onClose', () => {
    wsHub.closeAll();
    return Promise.resolve();
  });

  const getHealthNowMs = () => (deps.now ? deps.now() * 1_000 : Date.now());
  const readCacheTtlMs =
    deps.readCacheTtlMs ?? (deps.config.nodeEnv === 'test' ? 0 : DEFAULT_HOT_ROUTE_CACHE_TTL_MS);
  const readCache = new SingleFlightTtlCache({
    ttlMs: readCacheTtlMs,
    nowMs: getHealthNowMs,
  });

  app.after(() => {
    const healthCacheTtlMs =
      deps.healthCacheTtlMs ?? (deps.config.nodeEnv === 'test' ? 0 : DEFAULT_HEALTHZ_CACHE_TTL_MS);
    type HealthResponse = Awaited<ReturnType<typeof deps.repo.healthCheck>>;
    let healthCache: { readonly response: HealthResponse; readonly expiresAtMs: number } | null = null;
    let healthInFlight: Promise<HealthResponse> | null = null;

    app.get('/health', { config: { rateLimit: false } }, async (_request, reply) => {
      const nowMs = getHealthNowMs();
      if (healthCacheTtlMs > 0 && healthCache && nowMs < healthCache.expiresAtMs) {
        return reply.code(healthCache.response.ok ? 200 : 503).send(healthCache.response);
      }

      if (!healthInFlight) {
        const pending = deps.repo
          .healthCheck()
          .then((status): HealthResponse => {
            if (healthCacheTtlMs > 0) {
              healthCache = {
                response: status,
                expiresAtMs: getHealthNowMs() + healthCacheTtlMs,
              };
            }
            return status;
          })
          .finally(() => {
            if (healthInFlight === pending) {
              healthInFlight = null;
            }
          });
        healthInFlight = pending;
      }

      const status = await healthInFlight;
      return reply.code(status.ok ? 200 : 503).send(status);
    });

    const healthzCacheTtlMs =
      deps.healthzCacheTtlMs ?? (deps.config.nodeEnv === 'test' ? 0 : DEFAULT_HEALTHZ_CACHE_TTL_MS);
    const getHealthzNowMs = getHealthNowMs;
    const configuredDeploymentIds = deps.config.deployments.map((d) => d.id);
    interface HealthzResponse {
      readonly ok: boolean;
      readonly db: unknown;
      readonly rpc: RpcHealthCheckResult;
      readonly deployments: Record<string, DeploymentHealth>;
    }
    let healthzCache: { readonly response: HealthzResponse; readonly expiresAtMs: number } | null = null;
    let healthzInFlight: Promise<HealthzResponse> | null = null;

    const buildFallbackUnhealthyDeployments = (): Record<string, DeploymentHealth> => {
      const out: Record<string, DeploymentHealth> = {};
      for (const id of configuredDeploymentIds) {
        out[id] = {
          ok: false,
          freshnessState: 'stale',
          indexedBlock: 0,
          headBlock: 0,
        };
      }
      return out;
    };

    app.get('/healthz', { config: { rateLimit: false } }, async (_request, reply) => {
      const nowMs = getHealthzNowMs();
      if (healthzCacheTtlMs > 0 && healthzCache && nowMs < healthzCache.expiresAtMs) {
        return reply.code(healthzCache.response.ok ? 200 : 503).send(healthzCache.response);
      }

      if (!healthzInFlight) {
        const pending = Promise.all([
          deps.repo.healthCheck().catch(() => ({
            ok: false as const,
            db: 'down' as const,
            freshnessState: 'stale' as const,
            indexedBlock: 0,
          })),
          deps.rpcHealthCheck
            ? deps.rpcHealthCheck().catch((): RpcHealthCheckResult => ({ ok: false }))
            : Promise.resolve<RpcHealthCheckResult>({ ok: true }),
          deps.repo.getDeploymentHealth
            ? deps.repo
                .getDeploymentHealth(configuredDeploymentIds)
                .catch((): Record<string, DeploymentHealth> => buildFallbackUnhealthyDeployments())
            : Promise.resolve<Record<string, DeploymentHealth> | null>(null),
        ])
          .then(([dbStatus, rpcStatus, rawDeployments]): HealthzResponse => {
            let deploymentsHealth: Record<string, DeploymentHealth>;
            if (!dbStatus.ok) {
              deploymentsHealth = buildFallbackUnhealthyDeployments();
            } else if (rawDeployments !== null) {
              deploymentsHealth = rawDeployments;
            } else if (configuredDeploymentIds.length === 1) {
              deploymentsHealth = {
                [configuredDeploymentIds[0]!]: {
                  ok: dbStatus.freshnessState === 'live',
                  freshnessState: dbStatus.freshnessState,
                  indexedBlock: dbStatus.indexedBlock,
                  headBlock: dbStatus.indexedBlock,
                },
              };
            } else {
              deploymentsHealth = buildFallbackUnhealthyDeployments();
            }

            const allDeploymentsOk =
              configuredDeploymentIds.length === 0 ||
              configuredDeploymentIds.every((id) => {
                const entry = deploymentsHealth[id];
                return entry !== undefined && entry.ok && entry.freshnessState === 'live';
              });

            const response: HealthzResponse = {
              ok: dbStatus.ok && rpcStatus.ok && allDeploymentsOk,
              db: dbStatus,
              rpc: rpcStatus,
              deployments: deploymentsHealth,
            };
            if (healthzCacheTtlMs > 0) {
              healthzCache = {
                response,
                expiresAtMs: getHealthzNowMs() + healthzCacheTtlMs,
              };
            }
            return response;
          })
          .finally(() => {
            if (healthzInFlight === pending) {
              healthzInFlight = null;
            }
          });
        healthzInFlight = pending;
      }

      const result = await healthzInFlight;
      return reply.code(result.ok ? 200 : 503).send(result);
    });

    app.get('/version', async (_request, reply) => {
      return reply.code(200).send({
        name: 'pour-api',
        version: deps.config.appVersion,
        ...(deps.config.nodeEnv === 'production' ? {} : { gitSha: deps.config.gitSha }),
        chainId: deps.config.chainId,
      });
    });

    registerStatsRoutes(app, { repo: deps.repo, readCache });
    registerFillerRoutes(app, {
      config: deps.config,
      repo: deps.repo,
      fillerOnChainReader: deps.fillerOnChainReader ?? null,
      now,
    });
    registerTokenRoutes(app, { config: deps.config, repo: deps.repo, now, readCache });
    registerCtoRoutes(app, {
      config: deps.config,
      repo: deps.repo,
      ctoOnChainReader: deps.ctoOnChainReader ?? null,
      now,
    });
    registerArenaRoutes(app, { repo: deps.repo, readCache });
    registerBridgeRoutes(app, { config: deps.config, bridgeFetch: deps.bridgeFetch });
    registerPredictRoutes(app, { config: deps.config, repo: deps.repo, readCache });
    registerVaultRoutes(app, { config: deps.config, repo: deps.repo, readCache, now: deps.now });
    registerSocialRoutes(app, {
      config: deps.config,
      repo: deps.repo,
      oauthStateStore,
      xOAuthClient: deps.xOAuthClient ?? null,
      socialNonceReader: deps.socialNonceReader ?? null,
      now,
    });
    registerSaltRoutes(app, {
      config: deps.config,
      repo: deps.repo,
      now,
      usedSaltChecker: deps.usedSaltChecker ?? null,
    });
    wsHub.registerRoute(app);
  });

  return { app, wsHub, readCache };
}
