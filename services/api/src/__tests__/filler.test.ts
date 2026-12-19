import { ELYSIUM_ADDRESSES, FILLER_ASSET_SPECS, MULTICALL3_ABI } from '@pour/shared';
import {
  type Address,
  type Hex,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  getAddress,
} from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { buildApiApp } from '../app.js';
import { loadApiConfig } from '../config.js';
import {
  type FillerAssetOnChainSnapshot,
  type FillerOnChainReader,
  createViemFillerOnChainReader,
} from '../routes/filler.js';
import { InMemoryApiRepository } from '../store.js';

describe('GET /v1/filler/status', () => {
  it('returns per-asset stock coverage, low-stock flags, and live rate freshness', async () => {
    const now = 1_750_005_000;
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      HARD_ASSET_FILLER_ADDRESS: '0x1111111111111111111111111111111111111111',
      FILLER_LOW_STOCK_DAYS: '3',
    });

    const repo = new InMemoryApiRepository({ now: () => now });
    // Seed 7-day fill volume of 700_000 satoshis (100_000/day) for UBTC
    repo.fillerFills.push(
      { rewardAsset: ELYSIUM_ADDRESSES.UBTC, rewardOut: 400_000n, blockTimestamp: now - 86_400 },
      { rewardAsset: ELYSIUM_ADDRESSES.UBTC, rewardOut: 300_000n, blockTimestamp: now - 3_600 },
      // Older fill outside 7-day window should be excluded
      { rewardAsset: ELYSIUM_ADDRESSES.UBTC, rewardOut: 9_999_999n, blockTimestamp: now - 10 * 86_400 },
    );

    const balances: Record<string, bigint> = {
      // UBTC balance 200_000 covers 2.0 days (< 3 days threshold -> lowStock: true)
      [getAddress(ELYSIUM_ADDRESSES.UBTC)]: 200_000n,
      // EQTSLA stocked with no fills yet -> lowStock: false
      [getAddress(ELYSIUM_ADDRESSES.EQTSLA)]: 50_000_000_00n,
      // XAUt0 main asset with 0 balance and no fills -> lowStock: true (zero_main_stock)
      [getAddress(ELYSIUM_ADDRESSES.XAUT0)]: 0n,
    };

    const fillerOnChainReader: FillerOnChainReader = {
      readAssetSnapshot(rewardAsset: Address): Promise<FillerAssetOnChainSnapshot> { return new Promise((resolve) => { resolve((() => {
        const addr = getAddress(rewardAsset);
        const bal = balances[addr] ?? 0n;
        return {
          balance: bal,
          hypeRate:
            bal > 0n
              ? { rewardPerQuoteE18: 138_993n, updatedAt: now - 120, maxAge: 3_600, spreadBps: 50 }
              : { rewardPerQuoteE18: 0n, updatedAt: 0, maxAge: 0, spreadBps: 0 },
          usdcRate:
            bal > 0n
              ? { rewardPerQuoteE18: 2_231_552_418_887_323n, updatedAt: now - 120, maxAge: 3_600, spreadBps: 50 }
              : { rewardPerQuoteE18: 0n, updatedAt: 0, maxAge: 0, spreadBps: 0 },
        };
      })()); }); },
    };

    const { app } = buildApiApp({
      config,
      repo,
      fillerOnChainReader,
      now: () => now,
    });

    const res = await app.inject({ method: 'GET', url: '/v1/filler/status' });
    expect(res.statusCode).toBe(200);

    const body = res.json() as {
      hardAssetFiller: string;
      lowStockDays: number;
      windowDays: number;
      lowStockCount: number;
      assets: Array<{
        symbol: string;
        isMainAsset: boolean;
        balanceRaw: string;
        recentFillsCount: number;
        recentRewardOutRaw: string;
        avgDailyOutRaw: string;
        daysRemaining: number | null;
        lowStock: boolean;
        lowStockReason: string;
        rates: { hype: { fresh: boolean }; usdc: { fresh: boolean } } | null;
      }>;
    };

    expect(body.hardAssetFiller).toBe('0x1111111111111111111111111111111111111111');
    expect(body.lowStockDays).toBe(3);
    expect(body.windowDays).toBe(7);
    expect(body.assets).toHaveLength(20);

    const ubtc = body.assets.find((a) => a.symbol === 'UBTC')!;
    expect(ubtc.recentFillsCount).toBe(2);
    expect(ubtc.recentRewardOutRaw).toBe('700000');
    expect(ubtc.avgDailyOutRaw).toBe('100000');
    expect(ubtc.daysRemaining).toBe(2);
    expect(ubtc.lowStock).toBe(true);
    expect(ubtc.lowStockReason).toBe('low_coverage');
    expect(ubtc.rates?.hype.fresh).toBe(true);

    const eqtsla = body.assets.find((a) => a.symbol === 'EQTSLA')!;
    expect(eqtsla.lowStock).toBe(false);
    expect(eqtsla.daysRemaining).toBeNull();

    const xaut0 = body.assets.find((a) => a.symbol === 'XAUt0')!;
    expect(xaut0.lowStock).toBe(true);
    expect(xaut0.lowStockReason).toBe('zero_main_stock');

    // Non-main unstocked asset (e.g. EQAAPL) must not trigger lowStock when no fills exist
    const eqaapl = body.assets.find((a) => a.symbol === 'EQAAPL')!;
    expect(eqaapl.isMainAsset).toBe(false);
    expect(eqaapl.lowStock).toBe(false);

    // V4-routed main assets with zero filler balance and zero fills must NOT trigger false zero_main_stock alerts (BK-M4)
    for (const sym of ['EQSPCX', 'wNVDAx', 'wSPYx', 'wQQQx']) {
      const item = body.assets.find((a) => a.symbol === sym)!;
      expect(item.lowStock).toBe(false);
      expect(item.lowStockReason).toBe('ok');
    }
    // Only UBTC (low_coverage) and XAUt0 (filler-only zero_main_stock) are lowStock
    expect(body.lowStockCount).toBe(2);

    await app.close();
  });

  it('batches all 60 filler RPC reads into 1 Multicall3 call and caches /v1/filler/status for 30s single-flight (BK-M4)', async () => {
    let now = 1_750_005_000;
    const fillerAddr = getAddress('0x1111111111111111111111111111111111111111');
    const config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      HARD_ASSET_FILLER_ADDRESS: fillerAddr,
      FILLER_LOW_STOCK_DAYS: '3',
    });

    const multicallCalls: number[] = [];
    const mockCall = vi.fn(({ to, data }: { to: Address; data: Hex }) => {
      expect(getAddress(to)).toBe(getAddress(ELYSIUM_ADDRESSES.Multicall3));
      const decoded = decodeFunctionData({ abi: MULTICALL3_ABI, data });
      const entries = decoded.args[0] as readonly { target: Address; callData: Hex }[];
      multicallCalls.push(entries.length);
      const results = entries.map((_entry, idx) => {
        // Every 3 calls: [balanceOf, hypeRate, usdcRate]
        if (idx % 3 === 0) {
          return {
            success: true,
            returnData: encodeAbiParameters([{ type: 'uint256' }], [10_000_000n]),
          };
        }
        return {
          success: true,
          returnData: encodeAbiParameters(
            [{ type: 'uint256' }, { type: 'uint40' }, { type: 'uint32' }, { type: 'uint16' }],
            [1_000_000n, now - 60, 3_600, 50],
          ),
        };
      });
      return Promise.resolve({
        data: encodeFunctionResult({
          abi: MULTICALL3_ABI,
          functionName: 'aggregate3',
          result: results,
        }),
      });
    });

    const reader = createViemFillerOnChainReader({
      chainId: 99901,
      rpcUrl: 'https://rpc.example.invalid',
      hardAssetFiller: fillerAddr,
      publicClient: { call: mockCall, readContract: vi.fn() } as never,
    });

    const repo = new InMemoryApiRepository({ now: () => now });
    const { app } = buildApiApp({
      config,
      repo,
      fillerOnChainReader: reader,
      now: () => now,
    });

    // Concurrent calls coalesce single-flight into ONE Multicall3 call with 60 subcalls (20 assets * 3)
    const [r1, r2] = await Promise.all([
      app.inject({ method: 'GET', url: '/v1/filler/status' }),
      app.inject({ method: 'GET', url: '/v1/filler/status' }),
    ]);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(multicallCalls).toEqual([FILLER_ASSET_SPECS.length * 3]);

    // Within 30s TTL: served from cache (still 1 RPC call)
    now += 20;
    const r3 = await app.inject({ method: 'GET', url: '/v1/filler/status' });
    expect(r3.statusCode).toBe(200);
    expect(mockCall).toHaveBeenCalledTimes(1);

    // After 30s TTL expires: re-fetches via 1 Multicall3 call
    now += 15;
    const r4 = await app.inject({ method: 'GET', url: '/v1/filler/status' });
    expect(r4.statusCode).toBe(200);
    expect(mockCall).toHaveBeenCalledTimes(2);

    await app.close();
  });
});
