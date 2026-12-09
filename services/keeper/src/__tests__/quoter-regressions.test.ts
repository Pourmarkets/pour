import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Hex, getAddress, parseEther, zeroAddress } from 'viem';
import { runArenaLoop } from '../arenaLoop.js';
import { runBuybackLoop } from '../buybackLoop.js';
import { runDividendLoop } from '../dividendLoop.js';
import {
  Q96,
  computeV4PoolStateSlot,
  createOnChainQuoteProvider,
  decodeV4SqrtPriceX96,
  quoteFromSqrtPriceX96,
} from '../quoter.js';

const TOK_A = getAddress('0x100000000000000000000000000000000000901d');
const REWARD_GOLD = getAddress('0x7777777777777777777777777777777777777777');
const REF_2 = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');
const TX_HASH = `0x${'ff'.repeat(32)}` as Hex;

describe('Keeper audit regressions (quoter, reward cooldown, WHYPE fast-path, dedup)', () => {
  it('computes exact BigInt V3/V4 spot quotes and decodes packed V4 slot0 sqrtPriceX96', () => {
    // At sqrtPriceX96 = 2 * Q96, price(token1/token0) = 4.0
    const out0to1 = quoteFromSqrtPriceX96({
      amountIn: parseEther('10'),
      sqrtPriceX96: 2n * Q96,
      zeroForOne: true,
      feePips: 3_000n, // 0.30%
    });
    expect(out0to1).toBe((parseEther('10') * 997_000n * 4n) / 1_000_000n);

    const out1to0 = quoteFromSqrtPriceX96({
      amountIn: parseEther('40'),
      sqrtPriceX96: 2n * Q96,
      zeroForOne: false,
      feePips: 10_000n, // 1.00%
    });
    expect(out1to0).toBe((parseEther('40') * 990_000n) / (1_000_000n * 4n));

    const poolId = `0x${'12'.repeat(32)}` as Hex;
    expect(computeV4PoolStateSlot(poolId)).toMatch(/^0x[0-9a-f]{64}$/);

    // Packed slot0 word: upper bits hold tick/fees, lower 160 bits hold sqrtPriceX96
    const packedWord = `0x${((12345n << 160n) | (2n * Q96)).toString(16).padStart(64, '0')}` as Hex;
    expect(decodeV4SqrtPriceX96(packedWord)).toBe(2n * Q96);
  });

  it('enforces rewardAsset cooldownSeconds rather than quoteAsset cooldownSeconds in dividendLoop', async () => {
    const now = 1_700_000_200;
    const sendConvert = vi.fn(async () => TX_HASH);
    const reports = await runDividendLoop({
      gateway: {
        getTokenState: vi.fn(async () => ({
          token: TOK_A,
          quoteAsset: zeroAddress,
          rewardAsset: REWARD_GOLD,
          eligibleSupply: parseEther('1000'),
          pendingQuote: parseEther('5'),
          lastConvertAt: now - 100, // quote cooldown (60s) elapsed, reward cooldown (600s) STILL active
          firstPendingSince: now - 100,
          registered: true,
        })),
        getQuoteAssetConfig: vi.fn(async (asset) =>
          asset === zeroAddress
            ? { minConvertAmount: parseEther('1'), maxClipQuote: parseEther('10'), cooldownSeconds: 60, maxImpactBps: 300 }
            : { minConvertAmount: parseEther('1'), maxClipQuote: parseEther('10'), cooldownSeconds: 600, maxImpactBps: 300 },
        ),
        getFillerQuoteState: vi.fn(async () => null),
        quoteDexSwap: vi.fn(async () => parseEther('10')),
        sendConvertAndDistribute: sendConvert,
        sendEmergencyConvertWithTwap: vi.fn(async () => TX_HASH),
      },
      candidateTokens: [TOK_A],
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(reports[0]?.action).toBe('skipped_cooldown');
    expect(sendConvert).not.toHaveBeenCalled();
  });

  it('unwraps WHYPE 1:1 in buybackLoop even when WHYPE has no AssetRegistry config', async () => {
    const sendConvert = vi.fn(async () => TX_HASH);
    const reports = await runBuybackLoop({
      gateway: {
        getVaultState: vi.fn(async () => ({
          configLocked: false,
          protoToken: zeroAddress,
          protoPoolId: `0x${'00'.repeat(32)}` as Hex,
          pendingHype: 0n,
          maxClipHype: 0n,
          cooldownSeconds: 0,
          lastBurnAt: 0,
          whype: ELYSIUM_ADDRESSES.WHYPE,
        })),
        getPendingErc20State: vi.fn(async () => ({ pending: parseEther('4'), lastConvertAt: 1_700_000_000 })),
        getQuoteAssetConfig: vi.fn(async () => null),
        quoteErc20ToHypeOut: vi.fn(async () => 0n),
        quoteHypeToProtoOut: vi.fn(async () => 0n),
        sendConvertErc20ToHype: sendConvert,
        sendExecuteBuybackBurn: vi.fn(async () => TX_HASH),
      },
      erc20QuoteAssets: [ELYSIUM_ADDRESSES.WHYPE],
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => 1_700_000_010,
    });

    expect(reports[0]).toMatchObject({ kind: 'convert_erc20', status: 'executed', clipAmount: parseEther('4') });
    expect(sendConvert).toHaveBeenCalledTimes(1);
  });

  it('deduplicates mixed-case candidateReferrers before calling proposeTopReferrer', async () => {
    const epoch = 19_675n;
    const proposeRef = vi.fn(async () => TX_HASH);
    await runArenaLoop({
      gateway: {
        getEpochState: vi.fn(async () => ({
          epoch,
          finalized: false,
          potHype: parseEther('10'),
          leadingToken: TOK_A,
          leadingTokenScore: parseEther('5'),
          topReferrers: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
          pendingHookArenaPot: 0n,
        })),
        getTokenScore: vi.fn(async () => 0n),
        getReferrerScore: vi.fn(async () => parseEther('25')),
        sendFlushArenaPot: vi.fn(async () => TX_HASH),
        sendProposeTokenWinner: vi.fn(async () => TX_HASH),
        sendProposeTopReferrer: proposeRef,
        sendFinalizeEpoch: vi.fn(async () => TX_HASH),
      },
      targetEpochs: [epoch],
      candidateTokens: [],
      candidateReferrers: [REF_2, REF_2.toLowerCase() as typeof REF_2],
      dryRun: false,
      now: () => Number((epoch + 1n) * 86_400n) + 60,
    });

    expect(proposeRef).toHaveBeenCalledTimes(1);
  });

  it('queries AssetRegistry.getPairRoute with raw zeroAddress for native HYPE and rejects zero v3FeeTier', async () => {
    const mockPool = getAddress('0x5555555555555555555555555555555555555555');
    const registry = getAddress('0x6666666666666666666666666666666666666666');
    const seenPairArgs: unknown[] = [];

    const readContract = vi.fn(async (req: { functionName: string; args?: readonly unknown[] }) => {
      if (req.functionName === 'getPairRoute') {
        seenPairArgs.push(req.args);
        // Return feeTier=0 for USDC->HYPE to verify zero feeTier returns 0n
        if (req.args?.[0] === ELYSIUM_ADDRESSES.USDC) {
          return [mockPool, 0] as const;
        }
        return [mockPool, 3_000] as const;
      }
      if (req.functionName === 'token0') return ELYSIUM_ADDRESSES.WHYPE;
      if (req.functionName === 'slot0') return [2n * Q96, 0, 0, 0, 0, 0, true] as const;
      return 0n;
    });

    const quoter = createOnChainQuoteProvider({
      publicClient: { readContract } as never,
      assetRegistry: registry,
      launchHook: zeroAddress,
      poolManager: zeroAddress,
    });

    const hypeToGold = await quoter.quoteDexSwap({
      quoteAsset: zeroAddress,
      rewardAsset: REWARD_GOLD,
      clipAmount: parseEther('10'),
    });
    expect(seenPairArgs[0]).toEqual([zeroAddress, REWARD_GOLD]);
    expect(hypeToGold).toBe((parseEther('10') * 997_000n * 4n) / 1_000_000n);

    const usdcToHypeZeroFee = await quoter.quoteErc20ToHypeOut(ELYSIUM_ADDRESSES.USDC, parseEther('10'));
    expect(seenPairArgs[1]).toEqual([ELYSIUM_ADDRESSES.USDC, zeroAddress]);
    expect(usdcToHypeZeroFee).toBe(0n);
  });
});
