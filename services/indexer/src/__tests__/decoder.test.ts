import { describe, expect, it } from 'vitest';
import {
  DAILY_ARENA_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  LAUNCH_FACTORY_ABI,
  LAUNCH_HOOK_ABI,
  POOL_MANAGER_ABI,
  POUR_BUYBACK_VAULT_ABI,
  REFERRAL_VAULT_ABI,
  SOCIAL_FEE_VAULT_ABI,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  keccak256,
  parseAbiParameters,
  toBytes,
  zeroAddress,
} from 'viem';
import { decodePourLog, type DecoderContracts, type RawRpcLog } from '../decoder.js';

const CONTRACTS: DecoderContracts = {
  launchFactory: getAddress('0x1000000000000000000000000000000000000001'),
  launchHook: getAddress('0x20000000000000000000000000000000000020CC'),
  dividendVault: getAddress('0x3000000000000000000000000000000000000003'),
  socialFeeVault: getAddress('0x4000000000000000000000000000000000000004'),
  referralVault: getAddress('0x5000000000000000000000000000000000000005'),
  dailyArena: getAddress('0x6000000000000000000000000000000000000006'),
  pourBuybackVault: getAddress('0x7000000000000000000000000000000000000007'),
  poolManager: getAddress('0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1'),
};

const TX_HASH: Hex = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const POOL_ID: Hex = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TOKEN = getAddress('0x999999999999999999999999999999999999901d');
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const REWARD = getAddress('0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65');

function makeLog(address: Address, topics: readonly (Hex | Hex[] | null)[], data: Hex, logIndex = 0): RawRpcLog {
  return {
    address,
    topics: topics.filter((topic): topic is Hex => typeof topic === 'string'),
    data,
    blockNumber: 12345n,
    transactionHash: TX_HASH,
    logIndex,
  };
}

describe('decodePourLog', () => {
  it('decodes LaunchFactory TokenLaunched and LaunchHook PoolRegistered & SwapFeeRouted logs', () => {
    const launchedTopics = encodeEventTopics({
      abi: LAUNCH_FACTORY_ABI,
      eventName: 'TokenLaunched',
      args: { token: TOKEN, poolId: POOL_ID, creator: CREATOR },
    });
    const launchedData = encodeAbiParameters(
      parseAbiParameters('address quoteAsset, uint8 vaultMode, address ctoOriginAddress, uint256 devTokensOut'),
      [zeroAddress, 2, zeroAddress, 1_000_000n],
    );
    const launched = decodePourLog(makeLog(CONTRACTS.launchFactory, launchedTopics, launchedData, 1), CONTRACTS, 1_700_000_100);
    expect(launched?.kind).toBe('TokenLaunched');
    if (launched?.kind === 'TokenLaunched') {
      expect(launched.id).toBe(`${TX_HASH}:1`);
      expect(launched.blockTimestamp).toBe(1_700_000_100);
      expect(launched.args.token).toBe(TOKEN);
      expect(launched.args.poolId).toBe(POOL_ID);
      expect(launched.args.vaultMode).toBe(2);
      expect(launched.args.devTokensOut).toBe(1_000_000n);
    }

    const regTopics = encodeEventTopics({
      abi: LAUNCH_HOOK_ABI,
      eventName: 'PoolRegistered',
      args: { poolId: POOL_ID, token: TOKEN, quoteAsset: zeroAddress },
    });
    const regData = encodeAbiParameters(
      parseAbiParameters('address creator, uint16 totalFeeBps, uint8 vaultMode'),
      [CREATOR, 200, 2],
    );
    const reg = decodePourLog(makeLog(CONTRACTS.launchHook, regTopics, regData, 0), CONTRACTS, 1_700_000_100);
    expect(reg?.kind).toBe('PoolRegistered');
    if (reg?.kind === 'PoolRegistered') {
      expect(reg.args.totalFeeBps).toBe(200);
      expect(reg.args.creator).toBe(CREATOR);
    }

    const feeTopics = encodeEventTopics({
      abi: LAUNCH_HOOK_ABI,
      eventName: 'SwapFeeRouted',
      args: { poolId: POOL_ID, quoteAsset: zeroAddress },
    });
    const feeData = encodeAbiParameters(
      parseAbiParameters('uint256 totalFee, uint256 protocolFee, uint256 sniperExcess, uint256 creatorFee, address referrer'),
      [2000n, 400n, 0n, 1600n, CREATOR],
    );
    const routed = decodePourLog(makeLog(CONTRACTS.launchHook, feeTopics, feeData, 2), CONTRACTS, 1_700_000_100);
    expect(routed?.kind).toBe('SwapFeeRouted');
    if (routed?.kind === 'SwapFeeRouted') {
      expect(routed.args.totalFee).toBe(2000n);
      expect(routed.args.referrer).toBe(CREATOR);
    }
  });

  it('decodes PoolManager Swap, DividendVault, SocialFeeVault, ReferralVault, DailyArena, and PourBuybackVault logs', () => {
    const swapTopics = encodeEventTopics({
      abi: POOL_MANAGER_ABI,
      eventName: 'Swap',
      args: { id: POOL_ID, sender: CREATOR },
    });
    const swapData = encodeAbiParameters(
      parseAbiParameters('int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee'),
      [-1000n, 50000n, 1n << 96n, 999999n, 0, 0],
    );
    const swap = decodePourLog(makeLog(CONTRACTS.poolManager, swapTopics, swapData, 3), CONTRACTS, 1_700_000_100);
    expect(swap?.kind).toBe('PoolSwap');
    if (swap?.kind === 'PoolSwap') {
      expect(swap.args.amount0).toBe(-1000n);
      expect(swap.args.amount1).toBe(50000n);
    }

    const divTopics = encodeEventTopics({
      abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
      eventName: 'DividendsDistributed',
      args: { token: TOKEN, quoteAsset: zeroAddress, rewardAsset: REWARD },
    });
    const divData = encodeAbiParameters(
      parseAbiParameters('uint256 quoteClip, uint256 rewardDistributed, uint256 accRewardPerShare, bool isEmergency'),
      [500n, 125n, 10n ** 36n, false],
    );
    const div = decodePourLog(makeLog(CONTRACTS.dividendVault, divTopics, divData, 4), CONTRACTS, 1_700_000_100);
    expect(div?.kind).toBe('DividendsDistributed');

    const handleHash = keccak256(toBytes('trader_x'));
    const socialTopics = encodeEventTopics({
      abi: SOCIAL_FEE_VAULT_ABI,
      eventName: 'SocialFeeCredited',
      args: { token: TOKEN, handleHash, quoteAsset: zeroAddress },
    });
    const socialData = encodeAbiParameters(parseAbiParameters('uint256 amount'), [800n]);
    const social = decodePourLog(makeLog(CONTRACTS.socialFeeVault, socialTopics, socialData, 5), CONTRACTS, 1_700_000_100);
    expect(social?.kind).toBe('SocialFeeCredited');

    const refTopics = encodeEventTopics({
      abi: REFERRAL_VAULT_ABI,
      eventName: 'ReferralCredited',
      args: { referrer: CREATOR, asset: zeroAddress },
    });
    const refData = encodeAbiParameters(parseAbiParameters('uint256 amount'), [100n]);
    const ref = decodePourLog(makeLog(CONTRACTS.referralVault, refTopics, refData, 6), CONTRACTS, 1_700_000_100);
    expect(ref?.kind).toBe('ReferralCredited');

    const arenaTopics = encodeEventTopics({
      abi: DAILY_ARENA_ABI,
      eventName: 'HypeSwapRecorded',
      args: { epoch: 19675n, token: TOKEN, buyer: CREATOR },
    });
    const arenaData = encodeAbiParameters(
      parseAbiParameters(
        'address referrer, uint256 buyHypeVolume, uint256 protocolFeeHype, uint256 potContributionHype, bool isCtoDayOne',
      ),
      [zeroAddress, 300_000_000_000_000_000n, 400n, 60n, true],
    );
    const arena = decodePourLog(makeLog(CONTRACTS.dailyArena, arenaTopics, arenaData, 7), CONTRACTS, 1_700_000_100);
    expect(arena?.kind).toBe('HypeSwapRecorded');
    if (arena?.kind === 'HypeSwapRecorded') {
      expect(arena.args.epoch).toBe(19675n);
      expect(arena.args.isCtoDayOne).toBe(true);
    }

    const pourTopics = encodeEventTopics({
      abi: POUR_BUYBACK_VAULT_ABI,
      eventName: 'PourBuybackBurned',
      args: { pourToken: TOKEN, poolId: POOL_ID },
    });
    const pourData = encodeAbiParameters(parseAbiParameters('uint256 hypeSpent, uint256 pourBurned'), [1000n, 50000n]);
    const pour = decodePourLog(makeLog(CONTRACTS.pourBuybackVault!, pourTopics, pourData, 8), CONTRACTS, 1_700_000_100);
    expect(pour?.kind).toBe('PourBuybackBurned');
  });

  it('cleanly ignores foreign addresses, unknown event topics, and removed logs without throwing', () => {
    const unknownTopic: Hex = keccak256(toBytes('ForeignUnknownEvent(uint256)'));
    expect(
      decodePourLog(
        makeLog(getAddress('0xdead00000000000000000000000000000000beef'), [unknownTopic], '0x'),
        CONTRACTS,
        1_700_000_100,
      ),
    ).toBeNull();

    expect(decodePourLog(makeLog(CONTRACTS.launchHook, [unknownTopic], '0x'), CONTRACTS, 1_700_000_100)).toBeNull();
    expect(decodePourLog(makeLog(CONTRACTS.launchHook, [], '0x'), CONTRACTS, 1_700_000_100)).toBeNull();

    // DevBuyBypassUpdated must decode cleanly
    const bypassTopics = encodeEventTopics({
      abi: LAUNCH_HOOK_ABI,
      eventName: 'DevBuyBypassUpdated',
      args: { poolId: POOL_ID },
    });
    const bypassData = encodeAbiParameters(parseAbiParameters('bool active'), [true]);
    const bypass = decodePourLog(makeLog(CONTRACTS.launchHook, bypassTopics, bypassData, 9), CONTRACTS, 1_700_000_100);
    expect(bypass?.kind).toBe('DevBuyBypassUpdated');
    if (bypass?.kind === 'DevBuyBypassUpdated') {
      expect(bypass.args.poolId).toBe(POOL_ID);
      expect(bypass.args.active).toBe(true);
    }

    // PoolManager.Initialize with POUR LaunchHook decodes; foreign hook address is ignored
    const initTopicsPour = encodeEventTopics({
      abi: POOL_MANAGER_ABI,
      eventName: 'Initialize',
      args: { id: POOL_ID, currency0: zeroAddress, currency1: TOKEN },
    });
    const initDataPour = encodeAbiParameters(
      parseAbiParameters('uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick'),
      [0, 200, CONTRACTS.launchHook, 1n << 96n, 0],
    );
    const initPour = decodePourLog(
      makeLog(CONTRACTS.poolManager, initTopicsPour, initDataPour, 10),
      CONTRACTS,
      1_700_000_100,
    );
    expect(initPour?.kind).toBe('PoolInitialized');

    const foreignHooks = getAddress('0xdead0000000000000000000000000000000020CC');
    const initDataForeign = encodeAbiParameters(
      parseAbiParameters('uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick'),
      [3000, 60, foreignHooks, 1n << 96n, 0],
    );
    expect(
      decodePourLog(makeLog(CONTRACTS.poolManager, initTopicsPour, initDataForeign, 11), CONTRACTS, 1_700_000_100),
    ).toBeNull();

    const validTopics = encodeEventTopics({
      abi: LAUNCH_HOOK_ABI,
      eventName: 'PoolFeeLocked',
      args: { poolId: POOL_ID },
    });
    const validData = encodeAbiParameters(parseAbiParameters('uint16 lockedFeeBps'), [200]);
    expect(
      decodePourLog(
        { ...makeLog(CONTRACTS.launchHook, validTopics, validData), removed: true },
        CONTRACTS,
        1_700_000_100,
      ),
    ).toBeNull();
  });

  it('decodes all five v5 multi-asset and winner-buyback DailyArena events accurately', () => {
    const quoteAsset = getAddress('0x0000000000000000000000000000000000000abc');
    const buyer = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const referrer = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');

    const assetSwapTopics = encodeEventTopics({
      abi: DAILY_ARENA_ABI,
      eventName: 'AssetSwapRecorded',
      args: { epoch: 20500n, asset: quoteAsset, token: TOKEN },
    });
    const assetSwapData = encodeAbiParameters(
      parseAbiParameters(
        'address buyer, address referrer, uint256 buyQuoteVolume, uint256 buyHypeVolume, uint256 protocolFeeAsset, uint256 potContributionAsset, bool isCtoDayOne',
      ),
      [buyer, referrer, 500_000_000n, 300_000_000_000_000_000n, 1_000_000n, 200_000n, true],
    );
    const assetSwap = decodePourLog(
      makeLog(CONTRACTS.dailyArena, assetSwapTopics, assetSwapData, 20),
      CONTRACTS,
      1_700_000_200,
    );
    expect(assetSwap?.kind).toBe('AssetSwapRecorded');
    if (assetSwap?.kind === 'AssetSwapRecorded') {
      expect(assetSwap.args).toEqual({
        epoch: 20500n,
        asset: quoteAsset,
        token: TOKEN,
        buyer,
        referrer,
        buyQuoteVolume: 500_000_000n,
        buyHypeVolume: 300_000_000_000_000_000n,
        protocolFeeAsset: 1_000_000n,
        potContributionAsset: 200_000n,
        isCtoDayOne: true,
      });
    }

    const convertedTopics = encodeEventTopics({
      abi: DAILY_ARENA_ABI,
      eventName: 'ArenaAssetConverted',
      args: { epoch: 20500n, asset: quoteAsset },
    });
    const convertedData = encodeAbiParameters(
      parseAbiParameters('uint256 assetIn, uint256 hypeOut, uint256 minHypeOut, bool isEmergency'),
      [200_000n, 4_000_000_000_000_000_000n, 3_800_000_000_000_000_000n, false],
    );
    const converted = decodePourLog(
      makeLog(CONTRACTS.dailyArena, convertedTopics, convertedData, 21),
      CONTRACTS,
      1_700_000_210,
    );
    expect(converted?.kind).toBe('ArenaAssetConverted');
    if (converted?.kind === 'ArenaAssetConverted') {
      expect(converted.args).toEqual({
        epoch: 20500n,
        asset: quoteAsset,
        assetIn: 200_000n,
        hypeOut: 4_000_000_000_000_000_000n,
        minHypeOut: 3_800_000_000_000_000_000n,
        isEmergency: false,
      });
    }

    const potCreditedTopics = encodeEventTopics({
      abi: DAILY_ARENA_ABI,
      eventName: 'AssetPotCredited',
      args: { asset: quoteAsset },
    });
    const potCreditedData = encodeAbiParameters(parseAbiParameters('uint256 amount'), [750_000n]);
    const potCredited = decodePourLog(
      makeLog(CONTRACTS.dailyArena, potCreditedTopics, potCreditedData, 22),
      CONTRACTS,
      1_700_000_220,
    );
    expect(potCredited?.kind).toBe('AssetPotCredited');
    if (potCredited?.kind === 'AssetPotCredited') {
      expect(potCredited.args).toEqual({ asset: quoteAsset, amount: 750_000n });
    }

    const queuedTopics = encodeEventTopics({
      abi: DAILY_ARENA_ABI,
      eventName: 'WinnerBuybackQueued',
      args: { epoch: 20500n, winner: TOKEN, quoteAsset },
    });
    const queuedData = encodeAbiParameters(parseAbiParameters('uint256 hypeAmount'), [10_000_000_000_000_000_000n]);
    const queued = decodePourLog(
      makeLog(CONTRACTS.dailyArena, queuedTopics, queuedData, 23),
      CONTRACTS,
      1_700_000_230,
    );
    expect(queued?.kind).toBe('WinnerBuybackQueued');
    if (queued?.kind === 'WinnerBuybackQueued') {
      expect(queued.args).toEqual({
        epoch: 20500n,
        winner: TOKEN,
        quoteAsset,
        hypeAmount: 10_000_000_000_000_000_000n,
      });
    }

    const dispatchedTopics = encodeEventTopics({
      abi: DAILY_ARENA_ABI,
      eventName: 'WinnerBuybackDispatched',
      args: { winner: TOKEN, quoteAsset },
    });
    const dispatchedData = encodeAbiParameters(parseAbiParameters('uint256 hypeSpent, uint256 quoteReceived'), [
      5_000_000_000_000_000_000n,
      125_000_000n,
    ]);
    const dispatched = decodePourLog(
      makeLog(CONTRACTS.dailyArena, dispatchedTopics, dispatchedData, 24),
      CONTRACTS,
      1_700_000_240,
    );
    expect(dispatched?.kind).toBe('WinnerBuybackDispatched');
    if (dispatched?.kind === 'WinnerBuybackDispatched') {
      expect(dispatched.args).toEqual({
        winner: TOKEN,
        quoteAsset,
        hypeSpent: 5_000_000_000_000_000_000n,
        quoteReceived: 125_000_000n,
      });
    }
  });
});
