import { POUR_ALPHA_VAULT_ABI } from '@pour/shared';
import {
  type Address,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
  encodeFunctionData,
  getAddress,
  parseEther,
} from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AgentWebSocketLike, PourAlphaAgentClient } from '../index.js';

const VAULT_ADDR = getAddress('0xaaaa000000000000000000000000000000000001');
const MANAGER_ADDR = getAddress('0x1111000000000000000000000000000000000001');
const OPERATOR_ADDR = getAddress('0x2222000000000000000000000000000000000002');
const TOKEN_1 = getAddress('0x100000000000000000000000000000000000901d');
const TOKEN_9 = getAddress('0x900000000000000000000000000000000000901d');

function makeEightOpenTokens(): Address[] {
  return Array.from({ length: 8 }, (_, i) =>
    getAddress(`0x${(i + 1).toString(16)}00000000000000000000000000000000000901d`),
  );
}

interface MockVaultStateValues {
  manager?: Address;
  operator?: Address;
  isAiAgent?: boolean;
  operatorPaused?: boolean;
  tradingKntq?: bigint;
  totalOpenCostBasisKntq?: bigint;
  totalShares?: bigint;
  navPerShare?: bigint;
  highWaterMarkNavPerShare?: bigint;
  maxTokenWeightBps?: number;
  dailyDrawdownLimitBps?: number;
  minTokenAgeSec?: number;
  openPositions?: readonly Address[];
  positionCostBasis?: Record<string, bigint>;
}

function createMockClients(state: MockVaultStateValues = {}) {
  const multicall = vi.fn(() =>
    Promise.resolve([
      state.manager ?? MANAGER_ADDR,
      state.operator ?? OPERATOR_ADDR,
      state.isAiAgent ?? true,
      state.operatorPaused ?? false,
      state.tradingKntq ?? parseEther('800'),
      state.totalOpenCostBasisKntq ?? parseEther('200'),
      state.totalShares ?? parseEther('1000'),
      state.navPerShare ?? parseEther('1'),
      state.highWaterMarkNavPerShare ?? parseEther('1'),
      state.maxTokenWeightBps ?? 2500, // 25%
      state.dailyDrawdownLimitBps ?? 1500,
      state.minTokenAgeSec ?? 3600,
      state.openPositions ?? [TOKEN_1],
    ]),
  );

  const readContract = vi.fn(({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
    if (functionName === 'positionCostBasisKntq') {
      const token = String(args?.[0] ?? '').toLowerCase();
      return Promise.resolve(state.positionCostBasis?.[token] ?? 0n);
    }
    return Promise.resolve(0n);
  });

  const receipt = { status: 'success', transactionHash: `0x${'ab'.repeat(32)}` as Hex } as TransactionReceipt;
  const waitForTransactionReceipt = vi.fn(() => Promise.resolve(receipt));

  const publicClient = {
    multicall,
    readContract,
    waitForTransactionReceipt,
  } as unknown as PublicClient;

  const txHash = `0x${'ab'.repeat(32)}` as Hex;
  const writeContract = vi.fn(() => Promise.resolve(txHash));
  const walletClient = {
    account: { address: OPERATOR_ADDR },
    writeContract,
  } as unknown as WalletClient;

  return { publicClient, walletClient, multicall, readContract, writeContract, waitForTransactionReceipt, txHash };
}

class FakeWebSocket implements AgentWebSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  }
}

describe('PourAlphaAgentClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads all 13 vault state fields in a single multicall via getVaultState()', async () => {
    const { publicClient, walletClient, multicall } = createMockClients({
      tradingKntq: parseEther('750'),
      totalOpenCostBasisKntq: parseEther('250'),
      maxTokenWeightBps: 3000,
    });
    const client = new PourAlphaAgentClient({
      vaultAddress: VAULT_ADDR,
      rpcUrl: 'https://rpc.example.invalid',
      publicClient,
      walletClient,
    });

    const state = await client.getVaultState();
    expect(multicall).toHaveBeenCalledTimes(1);
    const callArg = (multicall.mock.calls[0] as unknown as [{ contracts: readonly { functionName: string }[] }])[0];
    expect(callArg.contracts).toHaveLength(13);
    expect(state).toEqual({
      manager: MANAGER_ADDR,
      operator: OPERATOR_ADDR,
      isAiAgent: true,
      operatorPaused: false,
      tradingKntq: parseEther('750'),
      totalOpenCostBasisKntq: parseEther('250'),
      totalShares: parseEther('1000'),
      navPerShare: parseEther('1'),
      highWaterMarkNavPerShare: parseEther('1'),
      maxTokenWeightBps: 3000,
      dailyDrawdownLimitBps: 1500,
      minTokenAgeSec: 3600,
      openPositions: [TOKEN_1],
    });
  });

  it('enforces operatorPaused, tradingKntq, MAX_OPEN_POSITIONS=8, and maxTokenWeightBps in canBuy()', async () => {
    // 1. Paused operator
    const pausedMocks = createMockClients({ operatorPaused: true });
    const pausedClient = new PourAlphaAgentClient({
      vaultAddress: VAULT_ADDR,
      rpcUrl: 'https://rpc.example.invalid',
      publicClient: pausedMocks.publicClient,
      walletClient: pausedMocks.walletClient,
    });
    expect(await pausedClient.canBuy(TOKEN_9, parseEther('10'))).toEqual({
      ok: false,
      reason: expect.stringContaining('paused'),
    });

    // 2. Insufficient tradingKntq
    const lowCashMocks = createMockClients({ tradingKntq: parseEther('50'), totalOpenCostBasisKntq: parseEther('950') });
    const lowCashClient = new PourAlphaAgentClient({
      vaultAddress: VAULT_ADDR,
      rpcUrl: 'https://rpc.example.invalid',
      publicClient: lowCashMocks.publicClient,
      walletClient: lowCashMocks.walletClient,
    });
    expect(await lowCashClient.canBuy(TOKEN_9, parseEther('51'))).toEqual({
      ok: false,
      reason: expect.stringContaining('tradingKntq'),
    });

    // 3. MAX_OPEN_POSITIONS = 8 blocks new 9th token, but allows adding to an already-open token
    const eightOpen = makeEightOpenTokens();
    const maxPosMocks = createMockClients({
      openPositions: eightOpen,
      tradingKntq: parseEther('800'),
      totalOpenCostBasisKntq: parseEther('200'),
      maxTokenWeightBps: 2500, // 25% of 1000 = 250
      positionCostBasis: { [TOKEN_1.toLowerCase()]: parseEther('100') },
    });
    const maxPosClient = new PourAlphaAgentClient({
      vaultAddress: VAULT_ADDR,
      rpcUrl: 'https://rpc.example.invalid',
      publicClient: maxPosMocks.publicClient,
      walletClient: maxPosMocks.walletClient,
    });
    expect(await maxPosClient.canBuy(TOKEN_9, parseEther('10'))).toEqual({
      ok: false,
      reason: expect.stringContaining('8'),
    });
    expect(await maxPosClient.canBuy(TOKEN_1, parseEther('150'))).toEqual({ ok: true });

    // 4. Exceeding maxTokenWeightBps on existing position (100 + 151 = 251 > 250)
    expect(await maxPosClient.canBuy(TOKEN_1, parseEther('151'))).toEqual({
      ok: false,
      reason: expect.stringContaining('weight'),
    });
  });

  it('rejects trade() locally when canBuy() fails and submits exact POUR_ALPHA_VAULT_ABI calldata when valid', async () => {
    const { publicClient, walletClient, writeContract, txHash } = createMockClients({
      tradingKntq: parseEther('800'),
      totalOpenCostBasisKntq: parseEther('200'),
      maxTokenWeightBps: 2500, // max 250 KNTQ per token
      openPositions: [],
    });
    const client = new PourAlphaAgentClient({
      vaultAddress: VAULT_ADDR,
      rpcUrl: 'https://rpc.example.invalid',
      publicClient,
      walletClient,
    });

    // Fails pre-flight guardrail locally (300 > 250 max weight) without calling writeContract
    await expect(
      client.trade({
        token: TOKEN_1,
        isBuy: true,
        amountIn: parseEther('300'),
        minOut: 1n,
      }),
    ).rejects.toThrow(/weight/i);
    expect(writeContract).not.toHaveBeenCalled();

    // Valid buy submits exact POUR_ALPHA_VAULT_ABI trade call
    const res = await client.trade({
      token: TOKEN_1,
      isBuy: true,
      amountIn: parseEther('200'),
      minOut: parseEther('500'),
      deadlineSeconds: 180,
    });
    expect(res.hash).toBe(txHash);
    expect(writeContract).toHaveBeenCalledTimes(1);
    const call = (writeContract.mock.calls[0] as unknown as [
      {
        address: Address;
        abi: typeof POUR_ALPHA_VAULT_ABI;
        functionName: string;
        args: readonly [Address, boolean, bigint, bigint, bigint];
      },
    ])[0];
    expect(call.address).toBe(VAULT_ADDR);
    expect(call.abi).toBe(POUR_ALPHA_VAULT_ABI);
    expect(call.functionName).toBe('trade');
    expect(call.args[0]).toBe(TOKEN_1);
    expect(call.args[1]).toBe(true);
    expect(call.args[2]).toBe(parseEther('200'));
    expect(call.args[3]).toBe(parseEther('500'));
    // Verify calldata encodes cleanly with POUR_ALPHA_VAULT_ABI
    const encoded = encodeFunctionData({
      abi: POUR_ALPHA_VAULT_ABI,
      functionName: 'trade',
      args: call.args,
    });
    expect(encoded.startsWith('0x')).toBe(true);

    const receipt = await res.waitForReceipt();
    expect(receipt.status).toBe('success');

    // Convenience helpers harvestDividends & settleEpoch
    await client.harvestDividends(TOKEN_1);
    await client.settleEpoch();
    expect(writeContract).toHaveBeenCalledTimes(3);
  });

  it('subscribes to WS channels using default /ws URL, dispatches parsed events, reconnects on drop or factory throw, and cleans up on unsubscribe', () => {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];
    let failFirstConnect = true;
    const { publicClient, walletClient } = createMockClients();
    const client = new PourAlphaAgentClient({
      vaultAddress: VAULT_ADDR,
      rpcUrl: 'https://rpc.example.invalid',
      publicClient,
      walletClient,
      webSocketFactory: (url) => {
        if (failFirstConnect) {
          failFirstConnect = false;
          throw new Error('transient WS constructor failure');
        }
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      reconnectBaseDelayMs: 100,
      reconnectMaxDelayMs: 400,
    });

    const events: unknown[] = [];
    const unsubscribe = client.subscribe(['vaults', `vault:${VAULT_ADDR}`], (ev) => {
      events.push(ev);
    });

    // Initial constructor threw synchronously -> reconnect scheduled cleanly
    expect(sockets).toHaveLength(0);
    vi.advanceTimersByTime(100);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://api.pourmarkets.xyz/ws');

    sockets[0]!.triggerOpen();
    expect(sockets[0]!.sent).toEqual([
      JSON.stringify({ type: 'subscribe', channel: 'vaults' }),
      JSON.stringify({ type: 'subscribe', channel: `vault:${VAULT_ADDR}` }),
    ]);

    sockets[0]!.triggerMessage({ type: 'vault_trade', channel: 'vaults', data: { token: TOKEN_1 } });
    expect(events).toEqual([{ type: 'vault_trade', channel: 'vaults', data: { token: TOKEN_1 } }]);

    // Unexpected disconnect triggers reconnect after backoff
    sockets[0]!.close();
    vi.advanceTimersByTime(100);
    expect(sockets).toHaveLength(2);
    sockets[1]!.triggerOpen();
    expect(sockets[1]!.sent).toHaveLength(2);

    // Explicit unsubscribe sends unsubscribe frames, closes socket, and prevents further reconnects
    unsubscribe();
    expect(sockets[1]!.closed).toBe(true);
    expect(sockets[1]!.sent).toContain(JSON.stringify({ type: 'unsubscribe', channel: 'vaults' }));
    vi.advanceTimersByTime(5_000);
    expect(sockets).toHaveLength(2);
  });
});
