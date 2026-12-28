import {
  PredictCheckpointKindSchema,
  PredictMarketKindSchema,
  PredictOutcomeSchema,
  PredictSideSchema,
  alphaVaultWsEventSchema,
} from '@pour/shared';
import { getAddress, isAddress } from 'viem';
import { z } from 'zod';
import {
  ArenaLeaderboardSchema,
  CanonicalStatsSchema,
  ClaimEventItemSchema,
  TokenSummarySchema,
  TokenSwapItemSchema,
} from './schemas';

export const WS_MIN_BACKOFF_MS = 1_000;
export const WS_MAX_BACKOFF_MS = 15_000;
export const WS_HEARTBEAT_INTERVAL_MS = 25_000;
export const WS_PONG_TIMEOUT_MS = 10_000;
const WS_OPEN_STATE = 1;

export type WsChannel =
  | 'stats'
  | 'arena'
  | 'launches'
  | 'trades'
  | 'dividend'
  | 'claim'
  | 'predict'
  | 'vaults'
  | `token:${string}`
  | `predict:${string}`
  | `vault:${string}`;
export type WsConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export const WsTradeDataSchema = z.object({
  token: z.string().refine((v) => isAddress(v), 'Expected EVM address'),
  isBuy: z.boolean(),
  amountQuote: z.string().min(1),
  priceQuote: z.string().min(1),
  priceUsd: z.string().min(1),
  volumeUsd: z.string().min(1),
  marketCapUsd: z.string().min(1).optional(),
  volume24hUsd: z.string().min(1).optional(),
  blockTimestamp: z.number().int().nonnegative(),
  txHash: z.string().min(1),
});

export type WsTradeData = z.infer<typeof WsTradeDataSchema>;

export const WsDividendDataSchema = z.object({
  id: z.string().min(1),
  token: z.string().refine((v) => isAddress(v), 'Expected EVM address'),
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  quoteAsset: z.string().refine((v) => isAddress(v), 'Expected EVM address'),
  rewardAsset: z.string().refine((v) => isAddress(v), 'Expected EVM address'),
  quoteSpent: z.string().min(1),
  rewardReceived: z.string().min(1),
  amountUsd: z.string().min(1),
  viaFiller: z.boolean(),
  isEmergency: z.boolean(),
  txHash: z.string().min(1),
});

export type WsDividendData = z.infer<typeof WsDividendDataSchema>;
export const WsClaimDataSchema = ClaimEventItemSchema;
export type WsClaimData = z.infer<typeof WsClaimDataSchema>;

export const WsPredictBetDataSchema = z.object({
  id: z.string().min(1),
  deployment: z.string().min(1).max(32),
  marketKey: z.string().min(1),
  marketId: z.string().regex(/^\d+$/),
  bettor: z.string().refine((v) => isAddress(v), 'Expected EVM address'),
  side: PredictSideSchema,
  amountKntq: z.string().regex(/^\d+$/),
  yesPoolKntq: z.string().regex(/^\d+$/),
  noPoolKntq: z.string().regex(/^\d+$/),
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  txHash: z.string().min(1),
  logIndex: z.number().int().nonnegative(),
});
export type WsPredictBetData = z.infer<typeof WsPredictBetDataSchema>;

export const WsPredictCheckpointDataSchema = z.object({
  id: z.string().min(1),
  deployment: z.string().min(1).max(32),
  marketKey: z.string().min(1),
  marketId: z.string().regex(/^\d+$/),
  kind: PredictCheckpointKindSchema,
  sampleCount: z.number().int().nonnegative(),
  tickA: z.number().int(),
  tickB: z.number().int().nullable(),
  locked: z.boolean(),
  actor: z.string().refine((v) => isAddress(v), 'Expected EVM address').nullable(),
  blockNumber: z.number().int().nonnegative(),
  blockTimestamp: z.number().int().nonnegative(),
  txHash: z.string().min(1),
  logIndex: z.number().int().nonnegative(),
});
export type WsPredictCheckpointData = z.infer<typeof WsPredictCheckpointDataSchema>;

export const WsPredictResolvedDataSchema = z.object({
  id: z.string().min(1),
  deployment: z.string().min(1).max(32),
  marketKey: z.string().min(1),
  marketId: z.string().regex(/^\d+$/),
  kind: PredictMarketKindSchema,
  outcome: PredictOutcomeSchema,
  yesPoolKntq: z.string().regex(/^\d+$/),
  noPoolKntq: z.string().regex(/^\d+$/),
  distributablePotKntq: z.string().regex(/^\d+$/),
  burnFeeKntq: z.string().regex(/^\d+$/),
  partnerFeeKntq: z.string().regex(/^\d+$/),
  resolvedBlock: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type WsPredictResolvedData = z.infer<typeof WsPredictResolvedDataSchema>;

export interface WsLike {
  readyState: number;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WsConstructor = new (url: string) => WsLike;

const WsBroadcastMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stats'),
    channel: z.literal('stats'),
    data: CanonicalStatsSchema,
  }),
  z.object({
    type: z.literal('arena'),
    channel: z.literal('arena'),
    data: ArenaLeaderboardSchema,
  }),
  z.object({
    type: z.literal('launch'),
    channel: z.literal('launches'),
    data: TokenSummarySchema,
  }),
  z.object({
    type: z.literal('swap'),
    channel: z.string().startsWith('token:'),
    data: z.union([TokenSwapItemSchema, z.record(z.unknown())]),
  }),
  z.object({
    type: z.literal('trade'),
    channel: z.literal('trades'),
    data: WsTradeDataSchema,
  }),
  z.object({
    type: z.literal('dividend'),
    channel: z.union([z.literal('dividend'), z.string().startsWith('token:')]),
    data: WsDividendDataSchema,
  }),
  z.object({
    type: z.literal('claim'),
    channel: z.union([z.literal('claim'), z.string().startsWith('token:')]),
    data: WsClaimDataSchema,
  }),
  z.object({
    type: z.literal('predict_bet'),
    channel: z.union([z.literal('predict'), z.string().startsWith('predict:')]),
    data: WsPredictBetDataSchema,
  }),
  z.object({
    type: z.literal('predict_checkpoint'),
    channel: z.union([z.literal('predict'), z.string().startsWith('predict:')]),
    data: WsPredictCheckpointDataSchema,
  }),
  z.object({
    type: z.literal('predict_resolved'),
    channel: z.union([z.literal('predict'), z.string().startsWith('predict:')]),
    data: WsPredictResolvedDataSchema,
  }),
  z.object({
    type: z.literal('vault_trade'),
    channel: z.union([z.literal('vaults'), z.string().startsWith('vault:')]),
    data: alphaVaultWsEventSchema,
  }),
  z.object({
    type: z.literal('vault_settled'),
    channel: z.union([z.literal('vaults'), z.string().startsWith('vault:')]),
    data: alphaVaultWsEventSchema,
  }),
  z.object({
    type: z.literal('vault_paused'),
    channel: z.union([z.literal('vaults'), z.string().startsWith('vault:')]),
    data: alphaVaultWsEventSchema,
  }),
]);

export type WsServerMessage = z.infer<typeof WsBroadcastMessageSchema>;
export type WsChannelListener = (message: WsServerMessage) => void;

export interface PourWsClientOptions {
  readonly WebSocketImpl?: WsConstructor;
  readonly onStatusChange?: (status: WsConnectionStatus) => void;
  readonly onDataReceived?: (timestampMs: number) => void;
}

/** Validates and checksum-normalizes a WebSocket channel matching `services/api` `WsChannelSchema`. */
export function normalizeWsChannel(raw: string): WsChannel {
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
  if (raw.startsWith('token:')) {
    const rawAddr = raw.slice('token:'.length);
    if (isAddress(rawAddr)) {
      return `token:${getAddress(rawAddr)}`;
    }
  }
  if (raw.startsWith('vault:')) {
    const rawAddr = raw.slice('vault:'.length);
    if (isAddress(rawAddr)) {
      return `vault:${getAddress(rawAddr)}`;
    }
  }
  if (/^predict:(?:\d{1,30}|[a-z0-9][a-z0-9-]{0,31}:\d{1,30})$/.test(raw)) {
    return raw as `predict:${string}`;
  }
  throw new RangeError(`Unsupported WebSocket channel: "${raw}"`);
}

/** Reconnecting WebSocket client with bounded backoff (1s -> 15s) and channel ref-counting. */
export class PourWsClient {
  private readonly wsCtor: WsConstructor | null;
  private readonly onStatusChange?: (status: WsConnectionStatus) => void;
  private readonly onDataReceived?: (timestampMs: number) => void;
  private readonly listeners = new Map<WsChannel, Set<WsChannelListener>>();
  private socket: WsLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private closed = false;

  constructor(
    private readonly url: string,
    options: PourWsClientOptions = {},
  ) {
    const defaultCtor =
      typeof WebSocket !== 'undefined' ? (WebSocket as unknown as WsConstructor) : null;
    this.wsCtor = options.WebSocketImpl ?? defaultCtor;
    this.onStatusChange = options.onStatusChange;
    this.onDataReceived = options.onDataReceived;
  }

  subscribe(channelInput: string, listener: WsChannelListener): () => void {
    const channel = normalizeWsChannel(channelInput);
    if (this.closed) {
      return () => {};
    }

    let channelSet = this.listeners.get(channel);
    const isFirstSubscriber = !channelSet || channelSet.size === 0;
    if (!channelSet) {
      channelSet = new Set<WsChannelListener>();
      this.listeners.set(channel, channelSet);
    }
    channelSet.add(listener);

    if (isFirstSubscriber) {
      if (this.socket && this.socket.readyState === WS_OPEN_STATE) {
        this.sendCommand({ type: 'subscribe', channel });
      } else {
        this.ensureConnected();
      }
    }

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      const activeSet = this.listeners.get(channel);
      if (!activeSet) return;
      activeSet.delete(listener);
      if (activeSet.size === 0) {
        this.listeners.delete(channel);
        if (this.socket && this.socket.readyState === WS_OPEN_STATE && !this.closed) {
          this.sendCommand({ type: 'unsubscribe', channel });
        }
      }
    };
  }

  close(): void {
    this.closed = true;
    this.clearHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.listeners.clear();
    if (this.socket) {
      const active = this.socket;
      this.socket = null;
      active.onopen = null;
      active.onmessage = null;
      active.onclose = null;
      active.onerror = null;
      try {
        active.close(1000, 'Client closed');
      } catch {
        // Ignore close errors on already-terminated sockets
      }
    }
    this.onStatusChange?.('closed');
  }

  private ensureConnected(): void {
    if (this.closed || this.socket || this.reconnectTimer !== null || !this.wsCtor) {
      return;
    }

    this.onStatusChange?.(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');
    const sock = new this.wsCtor(this.url);
    this.socket = sock;

    sock.onopen = () => {
      if (this.closed || this.socket !== sock) return;
      this.reconnectAttempt = 0;
      this.onStatusChange?.('connected');
      this.startHeartbeat(sock);
      for (const [channel, subs] of this.listeners.entries()) {
        if (subs.size > 0) {
          this.sendCommand({ type: 'subscribe', channel });
        }
      }
    };

    sock.onmessage = (event: MessageEvent) => {
      if (this.closed || typeof event.data !== 'string') return;
      this.clearPongTimer();
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = WsBroadcastMessageSchema.safeParse(rawJson);
      if (!parsed.success) return;

      this.onDataReceived?.(Date.now());

      let channelKey: WsChannel;
      try {
        channelKey = normalizeWsChannel(parsed.data.channel);
      } catch {
        return;
      }
      const subs = this.listeners.get(channelKey);
      if (!subs || subs.size === 0) return;

      const msg: WsServerMessage =
        parsed.data.type === 'swap' ||
        parsed.data.type === 'dividend' ||
        parsed.data.type === 'claim' ||
        parsed.data.type === 'predict_bet' ||
        parsed.data.type === 'predict_checkpoint' ||
        parsed.data.type === 'predict_resolved' ||
        parsed.data.type === 'vault_trade' ||
        parsed.data.type === 'vault_settled' ||
        parsed.data.type === 'vault_paused'
          ? { ...parsed.data, channel: channelKey }
          : parsed.data;

      for (const listener of [...subs]) {
        listener(msg);
      }
    };

    sock.onclose = () => {
      this.clearHeartbeat();
      if (this.socket === sock) {
        this.socket = null;
      }
      if (this.closed) return;
      this.scheduleReconnect();
    };

    sock.onerror = () => {
      // Transport errors trigger onclose in browsers; let onclose drive bounded backoff.
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null || this.listeners.size === 0) {
      return;
    }
    const delayMs = Math.min(WS_MAX_BACKOFF_MS, WS_MIN_BACKOFF_MS * 2 ** this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.onStatusChange?.('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.ensureConnected();
    }, delayMs);
  }

  private startHeartbeat(sock: WsLike): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.closed || this.socket !== sock || sock.readyState !== WS_OPEN_STATE) {
        return;
      }
      try {
        sock.send(JSON.stringify({ type: 'ping' }));
      } catch {
        return;
      }
      this.clearPongTimer();
      this.pongTimer = setTimeout(() => {
        if (this.socket === sock && !this.closed) {
          try {
            sock.close(4000, 'Heartbeat timeout');
          } catch {
            // Ignore close errors
          }
        }
      }, WS_PONG_TIMEOUT_MS);
    }, WS_HEARTBEAT_INTERVAL_MS);
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearHeartbeat(): void {
    this.clearPongTimer();
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendCommand(payload: { type: 'subscribe' | 'unsubscribe'; channel: WsChannel }): void {
    if (!this.socket || this.socket.readyState !== WS_OPEN_STATE) {
      return;
    }
    try {
      this.socket.send(JSON.stringify(payload));
    } catch {
      // Ignore send failure on closing sockets
    }
  }
}
