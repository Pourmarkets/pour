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

export interface WsHub {
  registerRoute(app: FastifyInstance): void;
  handleSocket(socket: WebSocket): void;
  broadcastStats(stats: CanonicalStats): void;
  broadcastArena(arena: ArenaLeaderboard): void;
  broadcastLaunch(token: TokenSummary): void;
  broadcastTokenSwap(tokenAddress: Address, swap: unknown): void;
  getClientCount(): number;
  getChannelSubscriberCount(channel: string): number;
  closeAll(): void;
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

function sendJson(socket: WebSocket, payload: unknown): void {
  if (socket.readyState !== socket.OPEN) return;
  socket.send(JSON.stringify(payload));
}

/** Creates a bounded-subscription, Zod-validated WebSocket broadcast hub for `/ws`. */
export function createWsHub(): WsHub {
  const clientChannels = new Map<WebSocket, Set<string>>();
  const channelSubscribers = new Map<string, Set<WebSocket>>();

  const removeClient = (socket: WebSocket): void => {
    const subscribed = clientChannels.get(socket);
    if (!subscribed) return;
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
  };

  const broadcastChannel = (channel: string, envelope: unknown): void => {
    const subs = channelSubscribers.get(channel);
    if (!subs || subs.size === 0) return;
    const serialized = JSON.stringify(envelope);
    for (const socket of subs) {
      if (socket.readyState === socket.OPEN) {
        socket.send(serialized);
      }
    }
  };

  const handleSocket = (socket: WebSocket): void => {
    const channels = new Set<string>();
    clientChannels.set(socket, channels);

    socket.on('message', (rawData: RawData) => {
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
        sendJson(socket, { type: 'pong', ts: Math.floor(Date.now() / 1000) });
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
    closeAll(): void {
      for (const socket of [...clientChannels.keys()]) {
        removeClient(socket);
        try {
          socket.close();
        } catch {
          // Ignore already-closed sockets during shutdown
        }
      }
    },
  };
}
