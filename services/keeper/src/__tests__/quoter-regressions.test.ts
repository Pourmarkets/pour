import { ELYSIUM_ADDRESSES, computeV4PoolStateSlot, decodeV4SqrtPriceX96 } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  type Address,
  type Hex,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  parseEther,
  toFunctionSelector,
  zeroAddress,
} from 'viem';
import { runArenaLoop } from '../arenaLoop.js';
import { runBuybackLoop } from '../buybackLoop.js';
import { runDividendLoop } from '../dividendLoop.js';
import * as quoterModule from '../quoter.js';
import {
  BUYBACK_QUOTE_SHIM_CODE,
  Q96,
  buildErc20SimulationStateOverride,
  createOnChainQuoteProvider,
} from '../quoter.js';

const TOK_A = getAddress('0x100000000000000000000000000000000000901d');
const REWARD_GOLD = getAddress('0x7777777777777777777777777777777777777777');
const REF_2 = getAddress('0xcccccccccccccccccccccccccccccccccccccccc');
const TX_HASH = `0x${'ff'.repeat(32)}` as Hex;

function encodeUint256(value: bigint): Hex {
  return encodeAbiParameters([{ type: 'uint256' }], [value]);
}

describe('Keeper audit regressions (eth_call router quoter, reward cooldown, WHYPE fast-path, dedup)', () => {
  it('deletes quoteFromSqrtPriceX96 and decodes packed V4 slot0 sqrtPriceX96 for filler reads', () => {
    expect('quoteFromSqrtPriceX96' in quoterModule).toBe(false);

    const poolId = `0x${'12'.repeat(32)}` as Hex;
    expect(computeV4PoolStateSlot(poolId)).toMatch(/^0x[0-9a-f]{64}$/);

    const packedWord = `0x${((12345n << 160n) | (2n * Q96)).toString(16).padStart(64, '0')}` as Hex;
    expect(decodeV4SqrtPriceX96(packedWord)).toBe(2n * Q96);

    const override = buildErc20SimulationStateOverride({
      token: ELYSIUM_ADDRESSES.USDC,
      owner: REF_2,
      spender: ELYSIUM_ADDRESSES.SwapRouter02,
      amount: 1_000_000n,
    });
    expect(override).toHaveLength(1);
    expect(override[0]?.address).toBe(getAddress(ELYSIUM_ADDRESSES.USDC));
    expect(override[0]?.stateDiff?.length).toBe(10); // 5 standard ERC-20 (balance, allowance) slot pairs
  });

  it('enforces rewardAsset cooldownSeconds rather than quoteAsset cooldownSeconds in dividendLoop', async () => {
    const now = 1_700_000_200;
    const sendConvert = vi.fn(() => Promise.resolve(TX_HASH));
    const reports = await runDividendLoop({
      gateway: {
        getTokenState: vi.fn(() => Promise.resolve({
          token: TOK_A,
          quoteAsset: zeroAddress,
          rewardAsset: REWARD_GOLD,
          eligibleSupply: parseEther('1000'),
          pendingQuote: parseEther('5'),
          lastConvertAt: now - 100, // quote cooldown (60s) elapsed, reward cooldown (600s) STILL active
          firstPendingSince: now - 100,
          registered: true,
        })),
        getQuoteAssetConfig: vi.fn((asset) =>
          Promise.resolve(asset === zeroAddress
            ? { minConvertAmount: parseEther('1'), maxClipQuote: parseEther('10'), cooldownSeconds: 60, maxImpactBps: 300 }
            : { minConvertAmount: parseEther('1'), maxClipQuote: parseEther('10'), cooldownSeconds: 600, maxImpactBps: 300 }),
        ),
        getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
        quoteDexSwap: vi.fn(() => Promise.resolve(parseEther('10'))),
        sendConvertAndDistribute: sendConvert,
        sendEmergencyConvertWithTwap: vi.fn(() => Promise.resolve(TX_HASH)),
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
    const sendConvert = vi.fn(() => Promise.resolve(TX_HASH));
    const reports = await runBuybackLoop({
      gateway: {
        getVaultState: vi.fn(() => Promise.resolve({
          configLocked: false,
          pourToken: zeroAddress,
          pourPoolId: `0x${'00'.repeat(32)}` as Hex,
          pendingHype: 0n,
          maxClipHype: 0n,
          cooldownSeconds: 0,
          lastBurnAt: 0,
          whype: ELYSIUM_ADDRESSES.WHYPE,
        })),
        getPendingErc20State: vi.fn(() => Promise.resolve({ pending: parseEther('4'), lastConvertAt: 1_700_000_000 })),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(0n)),
        quoteHypeToPourOut: vi.fn(() => Promise.resolve(0n)),
        sendConvertErc20ToHype: sendConvert,
        sendExecuteBuybackBurn: vi.fn(() => Promise.resolve(TX_HASH)),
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
    const proposeRef = vi.fn(() => Promise.resolve(TX_HASH));
    await runArenaLoop({
      gateway: {
        getEpochState: vi.fn(() => Promise.resolve({
          epoch,
          finalized: false,
          potHype: parseEther('10'),
          leadingToken: TOK_A,
          leadingTokenScore: parseEther('5'),
          topReferrers: [zeroAddress, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
          pendingHookArenaPot: 0n,
        })),
        getTokenScore: vi.fn(() => Promise.resolve(0n)),
        getReferrerScore: vi.fn(() => Promise.resolve(parseEther('25'))),
        sendFlushArenaPot: vi.fn(() => Promise.resolve(TX_HASH)),
        sendProposeTokenWinner: vi.fn(() => Promise.resolve(TX_HASH)),
        sendProposeTopReferrer: proposeRef,
        sendFinalizeEpoch: vi.fn(() => Promise.resolve(TX_HASH)),
      },
      targetEpochs: [epoch],
      candidateTokens: [],
      candidateReferrers: [REF_2, REF_2.toLowerCase() as typeof REF_2],
      dryRun: false,
      now: () => Number((epoch + 1n) * 86_400n) + 60,
    });

    expect(proposeRef).toHaveBeenCalledTimes(1);
  });

  it('simulates SwapRouter02.exactInputSingle via eth_call with balance/ERC20 stateOverride and rejects zero v3FeeTier', async () => {
    const mockPool = getAddress('0x5555555555555555555555555555555555555555');
    const registry = getAddress('0x6666666666666666666666666666666666666666');
    const hook = getAddress('0x777777777777777777777777777777777777901d');
    const buybackVault = getAddress('0x8888888888888888888888888888888888888888');
    const seenPairArgs: unknown[] = [];
    const seenEthCalls: Array<{ to?: Address; value?: bigint; stateOverride?: unknown[] }> = [];

    const readContract = vi.fn((req: { functionName: string; args?: readonly unknown[] }) => { return new Promise((resolve) => { resolve((() => {
      if (req.functionName === 'getPairRoute') {
        seenPairArgs.push(req.args);
        const emptyKey = {
          currency0: zeroAddress,
          currency1: zeroAddress,
          fee: 0,
          tickSpacing: 0,
          hooks: zeroAddress,
        };
        if (req.args?.[0] === ELYSIUM_ADDRESSES.KNTQ) {
          return {
            venue: 1,
            hop1: emptyKey,
            hasHop2: false,
            hop2: emptyKey,
            twapPool: mockPool,
            v3FeeTier: 0,
            maxClipQuote: 0n,
          };
        }
        return {
          venue: 1,
          hop1: emptyKey,
          hasHop2: false,
          hop2: emptyKey,
          twapPool: mockPool,
          v3FeeTier: 500,
          maxClipQuote: 0n,
        };
      }
      if (req.functionName === 'tokenToPoolId') {
        return `0x${'ab'.repeat(32)}` as Hex;
      }
      return 0n;
    })()); }); });

    const call = vi.fn((req: { to?: Address; value?: bigint; stateOverride?: unknown[] }) => { return new Promise((resolve) => { resolve((() => {
      seenEthCalls.push(req);
      if (req.to === hook) {
        return { data: encodeUint256(191_216_581n * 10n ** 18n) };
      }
      // Return realistic impact-adjusted swap outputs
      if (req.value && req.value > 0n) {
        return { data: encodeUint256(619_869_030n) }; // HYPE -> USDC
      }
      return { data: encodeUint256(1_566_836_000_000_000_000n) }; // USDC -> WHYPE
    })()); }); });

    const quoter = createOnChainQuoteProvider({
      publicClient: { readContract, call } as never,
      assetRegistry: registry,
      launchHook: hook,
      poolManager: ELYSIUM_ADDRESSES.PoolManager,
      swapRouter: ELYSIUM_ADDRESSES.SwapRouter02,
      pourBuybackVault: buybackVault,
    });

    // Native HYPE -> USDC simulates SwapRouter02 with msg.value + native balance override
    const hypeToUsdc = await quoter.quoteDexSwap({
      quoteAsset: zeroAddress,
      rewardAsset: ELYSIUM_ADDRESSES.USDC,
      clipAmount: parseEther('10'),
    });
    expect(seenPairArgs[0]).toEqual([zeroAddress, ELYSIUM_ADDRESSES.USDC]);
    expect(hypeToUsdc).toBe(619_869_030n);
    expect(seenEthCalls[0]?.to).toBe(getAddress(ELYSIUM_ADDRESSES.SwapRouter02));
    expect(seenEthCalls[0]?.value).toBe(parseEther('10'));

    // ERC-20 USDC -> HYPE simulates SwapRouter02 with ERC-20 stateDiff override (value = 0n)
    const usdcToHype = await quoter.quoteErc20ToHypeOut(ELYSIUM_ADDRESSES.USDC, 100_000_000n);
    expect(usdcToHype).toBe(1_566_836_000_000_000_000n);
    expect(seenEthCalls[1]?.value).toBe(0n);
    expect(seenEthCalls[1]?.stateOverride).toHaveLength(1);

    // Zero feeTier returns 0n without calling SwapRouter02
    const zeroFee = await quoter.quoteErc20ToHypeOut(ELYSIUM_ADDRESSES.KNTQ, parseEther('10'));
    expect(zeroFee).toBe(0n);

    // HYPE -> $POUR buyback simulates LaunchHook.executePourBuybackBurn with pourBuybackVault balance override
    const pourOut = await quoter.quoteHypeToPourOut(TOK_A, parseEther('10'));
    expect(pourOut).toBe(191_216_581n * 10n ** 18n);
    expect(seenEthCalls[2]?.to).toBe(hook);
  });

  it('quotes 1-hop and 2-hop Uniswap V4 routes through V4Quoter (quoteExactInputSingle and quoteExactInput)', async () => {
    const registry = getAddress('0x6666666666666666666666666666666666666666');
    const hook = getAddress('0x777777777777777777777777777777777777901d');
    const hypeUbtcKey = {
      currency0: zeroAddress,
      currency1: ELYSIUM_ADDRESSES.UBTC,
      fee: 3000,
      tickSpacing: 60,
      hooks: zeroAddress,
    };
    const hypeUsdcKey = {
      currency0: zeroAddress,
      currency1: ELYSIUM_ADDRESSES.USDC,
      fee: 3000,
      tickSpacing: 60,
      hooks: zeroAddress,
    };
    const hypeWSpyxKey = {
      currency0: zeroAddress,
      currency1: ELYSIUM_ADDRESSES.WSPYX,
      fee: 3000,
      tickSpacing: 60,
      hooks: zeroAddress,
    };

    const seenCalls: Array<{ to?: Address; data?: Hex }> = [];
    const readContract = vi.fn((req: { functionName: string; args?: readonly unknown[] }) => { return new Promise((resolve) => { resolve((() => {
      if (req.functionName === 'getPairRoute') {
        const [q, r] = req.args as [Address, Address];
        if (q === zeroAddress && r === ELYSIUM_ADDRESSES.UBTC) {
          return {
            venue: 2,
            hop1: hypeUbtcKey,
            hasHop2: false,
            hop2: { currency0: zeroAddress, currency1: zeroAddress, fee: 0, tickSpacing: 0, hooks: zeroAddress },
            twapPool: zeroAddress,
            v3FeeTier: 0,
            maxClipQuote: parseEther('8'),
          };
        }
        if (q === ELYSIUM_ADDRESSES.USDC && r === ELYSIUM_ADDRESSES.WSPYX) {
          return {
            venue: 2,
            hop1: hypeUsdcKey,
            hasHop2: true,
            hop2: hypeWSpyxKey,
            twapPool: zeroAddress,
            v3FeeTier: 0,
            maxClipQuote: 2_000_000_000n,
          };
        }
      }
      return 0n;
    })()); }); });

    const call = vi.fn((req: { to?: Address; data?: Hex }) => { return new Promise((resolve) => { resolve((() => {
      seenCalls.push(req);
      if (seenCalls.length === 1) {
        return {
          data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [1_143_256n, 95_000n]),
        };
      }
      return {
        data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [2_842_985_411_750_683_768n, 160_000n]),
      };
    })()); }); });

    const quoter = createOnChainQuoteProvider({
      publicClient: { readContract, call } as never,
      assetRegistry: registry,
      launchHook: hook,
      poolManager: ELYSIUM_ADDRESSES.PoolManager,
      v4Quoter: ELYSIUM_ADDRESSES.V4Quoter,
    });

    const oneHopOut = await quoter.quoteDexSwap({
      quoteAsset: zeroAddress,
      rewardAsset: ELYSIUM_ADDRESSES.UBTC,
      clipAmount: parseEther('8'),
    });
    expect(oneHopOut).toBe(1_143_256n);
    expect(seenCalls[0]?.to).toBe(getAddress(ELYSIUM_ADDRESSES.V4Quoter));

    const twoHopOut = await quoter.quoteDexSwap({
      quoteAsset: ELYSIUM_ADDRESSES.USDC,
      rewardAsset: ELYSIUM_ADDRESSES.WSPYX,
      clipAmount: 2_000_000_000n,
    });
    expect(twoHopOut).toBe(2_842_985_411_750_683_768n);
    expect(seenCalls[1]?.to).toBe(getAddress(ELYSIUM_ADDRESSES.V4Quoter));
  });

  it('quotes ERC-20 buyback conversion via V4Quoter when getPairRoute(asset, HYPE) is RouteVenue.V4', async () => {
    const registry = getAddress('0x6666666666666666666666666666666666666666');
    const hook = getAddress('0x777777777777777777777777777777777777901d');
    const hypeKhypeKey = {
      currency0: zeroAddress,
      currency1: ELYSIUM_ADDRESSES.KHYPE,
      fee: 100,
      tickSpacing: 1,
      hooks: zeroAddress,
    };

    const seenCalls: Array<{ to?: Address; data?: Hex }> = [];
    const readContract = vi.fn((req: { functionName: string; args?: readonly unknown[] }) => {
      if (req.functionName === 'getPairRoute') {
        return Promise.resolve({
          venue: 2,
          hop1: hypeKhypeKey,
          hasHop2: false,
          hop2: { currency0: zeroAddress, currency1: zeroAddress, fee: 0, tickSpacing: 0, hooks: zeroAddress },
          twapPool: zeroAddress,
          v3FeeTier: 0,
          maxClipQuote: parseEther('50'),
        });
      }
      return Promise.resolve(0n);
    });
    const call = vi.fn((req: { to?: Address; data?: Hex }) => {
      seenCalls.push(req);
      return Promise.resolve({
        data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [parseEther('10.28'), 85_000n]),
      });
    });

    const quoter = createOnChainQuoteProvider({
      publicClient: { readContract, call } as never,
      assetRegistry: registry,
      launchHook: hook,
      poolManager: ELYSIUM_ADDRESSES.PoolManager,
      v4Quoter: ELYSIUM_ADDRESSES.V4Quoter,
    });

    const hypeOut = await quoter.quoteErc20ToHypeOut(ELYSIUM_ADDRESSES.KHYPE, parseEther('10'));
    expect(hypeOut).toBe(parseEther('10.28'));
    expect(seenCalls).toHaveLength(1);
    expect(seenCalls[0]?.to).toBe(getAddress(ELYSIUM_ADDRESSES.V4Quoter));
  });

  it('simulates direct fee-free LaunchHook.executeTokenBuybackBurn for ERC-20 (KNTQ, USDC) and native HYPE quotes without ZapRouter (BK-C2)', async () => {
    const registry = getAddress('0x6666666666666666666666666666666666666666');
    const hook = getAddress('0x777777777777777777777777777777777777901d');
    const keeper = getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    const buybackVault = getAddress('0x8888888888888888888888888888888888888888');

    // Verify shim bytecode embeds exact LaunchHook selectors and JUMPDEST at 0xd1
    const totalBurnedSel = toFunctionSelector('totalTokenBurned(address)').slice(2);
    const execBuybackSel = toFunctionSelector('executeTokenBuybackBurn(address,uint256,uint256,uint256)').slice(2);
    expect(BUYBACK_QUOTE_SHIM_CODE).toContain(totalBurnedSel);
    expect(BUYBACK_QUOTE_SHIM_CODE).toContain(execBuybackSel);
    const shimBytes = Buffer.from(BUYBACK_QUOTE_SHIM_CODE.slice(2), 'hex');
    expect(shimBytes[0xd1]).toBe(0x5b); // JUMPDEST target for all revert branches

    const seenCalls: Array<{
      to?: Address;
      account?: Address;
      data?: Hex;
      stateOverride?: Array<{ address: Address; code?: Hex }>;
    }> = [];

    const readContract = vi.fn((req: { functionName: string }) => {
      if (req.functionName === 'tokenToPoolId') {
        return Promise.resolve(`0x${'ab'.repeat(32)}` as Hex);
      }
      return Promise.resolve(0n);
    });

    const call = vi.fn(
      (req: {
        to?: Address;
        account?: Address;
        data?: Hex;
        stateOverride?: Array<{ address: Address; code?: Hex }>;
      }) => {
        seenCalls.push(req);
        if (req.to === keeper && req.data) {
          const [simHook, simToken, simClip] = decodeAbiParameters(
            [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
            req.data,
          );
          expect(getAddress(simHook)).toBe(hook);
          expect(getAddress(simToken)).toBe(TOK_A);
          // Exact fee-free output scaled from clipAmount
          return Promise.resolve({ data: encodeUint256(simClip * 100n) });
        }
        if (req.to === hook) {
          // Fallback executePourBuybackBurn path
          return Promise.resolve({ data: encodeUint256(parseEther('555')) });
        }
        return Promise.resolve({ data: '0x' as Hex });
      },
    );

    // ZapRouter intentionally omitted: direct hook simulation must work with zero ZapRouter dependency
    const quoter = createOnChainQuoteProvider({
      publicClient: { readContract, call } as never,
      assetRegistry: registry,
      launchHook: hook,
      poolManager: ELYSIUM_ADDRESSES.PoolManager,
      pourBuybackVault: buybackVault,
      keeperAddress: keeper,
    });

    const kntqBurned = await quoter.quoteTokenBuybackOut({
      token: TOK_A,
      quoteAsset: ELYSIUM_ADDRESSES.KNTQ,
      clipAmount: parseEther('5'),
    });
    expect(kntqBurned).toBe(parseEther('500'));

    const usdcBurned = await quoter.quoteTokenBuybackOut({
      token: TOK_A,
      quoteAsset: ELYSIUM_ADDRESSES.USDC,
      clipAmount: 25_000_000n,
    });
    expect(usdcBurned).toBe(2_500_000_000n);

    const hypeBurned = await quoter.quoteTokenBuybackOut({
      token: TOK_A,
      quoteAsset: zeroAddress,
      clipAmount: parseEther('2'),
    });
    expect(hypeBurned).toBe(parseEther('200'));

    expect(seenCalls).toHaveLength(3);
    for (const c of seenCalls) {
      expect(c.to).toBe(keeper);
      expect(c.stateOverride?.[0]).toEqual({ address: keeper, code: BUYBACK_QUOTE_SHIM_CODE });
    }

    // Without keeperAddress, native HYPE cleanly falls back to simulateNativeHookBuyback (executePourBuybackBurn)
    const fallbackQuoter = createOnChainQuoteProvider({
      publicClient: { readContract, call } as never,
      assetRegistry: registry,
      launchHook: hook,
      poolManager: ELYSIUM_ADDRESSES.PoolManager,
      pourBuybackVault: buybackVault,
    });
    const fallbackHype = await fallbackQuoter.quoteTokenBuybackOut({
      token: TOK_A,
      quoteAsset: zeroAddress,
      clipAmount: parseEther('2'),
    });
    expect(fallbackHype).toBe(parseEther('555'));
    expect(seenCalls[3]?.to).toBe(hook);
  });
});
