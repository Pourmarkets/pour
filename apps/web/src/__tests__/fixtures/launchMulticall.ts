import { type Address, getAddress, zeroAddress } from 'viem';
import { DIVIDEND_REWARD_OPTIONS } from '@/lib/launch';

export const DEFAULT_TEST_CHAIN_TIMESTAMP = 1_765_400_000n;
const MOCK_V3_POOL = getAddress('0x5555000000000000000000000000000000000001');

export interface LaunchMulticallMockConfig {
  readonly enabledQuoteSymbols?: readonly string[];
  readonly enabledRewardSymbols?: readonly string[];
  readonly pairRoutes?: Readonly<Record<string, readonly string[]>>;
  readonly blockTimestamp?: bigint;
  readonly fillerBalances?: Readonly<Record<string, bigint>>;
  readonly fillerRates?: Readonly<
    Record<string, Readonly<Record<string, readonly [bigint, number, number, number]>>>
  >;
  readonly goldTotalSupply?: bigint;
  readonly livePairMarkets?: readonly string[];
}

export function createLaunchAvailabilityMulticallMock(config: LaunchMulticallMockConfig = {}) {
  const symbolByAddr = new Map<string, string>(
    DIVIDEND_REWARD_OPTIONS.map((opt) => [getAddress(opt.address).toLowerCase(), opt.symbol]),
  );
  const enabledQuotes = config.enabledQuoteSymbols ?? ['HYPE', 'USDC'];
  const enabledRewards = config.enabledRewardSymbols ?? ['HYPE', 'USDC'];
  const quoteSet = new Set(enabledQuotes);
  const rewardSet = new Set(enabledRewards);
  const liveMarkets = new Set(config.livePairMarkets ?? enabledQuotes);
  const blockTimestamp = config.blockTimestamp ?? DEFAULT_TEST_CHAIN_TIMESTAMP;

  return (
    contracts: readonly {
      address?: Address;
      functionName?: string;
      args?: readonly unknown[];
    }[],
  ) =>
    contracts.map((call) => {
      if (call.functionName === 'getCurrentBlockTimestamp') {
        return { status: 'success' as const, result: blockTimestamp };
      }
      if (call.functionName === 'isDirectQuoteEnabled') {
        const sym = symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        return { status: 'success' as const, result: quoteSet.has(sym) };
      }
      if (call.functionName === 'isDividendRewardEnabled') {
        const sym = symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        return { status: 'success' as const, result: rewardSet.has(sym) };
      }
      if (call.functionName === 'getPairRoute') {
        const pairSym =
          symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        const rewardSym =
          symbolByAddr.get(getAddress(call.args?.[1] as Address).toLowerCase()) ?? '';
        const routed = config.pairRoutes?.[pairSym]?.includes(rewardSym) ?? false;
        return {
          status: 'success' as const,
          result: routed ? ([MOCK_V3_POOL, 500] as const) : ([zeroAddress, 0] as const),
        };
      }
      if (call.functionName === 'totalSupply') {
        return { status: 'success' as const, result: config.goldTotalSupply ?? 0n };
      }
      if (call.functionName === 'balanceOf') {
        const sym = call.address ? (symbolByAddr.get(getAddress(call.address).toLowerCase()) ?? '') : '';
        return { status: 'success' as const, result: config.fillerBalances?.[sym] ?? 0n };
      }
      if (call.functionName === 'rates') {
        const pairSym =
          symbolByAddr.get(getAddress(call.args?.[0] as Address).toLowerCase()) ?? '';
        const rewardSym =
          symbolByAddr.get(getAddress(call.args?.[1] as Address).toLowerCase()) ?? '';
        const rate = config.fillerRates?.[pairSym]?.[rewardSym] ?? ([0n, 0, 0, 0] as const);
        return { status: 'success' as const, result: rate };
      }
      if (call.functionName === 'extsload') {
        return { status: 'success' as const, result: `0x${'00'.repeat(32)}` };
      }
      if (call.functionName === 'slot0') {
        const hasLiveUsdc = liveMarkets.has('USDC');
        return {
          status: 'success' as const,
          result: hasLiveUsdc
            ? ([1n << 96n, 0, 0, 0, 0, 0, true] as const)
            : ([0n, 0, 0, 0, 0, 0, false] as const),
        };
      }
      if (call.functionName === 'liquidity') {
        const hasLiveUsdc = liveMarkets.has('USDC');
        return { status: 'success' as const, result: hasLiveUsdc ? 10_000_000n : 0n };
      }
      return { status: 'failure' as const };
    });
}
