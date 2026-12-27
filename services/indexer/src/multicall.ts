import {
  DAILY_ARENA_ABI,
  ELYSIUM_ADDRESSES,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  LAUNCH_HOOK_ABI,
  MAX_CONCURRENCY_LIMIT,
  MEME_TOKEN_ABI,
  MULTICALL3_ABI,
  POUR_PREDICT_ABI,
  type RetryOptions,
  SOCIAL_FEE_VAULT_ABI,
  createConcurrencyLimiter,
  withRetry,
} from '@pour/shared';
import { type Address, type Hex, decodeFunctionResult, encodeFunctionData, getAddress, zeroAddress } from 'viem';

export const MAX_MULTICALL_BATCH_SIZE = 100;

export interface MulticallClient {
  call(args: { to: Address; data: Hex }): Promise<{ data?: Hex | undefined }>;
}

export interface MulticallCallRequest {
  readonly target: Address;
  readonly callData: Hex;
}

export interface MulticallRawResult {
  readonly success: boolean;
  readonly returnData: Hex;
}

export interface MulticallBatchOptions {
  readonly multicallAddress?: Address;
  readonly chunkSize?: number;
  readonly maxConcurrent?: number;
  readonly retryOptions?: RetryOptions;
}

export interface PoolOnChainState {
  readonly poolId: Hex;
  readonly token: Address;
  readonly quoteAsset: Address;
  readonly creator: Address;
  readonly launchedAt: number;
  readonly totalFeeBps: number;
  readonly feeLocked: boolean;
  readonly antiSniperEnabled: boolean;
  readonly isCto: boolean;
  readonly tokenIsCurrency0: boolean;
  readonly vaultMode: number;
  readonly dividendRewardAsset: Address;
  readonly xHandleHash: Hex;
}

export interface TokenMetadataResult {
  readonly name: string;
  readonly symbol: string;
}

export interface DividendVaultTokenState {
  readonly quoteAsset: Address;
  readonly rewardAsset: Address;
  readonly accRewardPerShare: bigint;
  readonly eligibleSupply: bigint;
  readonly pendingQuote: bigint;
  readonly totalConverted: bigint;
  readonly totalClaimed: bigint;
  readonly lastConvertAt: number;
  readonly firstPendingSince: number;
  readonly registered: boolean;
}

export interface SocialVaultAccountState {
  readonly token: Address;
  readonly handleHash: Hex;
  readonly quoteAsset: Address;
  readonly unclaimed: bigint | null;
  readonly boundWallet: Address | null;
  readonly boundXUserId: bigint | null;
  readonly firstAccruedAt: bigint | null;
}

export interface VaultStateQuery {
  readonly dividendVaultAddress?: Address;
  readonly dividendTokens?: readonly Address[];
  readonly socialFeeVaultAddress?: Address;
  readonly socialAccounts?: readonly {
    readonly token: Address;
    readonly handleHash: Hex;
    readonly quoteAsset: Address;
  }[];
}

export interface VaultStatesSnapshot {
  readonly dividendStates: ReadonlyMap<Address, DividendVaultTokenState | null>;
  readonly socialStates: readonly SocialVaultAccountState[];
}

export interface ArenaTokenSnapshot {
  readonly token: Address;
  readonly feesHype: bigint | null;
  readonly uniqueBuyers: bigint | null;
  readonly isCtoBoost: boolean | null;
}

export interface ArenaReferrerSnapshot {
  readonly referrer: Address;
  readonly feesHype: bigint | null;
  readonly uniqueUsers: bigint | null;
}

export interface PredictMarketOnChainMetadata {
  readonly marketId: bigint;
  readonly poolIdA: Hex;
  readonly poolIdB: Hex | null;
  readonly tokenAIsCurrency0: boolean;
  readonly tokenBIsCurrency0: boolean;
  readonly feeBps: number;
  readonly partnerRecipient: Address;
}

/** Batches `PourPredict.getMarket(marketId)` reads for newly created markets via Multicall3. */
export async function batchReadPredictMarkets(
  client: MulticallClient,
  pourPredictAddress: Address,
  marketIds: readonly bigint[],
  options?: MulticallBatchOptions,
): Promise<Map<string, PredictMarketOnChainMetadata>> {
  const result = new Map<string, PredictMarketOnChainMetadata>();
  if (marketIds.length === 0) return result;

  const target = getAddress(pourPredictAddress);
  const calls: MulticallCallRequest[] = marketIds.map((marketId) => ({
    target,
    callData: encodeFunctionData({
      abi: POUR_PREDICT_ABI,
      functionName: 'getMarket',
      args: [marketId],
    }),
  }));

  const rawResults = await executeMulticall3(client, calls, options);
  marketIds.forEach((marketId, idx) => {
    const decoded = tryDecodeResult(POUR_PREDICT_ABI, 'getMarket', rawResults[idx]) as
      | {
          readonly isToken0A: boolean;
          readonly isToken0B: boolean;
          readonly feeBps: number;
          readonly tokenA: Address;
          readonly tokenB: Address;
          readonly partnerRecipient: Address;
          readonly poolIdA: Hex;
          readonly poolIdB: Hex;
        }
      | null;
    if (!decoded || getAddress(decoded.tokenA) === zeroAddress) {
      return;
    }
    const tokenB = getAddress(decoded.tokenB);
    result.set(marketId.toString(), {
      marketId,
      poolIdA: decoded.poolIdA.toLowerCase() as Hex,
      poolIdB: tokenB !== zeroAddress ? (decoded.poolIdB.toLowerCase() as Hex) : null,
      tokenAIsCurrency0: Boolean(decoded.isToken0A),
      tokenBIsCurrency0: Boolean(decoded.isToken0B),
      feeBps: Number(decoded.feeBps),
      partnerRecipient: getAddress(decoded.partnerRecipient),
    });
  });

  return result;
}

export interface ArenaSnapshot {
  readonly epoch: bigint;
  readonly potHype: bigint | null;
  readonly finalized: boolean | null;
  readonly leadingToken: Address | null;
  readonly leadingTokenScore: bigint | null;
  readonly topReferrers: readonly Address[] | null;
  readonly tokens: readonly ArenaTokenSnapshot[];
  readonly referrers: readonly ArenaReferrerSnapshot[];
}

function tryDecodeResult<TAbi extends readonly unknown[], TFn extends string>(
  abi: TAbi,
  functionName: TFn,
  raw: MulticallRawResult | undefined,
): unknown {
  if (!raw || !raw.success || raw.returnData === '0x') {
    return null;
  }
  try {
    return decodeFunctionResult({
      abi,
      functionName: functionName as never,
      data: raw.returnData,
    } as never);
  } catch {
    return null;
  }
}

/** Executes `Multicall3.aggregate3` in chunks of `<= 100` calls with bounded concurrency (`<= 3`) and retry backoff. */
export async function executeMulticall3(
  client: MulticallClient,
  calls: readonly MulticallCallRequest[],
  options: MulticallBatchOptions = {},
): Promise<MulticallRawResult[]> {
  if (calls.length === 0) {
    return [];
  }

  const multicallAddress = getAddress(options.multicallAddress ?? ELYSIUM_ADDRESSES.Multicall3);
  const chunkSize = options.chunkSize ?? MAX_MULTICALL_BATCH_SIZE;
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_MULTICALL_BATCH_SIZE) {
    throw new RangeError(`chunkSize must be an integer in [1, ${MAX_MULTICALL_BATCH_SIZE}]`);
  }

  const maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENCY_LIMIT;
  const limiter = createConcurrencyLimiter(maxConcurrent);

  const chunks: MulticallCallRequest[][] = [];
  for (let i = 0; i < calls.length; i += chunkSize) {
    chunks.push(calls.slice(i, i + chunkSize));
  }

  const chunkResults = await Promise.all(
    chunks.map((chunk) =>
      limiter(() =>
        withRetry(async () => {
          const data = encodeFunctionData({
            abi: MULTICALL3_ABI,
            functionName: 'aggregate3',
            args: [
              chunk.map((entry) => ({
                target: getAddress(entry.target),
                allowFailure: true,
                callData: entry.callData,
              })),
            ],
          });
          const res = await client.call({ to: multicallAddress, data });
          if (!res.data || res.data === '0x') {
            throw new Error('Empty Multicall3 response');
          }
          const decoded = decodeFunctionResult({
            abi: MULTICALL3_ABI,
            functionName: 'aggregate3',
            data: res.data,
          });
          return decoded.map((item) => ({
            success: item.success,
            returnData: item.returnData,
          }));
        }, options.retryOptions),
      ),
    ),
  );

  return chunkResults.flat();
}

/** Batches `LaunchHook.poolConfigs(poolId)` reads across all requested pool IDs. */
export async function batchReadPoolStates(
  client: MulticallClient,
  launchHookAddress: Address,
  poolIds: readonly Hex[],
  options?: MulticallBatchOptions,
): Promise<Map<Hex, PoolOnChainState | null>> {
  const hook = getAddress(launchHookAddress);
  const calls: MulticallCallRequest[] = poolIds.map((poolId) => ({
    target: hook,
    callData: encodeFunctionData({
      abi: LAUNCH_HOOK_ABI,
      functionName: 'poolConfigs',
      args: [poolId],
    }),
  }));

  const rawResults = await executeMulticall3(client, calls, options);
  const states = new Map<Hex, PoolOnChainState | null>();

  poolIds.forEach((rawPoolId, idx) => {
    const poolId = rawPoolId.toLowerCase() as Hex;
    const decoded = tryDecodeResult(LAUNCH_HOOK_ABI, 'poolConfigs', rawResults[idx]) as
      | readonly [Address, Address, Address, number, number, boolean, boolean, boolean, boolean, number, Address, Hex]
      | null;
    if (!decoded) {
      states.set(poolId, null);
      return;
    }
    const token = getAddress(decoded[0]);
    if (token === zeroAddress) {
      states.set(poolId, null);
      return;
    }
    states.set(poolId, {
      poolId,
      token,
      quoteAsset: getAddress(decoded[1]),
      creator: getAddress(decoded[2]),
      launchedAt: Number(decoded[3]),
      totalFeeBps: Number(decoded[4]),
      feeLocked: Boolean(decoded[5]),
      antiSniperEnabled: Boolean(decoded[6]),
      isCto: Boolean(decoded[7]),
      tokenIsCurrency0: Boolean(decoded[8]),
      vaultMode: Number(decoded[9]),
      dividendRewardAsset: getAddress(decoded[10]),
      xHandleHash: decoded[11].toLowerCase() as Hex,
    });
  });

  return states;
}

/** Batches `MemeToken.name()` and `MemeToken.symbol()` reads across token addresses. */
export async function batchReadTokenMetadata(
  client: MulticallClient,
  tokenAddresses: readonly Address[],
  options?: MulticallBatchOptions,
): Promise<Map<Address, TokenMetadataResult | null>> {
  const normalized = tokenAddresses.map((addr) => getAddress(addr));
  const calls: MulticallCallRequest[] = normalized.flatMap((token) => [
    {
      target: token,
      callData: encodeFunctionData({ abi: MEME_TOKEN_ABI, functionName: 'name' }),
    },
    {
      target: token,
      callData: encodeFunctionData({ abi: MEME_TOKEN_ABI, functionName: 'symbol' }),
    },
  ]);

  const rawResults = await executeMulticall3(client, calls, options);
  const metadata = new Map<Address, TokenMetadataResult | null>();

  normalized.forEach((token, idx) => {
    const name = tryDecodeResult(MEME_TOKEN_ABI, 'name', rawResults[idx * 2]);
    const symbol = tryDecodeResult(MEME_TOKEN_ABI, 'symbol', rawResults[idx * 2 + 1]);
    if (typeof name === 'string' && typeof symbol === 'string') {
      metadata.set(token, { name, symbol });
    } else {
      metadata.set(token, null);
    }
  });

  return metadata;
}

/** Batches `HardAssetDividendVault` and `SocialFeeVault` state reads in one chunked Multicall3 pass. */
export async function batchReadVaultStates(
  client: MulticallClient,
  query: VaultStateQuery,
  options?: MulticallBatchOptions,
): Promise<VaultStatesSnapshot> {
  const calls: MulticallCallRequest[] = [];
  const dividendTokens = (query.dividendTokens ?? []).map((t) => getAddress(t));
  const socialAccounts = query.socialAccounts ?? [];

  const divOffset = 0;
  if (query.dividendVaultAddress && dividendTokens.length > 0) {
    const vault = getAddress(query.dividendVaultAddress);
    for (const token of dividendTokens) {
      calls.push({
        target: vault,
        callData: encodeFunctionData({
          abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
          functionName: 'tokenStates',
          args: [token],
        }),
      });
    }
  }

  const socialOffset = calls.length;
  if (query.socialFeeVaultAddress && socialAccounts.length > 0) {
    const socialVault = getAddress(query.socialFeeVaultAddress);
    for (const acc of socialAccounts) {
      const token = getAddress(acc.token);
      const quoteAsset = getAddress(acc.quoteAsset);
      calls.push(
        {
          target: socialVault,
          callData: encodeFunctionData({
            abi: SOCIAL_FEE_VAULT_ABI,
            functionName: 'unclaimed',
            args: [token, acc.handleHash, quoteAsset],
          }),
        },
        {
          target: socialVault,
          callData: encodeFunctionData({
            abi: SOCIAL_FEE_VAULT_ABI,
            functionName: 'boundWallet',
            args: [acc.handleHash],
          }),
        },
        {
          target: socialVault,
          callData: encodeFunctionData({
            abi: SOCIAL_FEE_VAULT_ABI,
            functionName: 'boundXUserId',
            args: [acc.handleHash],
          }),
        },
        {
          target: socialVault,
          callData: encodeFunctionData({
            abi: SOCIAL_FEE_VAULT_ABI,
            functionName: 'firstAccruedAt',
            args: [token, acc.handleHash],
          }),
        },
      );
    }
  }

  const rawResults = await executeMulticall3(client, calls, options);

  const dividendStates = new Map<Address, DividendVaultTokenState | null>();
  if (query.dividendVaultAddress) {
    dividendTokens.forEach((token, idx) => {
      const decoded = tryDecodeResult(HARD_ASSET_DIVIDEND_VAULT_ABI, 'tokenStates', rawResults[divOffset + idx]) as
        | readonly [Address, Address, bigint, bigint, bigint, bigint, bigint, number, number, boolean]
        | null;
      if (!decoded) {
        dividendStates.set(token, null);
        return;
      }
      dividendStates.set(token, {
        quoteAsset: getAddress(decoded[0]),
        rewardAsset: getAddress(decoded[1]),
        accRewardPerShare: decoded[2],
        eligibleSupply: decoded[3],
        pendingQuote: decoded[4],
        totalConverted: decoded[5],
        totalClaimed: decoded[6],
        lastConvertAt: Number(decoded[7]),
        firstPendingSince: Number(decoded[8]),
        registered: Boolean(decoded[9]),
      });
    });
  }

  const socialStates: SocialVaultAccountState[] = [];
  if (query.socialFeeVaultAddress) {
    socialAccounts.forEach((acc, idx) => {
      const base = socialOffset + idx * 4;
      const unclaimed = tryDecodeResult(SOCIAL_FEE_VAULT_ABI, 'unclaimed', rawResults[base]);
      const boundWallet = tryDecodeResult(SOCIAL_FEE_VAULT_ABI, 'boundWallet', rawResults[base + 1]);
      const boundXUserId = tryDecodeResult(SOCIAL_FEE_VAULT_ABI, 'boundXUserId', rawResults[base + 2]);
      const firstAccruedAt = tryDecodeResult(SOCIAL_FEE_VAULT_ABI, 'firstAccruedAt', rawResults[base + 3]);

      socialStates.push({
        token: getAddress(acc.token),
        handleHash: acc.handleHash.toLowerCase() as Hex,
        quoteAsset: getAddress(acc.quoteAsset),
        unclaimed: typeof unclaimed === 'bigint' ? unclaimed : null,
        boundWallet: typeof boundWallet === 'string' ? getAddress(boundWallet as Address) : null,
        boundXUserId: typeof boundXUserId === 'bigint' ? boundXUserId : null,
        firstAccruedAt: typeof firstAccruedAt === 'bigint' ? firstAccruedAt : null,
      });
    });
  }

  return { dividendStates, socialStates };
}

/** Batches a full `DailyArena` epoch snapshot (pot, winners, token metrics, referrer metrics) via Multicall3. */
export async function batchReadArenaSnapshot(
  client: MulticallClient,
  dailyArenaAddress: Address,
  epoch: bigint,
  tokens: readonly Address[],
  referrers: readonly Address[],
  options?: MulticallBatchOptions,
): Promise<ArenaSnapshot> {
  const arena = getAddress(dailyArenaAddress);
  const normTokens = tokens.map((t) => getAddress(t));
  const normReferrers = referrers.map((r) => getAddress(r));

  const calls: MulticallCallRequest[] = [
    { target: arena, callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'epochPot', args: [epoch] }) },
    {
      target: arena,
      callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'epochFinalized', args: [epoch] }),
    },
    {
      target: arena,
      callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'leadingToken', args: [epoch] }),
    },
    {
      target: arena,
      callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'leadingTokenScore', args: [epoch] }),
    },
    {
      target: arena,
      callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'getTopReferrers', args: [epoch] }),
    },
  ];

  const tokenOffset = calls.length;
  for (const token of normTokens) {
    calls.push(
      {
        target: arena,
        callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'epochTokenFees', args: [epoch, token] }),
      },
      {
        target: arena,
        callData: encodeFunctionData({
          abi: DAILY_ARENA_ABI,
          functionName: 'epochTokenUniqueBuyers',
          args: [epoch, token],
        }),
      },
      {
        target: arena,
        callData: encodeFunctionData({
          abi: DAILY_ARENA_ABI,
          functionName: 'epochTokenCtoBoost',
          args: [epoch, token],
        }),
      },
    );
  }

  const refOffset = calls.length;
  for (const ref of normReferrers) {
    calls.push(
      {
        target: arena,
        callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'epochRefFees', args: [epoch, ref] }),
      },
      {
        target: arena,
        callData: encodeFunctionData({ abi: DAILY_ARENA_ABI, functionName: 'epochRefUniqueUsers', args: [epoch, ref] }),
      },
    );
  }

  const rawResults = await executeMulticall3(client, calls, options);

  const potRaw = tryDecodeResult(DAILY_ARENA_ABI, 'epochPot', rawResults[0]);
  const finalizedRaw = tryDecodeResult(DAILY_ARENA_ABI, 'epochFinalized', rawResults[1]);
  const leadingTokenRaw = tryDecodeResult(DAILY_ARENA_ABI, 'leadingToken', rawResults[2]);
  const leadingScoreRaw = tryDecodeResult(DAILY_ARENA_ABI, 'leadingTokenScore', rawResults[3]);
  const topRefsRaw = tryDecodeResult(DAILY_ARENA_ABI, 'getTopReferrers', rawResults[4]);

  const tokenSnapshots: ArenaTokenSnapshot[] = normTokens.map((token, idx) => {
    const base = tokenOffset + idx * 3;
    const fees = tryDecodeResult(DAILY_ARENA_ABI, 'epochTokenFees', rawResults[base]);
    const buyers = tryDecodeResult(DAILY_ARENA_ABI, 'epochTokenUniqueBuyers', rawResults[base + 1]);
    const ctoBoost = tryDecodeResult(DAILY_ARENA_ABI, 'epochTokenCtoBoost', rawResults[base + 2]);
    return {
      token,
      feesHype: typeof fees === 'bigint' ? fees : null,
      uniqueBuyers: typeof buyers === 'bigint' ? buyers : null,
      isCtoBoost: typeof ctoBoost === 'boolean' ? ctoBoost : null,
    };
  });

  const refSnapshots: ArenaReferrerSnapshot[] = normReferrers.map((referrer, idx) => {
    const base = refOffset + idx * 2;
    const fees = tryDecodeResult(DAILY_ARENA_ABI, 'epochRefFees', rawResults[base]);
    const users = tryDecodeResult(DAILY_ARENA_ABI, 'epochRefUniqueUsers', rawResults[base + 1]);
    return {
      referrer,
      feesHype: typeof fees === 'bigint' ? fees : null,
      uniqueUsers: typeof users === 'bigint' ? users : null,
    };
  });

  return {
    epoch,
    potHype: typeof potRaw === 'bigint' ? potRaw : null,
    finalized: typeof finalizedRaw === 'boolean' ? finalizedRaw : null,
    leadingToken: typeof leadingTokenRaw === 'string' ? getAddress(leadingTokenRaw as Address) : null,
    leadingTokenScore: typeof leadingScoreRaw === 'bigint' ? leadingScoreRaw : null,
    topReferrers: Array.isArray(topRefsRaw) ? topRefsRaw.map((addr) => getAddress(addr as Address)) : null,
    tokens: tokenSnapshots,
    referrers: refSnapshots,
  };
}
