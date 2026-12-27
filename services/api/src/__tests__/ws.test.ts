import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { getAddress } from 'viem';
import WebSocketClient, { type WebSocket } from 'ws';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import { InMemoryApiRepository } from '../store.js';
import {
  DEFAULT_MAX_WS_CLIENTS_PER_IP,
  MAX_WS_MESSAGE_BYTES,
  MAX_WS_SUBSCRIPTIONS_PER_CLIENT,
  createWsHub,
} from '../ws.js';

class MockWebSocket extends EventEmitter {
  readyState = 1; // OPEN
  readonly OPEN = 1;
  bufferedAmount = 0;
  closeCode: number | undefined;
  readonly sent: Array<Record<string, unknown>> = [];

  send(payload: string, cb?: (err?: Error) => void): void {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
    cb?.();
  }

  ping(): void {
    // no-op in mock
  }

  close(code?: number): void {
    this.closeCode = code;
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

  it('enforces maxClients cap, slow-consumer bufferedAmount disconnect, and inbound message rate limit', () => {
    const hub = createWsHub({
      maxClients: 1,
      maxBufferedBytes: 100,
      maxMessagesPerWindow: 2,
      messageWindowMs: 10_000,
      heartbeatIntervalMs: 0,
    });

    const sock1 = new MockWebSocket();
    const sock2 = new MockWebSocket();
    hub.handleSocket(sock1 as unknown as WebSocket);
    hub.handleSocket(sock2 as unknown as WebSocket);

    expect(hub.getClientCount()).toBe(1);
    expect(sock2.closeCode).toBe(1013);
    expect(sock2.sent[0]).toMatchObject({ type: 'error', code: 'SERVER_BUSY' });

    // Inbound message flood triggers RATE_LIMIT_EXCEEDED
    sock1.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: 'stats' })));
    sock1.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    sock1.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    expect(sock1.sent[sock1.sent.length - 1]).toMatchObject({ type: 'error', code: 'RATE_LIMIT_EXCEEDED' });

    // Slow consumer backpressure disconnects with 1008
    sock1.bufferedAmount = 200;
    hub.broadcastStats({
      dailyPotUsd: '0',
      dailyPotHype: '0',
      totalUnclaimedXUsd: '0',
      totalDividendsPaidUsd: '0',
      totalPourBurned: '0',
      totalLaunches: 0,
      totalVolume24hUsd: '0',
      freshnessState: 'live',
      indexedBlock: 1,
    });
    expect(sock1.closeCode).toBe(1008);
    expect(hub.getClientCount()).toBe(0);
  });

  it('enforces per-IP connection cap, global token:* channel cap, and negative-cached tokenExists check', async () => {
    const tokenExists = vi.fn((addr: string) => Promise.resolve(addr.toLowerCase().endsWith('0001901d')));
    const hub = createWsHub({
      maxClientsPerIp: 2,
      maxTokenChannels: 1,
      tokenExists,
      heartbeatIntervalMs: 0,
    });

    // Per-IP cap
    const ip1a = new MockWebSocket();
    const ip1b = new MockWebSocket();
    const ip1c = new MockWebSocket();
    const ip2a = new MockWebSocket();
    hub.handleSocket(ip1a as unknown as WebSocket, '198.51.100.1');
    hub.handleSocket(ip1b as unknown as WebSocket, '198.51.100.1');
    hub.handleSocket(ip1c as unknown as WebSocket, '198.51.100.1');
    hub.handleSocket(ip2a as unknown as WebSocket, '198.51.100.2');
    expect(ip1c.closeCode).toBe(1008);
    expect(ip1c.sent[0]).toMatchObject({ type: 'error', code: 'IP_CONNECTION_LIMIT' });
    expect(hub.getClientCount()).toBe(3);
    expect(DEFAULT_MAX_WS_CLIENTS_PER_IP).toBe(10);

    // Nonexistent token rejected and negative-cached (repo only queried ONCE!)
    const missingToken = getAddress('0x999900000000000000000000000000000000901d');
    ip1a.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: `token:${missingToken}` })));
    await new Promise((r) => setTimeout(r, 10));
    expect(ip1a.sent[0]).toMatchObject({ type: 'error', code: 'TOKEN_NOT_FOUND' });

    ip1b.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: `token:${missingToken}` })));
    expect(ip1b.sent[0]).toMatchObject({ type: 'error', code: 'TOKEN_NOT_FOUND' });
    expect(tokenExists).toHaveBeenCalledTimes(1);

    // Existing token subscribes and counts against global token:* channel cap (maxTokenChannels = 1)
    const validToken = getAddress('0x000000000000000000000000000000000001901d');
    const secondToken = getAddress('0x000000000000000000000000000000000002901d');
    ip1a.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: `token:${validToken}` })));
    await new Promise((r) => setTimeout(r, 10));
    expect(ip1a.sent[1]).toEqual({ type: 'subscribed', channel: `token:${validToken}` });

    ip2a.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: `token:${secondToken}` })));
    expect(ip2a.sent[0]).toMatchObject({ type: 'error', code: 'GLOBAL_CHANNEL_LIMIT_EXCEEDED' });
  });
});

function connectWs(url: string, headers?: Record<string, string>): Promise<WebSocketClient> {
  return new Promise((resolve, reject) => {
    const client = new WebSocketClient(url, { headers });
    client.once('open', () => resolve(client));
    client.once('error', reject);
  });
}

function nextWsJson(client: WebSocketClient): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    client.once('message', (data) => {
      try {
        resolve(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
  });
}

describe('Live Fastify /ws WebSocket server integration', () => {
  it('routes live broadcasts with targeted token:<addr> isolation and enforces payload/subscription bounds', async () => {
    const config = loadApiConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository();
    const tokenA = getAddress('0x100000000000000000000000000000000000901d');
    const tokenB = getAddress('0x200000000000000000000000000000000000901d');
    repo.seedToken({ address: tokenA, poolId: `0x${'01'.repeat(32)}`, name: 'Alpha', symbol: 'ALPH' });
    repo.seedToken({ address: tokenB, poolId: `0x${'02'.repeat(32)}`, name: 'Beta', symbol: 'BETA' });
    const { app, wsHub } = buildApiApp({ config, repo });

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = address.replace(/^http/, 'ws') + '/ws';

    const clientA = await connectWs(wsUrl);
    const clientB = await connectWs(wsUrl);

    const subAckA = nextWsJson(clientA);
    clientA.send(JSON.stringify({ type: 'subscribe', channel: `token:${tokenA}` }));
    expect(await subAckA).toEqual({ type: 'subscribed', channel: `token:${tokenA}` });

    const subAckB = nextWsJson(clientB);
    clientB.send(JSON.stringify({ type: 'subscribe', channel: `token:${tokenB}` }));
    expect(await subAckB).toEqual({ type: 'subscribed', channel: `token:${tokenB}` });

    // Broadcast swap for tokenA: only clientA receives it
    const receivedByB: Array<Record<string, unknown>> = [];
    clientB.on('message', (d) => receivedByB.push(JSON.parse(d.toString('utf8')) as Record<string, unknown>));

    const swapPromiseA = nextWsJson(clientA);
    wsHub.broadcastTokenSwap(tokenA, { id: 'live-swap-1' });
    expect(await swapPromiseA).toEqual({
      type: 'swap',
      channel: `token:${tokenA}`,
      data: { id: 'live-swap-1' },
    });

    // Oversized message (> 4096 bytes) closes socket at transport layer with 1009 Message Too Big
    const closeCodePromise = new Promise<number>((resolve) => {
      clientA.once('close', (code) => resolve(code));
    });
    clientA.send('x'.repeat(MAX_WS_MESSAGE_BYTES + 1));
    expect(await closeCodePromise).toBe(1009);
    expect(receivedByB).toHaveLength(0);

    clientB.close();
    await new Promise((r) => setTimeout(r, 30));
    expect(wsHub.getClientCount()).toBe(0);

    await app.close();
  });

  it('rejects missing or disallowed Origin headers on /ws upgrade in production', async () => {
    const config = loadApiConfig({
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      RPC_URL: 'https://rpc.keyed.provider.invalid/v1/abc123',
      CORS_ORIGINS: 'https://pourmarkets.xyz',
      LAUNCH_FACTORY_ADDRESS: '0x1111111111111111111111111111111111111111',
      LAUNCH_HOOK_ADDRESS: '0x5555555555555555555555555555555555555555',
      SOCIAL_FEE_VAULT_ADDRESS: '0x2222222222222222222222222222222222222222',
      MEME_TOKEN_IMPL_ADDRESS: '0x3333333333333333333333333333333333333333',
    });
    const repo = new InMemoryApiRepository();
    const { app } = buildApiApp({ config, repo });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = address.replace(/^http/, 'ws') + '/ws';

    await expect(connectWs(wsUrl)).rejects.toThrow(/403/);
    await expect(connectWs(wsUrl, { origin: 'https://evil.invalid' })).rejects.toThrow(/403/);

    const okClient = await connectWs(wsUrl, { origin: 'https://pourmarkets.xyz' });
    okClient.close();
    await new Promise((r) => setTimeout(r, 30));
    await app.close();
  });

  it('supports global trades channel subscription and broadcasts compact trade envelopes under 4096 bytes', async () => {
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository();
    const { app, wsHub } = buildApiApp({ config, repo });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = address.replace(/^http/, 'ws') + '/ws';

    const client = await connectWs(wsUrl);
    const subAck = nextWsJson(client);
    client.send(JSON.stringify({ type: 'subscribe', channel: 'trades' }));
    expect(await subAck).toEqual({ type: 'subscribed', channel: 'trades' });

    const tokenAddr = getAddress('0x000000000000000000000000000000000001901d');
    const tradePromise = nextWsJson(client);
    wsHub.broadcastTrade(tokenAddr, {
      isBuy: true,
      amountQuote: '12000000000000000000',
      priceQuote: '0.00019',
      priceUsd: '0.00491',
      volumeUsd: '300.00',
      blockTimestamp: 1_765_400_120,
      txHash: `0x${'ab'.repeat(32)}`,
    });

    const received = await tradePromise;
    expect(received).toEqual({
      type: 'trade',
      channel: 'trades',
      data: {
        token: tokenAddr,
        isBuy: true,
        amountQuote: '12000000000000000000',
        priceQuote: '0.00019',
        priceUsd: '0.00491',
        volumeUsd: '300.00',
        blockTimestamp: 1_765_400_120,
        txHash: `0x${'ab'.repeat(32)}`,
      },
    });
    expect(Buffer.byteLength(JSON.stringify(received), 'utf8')).toBeLessThan(MAX_WS_MESSAGE_BYTES);

    client.close();
    await new Promise((r) => setTimeout(r, 30));
    await app.close();
  });

  it('supports dividend and claim WS topics and serves filtered claims via GET /v1/claims', async () => {
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    });
    const repo = new InMemoryApiRepository();
    const tokenAddr = getAddress('0x000000000000000000000000000000000001901d');
    const holder = getAddress('0x3333333333333333333333333333333333333333');
    const usdc = getAddress('0x4444444444444444444444444444444444444444');
    repo.seedToken({ address: tokenAddr, poolId: `0x${'01'.repeat(32)}`, name: 'Alpha', symbol: 'ALPH' });
    repo.claimEvents.push({
      id: 'claim-1',
      kind: 'dividend',
      account: holder,
      token: tokenAddr,
      asset: usdc,
      amount: '12500000',
      blockNumber: 55,
      blockTimestamp: 1_765_400_500,
      txHash: `0x${'cd'.repeat(32)}`,
    });

    const { app, wsHub } = buildApiApp({ config, repo });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsUrl = address.replace(/^http/, 'ws') + '/ws';

    const client = await connectWs(wsUrl);
    const ackDiv = nextWsJson(client);
    client.send(JSON.stringify({ type: 'subscribe', channel: 'dividend' }));
    expect(await ackDiv).toEqual({ type: 'subscribed', channel: 'dividend' });

    const ackClaim = nextWsJson(client);
    client.send(JSON.stringify({ type: 'subscribe', channel: 'claim' }));
    expect(await ackClaim).toEqual({ type: 'subscribed', channel: 'claim' });

    const divPromise = nextWsJson(client);
    wsHub.broadcastDividend({
      id: 'div-99',
      token: tokenAddr,
      blockNumber: 54,
      blockTimestamp: 1_765_400_400,
      quoteAsset: getAddress('0x0000000000000000000000000000000000000000'),
      rewardAsset: usdc,
      quoteSpent: '1000000000000000000',
      rewardReceived: '64000000',
      amountUsd: '64.00',
      viaFiller: false,
      isEmergency: false,
      txHash: `0x${'de'.repeat(32)}`,
    });
    const divMsg = await divPromise;
    expect(divMsg).toMatchObject({
      type: 'dividend',
      channel: 'dividend',
      data: { id: 'div-99', token: tokenAddr, rewardAsset: usdc, rewardReceived: '64000000' },
    });

    const claimPromise = nextWsJson(client);
    wsHub.broadcastClaim({
      id: 'claim-1',
      kind: 'dividend',
      account: holder,
      token: tokenAddr,
      asset: usdc,
      amount: '12500000',
      blockNumber: 55,
      blockTimestamp: 1_765_400_500,
      txHash: `0x${'cd'.repeat(32)}`,
    });
    const claimMsg = await claimPromise;
    expect(claimMsg).toMatchObject({
      type: 'claim',
      channel: 'claim',
      data: { id: 'claim-1', kind: 'dividend', account: holder, token: tokenAddr, amount: '12500000' },
    });

    const claimsRes = await fetch(`${address}/v1/claims?account=${holder}`);
    expect(claimsRes.status).toBe(200);
    const claimsBody = (await claimsRes.json()) as { items: Array<{ id: string; amount: string }> };
    expect(claimsBody.items).toHaveLength(1);
    expect(claimsBody.items[0]).toMatchObject({ id: 'claim-1', amount: '12500000' });

    client.close();
    await new Promise((r) => setTimeout(r, 30));
    await app.close();
  });

  it('closes WebSocket with 1008 after 3 consecutive rate-limit violations and does not refresh clientAlive on rejected frames', async () => {
    const hub = createWsHub({
      maxMessagesPerWindow: 1,
      messageWindowMs: 10_000,
      heartbeatIntervalMs: 0,
    });
    const sock = new MockWebSocket();
    hub.handleSocket(sock as unknown as WebSocket);

    // 1st message allowed
    sock.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    expect(sock.sent[0]).toMatchObject({ type: 'pong' });
    expect(sock.closeCode).toBeUndefined();

    // 1st and 2nd rate-limit violations send error without closing yet
    sock.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    sock.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    expect(sock.closeCode).toBeUndefined();
    expect(hub.getClientCount()).toBe(1);

    // 3rd consecutive rate-limit violation closes socket with 1008 and removes client
    sock.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    expect(sock.closeCode).toBe(1008);
    expect(hub.getClientCount()).toBe(0);

    // Rejected frames (invalid JSON / malformed command) must NOT keep a dead client alive past heartbeat
    vi.useFakeTimers();
    try {
      const hbHub = createWsHub({
        heartbeatIntervalMs: 1_000,
        maxMessagesPerWindow: 30,
      });
      const deadSock = new MockWebSocket();
      hbHub.handleSocket(deadSock as unknown as WebSocket);

      // Tick 1: heartbeat sets clientAlive = false and pings
      await vi.advanceTimersByTimeAsync(1_000);
      expect(deadSock.closeCode).toBeUndefined();

      // Client sends rejected garbage frames (must NOT flip clientAlive back to true)
      deadSock.emit('message', Buffer.from('{bad-json'));
      deadSock.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', channel: 'invalid' })));

      // Tick 2: heartbeat closes socket with 1001 Heartbeat timeout
      await vi.advanceTimersByTimeAsync(1_000);
      expect(deadSock.closeCode).toBe(1001);
      expect(hbHub.getClientCount()).toBe(0);
      hbHub.closeAll();
    } finally {
      vi.useRealTimers();
    }
  });
});
