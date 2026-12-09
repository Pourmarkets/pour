import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { getAddress } from 'viem';
import type { WebSocket } from 'ws';
import { MAX_WS_MESSAGE_BYTES, MAX_WS_SUBSCRIPTIONS_PER_CLIENT, createWsHub } from '../ws.js';

class MockWebSocket extends EventEmitter {
  readyState = 1; // OPEN
  readonly OPEN = 1;
  readonly sent: Array<Record<string, unknown>> = [];

  send(payload: string): void {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close');
  }
}

describe('WsHub unit protocol, caps & cleanup', () => {
  it('handles subscribe/unsubscribe, targeted token:<addr> isolation, and cleanup on close', () => {
    const hub = createWsHub();
    const sockA = new MockWebSocket();
    const sockB = new MockWebSocket();
    const tokenA = getAddress('0x100000000000000000000000000000000000901d');
    const tokenB = getAddress('0x200000000000000000000000000000000000901d');

    hub.handleSocket(sockA as unknown as WebSocket);
    hub.handleSocket(sockB as unknown as WebSocket);
    expect(hub.getClientCount()).toBe(2);

    sockA.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: `token:${tokenA.toLowerCase()}` })));
    sockB.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: `token:${tokenB}` })));
    sockA.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));

    expect(sockA.sent[0]).toEqual({ type: 'subscribed', channel: `token:${tokenA}` });
    expect(sockA.sent[1]).toMatchObject({ type: 'pong' });
    expect(hub.getChannelSubscriberCount(`token:${tokenA}`)).toBe(1);

    hub.broadcastTokenSwap(tokenA, { id: 'swap-1' });
    expect(sockA.sent.some((m) => m.type === 'swap')).toBe(true);
    expect(sockB.sent.some((m) => m.type === 'swap')).toBe(false);

    sockA.emit('message', Buffer.from(JSON.stringify({ type: 'unsubscribe', channel: `token:${tokenA}` })));
    expect(hub.getChannelSubscriberCount(`token:${tokenA}`)).toBe(0);

    sockA.close();
    sockB.close();
    expect(hub.getClientCount()).toBe(0);
    expect(hub.getChannelSubscriberCount(`token:${tokenB}`)).toBe(0);
  });

  it('rejects oversized messages (> 4096 bytes), invalid JSON/Zod payloads, and > 25 subscriptions', () => {
    const hub = createWsHub();
    const sock = new MockWebSocket();
    hub.handleSocket(sock as unknown as WebSocket);

    sock.emit('message', Buffer.alloc(MAX_WS_MESSAGE_BYTES + 1, 0x61));
    expect(sock.sent[0]).toMatchObject({ type: 'error', code: 'MESSAGE_TOO_LARGE' });

    sock.emit('message', Buffer.from('{bad-json'));
    expect(sock.sent[1]).toMatchObject({ type: 'error', code: 'INVALID_JSON' });

    sock.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: 'token:not-an-address' })));
    expect(sock.sent[2]).toMatchObject({ type: 'error', code: 'INVALID_MESSAGE' });

    for (let i = 1; i <= MAX_WS_SUBSCRIPTIONS_PER_CLIENT; i += 1) {
      const addr = getAddress(`0x${i.toString(16).padStart(36, '0')}901d`);
      sock.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: `token:${addr}` })));
    }
    sock.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: 'stats' })));
    const lastMsg = sock.sent[sock.sent.length - 1];
    expect(lastMsg).toMatchObject({ type: 'error', code: 'SUBSCRIPTION_LIMIT_EXCEEDED' });
  });
});
