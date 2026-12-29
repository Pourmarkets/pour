import { getAddress, zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_BRIDGE_SOURCE_CHAIN_IDS,
  BRIDGE_DESTINATION_TOKENS,
  BRIDGE_SOURCE_CHAINS,
  BridgeQuoteRequestSchema,
  ELYSIUM_ADDRESSES,
  HYPER_EVM_MAINNET,
  PERMIT2_ABI,
  UNIVERSAL_ROUTER_ABI,
  isAllowedBridgeSourceToken,
} from '../index.js';

describe('@pour/shared swap & bridge catalog', () => {
  it('exposes canonical UniversalRouter v2.2.0, Permit2 ABI, and HyperEVM chain definition', () => {
    expect(getAddress(ELYSIUM_ADDRESSES.UniversalRouter)).toBe(
      '0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a',
    );
    expect(UNIVERSAL_ROUTER_ABI[0]?.name).toBe('execute');
    expect(PERMIT2_ABI.map((entry) => entry.name)).toEqual(['allowance', 'approve']);
    expect(HYPER_EVM_MAINNET.id).toBe(999);
    expect(HYPER_EVM_MAINNET.nativeCurrency.symbol).toBe('HYPE');
  });

  it('defines all 7 whitelisted EVM source chains and 3 Elysium destination tokens with valid checksummed addresses', () => {
    expect(BRIDGE_SOURCE_CHAINS).toHaveLength(7);
    expect(ALLOWED_BRIDGE_SOURCE_CHAIN_IDS.has(8453)).toBe(true);
    expect(ALLOWED_BRIDGE_SOURCE_CHAIN_IDS.has(42161)).toBe(true);
    expect(ALLOWED_BRIDGE_SOURCE_CHAIN_IDS.has(1)).toBe(true);
    expect(ALLOWED_BRIDGE_SOURCE_CHAIN_IDS.has(999)).toBe(true);
    expect(BRIDGE_DESTINATION_TOKENS.map((t) => t.symbol)).toEqual(['HYPE', 'KNTQ', 'USDC']);

    for (const chain of BRIDGE_SOURCE_CHAINS) {
      for (const token of chain.tokens) {
        expect(getAddress(token.address)).toBe(token.address);
        expect(isAllowedBridgeSourceToken(chain.id, token.address)).toBe(true);
      }
    }
    expect(isAllowedBridgeSourceToken(999999, zeroAddress)).toBe(false);
  });

  it('validates BridgeQuoteRequestSchema strictly for whitelisted source chains and Elysium destination tokens', () => {
    const valid = BridgeQuoteRequestSchema.parse({
      user: '0xfe4E75816551d9ca1635036385d55B11BE583fC2',
      originChainId: 8453,
      originCurrency: zeroAddress,
      destinationCurrency: ELYSIUM_ADDRESSES.KNTQ,
      amount: '50000000000000000',
    });
    expect(valid.destinationChainId).toBe(99901);

    expect(() =>
      BridgeQuoteRequestSchema.parse({
        user: '0xfe4E75816551d9ca1635036385d55B11BE583fC2',
        originChainId: 123456,
        originCurrency: zeroAddress,
        destinationCurrency: ELYSIUM_ADDRESSES.HYPE,
        amount: '100',
      }),
    ).toThrow();
  });
});
