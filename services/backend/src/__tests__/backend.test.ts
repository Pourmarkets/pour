import type { ApiServiceHandle } from '@pour/api';
import type { IndexerServiceHandle } from '@pour/indexer';
import type { IndexerDbHandle } from '@pour/indexer/db';
import type { KeeperServiceHandle } from '@pour/keeper';
import type { PublicClient } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import {
  createSharedRpcClientCache,
  parseBackendToggles,
  startBackendService,
} from '../index.js';

function createFakeDb(order: string[]): IndexerDbHandle {
  return {
    db: {} as IndexerDbHandle['db'],
    sql: {} as IndexerDbHandle['sql'],
    close() { return new Promise((resolve) => { resolve((() => {
      order.push('db');
    })()); }); },
  };
}

describe('parseBackendToggles', () => {
  it('defaults all three toggles to true and parses explicit false/true values', () => {
    expect(parseBackendToggles({})).toEqual({
      runApi: true,
      runIndexer: true,
      runKeeper: true,
    });

    expect(
      parseBackendToggles({
        BACKEND_RUN_API: 'true',
        BACKEND_RUN_INDEXER: 'false',
        BACKEND_RUN_KEEPER: '0',
      }),
    ).toEqual({
      runApi: true,
      runIndexer: false,
      runKeeper: false,
    });
  });

  it('rejects malformed toggle values', () => {
    expect(() => parseBackendToggles({ BACKEND_RUN_KEEPER: 'maybe' })).toThrow(
      /BACKEND_RUN_KEEPER/i,
    );
  });
});

describe('startBackendService', () => {
  const baseEnv: NodeJS.ProcessEnv = {
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    CHAIN_ID: '99901',
    RPC_URL: 'https://rpc.example.invalid/v1/key',
  };

  it('rejects starting when all three toggles are false', async () => {
    await expect(
      startBackendService({
        ...baseEnv,
        BACKEND_RUN_API: 'false',
        BACKEND_RUN_INDEXER: 'false',
        BACKEND_RUN_KEEPER: 'false',
      }),
    ).rejects.toThrow(/at least one/i);
  });

  it('starts only enabled components, shares one DB pool and one viem client, and shuts down in strict order (keeper -> indexer -> api -> db)', async () => {
    const shutdownOrder: string[] = [];
    const sharedDb = createFakeDb(shutdownOrder);
    const sharedClient = {
      chain: { id: 99901 },
      getChainId: vi.fn(() => Promise.resolve(99901)),
    } as unknown as PublicClient;

    const createDb = vi.fn(() => sharedDb);
    const rpcCache = createSharedRpcClientCache(() => sharedClient);
    const startApi = vi.fn((_env, opts) => {
      expect(opts.dbHandle).toBe(sharedDb);
      expect(opts.publicClient).toBe(sharedClient);
      return Promise.resolve({
        shutdown: () => {
          shutdownOrder.push('api');
          return Promise.resolve();
        },
      } as unknown as ApiServiceHandle);
    });
    const startIndexer = vi.fn((_env, opts) => {
      expect(opts.dbHandle).toBe(sharedDb);
      expect(opts.publicClient).toBe(sharedClient);
      return Promise.resolve({
        shutdown: () => {
          shutdownOrder.push('indexer');
          return Promise.resolve();
        },
      } as unknown as IndexerServiceHandle);
    });
    const startKeeper = vi.fn((_env, opts) => {
      expect(opts.dbHandle).toBe(sharedDb);
      expect(opts.publicClient).toBe(sharedClient);
      return {
        shutdown: () => {
          shutdownOrder.push('keeper');
          return Promise.resolve();
        },
      } as unknown as KeeperServiceHandle;
    });

    const handle = await startBackendService(baseEnv, {
      createDb,
      rpcCache,
      startApi,
      startIndexer,
      startKeeper,
    });

    expect(createDb).toHaveBeenCalledTimes(1);
    expect(rpcCache.size).toBe(1);
    expect(startApi).toHaveBeenCalledTimes(1);
    expect(startIndexer).toHaveBeenCalledTimes(1);
    expect(startKeeper).toHaveBeenCalledTimes(1);

    await handle.shutdown();
    // Idempotent second call must not repeat shutdown steps
    await handle.shutdown();

    expect(shutdownOrder).toEqual(['keeper', 'indexer', 'api', 'db']);
  });

  it('respects individual toggles (api-only mode skips indexer and keeper)', async () => {
    const shutdownOrder: string[] = [];
    const startApi = vi.fn(() => Promise.resolve(({
      shutdown: () => {
        shutdownOrder.push('api');
        return Promise.resolve();
      },
    }) as unknown as ApiServiceHandle));
    const startIndexer = vi.fn();
    const startKeeper = vi.fn();

    const handle = await startBackendService(
      {
        ...baseEnv,
        BACKEND_RUN_API: 'true',
        BACKEND_RUN_INDEXER: 'false',
        BACKEND_RUN_KEEPER: 'false',
      },
      {
        createDb: () => createFakeDb(shutdownOrder),
        rpcCache: createSharedRpcClientCache(
          () => ({ getChainId: vi.fn(() => Promise.resolve(99901)) }) as unknown as PublicClient,
        ),
        startApi,
        startIndexer,
        startKeeper,
      },
    );

    expect(startApi).toHaveBeenCalledTimes(1);
    expect(startIndexer).not.toHaveBeenCalled();
    expect(startKeeper).not.toHaveBeenCalled();
    expect(handle.api).not.toBeNull();
    expect(handle.indexer).toBeNull();
    expect(handle.keeper).toBeNull();

    await handle.shutdown();
    expect(shutdownOrder).toEqual(['api', 'db']);
  });

  it('tears down already-started services and closes shared DB when a later component fails during startup', async () => {
    const shutdownOrder: string[] = [];
    const startApi = vi.fn(() => Promise.resolve(({
      shutdown: () => {
        shutdownOrder.push('api');
        return Promise.resolve();
      },
    }) as unknown as ApiServiceHandle));
    const startIndexer = vi.fn(() => Promise.resolve(({
      shutdown: () => {
        shutdownOrder.push('indexer');
        return Promise.resolve();
      },
    }) as unknown as IndexerServiceHandle));
    const startKeeper = vi.fn(() => {
      throw new Error('keeper boom');
    });

    await expect(
      startBackendService(baseEnv, {
        createDb: () => createFakeDb(shutdownOrder),
        rpcCache: createSharedRpcClientCache(
          () => ({ getChainId: vi.fn(() => Promise.resolve(99901)) }) as unknown as PublicClient,
        ),
        startApi,
        startIndexer,
        startKeeper,
      }),
    ).rejects.toThrow('keeper boom');

    expect(shutdownOrder).toEqual(['indexer', 'api', 'db']);
  });

  it('rejects startup and closes shared DB when RPC eth_chainId does not match expected CHAIN_ID', async () => {
    const shutdownOrder: string[] = [];
    const startApi = vi.fn();

    await expect(
      startBackendService(baseEnv, {
        createDb: () => createFakeDb(shutdownOrder),
        rpcCache: createSharedRpcClientCache(
          () => ({ getChainId: vi.fn(() => Promise.resolve(1)) }) as unknown as PublicClient,
        ),
        startApi,
      }),
    ).rejects.toThrow(/chainId mismatch/i);

    expect(startApi).not.toHaveBeenCalled();
    expect(shutdownOrder).toEqual(['db']);
  });

  it('wires indexer onCtoSecurityEvent to Telegram ops alerts when configured', async () => {
    const shutdownOrder: string[] = [];
    let capturedOnCto: ((event: Record<string, unknown>) => Promise<void> | void) | undefined;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    try {
      const handle = await startBackendService(
        {
          ...baseEnv,
          BACKEND_RUN_API: 'false',
          BACKEND_RUN_INDEXER: 'true',
          BACKEND_RUN_KEEPER: 'false',
          TELEGRAM_OPS_BOT_TOKEN: 'bot-token-test',
          TELEGRAM_OPS_CHAT_ID: 'chat-id-test',
        },
        {
          createDb: () => createFakeDb(shutdownOrder),
          rpcCache: createSharedRpcClientCache(
            () => ({ getChainId: vi.fn(() => Promise.resolve(99901)) }) as unknown as PublicClient,
          ),
          startIndexer: vi.fn((_env, opts) => {
            capturedOnCto = opts.onCtoSecurityEvent as typeof capturedOnCto;
            return Promise.resolve({
              shutdown: () => {
                shutdownOrder.push('indexer');
                return Promise.resolve();
              },
            } as unknown as IndexerServiceHandle);
          }),
        },
      );

      expect(typeof capturedOnCto).toBe('function');
      await capturedOnCto?.({
        kind: 'CtoTakeoverProposed',
        poolId: `0x${'c'.repeat(64)}`,
        tokenAddress: '0x999999999999999999999999999999999999901d',
        previousCreator: '0x1111111111111111111111111111111111111111',
        proposedLead: '0x2222222222222222222222222222222222222222',
        executableAt: 1_790_800_000,
        proposedSplits: [{ account: '0x2222222222222222222222222222222222222222', bps: 10_000 }],
        txHash: `0x${'a'.repeat(64)}`,
        blockNumber: 42n,
        blockTimestamp: 1_790_627_200,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(String(url)).toContain('bot-token-test/sendMessage');
      const body = JSON.parse(String(init?.body)) as { chat_id: string; text: string };
      expect(body.chat_id).toBe('chat-id-test');
      expect(body.text).toContain('CtoTakeoverProposed');
      expect(body.text).toContain('0x999999999999999999999999999999999999901d');
      expect(body.text).toContain(`0x${'a'.repeat(64)}`);

      await handle.shutdown();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('falls back to TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID for CTO security alerts', async () => {
    const shutdownOrder: string[] = [];
    let capturedOnCto: ((event: Record<string, unknown>) => Promise<void> | void) | undefined;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    try {
      const handle = await startBackendService(
        {
          ...baseEnv,
          BACKEND_RUN_API: 'false',
          BACKEND_RUN_INDEXER: 'true',
          BACKEND_RUN_KEEPER: 'false',
          TELEGRAM_BOT_TOKEN: 'fallback-bot-token',
          TELEGRAM_CHAT_ID: 'fallback-chat-id',
        },
        {
          createDb: () => createFakeDb(shutdownOrder),
          rpcCache: createSharedRpcClientCache(
            () => ({ getChainId: vi.fn(() => Promise.resolve(99901)) }) as unknown as PublicClient,
          ),
          startIndexer: vi.fn((_env, opts) => {
            capturedOnCto = opts.onCtoSecurityEvent as typeof capturedOnCto;
            return Promise.resolve({
              shutdown: () => {
                shutdownOrder.push('indexer');
                return Promise.resolve();
              },
            } as unknown as IndexerServiceHandle);
          }),
        },
      );

      expect(typeof capturedOnCto).toBe('function');
      await capturedOnCto?.({
        kind: 'CtoTakeoverProposed',
        poolId: `0x${'d'.repeat(64)}`,
        tokenAddress: '0x999999999999999999999999999999999999901d',
        previousCreator: '0x1111111111111111111111111111111111111111',
        proposedLead: '0x2222222222222222222222222222222222222222',
        executableAt: 1_790_800_000,
        proposedSplits: [{ account: '0x2222222222222222222222222222222222222222', bps: 10_000 }],
        txHash: `0x${'b'.repeat(64)}`,
        blockNumber: 43n,
        blockTimestamp: 1_790_627_201,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0]!;
      expect(String(url)).toContain('fallback-bot-token/sendMessage');
      const body = JSON.parse(String(init?.body)) as { chat_id: string };
      expect(body.chat_id).toBe('fallback-chat-id');

      await handle.shutdown();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
