import type {} from '@fastify/websocket';
import {
  AddressSchema,
  type AlphaVaultWsEvent,
  type ArenaLeaderboard,
  type CanonicalStats,
  type ClaimEventItem,
  DEFAULT_DEPLOYMENT_ID,
  type PredictCheckpointKind,
  type PredictMarketKind,
  type PredictOutcome,
  type PredictSide,
  type TokenSummary,
  alphaVaultWsEventSchema,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, type Hex, getAddress } from 'viem';
import type { RawData, WebSocket } from 'ws';
import { z } from 'zod';

export const MAX_WS_MESSAGE_BYTES = 4096;
export const MAX_WS_SUBSCRIPTIONS_PER_CLIENT = 25;
export const DEFAULT_MAX_WS_CLIENTS = 2000;
export const DEFAULT_MAX_WS_CLIENTS_PER_IP = 10;
export const DEFAULT_MAX_WS_TOKEN_CHANNELS = 250;
export const DEFAULT_MAX_WS_PREDICT_CHANNELS = 250;
export const DEFAULT_MAX_WS_VAULT_CHANNELS = 250;
export const DEFAULT_MAX_WS_BUFFERED_BYTES = 256 * 1024;
export const DEFAULT_WS_MESSAGES_PER_WINDOW = 30;
export const DEFAULT_WS_MESSAGE_WINDOW_MS = 10_000;
export const MAX_WS_CONSECUTIVE_RATE_VIOLATIONS = 3;
export const DEFAULT_WS_HEARTBEAT_INTERVAL_MS = 30_000;

const TOKEN_CHANNEL_PREFIX = 'token:';
const PREDICT_CHANNEL_PREFIX = 'predict:';
const VAULT_CHANNEL_PREFIX = 'vault:';
const PREDICT_CHANNEL_TARGET_PATTERN = /^(?:\d{1,30}|[a-z0-9][a-z0-9-]{0,31}:\d{1,30})$/;
const NEGATIVE_TOKEN_CACHE_MAX = 1_000;
const NEGATIVE_TOKEN_CACHE_TTL_MS = 60_000;

export const WsChannelSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((raw, ctx): string => {
    if (
      raw === 'stats' ||
      raw === 'arena' ||
      raw === 'launches' ||
      raw === 'trades' ||
      raw === 'dividend' ||
      raw === 'claim' ||
      raw === 'predict' ||
      raw === 'vaults'
    ) {
      return raw;
    }
    if (raw.startsWith(TOKEN_CHANNEL_PREFIX)) {
      const addrRaw = raw.slice(TOKEN_CHANNEL_PREFIX.length);
      const parsed = AddressSchema.safeParse(addrRaw);
      if (parsed.success) {
        return `${TOKEN_CHANNEL_PREFIX}${getAddress(parsed.data)}`;
      }
    }
    if (raw.startsWith(PREDICT_CHANNEL_PREFIX)) {
      const marketRef = raw.slice(PREDICT_CHANNEL_PREFIX.length);
      if (PREDICT_CHANNEL_TARGET_PATTERN.test(marketRef)) {
        return `${PREDICT_CHANNEL_PREFIX}${marketRef}`;
      }
    }
    if (raw.startsWith(VAULT_CHANNEL_PREFIX)) {
      const addrRaw = raw.slice(VAULT_CHANNEL_PREFIX.length);
      const parsed = AddressSchema.safeParse(addrRaw);
      if (parsed.success) {
        return `${VAULT_CHANNEL_PREFIX}${getAddress(parsed.data)}`;
      }
    }
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Unsupported WebSocket channel',
    });
    return z.NEVER;
  });

const WsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }).strict(),
  z.object({ type: z.literal('subscribe'), channel: WsChannelSchema }).strict(),
  z.object({ type: z.literal('unsubscribe'), channel: WsChannelSchema }).strict(),
]);

export interface WsHubOptions {
  readonly maxClients?: number;
  readonly maxClientsPerIp?: number;
  readonly maxTokenChannels?: number;
  readonly maxPredictChannels?: number;
  readonly maxVaultChannels?: number;
  readonly defaultDeploymentId?: string;
  readonly allowedOrigins?: readonly string[];
  readonly nodeEnv?: 'development' | 'test' | 'production';
  readonly tokenExists?: (address: Address) => Promise<boolean>;
  readonly maxBufferedBytes?: number;
  readonly maxMessagesPerWindow?: number;
  readonly messageWindowMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly nowMs?: () => number;
}

export interface TradeBroadcastInput {
  readonly isBuy: boolean;
  readonly amountQuote: string;
  readonly priceQuote: string;
  readonly priceUsd: string;
  readonly volumeUsd: string;
  readonly marketCapUsd?: string;
  readonly volume24hUsd?: string;
  readonly blockTimestamp: number;
  readonly txHash: string;
}

export interface DividendBroadcastInput {
  readonly id: string;
  readonly token: Address;
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly quoteSpent: string;
  readonly rewardReceived: string;
  readonly amountUsd: string;
  readonly viaFiller: boolean;
  readonly isEmergency: boolean;
  readonly blockNumber: number;
  readonly blockTimestamp: number;
  readonly txHash: string;
}

export type ClaimBroadcastInput = ClaimEventItem;

export interface PredictBetBroadcastInput {
  readonly id: string;
  readonly deployment: string;
  readonly marketKey: string;
  readonly marketId: string;
  readonly bettor: Address;
  readonly side: PredictSide;
  readonly amountKntq: string;
  readonly yesPoolKntq: string;
  readonly noPoolKntq: string;
  readonly blockNumber: number;
  readonly blockTimestamp: number;
  readonly txHash: Hex;
  readonly logIndex: number;
}

export interface PredictCheckpointBroadcastInput {
  readonly id: string;
  readonly deployment: string;
  readonly marketKey: string;
  readonly marketId: string;
  readonly kind: PredictCheckpointKind;
  readonly sampleCount: number;
  readonly tickA: number;
  readonly tickB: number | null;
  readonly locked: boolean;
  readonly actor: Address | null;
  readonly blockNumber: number;
  readonly blockTimestamp: number;
  readonly txHash: Hex;
  readonly logIndex: number;
}

export interface PredictResolvedBroadcastInput {
  readonly id: string;
  readonly deployment: string;
  readonly marketKey: string;
  readonly marketId: string;
  readonly kind: PredictMarketKind;
  readonly outcome: Exclude<PredictOutcome, 'unresolved'>;
  readonly yesPoolKntq: string;
  readonly noPoolKntq: string;
  readonly distributablePotKntq: string;
  readonly burnFeeKntq: string;
  readonly partnerFeeKntq: string;
  readonly resolvedBlock: number;
  readonly updatedAt: number;
}

export interface WsHub {
  registerRoute(app: FastifyInstance): void;
  handleSocket(socket: WebSocket, clientIp?: string): void;
  broadcastStats(stats: CanonicalStats): void;
  broadcastArena(arena: ArenaLeaderboard): void;
  broadcastLaunch(token: TokenSummary): void;
  broadcastTokenSwap(tokenAddress: Address, swap: unknown): void;
  broadcastTrade(tokenAddress: Address, swap: TradeBroadcastInput): void;
  broadcastDividend(dividend: DividendBroadcastInput): void;
  broadcastClaim(claim: ClaimBroadcastInput): void;
  broadcastPredictBet(bet: PredictBetBroadcastInput): void;
  broadcastPredictCheckpoint(checkpoint: PredictCheckpointBroadcastInput): void;
  broadcastPredictResolved(resolution: PredictResolvedBroadcastInput): void;
  broadcastAlphaVaultEvent?(event: AlphaVaultWsEvent): void;
  getClientCount(): number;
  getChannelSubscriberCount(channel: string): number;
  getSubscribedTokenAddresses(): readonly Address[];
  getSubscribedPredictChannels(): readonly string[];
  getSubscribedVaultAddresses?(): readonly Address[];
  closeAll(): void;
}

interface ClientRateWindow {
  windowStartMs: number;
  count: number;
  consecutiveViolations: number;
}

function rawDataByteLength(data: RawData): number {
  if (Buffer.isBuffer(data)) return data.byteLength;
  if (Array.isArray(data)) {
    let total = 0;
    for (const chunk of data) {
      total += chunk.byteLength;
    }
    return total;
  }
  return data.byteLength;
}

function rawDataToUtf8(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function isAllowedWsOrigin(
  origin: string | undefined,
  nodeEnv: 'development' | 'test' | 'production',
  allowedOrigins: ReadonlySet<string>,
): boolean {
  if (nodeEnv === 'production') {
    return typeof origin === 'string' && origin.length > 0 && allowedOrigins.has(origin);
  }
  if (!origin) return true;
  if (allowedOrigins.has('*') || allowedOrigins.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

/** Creates a bounded-connection, backpressure-guarded, Zod-validated WebSocket broadcast hub for `/ws`. */
export function createWsHub(options: WsHubOptions = {}): WsHub {
  const maxClients = options.maxClients ?? DEFAULT_MAX_WS_CLIENTS;
  const maxClientsPerIp = options.maxClientsPerIp ?? DEFAULT_MAX_WS_CLIENTS_PER_IP;
  const maxTokenChannels = options.maxTokenChannels ?? DEFAULT_MAX_WS_TOKEN_CHANNELS;
  const maxPredictChannels = options.maxPredictChannels ?? DEFAULT_MAX_WS_PREDICT_CHANNELS;
  const maxVaultChannels = options.maxVaultChannels ?? DEFAULT_MAX_WS_VAULT_CHANNELS;
  const defaultDeploymentId = options.defaultDeploymentId ?? DEFAULT_DEPLOYMENT_ID;
  const nodeEnv = options.nodeEnv ?? 'development';
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const tokenExists = options.tokenExists;
  const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_WS_BUFFERED_BYTES;
  const maxMessagesPerWindow = options.maxMessagesPerWindow ?? DEFAULT_WS_MESSAGES_PER_WINDOW;
  const messageWindowMs = options.messageWindowMs ?? DEFAULT_WS_MESSAGE_WINDOW_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_WS_HEARTBEAT_INTERVAL_MS;
  const nowMs = options.nowMs ?? (() => Date.now());

  const clientChannels = new Map<WebSocket, Set<string>>();
  const clientIpMap = new Map<WebSocket, string>();
  const ipConnectionCounts = new Map<string, number>();
  const clientAlive = new Map<WebSocket, boolean>();
  const clientRate = new Map<WebSocket, ClientRateWindow>();
  const channelSubscribers = new Map<string, Set<WebSocket>>();
  const negativeTokenCache = new Map<string, number>();
  const inFlightTokenChecks = new Map<string, Promise<boolean>>();
  let activeTokenChannelCount = 0;
  let activePredictChannelCount = 0;
  let activeVaultChannelCount = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const stopHeartbeatIfIdle = (): void => {
    if (clientChannels.size === 0 && heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const removeChannelSubscriber = (channel: string, socket: WebSocket): void => {
    const subs = channelSubscribers.get(channel);
    if (!subs) return;
    subs.delete(socket);
    if (subs.size === 0) {
      channelSubscribers.delete(channel);
      if (channel.startsWith(TOKEN_CHANNEL_PREFIX)) {
        activeTokenChannelCount = Math.max(0, activeTokenChannelCount - 1);
      } else if (channel.startsWith(PREDICT_CHANNEL_PREFIX)) {
        activePredictChannelCount = Math.max(0, activePredictChannelCount - 1);
      } else if (channel.startsWith(VAULT_CHANNEL_PREFIX)) {
        activeVaultChannelCount = Math.max(0, activeVaultChannelCount - 1);
      }
    }
  };

  const removeClient = (socket: WebSocket): void => {
    const subscribed = clientChannels.get(socket);
    if (subscribed) {
      for (const channel of subscribed) {
        removeChannelSubscriber(channel, socket);
      }
      clientChannels.delete(socket);
    }
    const ip = clientIpMap.get(socket);
    if (ip !== undefined) {
      clientIpMap.delete(socket);
      const nextCount = (ipConnectionCounts.get(ip) ?? 1) - 1;
      if (nextCount <= 0) {
        ipConnectionCounts.delete(ip);
      } else {
        ipConnectionCounts.set(ip, nextCount);
      }
    }
    clientAlive.delete(socket);
    clientRate.delete(socket);
    stopHeartbeatIfIdle();
  };

  const safeClose = (socket: WebSocket, code?: number, reason?: string): void => {
    try {
      if (typeof socket.close === 'function') {
        socket.close(code, reason);
      }
    } catch {
      // Ignore already-closed sockets
    }
  };

  const safeSendRaw = (socket: WebSocket, serialized: string): void => {
    if (socket.readyState !== socket.OPEN) {
      removeClient(socket);
      return;
    }
    if (typeof socket.bufferedAmount === 'number' && socket.bufferedAmount > maxBufferedBytes) {
      removeClient(socket);
      safeClose(socket, 1008, 'Slow consumer backpressure limit exceeded');
      return;
    }
    try {
      socket.send(serialized, (err?: Error) => {
        if (err) {
          removeClient(socket);
        }
      });
    } catch {
      removeClient(socket);
    }
  };

  const sendJson = (socket: WebSocket, payload: unknown): void => {
    safeSendRaw(socket, JSON.stringify(payload));
  };

  const ensureHeartbeat = (): void => {
    if (heartbeatIntervalMs <= 0 || heartbeatTimer !== null) return;
    heartbeatTimer = setInterval(() => {
      for (const socket of [...clientChannels.keys()]) {
        if (socket.readyState !== socket.OPEN) {
          removeClient(socket);
          continue;
        }
        if (clientAlive.get(socket) === false) {
          removeClient(socket);
          safeClose(socket, 1001, 'Heartbeat timeout');
          continue;
        }
        clientAlive.set(socket, false);
        try {
          if (typeof socket.ping === 'function') {
            socket.ping();
          }
        } catch {
          removeClient(socket);
        }
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  };

  const broadcastChannel = (channel: string, envelope: unknown): void => {
    const subs = channelSubscribers.get(channel);
    if (!subs || subs.size === 0) return;
    const serialized = JSON.stringify(envelope);
    for (const socket of [...subs]) {
      safeSendRaw(socket, serialized);
    }
  };

  const recordNegativeToken = (addrLower: string, currentMs: number): void => {
    if (negativeTokenCache.size >= NEGATIVE_TOKEN_CACHE_MAX) {
      for (const [key, expiresAt] of negativeTokenCache.entries()) {
        if (expiresAt <= currentMs) {
          negativeTokenCache.delete(key);
        }
      }
      if (negativeTokenCache.size >= NEGATIVE_TOKEN_CACHE_MAX) {
        const oldestKey = negativeTokenCache.keys().next().value;
        if (oldestKey !== undefined) {
          negativeTokenCache.delete(oldestKey);
        }
      }
    }
    negativeTokenCache.set(addrLower, currentMs + NEGATIVE_TOKEN_CACHE_TTL_MS);
  };

  const checkTokenExistsCached = (tokenAddr: Address, currentMs: number): boolean | Promise<boolean> => {
    if (!tokenExists) return true;
    const addrLower = tokenAddr.toLowerCase();
    const negExpiry = negativeTokenCache.get(addrLower);
    if (negExpiry !== undefined) {
      if (negExpiry > currentMs) {
        return false;
      }
      negativeTokenCache.delete(addrLower);
    }
    const existingCheck = inFlightTokenChecks.get(addrLower);
    if (existingCheck) return existingCheck;

    const checkPromise = Promise.resolve()
      .then(() => tokenExists(tokenAddr))
      .then((exists) => {
        if (!exists) {
          recordNegativeToken(addrLower, nowMs());
        } else {
          negativeTokenCache.delete(addrLower);
        }
        return exists;
      })
      .finally(() => {
        if (inFlightTokenChecks.get(addrLower) === checkPromise) {
          inFlightTokenChecks.delete(addrLower);
        }
      });
    inFlightTokenChecks.set(addrLower, checkPromise);
    return checkPromise;
  };

  const attachChannelSubscription = (
    socket: WebSocket,
    channels: Set<string>,
    channel: string,
  ): void => {
    if (!clientChannels.has(socket)) return;
    if (!channels.has(channel)) {
      if (channels.size >= MAX_WS_SUBSCRIPTIONS_PER_CLIENT) {
        sendJson(socket, {
          type: 'error',
          code: 'SUBSCRIPTION_LIMIT_EXCEEDED',
          message: `Maximum ${MAX_WS_SUBSCRIPTIONS_PER_CLIENT} subscriptions per connection`,
        });
        return;
      }
      const isTokenChannel = channel.startsWith(TOKEN_CHANNEL_PREFIX);
      const isPredictChannel = channel.startsWith(PREDICT_CHANNEL_PREFIX);
      const isVaultChannel = channel.startsWith(VAULT_CHANNEL_PREFIX);
      let subs = channelSubscribers.get(channel);
      if (!subs) {
        if (isTokenChannel && activeTokenChannelCount >= maxTokenChannels) {
          sendJson(socket, {
            type: 'error',
            code: 'GLOBAL_CHANNEL_LIMIT_EXCEEDED',
            message: `Maximum ${maxTokenChannels} active token channels reached`,
          });
          return;
        }
        if (isPredictChannel && activePredictChannelCount >= maxPredictChannels) {
          sendJson(socket, {
            type: 'error',
            code: 'GLOBAL_CHANNEL_LIMIT_EXCEEDED',
            message: `Maximum ${maxPredictChannels} active predict channels reached`,
          });
          return;
        }
        if (isVaultChannel && activeVaultChannelCount >= maxVaultChannels) {
          sendJson(socket, {
            type: 'error',
            code: 'GLOBAL_CHANNEL_LIMIT_EXCEEDED',
            message: `Maximum ${maxVaultChannels} active vault channels reached`,
          });
          return;
        }
        subs = new Set<WebSocket>();
        channelSubscribers.set(channel, subs);
        if (isTokenChannel) {
          activeTokenChannelCount += 1;
        } else if (isPredictChannel) {
          activePredictChannelCount += 1;
        } else if (isVaultChannel) {
          activeVaultChannelCount += 1;
        }
      }
      channels.add(channel);
      subs.add(socket);
    }
    sendJson(socket, { type: 'subscribed', channel });
  };

  const handleSocket = (socket: WebSocket, clientIp?: string): void => {
    if (clientChannels.size >= maxClients) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(
            JSON.stringify({
              type: 'error',
              code: 'SERVER_BUSY',
              message: 'Maximum WebSocket client capacity reached',
            }),
          );
        } catch {
          // Ignore send failure on capacity reject
        }
      }
      safeClose(socket, 1013, 'Server busy');
      return;
    }

    if (clientIp !== undefined && (ipConnectionCounts.get(clientIp) ?? 0) >= maxClientsPerIp) {
      if (socket.readyState === socket.OPEN) {
        try {
          socket.send(
            JSON.stringify({
              type: 'error',
              code: 'IP_CONNECTION_LIMIT',
              message: `Maximum ${maxClientsPerIp} concurrent WebSocket connections per IP`,
            }),
          );
        } catch {
          // Ignore send failure on per-IP reject
        }
      }
      safeClose(socket, 1008, 'Per-IP connection limit exceeded');
      return;
    }

    const channels = new Set<string>();
    clientChannels.set(socket, channels);
    if (clientIp !== undefined) {
      clientIpMap.set(socket, clientIp);
      ipConnectionCounts.set(clientIp, (ipConnectionCounts.get(clientIp) ?? 0) + 1);
    }
    clientAlive.set(socket, true);
    clientRate.set(socket, { windowStartMs: nowMs(), count: 0, consecutiveViolations: 0 });
    ensureHeartbeat();

    socket.on('pong', () => {
      clientAlive.set(socket, true);
    });

    socket.on('message', (rawData: RawData) => {
      const currentMs = nowMs();
      const rate = clientRate.get(socket);
      if (rate) {
        if (currentMs - rate.windowStartMs >= messageWindowMs) {
          rate.windowStartMs = currentMs;
          rate.count = 0;
          rate.consecutiveViolations = 0;
        }
        rate.count += 1;
        if (rate.count > maxMessagesPerWindow) {
          rate.consecutiveViolations += 1;
          sendJson(socket, {
            type: 'error',
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'WebSocket inbound message rate limit exceeded',
          });
          if (rate.consecutiveViolations >= MAX_WS_CONSECUTIVE_RATE_VIOLATIONS) {
            removeClient(socket);
            safeClose(socket, 1008, 'WebSocket rate limit exceeded');
          }
          return;
        }
        rate.consecutiveViolations = 0;
      }

      if (rawDataByteLength(rawData) > MAX_WS_MESSAGE_BYTES) {
        sendJson(socket, {
          type: 'error',
          code: 'MESSAGE_TOO_LARGE',
          message: `Message exceeds ${MAX_WS_MESSAGE_BYTES} byte limit`,
        });
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawDataToUtf8(rawData));
      } catch {
        sendJson(socket, {
          type: 'error',
          code: 'INVALID_JSON',
          message: 'WebSocket frame must contain valid JSON',
        });
        return;
      }

      const parsedMsg = WsClientMessageSchema.safeParse(parsedJson);
      if (!parsedMsg.success) {
        sendJson(socket, {
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Malformed WebSocket command or channel',
        });
        return;
      }

      // Only mark the connection alive after the frame passes rate-limit, size, and schema validation.
      clientAlive.set(socket, true);

      const msg = parsedMsg.data;
      if (msg.type === 'ping') {
        sendJson(socket, { type: 'pong', ts: Math.floor(currentMs / 1000) });
        return;
      }

      if (msg.type === 'subscribe') {
        if (channels.has(msg.channel)) {
          sendJson(socket, { type: 'subscribed', channel: msg.channel });
          return;
        }
        if (channels.size >= MAX_WS_SUBSCRIPTIONS_PER_CLIENT) {
          sendJson(socket, {
            type: 'error',
            code: 'SUBSCRIPTION_LIMIT_EXCEEDED',
            message: `Maximum ${MAX_WS_SUBSCRIPTIONS_PER_CLIENT} subscriptions per connection`,
          });
          return;
        }
        const isTokenChannel = msg.channel.startsWith(TOKEN_CHANNEL_PREFIX);
        if (isTokenChannel && !channelSubscribers.has(msg.channel)) {
          if (activeTokenChannelCount >= maxTokenChannels) {
            sendJson(socket, {
              type: 'error',
              code: 'GLOBAL_CHANNEL_LIMIT_EXCEEDED',
              message: `Maximum ${maxTokenChannels} active token channels reached`,
            });
            return;
          }
          if (tokenExists) {
            const tokenAddr = getAddress(msg.channel.slice(TOKEN_CHANNEL_PREFIX.length));
            const existsOrPromise = checkTokenExistsCached(tokenAddr, currentMs);
            if (existsOrPromise === false) {
              sendJson(socket, {
                type: 'error',
                code: 'TOKEN_NOT_FOUND',
                message: 'Unknown token channel',
              });
              return;
            }
            if (existsOrPromise instanceof Promise) {
              void existsOrPromise.then(
                (exists) => {
                  if (!clientChannels.has(socket)) return;
                  if (!exists) {
                    sendJson(socket, {
                      type: 'error',
                      code: 'TOKEN_NOT_FOUND',
                      message: 'Unknown token channel',
                    });
                    return;
                  }
                  attachChannelSubscription(socket, channels, msg.channel);
                },
                () => {
                  if (!clientChannels.has(socket)) return;
                  sendJson(socket, {
                    type: 'error',
                    code: 'INTERNAL_ERROR',
                    message: 'Failed to validate token channel',
                  });
                },
              );
              return;
            }
          }
        }
        attachChannelSubscription(socket, channels, msg.channel);
        return;
      }

      if (msg.type === 'unsubscribe') {
        channels.delete(msg.channel);
        removeChannelSubscriber(msg.channel, socket);
        sendJson(socket, { type: 'unsubscribed', channel: msg.channel });
      }
    });

    socket.on('close', () => removeClient(socket));
    socket.on('error', () => removeClient(socket));
  };

  return {
    registerRoute(app: FastifyInstance): void {
      app.get(
        '/ws',
        {
          websocket: true,
          preValidation: async (request, reply) => {
            const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
            if (!isAllowedWsOrigin(origin, nodeEnv, allowedOrigins)) {
              return reply.code(403).send({
                error: {
                  code: 'FORBIDDEN_ORIGIN',
                  message: 'WebSocket origin not allowed',
                },
              });
            }
            if ((ipConnectionCounts.get(request.ip) ?? 0) >= maxClientsPerIp) {
              return reply.code(429).send({
                error: {
                  code: 'IP_CONNECTION_LIMIT',
                  message: `Maximum ${maxClientsPerIp} concurrent WebSocket connections per IP`,
                },
              });
            }
          },
        },
        (socket, request) => {
          handleSocket(socket, request.ip);
        },
      );
    },
    handleSocket,
    broadcastStats(stats: CanonicalStats): void {
      broadcastChannel('stats', { type: 'stats', channel: 'stats', data: stats });
    },
    broadcastArena(arena: ArenaLeaderboard): void {
      broadcastChannel('arena', { type: 'arena', channel: 'arena', data: arena });
    },
    broadcastLaunch(token: TokenSummary): void {
      broadcastChannel('launches', { type: 'launch', channel: 'launches', data: token });
    },
    broadcastTokenSwap(tokenAddress: Address, swap: unknown): void {
      const channel = `${TOKEN_CHANNEL_PREFIX}${getAddress(tokenAddress)}`;
      broadcastChannel(channel, { type: 'swap', channel, data: swap });
    },
    broadcastTrade(tokenAddress: Address, swap: TradeBroadcastInput): void {
      const envelope = {
        type: 'trade' as const,
        channel: 'trades' as const,
        data: {
          token: getAddress(tokenAddress),
          isBuy: swap.isBuy,
          amountQuote: swap.amountQuote,
          priceQuote: swap.priceQuote,
          priceUsd: swap.priceUsd,
          volumeUsd: swap.volumeUsd,
          ...(swap.marketCapUsd !== undefined ? { marketCapUsd: swap.marketCapUsd } : {}),
          ...(swap.volume24hUsd !== undefined ? { volume24hUsd: swap.volume24hUsd } : {}),
          blockTimestamp: swap.blockTimestamp,
          txHash: swap.txHash,
        },
      };
      if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') > MAX_WS_MESSAGE_BYTES) {
        return;
      }
      broadcastChannel('trades', envelope);
    },
    broadcastDividend(dividend: DividendBroadcastInput): void {
      const normalizedToken = getAddress(dividend.token);
      const data = {
        ...dividend,
        token: normalizedToken,
        quoteAsset: getAddress(dividend.quoteAsset),
        rewardAsset: getAddress(dividend.rewardAsset),
      };
      const globalEnvelope = { type: 'dividend' as const, channel: 'dividend' as const, data };
      if (Buffer.byteLength(JSON.stringify(globalEnvelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
        broadcastChannel('dividend', globalEnvelope);
      }
      const tokenChannel = `${TOKEN_CHANNEL_PREFIX}${normalizedToken}`;
      const tokenEnvelope = { type: 'dividend' as const, channel: tokenChannel, data };
      if (Buffer.byteLength(JSON.stringify(tokenEnvelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
        broadcastChannel(tokenChannel, tokenEnvelope);
      }
    },
    broadcastClaim(claim: ClaimBroadcastInput): void {
      const data: ClaimEventItem = {
        ...claim,
        account: getAddress(claim.account),
        token: claim.token ? getAddress(claim.token) : null,
        asset: getAddress(claim.asset),
      };
      const globalEnvelope = { type: 'claim' as const, channel: 'claim' as const, data };
      if (Buffer.byteLength(JSON.stringify(globalEnvelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
        broadcastChannel('claim', globalEnvelope);
      }
      if (data.token) {
        const tokenChannel = `${TOKEN_CHANNEL_PREFIX}${data.token}`;
        const tokenEnvelope = { type: 'claim' as const, channel: tokenChannel, data };
        if (Buffer.byteLength(JSON.stringify(tokenEnvelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
          broadcastChannel(tokenChannel, tokenEnvelope);
        }
      }
    },
    broadcastPredictBet(bet: PredictBetBroadcastInput): void {
      const data: PredictBetBroadcastInput = {
        ...bet,
        bettor: getAddress(bet.bettor),
        txHash: bet.txHash.toLowerCase() as Hex,
      };
      const channels = ['predict', `${PREDICT_CHANNEL_PREFIX}${data.marketKey}`];
      if (data.deployment === defaultDeploymentId) {
        channels.push(`${PREDICT_CHANNEL_PREFIX}${data.marketId}`);
      }
      for (const channel of channels) {
        const envelope = { type: 'predict_bet' as const, channel, data };
        if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
          broadcastChannel(channel, envelope);
        }
      }
    },
    broadcastPredictCheckpoint(checkpoint: PredictCheckpointBroadcastInput): void {
      const data: PredictCheckpointBroadcastInput = {
        ...checkpoint,
        actor: checkpoint.actor ? getAddress(checkpoint.actor) : null,
        txHash: checkpoint.txHash.toLowerCase() as Hex,
      };
      const channels = ['predict', `${PREDICT_CHANNEL_PREFIX}${data.marketKey}`];
      if (data.deployment === defaultDeploymentId) {
        channels.push(`${PREDICT_CHANNEL_PREFIX}${data.marketId}`);
      }
      for (const channel of channels) {
        const envelope = { type: 'predict_checkpoint' as const, channel, data };
        if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
          broadcastChannel(channel, envelope);
        }
      }
    },
    broadcastPredictResolved(resolution: PredictResolvedBroadcastInput): void {
      const channels = ['predict', `${PREDICT_CHANNEL_PREFIX}${resolution.marketKey}`];
      if (resolution.deployment === defaultDeploymentId) {
        channels.push(`${PREDICT_CHANNEL_PREFIX}${resolution.marketId}`);
      }
      for (const channel of channels) {
        const envelope = { type: 'predict_resolved' as const, channel, data: resolution };
        if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
          broadcastChannel(channel, envelope);
        }
      }
    },
    broadcastAlphaVaultEvent(event: AlphaVaultWsEvent): void {
      const validated = alphaVaultWsEventSchema.parse({
        ...event,
        vaultAddress: getAddress(event.vaultAddress),
      });
      const channels = ['vaults', `${VAULT_CHANNEL_PREFIX}${validated.vaultAddress}`];
      for (const channel of channels) {
        const envelope = { type: validated.type, channel, data: validated };
        if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') <= MAX_WS_MESSAGE_BYTES) {
          broadcastChannel(channel, envelope);
        }
      }
    },
    getClientCount(): number {
      return clientChannels.size;
    },
    getChannelSubscriberCount(channel: string): number {
      return channelSubscribers.get(channel)?.size ?? 0;
    },
    getSubscribedTokenAddresses(): readonly Address[] {
      const addresses: Address[] = [];
      for (const [channel, subs] of channelSubscribers.entries()) {
        if (subs.size > 0 && channel.startsWith(TOKEN_CHANNEL_PREFIX)) {
          addresses.push(getAddress(channel.slice(TOKEN_CHANNEL_PREFIX.length)));
        }
      }
      return addresses;
    },
    getSubscribedPredictChannels(): readonly string[] {
      const channels: string[] = [];
      for (const [channel, subs] of channelSubscribers.entries()) {
        if (subs.size > 0 && channel.startsWith(PREDICT_CHANNEL_PREFIX)) {
          channels.push(channel);
        }
      }
      return channels;
    },
    getSubscribedVaultAddresses(): readonly Address[] {
      const addresses: Address[] = [];
      for (const [channel, subs] of channelSubscribers.entries()) {
        if (subs.size > 0 && channel.startsWith(VAULT_CHANNEL_PREFIX)) {
          addresses.push(getAddress(channel.slice(VAULT_CHANNEL_PREFIX.length)));
        }
      }
      return addresses;
    },
    closeAll(): void {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      for (const socket of [...clientChannels.keys()]) {
        removeClient(socket);
        safeClose(socket);
      }
    },
  };
}
