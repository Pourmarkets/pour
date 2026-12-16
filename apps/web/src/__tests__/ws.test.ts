import { getAddress } from 'viem';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPreviewStats, PREVIEW_TOKENS } from './fixtures/previewData';
import { PourWsClient, type WsLike, type WsServerMessage, normalizeWsChannel } from '@/lib/ws';

class MockBrowserSocket implements WsLike {
  static instances: MockBrowserSocket[] = [];
  readyState = 0; // CONNECTING
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;

  constructor(readonly url: string) {
    MockBrowserSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitDrop(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }
}

describe('PourWsClient', () => {
  beforeEach(() => {
    MockBrowserSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('normalizes token:<addr> channels and rejects unsupported channel strings', () => {
    const token = PREVIEW_TOKENS[0]!.address;
    expect(normalizeWsChannel('stats')).toBe('stats');
    expect(normalizeWsChannel('arena')).toBe('arena');
    expect(normalizeWsChannel('launches')).toBe('launches');
    expect(normalizeWsChannel('trades')).toBe('trades');
    expect(normalizeWsChannel(`token:${token.toLowerCase()}`)).toBe(`token:${getAddress(token)}`);
    expect(() => normalizeWsChannel('token:invalid')).toThrow();
    expect(() => normalizeWsChannel('unknown')).toThrow();
  });

  it('ref-counts subscriptions, dispatches validated messages, and unsubscribes on last listener removal', () => {
    const client = new PourWsClient('wss://api.pourmarkets.xyz/ws', {
      WebSocketImpl: MockBrowserSocket as unknown as typeof WebSocket,
    });
    const receivedA: WsServerMessage[] = [];
    const receivedB: WsServerMessage[] = [];

    const unsubA = client.subscribe('stats', (msg) => receivedA.push(msg));
    const unsubB = client.subscribe('stats', (msg) => receivedB.push(msg));

    const sock = MockBrowserSocket.instances[0]!;
    expect(sock.url).toBe('wss://api.pourmarkets.xyz/ws');
    sock.emitOpen();

    // Only a single subscribe frame sent despite two listeners
    expect(sock.sent).toEqual([{ type: 'subscribe', channel: 'stats' }]);

    const stats = getPreviewStats();
    sock.emitMessage({ type: 'stats', channel: 'stats', data: stats });
    // Malformed frame is ignored safely
    sock.emitMessage({ type: 'stats', channel: 'stats', data: { bad: true } });

    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(1);
    expect(receivedA[0]).toEqual({ type: 'stats', channel: 'stats', data: stats });

    // Removing first listener does not unsubscribe
    unsubA();
    expect(sock.sent).toHaveLength(1);

    // Removing last listener sends unsubscribe
    unsubB();
    expect(sock.sent).toEqual([
      { type: 'subscribe', channel: 'stats' },
      { type: 'unsubscribe', channel: 'stats' },
    ]);

    client.close();
    expect(sock.closed).toBe(true);
  });

  it('reconnects with bounded exponential backoff (1s -> 15s) and resubscribes active channels', () => {
    const client = new PourWsClient('wss://api.pourmarkets.xyz/ws', {
      WebSocketImpl: MockBrowserSocket as unknown as typeof WebSocket,
    });
    client.subscribe('arena', () => {});

    const sock1 = MockBrowserSocket.instances[0]!;
    sock1.emitOpen();
    expect(sock1.sent).toEqual([{ type: 'subscribe', channel: 'arena' }]);

    // Drop 1 -> schedules 1000ms reconnect
    sock1.emitDrop();
    vi.advanceTimersByTime(999);
    expect(MockBrowserSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(MockBrowserSocket.instances).toHaveLength(2);

    const sock2 = MockBrowserSocket.instances[1]!;
    sock2.emitDrop(); // Drop 2 -> 2000ms
    vi.advanceTimersByTime(2_000);
    expect(MockBrowserSocket.instances).toHaveLength(3);

    // Verify backoff caps cleanly at 15000ms after repeated drops
    for (let i = 0; i < 4; i += 1) {
      MockBrowserSocket.instances[MockBrowserSocket.instances.length - 1]!.emitDrop();
      vi.advanceTimersByTime(15_000);
    }
    const latest = MockBrowserSocket.instances[MockBrowserSocket.instances.length - 1]!;
    latest.emitOpen();
    expect(latest.sent).toEqual([{ type: 'subscribe', channel: 'arena' }]);

    // Close prevents any further reconnect timers
    client.close();
    const countBefore = MockBrowserSocket.instances.length;
    vi.advanceTimersByTime(30_000);
    expect(MockBrowserSocket.instances).toHaveLength(countBefore);
  });

  it('subscribes to global trades channel and dispatches validated trade frames', () => {
    const client = new PourWsClient('wss://api.pourmarkets.xyz/ws', {
      WebSocketImpl: MockBrowserSocket as unknown as typeof WebSocket,
    });
    const received: WsServerMessage[] = [];
    client.subscribe('trades', (msg) => received.push(msg));

    const sock = MockBrowserSocket.instances[0]!;
    sock.emitOpen();
    expect(sock.sent).toEqual([{ type: 'subscribe', channel: 'trades' }]);

    const tradePayload = {
      type: 'trade',
      channel: 'trades',
      data: {
        token: PREVIEW_TOKENS[0]!.address,
        isBuy: true,
        amountQuote: '5000000000000000000',
        priceQuote: '0.0002',
        priceUsd: '0.0051',
        volumeUsd: '125.00',
        blockTimestamp: 1_765_400_120,
        txHash: `0x${'cc'.repeat(32)}`,
      },
    };
    sock.emitMessage(tradePayload);
    // Reject malformed trade frame missing required fields
    sock.emitMessage({ type: 'trade', channel: 'trades', data: { token: 'invalid' } });

    expect(received).toEqual([tradePayload]);
    client.close();
  });
});
