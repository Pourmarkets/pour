import { type MulticallCallRequest, executeMulticall3 } from '@pour/indexer/multicall';
import {
  DEFAULT_FILLER_FILL_WINDOW_DAYS,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  ERC20_ABI,
  FILLER_ASSET_SPECS,
  HARD_ASSET_FILLER_ABI,
  V4_DIVIDEND_ROUTED_ADDRESS_SET,
  createConcurrencyLimiter,
  evaluateFillerAssetStock,
  withRetry,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import {
  type Address,
  type PublicClient,
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  zeroAddress,
} from 'viem';
import type { ApiConfig } from '../config.js';
import type { PourApiRepository } from '../store.js';

export const FILLER_STATUS_CACHE_TTL_SECONDS = 30;

export interface FillerRateQuoteView {
  readonly rewardPerQuoteE18: bigint;
  readonly updatedAt: number;
  readonly maxAge: number;
  readonly spreadBps: number;
}

export interface FillerAssetOnChainSnapshot {
  readonly balance: bigint;
  readonly hypeRate: FillerRateQuoteView;
  readonly usdcRate: FillerRateQuoteView;
}

export interface FillerOnChainReader {
  readAssetSnapshot(rewardAsset: Address): Promise<FillerAssetOnChainSnapshot>;
  readAllAssetSnapshots?(
    rewardAssets: readonly Address[],
  ): Promise<ReadonlyMap<Address, FillerAssetOnChainSnapshot>>;
}

const ZERO_RATE: FillerRateQuoteView = {
  rewardPerQuoteE18: 0n,
  updatedAt: 0,
  maxAge: 0,
  spreadBps: 0,
};

function decodeRateTuple(raw: readonly [bigint, number, number, number]): FillerRateQuoteView {
  return {
    rewardPerQuoteE18: raw[0],
    updatedAt: Number(raw[1]),
    maxAge: Number(raw[2]),
    spreadBps: Number(raw[3]),
  };
}

/** Creates a `Multicall3`-batched (with bounded-concurrency fallback) viem reader for `HardAssetFiller` snapshots. */
export function createViemFillerOnChainReader(params: {
  readonly chainId: 99901 | 99801;
  readonly rpcUrl: string;
  readonly hardAssetFiller: Address;
  readonly publicClient?: PublicClient;
}): FillerOnChainReader {
  const filler = getAddress(params.hardAssetFiller);
  const chain = params.chainId === 99801 ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  const client =
    params.publicClient ??
    createPublicClient({
      chain,
      transport: http(params.rpcUrl, { timeout: 10_000 }),
    });
  const limiter = createConcurrencyLimiter(3);
  const read = <T>(fn: () => Promise<T>): Promise<T> => limiter(() => withRetry(fn));

  const readAssetSnapshot = async (rewardAsset: Address): Promise<FillerAssetOnChainSnapshot> => {
    const asset = getAddress(rewardAsset);
    const [balance, hypeRate, usdcRate] = await Promise.all([
      read(() =>
        client.readContract({
          address: asset,
          abi: ERC20_ABI,
          functionName: 'balanceOf',
          args: [filler],
        }),
      ),
      read(() =>
        client.readContract({
          address: filler,
          abi: HARD_ASSET_FILLER_ABI,
          functionName: 'rates',
          args: [zeroAddress, asset],
        }),
      ),
      read(() =>
        client.readContract({
          address: filler,
          abi: HARD_ASSET_FILLER_ABI,
          functionName: 'rates',
          args: [ELYSIUM_ADDRESSES.USDC, asset],
        }),
      ),
    ]);

    return {
      balance,
      hypeRate: decodeRateTuple(hypeRate),
      usdcRate: decodeRateTuple(usdcRate),
    };
  };

  return {
    readAssetSnapshot,
    async readAllAssetSnapshots(
      rewardAssets: readonly Address[],
    ): Promise<ReadonlyMap<Address, FillerAssetOnChainSnapshot>> {
      const normalized = rewardAssets.map((addr) => getAddress(addr));
      if (normalized.length === 0) return new Map();

      const calls: MulticallCallRequest[] = normalized.flatMap((asset) => [
        {
          target: asset,
          callData: encodeFunctionData({
            abi: ERC20_ABI,
            functionName: 'balanceOf',
            args: [filler],
          }),
        },
        {
          target: filler,
          callData: encodeFunctionData({
            abi: HARD_ASSET_FILLER_ABI,
            functionName: 'rates',
            args: [zeroAddress, asset],
          }),
        },
        {
          target: filler,
          callData: encodeFunctionData({
            abi: HARD_ASSET_FILLER_ABI,
            functionName: 'rates',
            args: [ELYSIUM_ADDRESSES.USDC, asset],
          }),
        },
      ]);

      try {
        const rawResults = await executeMulticall3(
          { call: (args) => client.call({ to: args.to, data: args.data }) },
          calls,
        );
        const snapshots = new Map<Address, FillerAssetOnChainSnapshot>();
        normalized.forEach((asset, idx) => {
          const balRaw = rawResults[idx * 3];
          const hypeRaw = rawResults[idx * 3 + 1];
          const usdcRaw = rawResults[idx * 3 + 2];

          let balance = 0n;
          if (balRaw?.success && balRaw.returnData !== '0x') {
            try {
              balance = decodeFunctionResult({
                abi: ERC20_ABI,
                functionName: 'balanceOf',
                data: balRaw.returnData,
              });
            } catch {
              balance = 0n;
            }
          }

          let hypeRate = ZERO_RATE;
          if (hypeRaw?.success && hypeRaw.returnData !== '0x') {
            try {
              hypeRate = decodeRateTuple(
                decodeFunctionResult({
                  abi: HARD_ASSET_FILLER_ABI,
                  functionName: 'rates',
                  data: hypeRaw.returnData,
                }),
              );
            } catch {
              hypeRate = ZERO_RATE;
            }
          }

          let usdcRate = ZERO_RATE;
          if (usdcRaw?.success && usdcRaw.returnData !== '0x') {
            try {
              usdcRate = decodeRateTuple(
                decodeFunctionResult({
                  abi: HARD_ASSET_FILLER_ABI,
                  functionName: 'rates',
                  data: usdcRaw.returnData,
                }),
              );
            } catch {
              usdcRate = ZERO_RATE;
            }
          }

          snapshots.set(asset, { balance, hypeRate, usdcRate });
        });
        return snapshots;
      } catch {
        // Fallback to bounded direct reads if Multicall3 is unavailable
        const entries = await Promise.all(
          normalized.map(async (asset) => [asset, await readAssetSnapshot(asset)] as const),
        );
        return new Map(entries);
      }
    },
  };
}

export interface FillerRouteDeps {
  readonly config: ApiConfig;
  readonly repo: PourApiRepository;
  readonly fillerOnChainReader: FillerOnChainReader | null;
  readonly now: () => number;
}

function formatRateQuote(rate: FillerRateQuoteView, nowSeconds: number) {
  const active = rate.rewardPerQuoteE18 > 0n && rate.maxAge > 0;
  const fresh = active && nowSeconds <= rate.updatedAt + rate.maxAge;
  return {
    rewardPerQuoteE18: rate.rewardPerQuoteE18.toString(),
    updatedAt: rate.updatedAt,
    maxAge: rate.maxAge,
    spreadBps: rate.spreadBps,
    fresh,
  };
}

interface FillerStatusPayload {
  readonly hardAssetFiller: Address;
  readonly lowStockDays: number;
  readonly windowDays: number;
  readonly asOf: number;
  readonly lowStockCount: number;
  readonly assets: ReadonlyArray<{
    readonly symbol: string;
    readonly address: Address;
    readonly decimals: number;
    readonly isMainAsset: boolean;
    readonly balanceRaw: string;
    readonly recentFillsCount: number;
    readonly recentRewardOutRaw: string;
    readonly avgDailyOutRaw: string;
    readonly daysRemaining: number | null;
    readonly lowStock: boolean;
    readonly lowStockReason: 'ok' | 'low_coverage' | 'zero_main_stock';
    readonly rates: {
      readonly hype: ReturnType<typeof formatRateQuote>;
      readonly usdc: ReturnType<typeof formatRateQuote>;
    } | null;
  }>;
}

/** Registers read-only `HardAssetFiller` inventory & low-stock status route (`GET /v1/filler/status`). */
export function registerFillerRoutes(app: FastifyInstance, deps: FillerRouteDeps): void {
  let cached: { readonly payload: FillerStatusPayload; readonly expiresAt: number } | null = null;
  let inFlight: Promise<FillerStatusPayload> | null = null;

  async function computeFillerStatus(nowSeconds: number): Promise<FillerStatusPayload> {
    const windowDays = DEFAULT_FILLER_FILL_WINDOW_DAYS;
    const lowStockDays = deps.config.fillerLowStockDays;
    const windowStart = Math.max(0, nowSeconds - windowDays * 86_400);

    const fillStats = await deps.repo.getFillerFillStats(windowStart);
    const rewardAddresses = FILLER_ASSET_SPECS.map((spec) => getAddress(spec.address));

    let snapshotsByAsset: ReadonlyMap<Address, FillerAssetOnChainSnapshot> | null = null;
    if (deps.fillerOnChainReader) {
      if (deps.fillerOnChainReader.readAllAssetSnapshots) {
        snapshotsByAsset = await deps.fillerOnChainReader.readAllAssetSnapshots(rewardAddresses);
      } else {
        const limiter = createConcurrencyLimiter(3);
        const entries = await Promise.all(
          rewardAddresses.map(async (rewardAsset) => [
            rewardAsset,
            await limiter(() => deps.fillerOnChainReader!.readAssetSnapshot(rewardAsset)),
          ] as const),
        );
        snapshotsByAsset = new Map(entries);
      }
    }

    const assets = FILLER_ASSET_SPECS.map((spec) => {
      const rewardAsset = getAddress(spec.address);
      const fills = fillStats.get(rewardAsset) ?? { count: 0, totalRewardOut: 0n };
      const snapshot = snapshotsByAsset?.get(rewardAsset) ?? null;

      const balance = snapshot?.balance ?? 0n;
      const stockEval = evaluateFillerAssetStock({
        balance,
        recentRewardOut: fills.totalRewardOut,
        recentFillsCount: fills.count,
        windowDays,
        lowStockDays,
        isMainAsset: spec.isMainAsset,
      });

      // V4-routed assets swap directly on Uniswap V4 without filler inventory; suppress false zero_main_stock alerts.
      const suppressZeroMainForV4 =
        V4_DIVIDEND_ROUTED_ADDRESS_SET.has(rewardAsset.toLowerCase()) &&
        stockEval.reason === 'zero_main_stock';
      const lowStock = suppressZeroMainForV4 ? false : stockEval.lowStock;
      const lowStockReason = suppressZeroMainForV4 ? 'ok' : stockEval.reason;

      return {
        symbol: spec.symbol,
        address: rewardAsset,
        decimals: spec.decimals,
        isMainAsset: spec.isMainAsset,
        balanceRaw: balance.toString(),
        recentFillsCount: fills.count,
        recentRewardOutRaw: fills.totalRewardOut.toString(),
        avgDailyOutRaw: stockEval.avgDailyOut.toString(),
        daysRemaining: suppressZeroMainForV4 ? null : stockEval.daysRemaining,
        lowStock,
        lowStockReason,
        rates: snapshot
          ? {
              hype: formatRateQuote(snapshot.hypeRate, nowSeconds),
              usdc: formatRateQuote(snapshot.usdcRate, nowSeconds),
            }
          : null,
      };
    });

    const lowStockCount = assets.filter((item) => item.lowStock).length;

    return {
      hardAssetFiller: deps.config.contracts.hardAssetFiller,
      lowStockDays,
      windowDays,
      asOf: nowSeconds,
      lowStockCount,
      assets,
    };
  }

  app.get('/v1/filler/status', async (_request, reply) => {
    const nowSeconds = deps.now();
    if (cached && nowSeconds < cached.expiresAt) {
      return reply.code(200).send(cached.payload);
    }

    if (!inFlight) {
      const pending = computeFillerStatus(nowSeconds)
        .then((payload) => {
          cached = {
            payload,
            expiresAt: nowSeconds + FILLER_STATUS_CACHE_TTL_SECONDS,
          };
          return payload;
        })
        .finally(() => {
          if (inFlight === pending) {
            inFlight = null;
          }
        });
      inFlight = pending;
    }

    const payload = await inFlight;
    return reply.code(200).send(payload);
  });
}
