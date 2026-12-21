import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { type Hex, type PublicClient, getAddress, zeroAddress } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { loadKeeperConfig } from '../config.js';
import { createViemKeeperGateway, createZeroQuoteProvider } from '../gateway.js';

const HOOK = getAddress('0x1111000000000000000000000000000000000001');
const REGISTRY = getAddress('0x1111000000000000000000000000000000000002');
const DIVIDEND_VAULT = getAddress('0x1111000000000000000000000000000000000003');
const FILLER = getAddress('0x1111000000000000000000000000000000000004');
const ARENA = getAddress('0x1111000000000000000000000000000000000005');
const BUYBACK_VAULT = getAddress('0x1111000000000000000000000000000000000006');
const ZAP = getAddress('0x1111000000000000000000000000000000000007');
const KEEPER_ADDR = getAddress('0x2222000000000000000000000000000000000001');
const TOKEN = getAddress('0x333300000000000000000000000000000000901d');

describe('Keeper gateway multicall separation, static caching, and per-tick memoization', () => {
  it('routes reads to readPublicClient, tx simulations to sendPublicClient, caches static configs, and memoizes per tick', async () => {
    const config = loadKeeperConfig({
      NODE_ENV: 'test',
      RPC_URL: 'https://rpc.elysium.kinetiq.xyz',
      KEEPER_ADDRESS: KEEPER_ADDR,
      DRY_RUN: 'true',
      LAUNCH_HOOK_ADDRESS: HOOK,
      ASSET_REGISTRY_ADDRESS: REGISTRY,
      HARD_ASSET_DIVIDEND_VAULT_ADDRESS: DIVIDEND_VAULT,
      HARD_ASSET_FILLER_ADDRESS: FILLER,
      DAILY_ARENA_ADDRESS: ARENA,
      POUR_BUYBACK_VAULT_ADDRESS: BUYBACK_VAULT,
      ZAP_ROUTER_ADDRESS: ZAP,
    });

    const readContract = vi.fn(({ functionName }: { functionName: string }) => {
      if (functionName === 'getAssetConfig') {
        return Promise.resolve({
          minConvertAmount: 50_000_000_000_000_000n,
          maxClipQuote: 1_000_000_000_000_000_000n,
          cooldownSeconds: 60n,
          maxImpactBps: 200n,
        });
      }
      if (functionName === 'getPairRoute') {
        return Promise.resolve({ venue: 2, maxClipQuote: 500_000_000_000_000_000n });
      }
      if (functionName === 'tokenStates') {
        return Promise.resolve([
          zeroAddress,
          ELYSIUM_ADDRESSES.KNTQ,
          0n,
          1_000n,
          200n,
          0n,
          0n,
          100n,
          50n,
          true,
        ]);
      }
      if (functionName === 'configLocked') return Promise.resolve(true);
      if (functionName === 'pourToken') return Promise.resolve(TOKEN);
      if (functionName === 'pourPoolId') return Promise.resolve(`0x${'ab'.repeat(32)}` as Hex);
      if (functionName === 'pourQuoteAsset') return Promise.resolve(ELYSIUM_ADDRESSES.KNTQ);
      if (functionName === 'whype') return Promise.resolve(ELYSIUM_ADDRESSES.WHYPE);
      if (functionName === 'pendingHype') return Promise.resolve(100n);
      if (functionName === 'maxClipHype') return Promise.resolve(1_000n);
      if (functionName === 'cooldownSeconds') return Promise.resolve(15n);
      if (functionName === 'lastBurnAt') return Promise.resolve(1_790_000_000n);
      return Promise.resolve(0n);
    });
    const getBalance = vi.fn(() => Promise.resolve(2_000_000_000_000_000_000n));
    const getBlock = vi.fn(() => Promise.resolve({ timestamp: 1_790_000_100n }));

    const readClient = {
      readContract,
      getBalance,
      getBlock,
      simulateContract: vi.fn(),
    } as unknown as PublicClient;
    const sendClient = {
      readContract: vi.fn(),
      simulateContract: vi.fn(),
    } as unknown as PublicClient;

    const bundle = createViemKeeperGateway(
      config,
      createZeroQuoteProvider(),
      undefined,
      readClient,
      undefined,
      { sendPublicClient: sendClient },
    );

    // Per-tick memoization: repeated reads within same tick collapse into 1 RPC call
    await Promise.all([bundle.getKeeperBalance(KEEPER_ADDR), bundle.getKeeperBalance(KEEPER_ADDR)]);
    await Promise.all([bundle.getChainTimestamp(), bundle.getChainTimestamp()]);
    await Promise.all([
      bundle.dividendGateway.getTokenState(TOKEN),
      bundle.dividendGateway.getTokenState(TOKEN),
    ]);
    expect(getBalance).toHaveBeenCalledTimes(1);
    expect(getBlock).toHaveBeenCalledTimes(1);
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'tokenStates')).toHaveLength(1);

    // Static caches: getAssetConfig, getPairRoute, and locked pourBuybackVault static fields survive beginTick()
    await bundle.dividendGateway.getQuoteAssetConfig(ELYSIUM_ADDRESSES.KNTQ);
    await bundle.dividendGateway.getPairRoute?.(zeroAddress, ELYSIUM_ADDRESSES.KNTQ);
    await bundle.buybackGateway.getVaultState();

    bundle.beginTick?.();

    // After beginTick(): dynamic reads refresh, static cached reads do NOT re-hit RPC
    await bundle.getKeeperBalance(KEEPER_ADDR);
    await bundle.dividendGateway.getTokenState(TOKEN);
    await bundle.dividendGateway.getQuoteAssetConfig(ELYSIUM_ADDRESSES.KNTQ);
    await bundle.dividendGateway.getPairRoute?.(zeroAddress, ELYSIUM_ADDRESSES.KNTQ);
    await bundle.buybackGateway.getVaultState();

    expect(getBalance).toHaveBeenCalledTimes(2);
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'tokenStates')).toHaveLength(2);
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'getAssetConfig')).toHaveLength(1);
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'getPairRoute')).toHaveLength(1);
    // Locked static fields read once, never re-read on tick 2
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'configLocked')).toHaveLength(1);
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'pourToken')).toHaveLength(1);
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'whype')).toHaveLength(1);
    // Dynamic buyback fields refreshed on tick 2
    expect(readContract.mock.calls.filter((c) => c[0].functionName === 'pendingHype')).toHaveLength(2);
    // sendClient was never used for readContract calls
    expect((sendClient as unknown as { readContract: ReturnType<typeof vi.fn> }).readContract).not.toHaveBeenCalled();
  });
});
