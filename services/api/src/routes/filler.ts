import {
  DEFAULT_FILLER_FILL_WINDOW_DAYS,
  ELYSIUM_ADDRESSES,
  ELYSIUM_MAINNET,
  ELYSIUM_TESTNET,
  ERC20_ABI,
  FILLER_ASSET_SPECS,
  HARD_ASSET_FILLER_ABI,
  createConcurrencyLimiter,
  evaluateFillerAssetStock,
  withRetry,
} from '@pour/shared';
import type { FastifyInstance } from 'fastify';
import { type Address, type PublicClient, createPublicClient, getAddress, http, zeroAddress } from 'viem';
import type { ApiConfig } from '../config.js';
import type { PourApiRepository } from '../store.js';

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
}

/** Creates a bounded-concurrency (`<= 3`) viem reader for `HardAssetFiller` balances and published rates. */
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

  return {
    async readAssetSnapshot(rewardAsset: Address): Promise<FillerAssetOnChainSnapshot> {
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
        hypeRate: {
          rewardPerQuoteE18: hypeRate[0],
          updatedAt: Number(hypeRate[1]),
          maxAge: Number(hypeRate[2]),
          spreadBps: Number(hypeRate[3]),
        },
        usdcRate: {
          rewardPerQuoteE18: usdcRate[0],
          updatedAt: Number(usdcRate[1]),
          maxAge: Number(usdcRate[2]),
          spreadBps: Number(usdcRate[3]),
        },
      };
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

/** Registers read-only `HardAssetFiller` inventory & low-stock status route (`GET /v1/filler/status`). */
export function registerFillerRoutes(app: FastifyInstance, deps: FillerRouteDeps): void {
  app.get('/v1/filler/status', async (_request, reply) => {
    const nowSeconds = deps.now();
    const windowDays = DEFAULT_FILLER_FILL_WINDOW_DAYS;
    const lowStockDays = deps.config.fillerLowStockDays;
    const windowStart = Math.max(0, nowSeconds - windowDays * 86_400);

    const fillStats = await deps.repo.getFillerFillStats(windowStart);
    const limiter = createConcurrencyLimiter(3);

    const assets = await Promise.all(
      FILLER_ASSET_SPECS.map(async (spec) => {
        const rewardAsset = getAddress(spec.address);
        const fills = fillStats.get(rewardAsset) ?? { count: 0, totalRewardOut: 0n };
        const snapshot = deps.fillerOnChainReader
          ? await limiter(() => deps.fillerOnChainReader!.readAssetSnapshot(rewardAsset))
          : null;

        const balance = snapshot?.balance ?? 0n;
        const stockEval = evaluateFillerAssetStock({
          balance,
          recentRewardOut: fills.totalRewardOut,
          recentFillsCount: fills.count,
          windowDays,
          lowStockDays,
          isMainAsset: spec.isMainAsset,
        });

        return {
          symbol: spec.symbol,
          address: rewardAsset,
          decimals: spec.decimals,
          isMainAsset: spec.isMainAsset,
          balanceRaw: balance.toString(),
          recentFillsCount: fills.count,
          recentRewardOutRaw: fills.totalRewardOut.toString(),
          avgDailyOutRaw: stockEval.avgDailyOut.toString(),
          daysRemaining: stockEval.daysRemaining,
          lowStock: stockEval.lowStock,
          lowStockReason: stockEval.reason,
          rates: snapshot
            ? {
                hype: formatRateQuote(snapshot.hypeRate, nowSeconds),
                usdc: formatRateQuote(snapshot.usdcRate, nowSeconds),
              }
            : null,
        };
      }),
    );

    const lowStockCount = assets.filter((item) => item.lowStock).length;

    return reply.code(200).send({
      hardAssetFiller: deps.config.contracts.hardAssetFiller,
      lowStockDays,
      windowDays,
      asOf: nowSeconds,
      lowStockCount,
      assets,
    });
  });
}
