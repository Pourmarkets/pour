import type {} from '@fastify/websocket';
import {
  AddressSchema,
  type ArenaLeaderboard,
  type CanonicalStats,
  type TokenSummary,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, getAddress } from 'viem';
import type { RawData, WebSocket } from 'ws';
import { z } from 'zod';

export const MAX_WS_MESSAGE_BYTES = 4096;
export const MAX_WS_SUBSCRIPTIONS_PER_CLIENT = 25;
export const DEFAULT_MAX_WS_CLIENTS = 2000;
export const DEFAULT_MAX_WS_BUFFERED_BYTES = 256 * 1024;
export const DEFAULT_WS_MESSAGES_PER_WINDOW = 30;
export const DEFAULT_WS_MESSAGE_WINDOW_MS = 10_000;
export const DEFAULT_WS_HEARTBEAT_INTERVAL_MS = 30_000;

const TOKEN_CHANNEL_PREFIX = 'token:';

export const WsChannelSchema = z
  .string()
  .min(1)
  .max(64)
  .transform((raw, ctx): string => {
    if (raw === 'stats' || raw === 'arena' || raw === 'launches') {
      return raw;
    }
    if (raw.startsWith(TOKEN_CHANNEL_PREFIX)) {
      const addrRaw = raw.slice(TOKEN_CHANNEL_PREFIX.length);
      const parsed = AddressSchema.safeParse(addrRaw);
      if (parsed.success) {
        return `${TOKEN_CHANNEL_PREFIX}${getAddress(parsed.data)}`;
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
  readonly maxBufferedBytes?: number;
  readonly maxMessagesPerWindow?: number;
  readonly messageWindowMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly nowMs?: () => number;
}

export interface WsHub {
  registerRoute(app: FastifyInstance): void;
  handleSocket(socket: WebSocket): void;
  broadcastStats(stats: CanonicalStats): void;
  broadcastArena(arena: ArenaLeaderboard): void;
  broadcastLaunch(token: TokenSummary): void;
  broadcastTokenSwap(tokenAddress: Address, swap: unknown): void;
  getClientCount(): number;
  getChannelSubscriberCount(channel: string): number;
  getSubscribedTokenAddresses(): readonly Address[];
  closeAll(): void;
}

interface ClientRateWindow {
  windowStartMs: number;
  count: number;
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

/** Creates a bounded-connection, backpressure-guarded, Zod-validated WebSocket broadcast hub for `/ws`. */
export function createWsHub(options: WsHubOptions = {}): WsHub {
  const maxClients = options.maxClients ?? DEFAULT_MAX_WS_CLIENTS;
  const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_WS_BUFFERED_BYTES;
  const maxMessagesPerWindow = options.maxMessagesPerWindow ?? DEFAULT_WS_MESSAGES_PER_WINDOW;
  const messageWindowMs = options.messageWindowMs ?? DEFAULT_WS_MESSAGE_WINDOW_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_WS_HEARTBEAT_INTERVAL_MS;
  const nowMs = options.nowMs ?? (() => Date.now());

  const clientChannels = new Map<WebSocket, Set<string>>();
  const clientAlive = new Map<WebSocket, boolean>();
  const clientRate = new Map<WebSocket, ClientRateWindow>();
  const channelSubscribers = new Map<string, Set<WebSocket>>();
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const stopHeartbeatIfIdle = (): void => {
    if (clientChannels.size === 0 && heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const removeClient = (socket: WebSocket): void => {
    const subscribed = clientChannels.get(socket);
    if (subscribed) {
      for (const channel of subscribed) {
        const subs = channelSubscribers.get(channel);
        if (subs) {
          subs.delete(socket);
          if (subs.size === 0) {
            channelSubscribers.delete(channel);
          }
        }
      }
      clientChannels.delete(socket);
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

  const handleSocket = (socket: WebSocket): void => {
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

    const channels = new Set<string>();
    clientChannels.set(socket, channels);
    clientAlive.set(socket, true);
    clientRate.set(socket, { windowStartMs: nowMs(), count: 0 });
    ensureHeartbeat();

    socket.on('pong', () => {
      clientAlive.set(socket, true);
    });

    socket.on('message', (rawData: RawData) => {
      clientAlive.set(socket, true);

      const currentMs = nowMs();
      const rate = clientRate.get(socket);
      if (rate) {
        if (currentMs - rate.windowStartMs >= messageWindowMs) {
          rate.windowStartMs = currentMs;
          rate.count = 0;
        }
        rate.count += 1;
        if (rate.count > maxMessagesPerWindow) {
          sendJson(socket, {
            type: 'error',
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'WebSocket inbound message rate limit exceeded',
          });
          return;
        }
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

      const msg = parsedMsg.data;
      if (msg.type === 'ping') {
        sendJson(socket, { type: 'pong', ts: Math.floor(currentMs / 1000) });
        return;
      }

      if (msg.type === 'subscribe') {
        if (!channels.has(msg.channel)) {
          if (channels.size >= MAX_WS_SUBSCRIPTIONS_PER_CLIENT) {
            sendJson(socket, {
              type: 'error',
              code: 'SUBSCRIPTION_LIMIT_EXCEEDED',
              message: `Maximum ${MAX_WS_SUBSCRIPTIONS_PER_CLIENT} subscriptions per connection`,
            });
            return;
          }
          channels.add(msg.channel);
          let subs = channelSubscribers.get(msg.channel);
          if (!subs) {
            subs = new Set<WebSocket>();
            channelSubscribers.set(msg.channel, subs);
          }
          subs.add(socket);
        }
        sendJson(socket, { type: 'subscribed', channel: msg.channel });
        return;
      }

      if (msg.type === 'unsubscribe') {
        channels.delete(msg.channel);
        const subs = channelSubscribers.get(msg.channel);
        if (subs) {
          subs.delete(socket);
          if (subs.size === 0) {
            channelSubscribers.delete(msg.channel);
          }
        }
        sendJson(socket, { type: 'unsubscribed', channel: msg.channel });
      }
    });

    socket.on('close', () => removeClient(socket));
    socket.on('error', () => removeClient(socket));
  };

  return {
    registerRoute(app: FastifyInstance): void {
      app.get('/ws', { websocket: true }, (socket) => {
        handleSocket(socket);
      });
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
