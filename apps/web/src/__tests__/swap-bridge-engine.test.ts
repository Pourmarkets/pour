import { ELYSIUM_ADDRESSES, ELYSIUM_MAINNET } from '@pour/shared';
import { decodeFunctionData, zeroAddress } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { requestBridgeQuote } from '@/lib/bridge';
import {
  ELYSIUM_SWAP_ASSETS,
  buildElysiumSwapRoute,
  computeMinAmountOut,
  encodeUniversalRouterV4Swap,
  getElysiumSwapAssetBySymbol,
} from '@/lib/swap';
import { SUPPORTED_WEB_CHAINS, createWagmiConfig } from '@/lib/wagmi';

describe('Elysium Swap Engine & Multi-Chain Bridge Client', () => {
  it('exposes all 10 live Elysium V4 assets and resolves 1-hop and 2-hop routes accurately', () => {
    expect(ELYSIUM_SWAP_ASSETS).toHaveLength(10);
    expect(getElysiumSwapAssetBySymbol('kntq')?.address).toBe(ELYSIUM_ADDRESSES.KNTQ);
    expect(getElysiumSwapAssetBySymbol('wNVDAx')?.address).toBe(ELYSIUM_ADDRESSES.WNVDAX);

    // 1-hop native HYPE -> KNTQ
    const r1 = buildElysiumSwapRoute(zeroAddress, ELYSIUM_ADDRESSES.KNTQ);
    expect(r1?.hopCount).toBe(1);
    expect(r1?.routeSymbols).toEqual(['HYPE', 'KNTQ']);
    expect(r1?.singlePool?.zeroForOne).toBe(true);
    expect(r1?.singlePool?.fee).toBe(3000);

    // 1-hop kHYPE -> HYPE uses 100/1 fee tier
    const rKhype = buildElysiumSwapRoute(ELYSIUM_ADDRESSES.KHYPE, zeroAddress);
    expect(rKhype?.hopCount).toBe(1);
    expect(rKhype?.singlePool?.fee).toBe(100);
    expect(rKhype?.singlePool?.tickSpacing).toBe(1);
    expect(rKhype?.singlePool?.zeroForOne).toBe(false);

    // 2-hop wNVDAx -> HYPE -> KNTQ
    const r2 = buildElysiumSwapRoute(ELYSIUM_ADDRESSES.WNVDAX, ELYSIUM_ADDRESSES.KNTQ);
    expect(r2?.hopCount).toBe(2);
    expect(r2?.routeSymbols).toEqual(['wNVDAx', 'HYPE', 'KNTQ']);
    expect(r2?.multiHopPath).toHaveLength(2);
    expect(r2?.multiHopPath?.[0]?.intermediateCurrency).toBe(zeroAddress);
    expect(r2?.multiHopPath?.[1]?.intermediateCurrency).toBe(ELYSIUM_ADDRESSES.KNTQ);

    // Same token rejected
    expect(buildElysiumSwapRoute(zeroAddress, zeroAddress)).toBeNull();
  });

  it('encodes UniversalRouter v2.2.0 execute(0x10) calldata for both 1-hop (0x06) and 2-hop (0x07 + minHopPriceX36)', () => {
    const route1 = buildElysiumSwapRoute(zeroAddress, ELYSIUM_ADDRESSES.KNTQ)!;
    const encoded1 = encodeUniversalRouterV4Swap({
      route: route1,
      amountIn: 100_000_000_000_000_000n,
      minAmountOut: 35_000_000_000_000_000_000n,
      deadline: 1_900_000_000n,
    });
    expect(encoded1.to).toBe(ELYSIUM_ADDRESSES.UniversalRouter);
    expect(encoded1.value).toBe(100_000_000_000_000_000n);
    expect(encoded1.commands).toBe('0x10');

    const route2 = buildElysiumSwapRoute(ELYSIUM_ADDRESSES.UBTC, ELYSIUM_ADDRESSES.KNTQ)!;
    const encoded2 = encodeUniversalRouterV4Swap({
      route: route2,
      amountIn: 100_000n,
      minAmountOut: 10_000_000_000_000_000_000n,
      deadline: 1_900_000_000n,
    });
    expect(encoded2.value).toBe(0n);
    const decoded2 = decodeFunctionData({
      abi: [
        {
          type: 'function',
          name: 'execute',
          stateMutability: 'payable',
          inputs: [
            { name: 'commands', type: 'bytes' },
            { name: 'inputs', type: 'bytes[]' },
            { name: 'deadline', type: 'uint256' },
          ],
          outputs: [],
        },
      ],
      data: encoded2.data,
    });
    expect(decoded2.args[0]).toBe('0x10');
    expect(decoded2.args[1][0]).toContain('070c0f');
    expect(computeMinAmountOut(1000n, 100)).toBe(990n);
  });

  it('registers all 9 chains (Elysium Mainnet/Testnet + 7 bridge source chains) in Wagmi config', () => {
    expect(SUPPORTED_WEB_CHAINS.map((c) => c.id)).toEqual([
      99901, 99801, 8453, 42161, 1, 999, 10, 56, 137,
    ]);
    const cfg = createWagmiConfig();
    expect(cfg.chains.map((c) => c.id)).toContain(ELYSIUM_MAINNET.id);
    expect(cfg.chains.map((c) => c.id)).toContain(8453);
    expect(cfg.chains.map((c) => c.id)).toContain(999);
  });

  it('calls Pour server bridge proxy cleanly via requestBridgeQuote', async () => {
    const mockFetch = vi.fn(() =>
      Promise.resolve(new Response(
        JSON.stringify({
          requestId: '0x' + 'aa'.repeat(32),
          originChainId: 8453,
          destinationChainId: 99901,
          originCurrency: zeroAddress,
          destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
          amountIn: '50000000000000000',
          amountInFormatted: '0.05',
          amountInUsd: '78.66',
          amountOut: '1137371902073553937',
          amountOutFormatted: '1.137371',
          amountOutMin: '1125998183052818397',
          amountOutUsd: '78.52',
          gasFeeUsd: '0.02',
          relayerFeeUsd: '0.14',
          priceImpactPct: '-0.18',
          timeEstimateSec: 1,
          steps: [
            {
              id: 'deposit',
              kind: 'transaction',
              action: 'Confirm bridge deposit',
              description: 'Base ETH -> Elysium HYPE',
              tx: {
                to: '0xa5f565650890fba1824ee0f21ebbbf660a179934',
                data: '0x1234',
                value: '50000000000000000',
                chainId: 8453,
              },
            },
          ],
        }),
        { status: 200 },
      )),
    ) as unknown as typeof fetch;

    const quote = await requestBridgeQuote(
      {
        user: '0xfe4E75816551d9ca1635036385d55B11BE583fC2',
        originChainId: 8453,
        destinationChainId: 99901,
        originCurrency: zeroAddress,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '50000000000000000',
      },
      { apiUrl: 'https://api.pourmarkets.xyz', fetchImpl: mockFetch },
    );

    expect(quote.amountOutFormatted).toBe('1.137371');
    expect(quote.steps[0]?.tx.chainId).toBe(8453);
  });
});
