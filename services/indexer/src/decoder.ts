import {
  DAILY_ARENA_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  HARD_ASSET_FILLER_ABI,
  LAUNCH_FACTORY_ABI,
  LAUNCH_HOOK_ABI,
  POOL_MANAGER_ABI,
  POUR_ALPHA_VAULT_ABI,
  POUR_ALPHA_VAULT_FACTORY_ABI,
  POUR_BUYBACK_VAULT_ABI,
  POUR_PREDICT_ABI,
  REFERRAL_VAULT_ABI,
  SOCIAL_FEE_VAULT_ABI,
  ZAP_ROUTER_ABI,
} from '@pour/shared';
import { type Address, type Hex, decodeEventLog, getAddress } from 'viem';

export interface DecoderContracts {
  readonly launchFactory: Address;
  readonly launchHook: Address;
  readonly dividendVault: Address;
  readonly socialFeeVault: Address;
  readonly referralVault: Address;
  readonly dailyArena: Address;
  readonly pourBuybackVault?: Address | null;
  readonly poolManager: Address;
  readonly zapRouter?: Address | null;
  readonly hardAssetFiller?: Address | null;
  readonly pourPredict?: Address | null;
  readonly pourAlphaVaultFactory?: Address | null;
  readonly alphaVaults?: ReadonlySet<Address>;
}

export interface RawRpcLog {
  readonly address: Address;
  readonly topics: readonly Hex[];
  readonly data: Hex;
  readonly blockNumber: bigint;
  readonly blockHash?: Hex;
  readonly transactionHash: Hex;
  readonly logIndex: number;
  readonly removed?: boolean;
}

export interface DecodedCtoSplit {
  readonly account: Address;
  readonly bps: number;
}

interface EventEnvelope {
  readonly id: string;
  readonly blockNumber: bigint;
  readonly blockTimestamp: number;
  readonly txHash: Hex;
  readonly logIndex: number;
  readonly address: Address;
}

export type DecodedPourEvent = EventEnvelope &
  (
    | {
        readonly kind: 'TokenLaunched';
        readonly args: {
          readonly token: Address;
          readonly poolId: Hex;
          readonly creator: Address;
          readonly quoteAsset: Address;
          readonly vaultMode: number;
          readonly ctoOriginAddress: Address;
          readonly devTokensOut: bigint;
        };
      }
    | {
        readonly kind: 'PoolRegistered';
        readonly args: {
          readonly poolId: Hex;
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly creator: Address;
          readonly totalFeeBps: number;
          readonly vaultMode: number;
        };
      }
    | {
        readonly kind: 'PoolFeeLowered';
        readonly args: {
          readonly poolId: Hex;
          readonly previousFeeBps: number;
          readonly newFeeBps: number;
        };
      }
    | {
        readonly kind: 'PoolFeeLocked';
        readonly args: {
          readonly poolId: Hex;
          readonly lockedFeeBps: number;
        };
      }
    | {
        readonly kind: 'DevBuyBypassUpdated';
        readonly args: {
          readonly poolId: Hex;
          readonly active: boolean;
        };
      }
    | {
        readonly kind: 'SwapFeeRouted';
        readonly args: {
          readonly poolId: Hex;
          readonly quoteAsset: Address;
          readonly totalFee: bigint;
          readonly protocolFee: bigint;
          readonly sniperExcess: bigint;
          readonly creatorFee: bigint;
          readonly referrer: Address;
        };
      }
    | {
        readonly kind: 'SwapFeeDeferred';
        readonly args: {
          readonly poolId: Hex;
          readonly quoteAsset: Address;
          readonly totalFee: bigint;
          readonly referrer: Address;
        };
      }
    | {
        readonly kind: 'TokenBuybackAccrued';
        readonly args: {
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly sender: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'TokenBuybackBurned';
        readonly args: {
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly quoteSpent: bigint;
          readonly tokenBurned: bigint;
        };
      }
    | {
        readonly kind: 'TeamFeesClaimed';
        readonly args: {
          readonly recipient: Address;
          readonly asset: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'CtoTakeoverProposed';
        readonly args: {
          readonly poolId: Hex;
          readonly token: Address;
          readonly previousCreator: Address;
          readonly proposedLead: Address;
          readonly executableAt: number;
          readonly proposedSplits: readonly DecodedCtoSplit[];
        };
      }
    | {
        readonly kind: 'CtoTakeoverVetoed';
        readonly args: {
          readonly poolId: Hex;
          readonly token: Address;
          readonly creator: Address;
          readonly cooldownUntil: number;
        };
      }
    | {
        readonly kind: 'CtoTakeoverCancelled';
        readonly args: {
          readonly poolId: Hex;
          readonly token: Address;
          readonly proposedLead: Address;
        };
      }
    | {
        readonly kind: 'CtoTakeoverExecuted';
        readonly args: {
          readonly poolId: Hex;
          readonly token: Address;
          readonly previousCreator: Address;
          readonly newCreator: Address;
          readonly newTeamSplits: readonly DecodedCtoSplit[];
        };
      }
    | {
        readonly kind: 'PoolInitialized';
        readonly args: {
          readonly id: Hex;
          readonly currency0: Address;
          readonly currency1: Address;
          readonly fee: number;
          readonly tickSpacing: number;
          readonly hooks: Address;
          readonly sqrtPriceX96: bigint;
          readonly tick: number;
        };
      }
    | {
        readonly kind: 'PoolSwap';
        readonly args: {
          readonly id: Hex;
          readonly sender: Address;
          readonly amount0: bigint;
          readonly amount1: bigint;
          readonly sqrtPriceX96: bigint;
          readonly liquidity: bigint;
          readonly tick: number;
          readonly fee: number;
        };
      }
    | {
        readonly kind: 'ZapBuy';
        readonly args: {
          readonly poolId: Hex;
          readonly buyer: Address;
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly hypeIn: bigint;
          readonly memeOut: bigint;
          readonly referrer: Address;
        };
      }
    | {
        readonly kind: 'ZapSell';
        readonly args: {
          readonly poolId: Hex;
          readonly seller: Address;
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly memeIn: bigint;
          readonly amountOut: bigint;
          readonly keepQuote: boolean;
          readonly referrer: Address;
        };
      }
    | {
        readonly kind: 'DividendTokenRegistered';
        readonly args: {
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly rewardAsset: Address;
        };
      }
    | {
        readonly kind: 'DividendQuoteAccrued';
        readonly args: {
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly amount: bigint;
          readonly pendingQuote: bigint;
        };
      }
    | {
        readonly kind: 'DividendsDistributed';
        readonly args: {
          readonly token: Address;
          readonly quoteAsset: Address;
          readonly rewardAsset: Address;
          readonly quoteClip: bigint;
          readonly rewardDistributed: bigint;
          readonly accRewardPerShare: bigint;
          readonly isEmergency: boolean;
        };
      }
    | {
        readonly kind: 'DividendClaimed';
        readonly args: {
          readonly token: Address;
          readonly account: Address;
          readonly rewardAsset: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'SocialFeeCredited';
        readonly args: {
          readonly token: Address;
          readonly handleHash: Hex;
          readonly quoteAsset: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'HandleBound';
        readonly args: {
          readonly handleHash: Hex;
          readonly xUserId: bigint;
          readonly wallet: Address;
        };
      }
    | {
        readonly kind: 'SocialFeeClaimed';
        readonly args: {
          readonly token: Address;
          readonly handleHash: Hex;
          readonly quoteAsset: Address;
          readonly recipient: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'BoundWalletTransferred';
        readonly args: {
          readonly handleHash: Hex;
          readonly previousWallet: Address;
          readonly newWallet: Address;
        };
      }
    | {
        readonly kind: 'ExpiredSocialFeeSwept';
        readonly args: {
          readonly token: Address;
          readonly handleHash: Hex;
          readonly quoteAsset: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'ReferralCredited';
        readonly args: {
          readonly referrer: Address;
          readonly asset: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'ReferralClaimed';
        readonly args: {
          readonly referrer: Address;
          readonly asset: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'HypeSwapRecorded';
        readonly args: {
          readonly epoch: bigint;
          readonly token: Address;
          readonly buyer: Address;
          readonly referrer: Address;
          readonly buyHypeVolume: bigint;
          readonly protocolFeeHype: bigint;
          readonly potContributionHype: bigint;
          readonly isCtoDayOne: boolean;
        };
      }
    | {
        readonly kind: 'AssetSwapRecorded';
        readonly args: {
          readonly epoch: bigint;
          readonly asset: Address;
          readonly token: Address;
          readonly buyer: Address;
          readonly referrer: Address;
          readonly buyQuoteVolume: bigint;
          readonly buyHypeVolume: bigint;
          readonly protocolFeeAsset: bigint;
          readonly potContributionAsset: bigint;
          readonly isCtoDayOne: boolean;
        };
      }
    | {
        readonly kind: 'ArenaAssetConverted';
        readonly args: {
          readonly epoch: bigint;
          readonly asset: Address;
          readonly assetIn: bigint;
          readonly hypeOut: bigint;
          readonly minHypeOut: bigint;
          readonly isEmergency: boolean;
        };
      }
    | {
        readonly kind: 'AssetPotCredited';
        readonly args: {
          readonly asset: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'WinnerBuybackQueued';
        readonly args: {
          readonly epoch: bigint;
          readonly winner: Address;
          readonly quoteAsset: Address;
          readonly hypeAmount: bigint;
        };
      }
    | {
        readonly kind: 'WinnerBuybackDispatched';
        readonly args: {
          readonly winner: Address;
          readonly quoteAsset: Address;
          readonly hypeSpent: bigint;
          readonly quoteReceived: bigint;
        };
      }
    | {
        readonly kind: 'PotFunded';
        readonly args: {
          readonly epoch: bigint;
          readonly funder: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'EpochPotCredited';
        readonly args: {
          readonly targetEpoch: bigint;
          readonly requestedEpoch: bigint;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'TokenWinnerProposed';
        readonly args: {
          readonly epoch: bigint;
          readonly token: Address;
          readonly score: bigint;
          readonly proposer: Address;
        };
      }
    | {
        readonly kind: 'TopReferrerProposed';
        readonly args: {
          readonly epoch: bigint;
          readonly referrer: Address;
          readonly score: bigint;
          readonly rank: bigint;
          readonly proposer: Address;
        };
      }
    | {
        readonly kind: 'EpochFinalized';
        readonly args: {
          readonly epoch: bigint;
          readonly winningToken: Address;
          readonly buybackAmount: bigint;
          readonly referrerTotalAwarded: bigint;
          readonly surplusRolledOver: bigint;
        };
      }
    | {
        readonly kind: 'PrizeClaimed';
        readonly args: {
          readonly referrer: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'PourFeeAccrued';
        readonly args: {
          readonly asset: Address;
          readonly sender: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'PourErc20Converted';
        readonly args: {
          readonly asset: Address;
          readonly clipAmount: bigint;
          readonly hypeReceived: bigint;
        };
      }
    | {
        readonly kind: 'PourBuybackBurned';
        readonly args: {
          readonly pourToken: Address;
          readonly poolId: Hex;
          readonly hypeSpent: bigint;
          readonly pourBurned: bigint;
        };
      }
    | {
        readonly kind: 'FillerFilled';
        readonly args: {
          readonly quoteAsset: Address;
          readonly rewardAsset: Address;
          readonly quoteIn: bigint;
          readonly rewardOut: bigint;
        };
      }
    | {
        readonly kind: 'MilestoneMarketCreated';
        readonly args: {
          readonly marketId: bigint;
          readonly token: Address;
          readonly poolId: Hex;
          readonly startTick: number;
          readonly targetTick: number;
          readonly betCloseAt: number;
          readonly resolveAt: number;
          readonly maxTotalPotKntq: bigint;
        };
      }
    | {
        readonly kind: 'DeathmatchMarketCreated';
        readonly args: {
          readonly marketId: bigint;
          readonly tokenA: Address;
          readonly tokenB: Address;
          readonly betCloseAt: number;
          readonly resolveAt: number;
          readonly maxTotalPotKntq: bigint;
        };
      }
    | {
        readonly kind: 'BetPlaced';
        readonly args: {
          readonly marketId: bigint;
          readonly bettor: Address;
          readonly side: number;
          readonly amountKntq: bigint;
        };
      }
    | {
        readonly kind: 'MilestoneCheckpointed';
        readonly args: {
          readonly marketId: bigint;
          readonly hitCount: number;
          readonly liveTick: number;
          readonly milestoneHit: boolean;
        };
      }
    | {
        readonly kind: 'CheckpointReset';
        readonly args: {
          readonly marketId: bigint;
          readonly liveTick: number;
          readonly challenger: Address;
        };
      }
    | {
        readonly kind: 'DeathmatchStartSampled';
        readonly args: {
          readonly marketId: bigint;
          readonly sampleCount: number;
          readonly tickA: number;
          readonly tickB: number;
          readonly startLocked: boolean;
        };
      }
    | {
        readonly kind: 'DeathmatchEndSampled';
        readonly args: {
          readonly marketId: bigint;
          readonly sampleCount: number;
          readonly tickA: number;
          readonly tickB: number;
          readonly endLocked: boolean;
        };
      }
    | {
        readonly kind: 'MarketResolved';
        readonly args: {
          readonly marketId: bigint;
          readonly outcome: number;
          readonly distributablePot: bigint;
          readonly burnFee: bigint;
          readonly partnerFee: bigint;
        };
      }
    | {
        readonly kind: 'WinningsClaimed';
        readonly args: {
          readonly marketId: bigint;
          readonly claimer: Address;
          readonly payoutKntq: bigint;
        };
      }
    | {
        readonly kind: 'PartnerFeesClaimed';
        readonly args: {
          readonly recipient: Address;
          readonly amountKntq: bigint;
        };
      }
    | {
        readonly kind: 'VaultCreated';
        readonly args: {
          readonly vault: Address;
          readonly manager: Address;
          readonly operator: Address;
          readonly isAiAgent: boolean;
          readonly name: string;
          readonly managerSeedKntq: bigint;
          readonly maxTokenWeightBps: number;
          readonly dailyDrawdownLimitBps: number;
          readonly minTokenAgeSec: number;
        };
      }
    | {
        readonly kind: 'DepositRequested';
        readonly args: {
          readonly user: Address;
          readonly amount: bigint;
          readonly totalPending: bigint;
        };
      }
    | {
        readonly kind: 'DepositCancelled';
        readonly args: {
          readonly user: Address;
          readonly amount: bigint;
        };
      }
    | {
        readonly kind: 'RedeemRequested';
        readonly args: {
          readonly user: Address;
          readonly shares: bigint;
          readonly totalPendingShares: bigint;
        };
      }
    | {
        readonly kind: 'RedeemCancelled';
        readonly args: {
          readonly user: Address;
          readonly shares: bigint;
        };
      }
    | {
        readonly kind: 'EpochSettled';
        readonly args: {
          readonly epochId: bigint;
          readonly navPerShare: bigint;
          readonly highWaterMarkNavPerShare: bigint;
          readonly tradingKntq: bigint;
          readonly totalShares: bigint;
          readonly managerFeeKntq: bigint;
          readonly burnFeeKntq: bigint;
          readonly depositsFilledKntq: bigint;
          readonly redemptionsFilledKntq: bigint;
        };
      }
    | {
        readonly kind: 'RedeemClaimed';
        readonly args: {
          readonly user: Address;
          readonly kntqOut: bigint;
        };
      }
    | {
        readonly kind: 'ManagerFeesClaimed';
        readonly args: {
          readonly manager: Address;
          readonly kntqOut: bigint;
        };
      }
    | {
        readonly kind: 'EmergencyProRataRedeemed';
        readonly args: {
          readonly user: Address;
          readonly sharesBurned: bigint;
          readonly kntqOut: bigint;
          readonly positionsSliced: bigint;
        };
      }
    | {
        readonly kind: 'OperatorPausedByDrawdown';
        readonly args: {
          readonly dayStartEquityKntq: bigint;
          readonly currentBookEquityKntq: bigint;
          readonly dailyDrawdownLimitBps: number;
        };
      }
    | {
        readonly kind: 'VaultTradeExecuted';
        readonly args: {
          readonly caller: Address;
          readonly token: Address;
          readonly isBuy: boolean;
          readonly amountIn: bigint;
          readonly amountOut: bigint;
          readonly tradingKntqAfter: bigint;
          readonly openPositionsCount: number;
        };
      }
    | {
        readonly kind: 'DividendsHarvested';
        readonly args: {
          readonly token: Address;
          readonly kntqHarvested: bigint;
          readonly tradingKntqAfter: bigint;
        };
      }
    | {
        readonly kind: 'OperatorUpdated';
        readonly args: {
          readonly oldOperator: Address;
          readonly newOperator: Address;
        };
      }
    | {
        readonly kind: 'OperatorResumed';
        readonly args: {
          readonly manager: Address;
          readonly resetEquityKntq: bigint;
        };
      }
  );

type ContractRole =
  | 'launchFactory'
  | 'launchHook'
  | 'poolManager'
  | 'zapRouter'
  | 'dividendVault'
  | 'socialFeeVault'
  | 'referralVault'
  | 'dailyArena'
  | 'pourBuybackVault'
  | 'hardAssetFiller'
  | 'pourPredict'
  | 'pourAlphaVaultFactory'
  | 'alphaVault';

function resolveRole(address: Address, contracts: DecoderContracts): ContractRole | null {
  const normalized = getAddress(address);
  if (normalized === getAddress(contracts.launchFactory)) return 'launchFactory';
  if (normalized === getAddress(contracts.launchHook)) return 'launchHook';
  if (normalized === getAddress(contracts.poolManager)) return 'poolManager';
  if (contracts.zapRouter && normalized === getAddress(contracts.zapRouter)) return 'zapRouter';
  if (normalized === getAddress(contracts.dividendVault)) return 'dividendVault';
  if (normalized === getAddress(contracts.socialFeeVault)) return 'socialFeeVault';
  if (normalized === getAddress(contracts.referralVault)) return 'referralVault';
  if (normalized === getAddress(contracts.dailyArena)) return 'dailyArena';
  if (contracts.pourBuybackVault && normalized === getAddress(contracts.pourBuybackVault)) return 'pourBuybackVault';
  if (contracts.hardAssetFiller && normalized === getAddress(contracts.hardAssetFiller)) return 'hardAssetFiller';
  if (contracts.pourPredict && normalized === getAddress(contracts.pourPredict)) return 'pourPredict';
  if (contracts.pourAlphaVaultFactory && normalized === getAddress(contracts.pourAlphaVaultFactory)) {
    return 'pourAlphaVaultFactory';
  }
  if (contracts.alphaVaults?.has(normalized)) return 'alphaVault';
  return null;
}

/** Returns the deduplicated list of contract addresses watched by the POUR indexer. */
export function getWatchedAddresses(contracts: DecoderContracts): Address[] {
  const unique = new Set<Address>([
    getAddress(contracts.launchFactory),
    getAddress(contracts.launchHook),
    getAddress(contracts.poolManager),
    getAddress(contracts.dividendVault),
    getAddress(contracts.socialFeeVault),
    getAddress(contracts.referralVault),
    getAddress(contracts.dailyArena),
  ]);
  if (contracts.pourBuybackVault) {
    unique.add(getAddress(contracts.pourBuybackVault));
  }
  if (contracts.zapRouter) {
    unique.add(getAddress(contracts.zapRouter));
  }
  if (contracts.hardAssetFiller) {
    unique.add(getAddress(contracts.hardAssetFiller));
  }
  if (contracts.pourPredict) {
    unique.add(getAddress(contracts.pourPredict));
  }
  if (contracts.pourAlphaVaultFactory) {
    unique.add(getAddress(contracts.pourAlphaVaultFactory));
  }
  if (contracts.alphaVaults) {
    for (const vault of contracts.alphaVaults) {
      unique.add(getAddress(vault));
    }
  }
  return [...unique];
}

function normalizeCtoSplits(raw: unknown): DecodedCtoSplit[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const entry = item as { account: Address; bps: number | bigint };
    return {
      account: getAddress(entry.account),
      bps: Number(entry.bps),
    };
  });
}

function tryDecode<TAbi extends readonly unknown[]>(
  abi: TAbi,
  log: RawRpcLog,
): { readonly eventName: string; readonly args: Record<string, unknown> } | null {
  try {
    const decoded = decodeEventLog({
      abi,
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
      strict: true,
    });
    if (!decoded.eventName) {
      return null;
    }
    return {
      eventName: decoded.eventName,
      args: (decoded.args ?? {}) as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}

/** Decodes a raw EVM log against `@pour/shared` ABIs, returning `null` for foreign or unrecognized events. */
export function decodePourLog(
  log: RawRpcLog,
  contracts: DecoderContracts,
  blockTimestamp: number,
): DecodedPourEvent | null {
  if (log.removed || log.topics.length === 0) {
    return null;
  }

  let checksumAddress: Address;
  try {
    checksumAddress = getAddress(log.address);
  } catch {
    return null;
  }

  const role = resolveRole(checksumAddress, contracts);
  if (!role) {
    return null;
  }

  const envelope: EventEnvelope = {
    id: `${log.transactionHash.toLowerCase()}:${log.logIndex}`,
    blockNumber: log.blockNumber,
    blockTimestamp,
    txHash: log.transactionHash.toLowerCase() as Hex,
    logIndex: log.logIndex,
    address: checksumAddress,
  };

  switch (role) {
    case 'launchFactory': {
      const d = tryDecode(LAUNCH_FACTORY_ABI, log);
      if (!d || d.eventName !== 'TokenLaunched') return null;
      return {
        ...envelope,
        kind: 'TokenLaunched',
        args: {
          token: getAddress(d.args.token as Address),
          poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
          creator: getAddress(d.args.creator as Address),
          quoteAsset: getAddress(d.args.quoteAsset as Address),
          vaultMode: Number(d.args.vaultMode),
          ctoOriginAddress: getAddress(d.args.ctoOriginAddress as Address),
          devTokensOut: d.args.devTokensOut as bigint,
        },
      };
    }

    case 'launchHook': {
      const d = tryDecode(LAUNCH_HOOK_ABI, log);
      if (!d) return null;
      switch (d.eventName) {
        case 'PoolRegistered':
          return {
            ...envelope,
            kind: 'PoolRegistered',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              token: getAddress(d.args.token as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              creator: getAddress(d.args.creator as Address),
              totalFeeBps: Number(d.args.totalFeeBps),
              vaultMode: Number(d.args.vaultMode),
            },
          };
        case 'PoolFeeLowered':
          return {
            ...envelope,
            kind: 'PoolFeeLowered',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              previousFeeBps: Number(d.args.previousFeeBps),
              newFeeBps: Number(d.args.newFeeBps),
            },
          };
        case 'PoolFeeLocked':
          return {
            ...envelope,
            kind: 'PoolFeeLocked',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              lockedFeeBps: Number(d.args.lockedFeeBps),
            },
          };
        case 'DevBuyBypassUpdated':
          return {
            ...envelope,
            kind: 'DevBuyBypassUpdated',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              active: Boolean(d.args.active),
            },
          };
        case 'SwapFeeRouted':
          return {
            ...envelope,
            kind: 'SwapFeeRouted',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              totalFee: d.args.totalFee as bigint,
              protocolFee: d.args.protocolFee as bigint,
              sniperExcess: d.args.sniperExcess as bigint,
              creatorFee: d.args.creatorFee as bigint,
              referrer: getAddress(d.args.referrer as Address),
            },
          };
        case 'SwapFeeDeferred':
          return {
            ...envelope,
            kind: 'SwapFeeDeferred',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              totalFee: d.args.totalFee as bigint,
              referrer: getAddress(d.args.referrer as Address),
            },
          };
        case 'TokenBuybackAccrued':
          return {
            ...envelope,
            kind: 'TokenBuybackAccrued',
            args: {
              token: getAddress(d.args.token as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              sender: getAddress(d.args.sender as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'TokenBuybackBurned':
          return {
            ...envelope,
            kind: 'TokenBuybackBurned',
            args: {
              token: getAddress(d.args.token as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              quoteSpent: d.args.quoteSpent as bigint,
              tokenBurned: d.args.tokenBurned as bigint,
            },
          };
        case 'TeamFeesClaimed':
          return {
            ...envelope,
            kind: 'TeamFeesClaimed',
            args: {
              recipient: getAddress(d.args.recipient as Address),
              asset: getAddress(d.args.asset as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'CtoTakeoverProposed':
          return {
            ...envelope,
            kind: 'CtoTakeoverProposed',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              token: getAddress(d.args.token as Address),
              previousCreator: getAddress(d.args.previousCreator as Address),
              proposedLead: getAddress(d.args.proposedLead as Address),
              executableAt: Number(d.args.executableAt),
              proposedSplits: normalizeCtoSplits(d.args.proposedSplits),
            },
          };
        case 'CtoTakeoverVetoed':
          return {
            ...envelope,
            kind: 'CtoTakeoverVetoed',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              token: getAddress(d.args.token as Address),
              creator: getAddress(d.args.creator as Address),
              cooldownUntil: Number(d.args.cooldownUntil),
            },
          };
        case 'CtoTakeoverCancelled':
          return {
            ...envelope,
            kind: 'CtoTakeoverCancelled',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              token: getAddress(d.args.token as Address),
              proposedLead: getAddress(d.args.proposedLead as Address),
            },
          };
        case 'CtoTakeoverExecuted':
          return {
            ...envelope,
            kind: 'CtoTakeoverExecuted',
            args: {
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              token: getAddress(d.args.token as Address),
              previousCreator: getAddress(d.args.previousCreator as Address),
              newCreator: getAddress(d.args.newCreator as Address),
              newTeamSplits: normalizeCtoSplits(d.args.newTeamSplits),
            },
          };
        default:
          return null;
      }
    }

    case 'poolManager': {
      const d = tryDecode(POOL_MANAGER_ABI, log);
      if (!d) return null;
      if (d.eventName === 'Swap') {
        return {
          ...envelope,
          kind: 'PoolSwap',
          args: {
            id: (d.args.id as Hex).toLowerCase() as Hex,
            sender: getAddress(d.args.sender as Address),
            amount0: d.args.amount0 as bigint,
            amount1: d.args.amount1 as bigint,
            sqrtPriceX96: d.args.sqrtPriceX96 as bigint,
            liquidity: d.args.liquidity as bigint,
            tick: Number(d.args.tick),
            fee: Number(d.args.fee),
          },
        };
      }
      if (d.eventName === 'Initialize') {
        const hooks = getAddress(d.args.hooks as Address);
        if (hooks !== getAddress(contracts.launchHook)) {
          return null;
        }
        return {
          ...envelope,
          kind: 'PoolInitialized',
          args: {
            id: (d.args.id as Hex).toLowerCase() as Hex,
            currency0: getAddress(d.args.currency0 as Address),
            currency1: getAddress(d.args.currency1 as Address),
            fee: Number(d.args.fee),
            tickSpacing: Number(d.args.tickSpacing),
            hooks,
            sqrtPriceX96: d.args.sqrtPriceX96 as bigint,
            tick: Number(d.args.tick),
          },
        };
      }
      return null;
    }

    case 'zapRouter': {
      const d = tryDecode(ZAP_ROUTER_ABI, log);
      if (!d) return null;
      if (d.eventName === 'ZapBuy') {
        return {
          ...envelope,
          kind: 'ZapBuy',
          args: {
            poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
            buyer: getAddress(d.args.buyer as Address),
            token: getAddress(d.args.token as Address),
            quoteAsset: getAddress(d.args.quoteAsset as Address),
            hypeIn: d.args.hypeIn as bigint,
            memeOut: d.args.memeOut as bigint,
            referrer: getAddress(d.args.referrer as Address),
          },
        };
      }
      if (d.eventName === 'ZapSell') {
        return {
          ...envelope,
          kind: 'ZapSell',
          args: {
            poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
            seller: getAddress(d.args.seller as Address),
            token: getAddress(d.args.token as Address),
            quoteAsset: getAddress(d.args.quoteAsset as Address),
            memeIn: d.args.memeIn as bigint,
            amountOut: d.args.amountOut as bigint,
            keepQuote: Boolean(d.args.keepQuote),
            referrer: getAddress(d.args.referrer as Address),
          },
        };
      }
      return null;
    }

    case 'dividendVault': {
      const d = tryDecode(HARD_ASSET_DIVIDEND_VAULT_ABI, log);
      if (!d) return null;
      switch (d.eventName) {
        case 'TokenRegistered':
          return {
            ...envelope,
            kind: 'DividendTokenRegistered',
            args: {
              token: getAddress(d.args.token as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              rewardAsset: getAddress(d.args.rewardAsset as Address),
            },
          };
        case 'QuoteAccrued':
          return {
            ...envelope,
            kind: 'DividendQuoteAccrued',
            args: {
              token: getAddress(d.args.token as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              amount: d.args.amount as bigint,
              pendingQuote: d.args.pendingQuote as bigint,
            },
          };
        case 'DividendsDistributed':
          return {
            ...envelope,
            kind: 'DividendsDistributed',
            args: {
              token: getAddress(d.args.token as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              rewardAsset: getAddress(d.args.rewardAsset as Address),
              quoteClip: d.args.quoteClip as bigint,
              rewardDistributed: d.args.rewardDistributed as bigint,
              accRewardPerShare: d.args.accRewardPerShare as bigint,
              isEmergency: Boolean(d.args.isEmergency),
            },
          };
        case 'DividendClaimed':
          return {
            ...envelope,
            kind: 'DividendClaimed',
            args: {
              token: getAddress(d.args.token as Address),
              account: getAddress(d.args.account as Address),
              rewardAsset: getAddress(d.args.rewardAsset as Address),
              amount: d.args.amount as bigint,
            },
          };
        default:
          return null;
      }
    }

    case 'socialFeeVault': {
      const d = tryDecode(SOCIAL_FEE_VAULT_ABI, log);
      if (!d) return null;
      switch (d.eventName) {
        case 'SocialFeeCredited':
          return {
            ...envelope,
            kind: 'SocialFeeCredited',
            args: {
              token: getAddress(d.args.token as Address),
              handleHash: (d.args.handleHash as Hex).toLowerCase() as Hex,
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'HandleBound':
          return {
            ...envelope,
            kind: 'HandleBound',
            args: {
              handleHash: (d.args.handleHash as Hex).toLowerCase() as Hex,
              xUserId: d.args.xUserId as bigint,
              wallet: getAddress(d.args.wallet as Address),
            },
          };
        case 'SocialFeeClaimed':
          return {
            ...envelope,
            kind: 'SocialFeeClaimed',
            args: {
              token: getAddress(d.args.token as Address),
              handleHash: (d.args.handleHash as Hex).toLowerCase() as Hex,
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              recipient: getAddress(d.args.recipient as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'BoundWalletTransferred':
          return {
            ...envelope,
            kind: 'BoundWalletTransferred',
            args: {
              handleHash: (d.args.handleHash as Hex).toLowerCase() as Hex,
              previousWallet: getAddress(d.args.previousWallet as Address),
              newWallet: getAddress(d.args.newWallet as Address),
            },
          };
        case 'ExpiredSocialFeeSwept':
          return {
            ...envelope,
            kind: 'ExpiredSocialFeeSwept',
            args: {
              token: getAddress(d.args.token as Address),
              handleHash: (d.args.handleHash as Hex).toLowerCase() as Hex,
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              amount: d.args.amount as bigint,
            },
          };
        default:
          return null;
      }
    }

    case 'referralVault': {
      const d = tryDecode(REFERRAL_VAULT_ABI, log);
      if (!d) return null;
      if (d.eventName === 'ReferralCredited') {
        return {
          ...envelope,
          kind: 'ReferralCredited',
          args: {
            referrer: getAddress(d.args.referrer as Address),
            asset: getAddress(d.args.asset as Address),
            amount: d.args.amount as bigint,
          },
        };
      }
      if (d.eventName === 'ReferralClaimed') {
        return {
          ...envelope,
          kind: 'ReferralClaimed',
          args: {
            referrer: getAddress(d.args.referrer as Address),
            asset: getAddress(d.args.asset as Address),
            amount: d.args.amount as bigint,
          },
        };
      }
      return null;
    }

    case 'dailyArena': {
      const d = tryDecode(DAILY_ARENA_ABI, log);
      if (!d) return null;
      switch (d.eventName) {
        case 'HypeSwapRecorded':
          return {
            ...envelope,
            kind: 'HypeSwapRecorded',
            args: {
              epoch: d.args.epoch as bigint,
              token: getAddress(d.args.token as Address),
              buyer: getAddress(d.args.buyer as Address),
              referrer: getAddress(d.args.referrer as Address),
              buyHypeVolume: d.args.buyHypeVolume as bigint,
              protocolFeeHype: d.args.protocolFeeHype as bigint,
              potContributionHype: d.args.potContributionHype as bigint,
              isCtoDayOne: Boolean(d.args.isCtoDayOne),
            },
          };
        case 'AssetSwapRecorded':
          return {
            ...envelope,
            kind: 'AssetSwapRecorded',
            args: {
              epoch: d.args.epoch as bigint,
              asset: getAddress(d.args.asset as Address),
              token: getAddress(d.args.token as Address),
              buyer: getAddress(d.args.buyer as Address),
              referrer: getAddress(d.args.referrer as Address),
              buyQuoteVolume: d.args.buyQuoteVolume as bigint,
              buyHypeVolume: d.args.buyHypeVolume as bigint,
              protocolFeeAsset: d.args.protocolFeeAsset as bigint,
              potContributionAsset: d.args.potContributionAsset as bigint,
              isCtoDayOne: Boolean(d.args.isCtoDayOne),
            },
          };
        case 'ArenaAssetConverted':
          return {
            ...envelope,
            kind: 'ArenaAssetConverted',
            args: {
              epoch: d.args.epoch as bigint,
              asset: getAddress(d.args.asset as Address),
              assetIn: d.args.assetIn as bigint,
              hypeOut: d.args.hypeOut as bigint,
              minHypeOut: d.args.minHypeOut as bigint,
              isEmergency: Boolean(d.args.isEmergency),
            },
          };
        case 'AssetPotCredited':
          return {
            ...envelope,
            kind: 'AssetPotCredited',
            args: {
              asset: getAddress(d.args.asset as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'WinnerBuybackQueued':
          return {
            ...envelope,
            kind: 'WinnerBuybackQueued',
            args: {
              epoch: d.args.epoch as bigint,
              winner: getAddress(d.args.winner as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              hypeAmount: d.args.hypeAmount as bigint,
            },
          };
        case 'WinnerBuybackDispatched':
          return {
            ...envelope,
            kind: 'WinnerBuybackDispatched',
            args: {
              winner: getAddress(d.args.winner as Address),
              quoteAsset: getAddress(d.args.quoteAsset as Address),
              hypeSpent: d.args.hypeSpent as bigint,
              quoteReceived: d.args.quoteReceived as bigint,
            },
          };
        case 'PotFunded':
          return {
            ...envelope,
            kind: 'PotFunded',
            args: {
              epoch: d.args.epoch as bigint,
              funder: getAddress(d.args.funder as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'EpochPotCredited':
          return {
            ...envelope,
            kind: 'EpochPotCredited',
            args: {
              targetEpoch: d.args.targetEpoch as bigint,
              requestedEpoch: d.args.requestedEpoch as bigint,
              amount: d.args.amount as bigint,
            },
          };
        case 'TokenWinnerProposed':
          return {
            ...envelope,
            kind: 'TokenWinnerProposed',
            args: {
              epoch: d.args.epoch as bigint,
              token: getAddress(d.args.token as Address),
              score: d.args.score as bigint,
              proposer: getAddress(d.args.proposer as Address),
            },
          };
        case 'TopReferrerProposed':
          return {
            ...envelope,
            kind: 'TopReferrerProposed',
            args: {
              epoch: d.args.epoch as bigint,
              referrer: getAddress(d.args.referrer as Address),
              score: d.args.score as bigint,
              rank: d.args.rank as bigint,
              proposer: getAddress(d.args.proposer as Address),
            },
          };
        case 'EpochFinalized':
          return {
            ...envelope,
            kind: 'EpochFinalized',
            args: {
              epoch: d.args.epoch as bigint,
              winningToken: getAddress(d.args.winningToken as Address),
              buybackAmount: d.args.buybackAmount as bigint,
              referrerTotalAwarded: d.args.referrerTotalAwarded as bigint,
              surplusRolledOver: d.args.surplusRolledOver as bigint,
            },
          };
        case 'PrizeClaimed':
          return {
            ...envelope,
            kind: 'PrizeClaimed',
            args: {
              referrer: getAddress(d.args.referrer as Address),
              amount: d.args.amount as bigint,
            },
          };
        default:
          return null;
      }
    }

    case 'pourBuybackVault': {
      const d = tryDecode(POUR_BUYBACK_VAULT_ABI, log);
      if (!d) return null;
      switch (d.eventName) {
        case 'FeeAccrued':
          return {
            ...envelope,
            kind: 'PourFeeAccrued',
            args: {
              asset: getAddress(d.args.asset as Address),
              sender: getAddress(d.args.sender as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'Erc20ConvertedToHype':
          return {
            ...envelope,
            kind: 'PourErc20Converted',
            args: {
              asset: getAddress(d.args.asset as Address),
              clipAmount: d.args.clipAmount as bigint,
              hypeReceived: d.args.hypeReceived as bigint,
            },
          };
        case 'PourBuybackBurned':
          return {
            ...envelope,
            kind: 'PourBuybackBurned',
            args: {
              pourToken: getAddress(d.args.pourToken as Address),
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              hypeSpent: d.args.hypeSpent as bigint,
              pourBurned: d.args.pourBurned as bigint,
            },
          };
        default:
          return null;
      }
    }

    case 'hardAssetFiller': {
      const d = tryDecode(HARD_ASSET_FILLER_ABI, log);
      if (!d || d.eventName !== 'Filled') return null;
      return {
        ...envelope,
        kind: 'FillerFilled',
        args: {
          quoteAsset: getAddress(d.args.quoteAsset as Address),
          rewardAsset: getAddress(d.args.rewardAsset as Address),
          quoteIn: d.args.quoteIn as bigint,
          rewardOut: d.args.rewardOut as bigint,
        },
      };
    }

    case 'pourPredict': {
      const d = tryDecode(POUR_PREDICT_ABI, log);
      if (!d) return null;
      switch (d.eventName) {
        case 'MilestoneMarketCreated':
          return {
            ...envelope,
            kind: 'MilestoneMarketCreated',
            args: {
              marketId: d.args.marketId as bigint,
              token: getAddress(d.args.token as Address),
              poolId: (d.args.poolId as Hex).toLowerCase() as Hex,
              startTick: Number(d.args.startTick),
              targetTick: Number(d.args.targetTick),
              betCloseAt: Number(d.args.betCloseAt),
              resolveAt: Number(d.args.resolveAt),
              maxTotalPotKntq: d.args.maxTotalPotKntq as bigint,
            },
          };
        case 'DeathmatchMarketCreated':
          return {
            ...envelope,
            kind: 'DeathmatchMarketCreated',
            args: {
              marketId: d.args.marketId as bigint,
              tokenA: getAddress(d.args.tokenA as Address),
              tokenB: getAddress(d.args.tokenB as Address),
              betCloseAt: Number(d.args.betCloseAt),
              resolveAt: Number(d.args.resolveAt),
              maxTotalPotKntq: d.args.maxTotalPotKntq as bigint,
            },
          };
        case 'BetPlaced':
          return {
            ...envelope,
            kind: 'BetPlaced',
            args: {
              marketId: d.args.marketId as bigint,
              bettor: getAddress(d.args.bettor as Address),
              side: Number(d.args.side),
              amountKntq: d.args.amountKntq as bigint,
            },
          };
        case 'MilestoneCheckpointed':
          return {
            ...envelope,
            kind: 'MilestoneCheckpointed',
            args: {
              marketId: d.args.marketId as bigint,
              hitCount: Number(d.args.hitCount),
              liveTick: Number(d.args.liveTick),
              milestoneHit: Boolean(d.args.milestoneHit),
            },
          };
        case 'CheckpointReset':
          return {
            ...envelope,
            kind: 'CheckpointReset',
            args: {
              marketId: d.args.marketId as bigint,
              liveTick: Number(d.args.liveTick),
              challenger: getAddress(d.args.challenger as Address),
            },
          };
        case 'DeathmatchStartSampled':
          return {
            ...envelope,
            kind: 'DeathmatchStartSampled',
            args: {
              marketId: d.args.marketId as bigint,
              sampleCount: Number(d.args.sampleCount),
              tickA: Number(d.args.tickA),
              tickB: Number(d.args.tickB),
              startLocked: Boolean(d.args.startLocked),
            },
          };
        case 'DeathmatchEndSampled':
          return {
            ...envelope,
            kind: 'DeathmatchEndSampled',
            args: {
              marketId: d.args.marketId as bigint,
              sampleCount: Number(d.args.sampleCount),
              tickA: Number(d.args.tickA),
              tickB: Number(d.args.tickB),
              endLocked: Boolean(d.args.endLocked),
            },
          };
        case 'MarketResolved':
          return {
            ...envelope,
            kind: 'MarketResolved',
            args: {
              marketId: d.args.marketId as bigint,
              outcome: Number(d.args.outcome),
              distributablePot: d.args.distributablePot as bigint,
              burnFee: d.args.burnFee as bigint,
              partnerFee: d.args.partnerFee as bigint,
            },
          };
        case 'WinningsClaimed':
          return {
            ...envelope,
            kind: 'WinningsClaimed',
            args: {
              marketId: d.args.marketId as bigint,
              claimer: getAddress(d.args.claimer as Address),
              payoutKntq: d.args.payoutKntq as bigint,
            },
          };
        case 'PartnerFeesClaimed':
          return {
            ...envelope,
            kind: 'PartnerFeesClaimed',
            args: {
              recipient: getAddress(d.args.recipient as Address),
              amountKntq: d.args.amountKntq as bigint,
            },
          };
        default:
          return null;
      }
    }

    case 'pourAlphaVaultFactory': {
      const d = tryDecode(POUR_ALPHA_VAULT_FACTORY_ABI, log);
      if (!d || d.eventName !== 'VaultCreated') return null;
      return {
        ...envelope,
        kind: 'VaultCreated',
        args: {
          vault: getAddress(d.args.vault as Address),
          manager: getAddress(d.args.manager as Address),
          operator: getAddress(d.args.operator as Address),
          isAiAgent: Boolean(d.args.isAiAgent),
          name: String(d.args.name),
          managerSeedKntq: d.args.managerSeedKntq as bigint,
          maxTokenWeightBps: Number(d.args.maxTokenWeightBps),
          dailyDrawdownLimitBps: Number(d.args.dailyDrawdownLimitBps),
          minTokenAgeSec: Number(d.args.minTokenAgeSec),
        },
      };
    }

    case 'alphaVault': {
      const d = tryDecode(POUR_ALPHA_VAULT_ABI, log);
      if (!d) return null;
      switch (d.eventName) {
        case 'DepositRequested':
          return {
            ...envelope,
            kind: 'DepositRequested',
            args: {
              user: getAddress(d.args.user as Address),
              amount: d.args.amount as bigint,
              totalPending: d.args.totalPending as bigint,
            },
          };
        case 'DepositCancelled':
          return {
            ...envelope,
            kind: 'DepositCancelled',
            args: {
              user: getAddress(d.args.user as Address),
              amount: d.args.amount as bigint,
            },
          };
        case 'RedeemRequested':
          return {
            ...envelope,
            kind: 'RedeemRequested',
            args: {
              user: getAddress(d.args.user as Address),
              shares: d.args.shares as bigint,
              totalPendingShares: d.args.totalPendingShares as bigint,
            },
          };
        case 'RedeemCancelled':
          return {
            ...envelope,
            kind: 'RedeemCancelled',
            args: {
              user: getAddress(d.args.user as Address),
              shares: d.args.shares as bigint,
            },
          };
        case 'EpochSettled':
          return {
            ...envelope,
            kind: 'EpochSettled',
            args: {
              epochId: d.args.epochId as bigint,
              navPerShare: d.args.navPerShare as bigint,
              highWaterMarkNavPerShare: d.args.highWaterMarkNavPerShare as bigint,
              tradingKntq: d.args.tradingKntq as bigint,
              totalShares: d.args.totalShares as bigint,
              managerFeeKntq: d.args.managerFeeKntq as bigint,
              burnFeeKntq: d.args.burnFeeKntq as bigint,
              depositsFilledKntq: d.args.depositsFilledKntq as bigint,
              redemptionsFilledKntq: d.args.redemptionsFilledKntq as bigint,
            },
          };
        case 'RedeemClaimed':
          return {
            ...envelope,
            kind: 'RedeemClaimed',
            args: {
              user: getAddress(d.args.user as Address),
              kntqOut: d.args.kntqOut as bigint,
            },
          };
        case 'ManagerFeesClaimed':
          return {
            ...envelope,
            kind: 'ManagerFeesClaimed',
            args: {
              manager: getAddress(d.args.manager as Address),
              kntqOut: d.args.kntqOut as bigint,
            },
          };
        case 'EmergencyProRataRedeemed':
          return {
            ...envelope,
            kind: 'EmergencyProRataRedeemed',
            args: {
              user: getAddress(d.args.user as Address),
              sharesBurned: d.args.sharesBurned as bigint,
              kntqOut: d.args.kntqOut as bigint,
              positionsSliced: d.args.positionsSliced as bigint,
            },
          };
        case 'OperatorPausedByDrawdown':
          return {
            ...envelope,
            kind: 'OperatorPausedByDrawdown',
            args: {
              dayStartEquityKntq: d.args.dayStartEquityKntq as bigint,
              currentBookEquityKntq: d.args.currentBookEquityKntq as bigint,
              dailyDrawdownLimitBps: Number(d.args.dailyDrawdownLimitBps),
            },
          };
        case 'VaultTradeExecuted':
          return {
            ...envelope,
            kind: 'VaultTradeExecuted',
            args: {
              caller: getAddress(d.args.caller as Address),
              token: getAddress(d.args.token as Address),
              isBuy: Boolean(d.args.isBuy),
              amountIn: d.args.amountIn as bigint,
              amountOut: d.args.amountOut as bigint,
              tradingKntqAfter: d.args.tradingKntqAfter as bigint,
              openPositionsCount: Number(d.args.openPositionsCount),
            },
          };
        case 'DividendsHarvested':
          return {
            ...envelope,
            kind: 'DividendsHarvested',
            args: {
              token: getAddress(d.args.token as Address),
              kntqHarvested: d.args.kntqHarvested as bigint,
              tradingKntqAfter: d.args.tradingKntqAfter as bigint,
            },
          };
        case 'OperatorUpdated':
          return {
            ...envelope,
            kind: 'OperatorUpdated',
            args: {
              oldOperator: getAddress(d.args.oldOperator as Address),
              newOperator: getAddress(d.args.newOperator as Address),
            },
          };
        case 'OperatorResumed':
          return {
            ...envelope,
            kind: 'OperatorResumed',
            args: {
              manager: getAddress(d.args.manager as Address),
              resetEquityKntq: d.args.resetEquityKntq as bigint,
            },
          };
        default:
          return null;
      }
    }
  }
}
