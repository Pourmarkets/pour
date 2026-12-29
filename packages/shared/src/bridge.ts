import { type Address, maxUint256, zeroAddress } from 'viem';
import { z } from 'zod';
import { ELYSIUM_ADDRESSES, ELYSIUM_MAINNET, HYPER_EVM_MAINNET } from './chain.js';
import { AddressSchema } from './schemas.js';

/** Deterministic read-only address used for preview bridge quotes before wallet connect. */
export const BRIDGE_PREVIEW_QUOTE_ADDRESS: Address = '0x000000000000000000000000000000000000901d';

export interface BridgeTokenOption {
  readonly symbol: string;
  readonly name: string;
  readonly address: Address;
  readonly decimals: number;
  readonly isNative?: boolean;
}

export interface BridgeSourceChain {
  readonly id: number;
  readonly name: string;
  readonly shortName: string;
  readonly nativeSymbol: string;
  readonly rpcUrl: string;
  readonly explorerUrl: string;
  readonly accentColor: `#${string}`;
  readonly tokens: readonly BridgeTokenOption[];
}

/** Verified EVM source chains with live ~1s Relay deposit support into Kinetiq Elysium (99901). */
export const BRIDGE_SOURCE_CHAINS: readonly BridgeSourceChain[] = [
  {
    id: 8453,
    name: 'Base',
    shortName: 'Base',
    nativeSymbol: 'ETH',
    rpcUrl: 'https://mainnet.base.org',
    explorerUrl: 'https://basescan.org',
    accentColor: '#2563EB',
    tokens: [
      { symbol: 'ETH', name: 'Ether', address: zeroAddress, decimals: 18, isNative: true },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        decimals: 6,
      },
    ],
  },
  {
    id: 42161,
    name: 'Arbitrum',
    shortName: 'Arbitrum',
    nativeSymbol: 'ETH',
    rpcUrl: 'https://arb1.arbitrum.io/rpc',
    explorerUrl: 'https://arbiscan.io',
    accentColor: '#28A0F0',
    tokens: [
      { symbol: 'ETH', name: 'Ether', address: zeroAddress, decimals: 18, isNative: true },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
        decimals: 6,
      },
      {
        symbol: 'USDT',
        name: 'Tether USD',
        address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
        decimals: 6,
      },
    ],
  },
  {
    id: 1,
    name: 'Ethereum',
    shortName: 'Ethereum',
    nativeSymbol: 'ETH',
    rpcUrl: 'https://ethereum.reth.rs/rpc',
    explorerUrl: 'https://etherscan.io',
    accentColor: '#627EEA',
    tokens: [
      { symbol: 'ETH', name: 'Ether', address: zeroAddress, decimals: 18, isNative: true },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        decimals: 6,
      },
      {
        symbol: 'USDT',
        name: 'Tether USD',
        address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
        decimals: 6,
      },
    ],
  },
  {
    id: 999,
    name: 'HyperEVM',
    shortName: 'HyperEVM',
    nativeSymbol: 'HYPE',
    rpcUrl: HYPER_EVM_MAINNET.rpcUrls.default.http[0] ?? 'https://rpc.hyperliquid.xyz/evm',
    explorerUrl: 'https://hyperevmscan.io',
    accentColor: '#10B981',
    tokens: [
      { symbol: 'HYPE', name: 'HYPE', address: zeroAddress, decimals: 18, isNative: true },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        address: '0xb88339CB7199b77E23DB6E890353E22632Ba630f',
        decimals: 6,
      },
    ],
  },
  {
    id: 10,
    name: 'Optimism',
    shortName: 'Optimism',
    nativeSymbol: 'ETH',
    rpcUrl: 'https://mainnet.optimism.io',
    explorerUrl: 'https://optimistic.etherscan.io',
    accentColor: '#EF4444',
    tokens: [
      { symbol: 'ETH', name: 'Ether', address: zeroAddress, decimals: 18, isNative: true },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
        decimals: 6,
      },
    ],
  },
  {
    id: 56,
    name: 'BNB Chain',
    shortName: 'BNB',
    nativeSymbol: 'BNB',
    rpcUrl: 'https://56.rpc.thirdweb.com',
    explorerUrl: 'https://bscscan.com',
    accentColor: '#EAB308',
    tokens: [
      { symbol: 'BNB', name: 'BNB', address: zeroAddress, decimals: 18, isNative: true },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
        decimals: 18,
      },
      {
        symbol: 'USDT',
        name: 'Tether USD',
        address: '0x55d398326f99059fF775485246999027B3197955',
        decimals: 18,
      },
    ],
  },
  {
    id: 137,
    name: 'Polygon',
    shortName: 'Polygon',
    nativeSymbol: 'POL',
    rpcUrl: 'https://polygon.drpc.org',
    explorerUrl: 'https://polygonscan.com',
    accentColor: '#8B5CF6',
    tokens: [
      { symbol: 'POL', name: 'POL', address: zeroAddress, decimals: 18, isNative: true },
      {
        symbol: 'USDC',
        name: 'USD Coin',
        address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
        decimals: 6,
      },
    ],
  },
] as const;

/** Allowed destination tokens on Kinetiq Elysium (99901) for cross-chain bridging. */
export const BRIDGE_DESTINATION_TOKENS: readonly BridgeTokenOption[] = [
  { symbol: 'HYPE', name: 'HYPE (Gas)', address: ELYSIUM_ADDRESSES.HYPE, decimals: 18, isNative: true },
  { symbol: 'KNTQ', name: 'Kinetiq KNTQ', address: ELYSIUM_ADDRESSES.KNTQ, decimals: 18 },
  { symbol: 'USDC', name: 'USD Coin', address: ELYSIUM_ADDRESSES.USDC, decimals: 6 },
] as const;

export const ALLOWED_BRIDGE_SOURCE_CHAIN_IDS: ReadonlySet<number> = new Set(
  BRIDGE_SOURCE_CHAINS.map((chain) => chain.id),
);

export const ALLOWED_BRIDGE_DEST_TOKEN_SET: ReadonlySet<string> = new Set(
  BRIDGE_DESTINATION_TOKENS.map((token) => token.address.toLowerCase()),
);

export function getBridgeSourceChain(chainId: number): BridgeSourceChain | null {
  return BRIDGE_SOURCE_CHAINS.find((chain) => chain.id === chainId) ?? null;
}

export function isAllowedBridgeSourceToken(chainId: number, tokenAddress: string): boolean {
  const chain = getBridgeSourceChain(chainId);
  if (!chain) return false;
  const lower = tokenAddress.toLowerCase();
  return chain.tokens.some((token) => token.address.toLowerCase() === lower);
}

const PositiveUintStringSchema = z
  .string()
  .max(78, 'Amount exceeds uint256 range')
  .regex(/^[1-9]\d*$/, 'Must be a positive integer string')
  .refine((value) => {
    try {
      return BigInt(value) <= maxUint256;
    } catch {
      return false;
    }
  }, 'Amount exceeds uint256 range');

const HexDataSchema = z.string().regex(/^0x([0-9a-fA-F]{2})*$/, 'Must be valid hex data');

export const BridgeQuoteRequestSchema = z.object({
  user: AddressSchema,
  recipient: AddressSchema.optional(),
  originChainId: z
    .number()
    .int()
    .refine((id) => ALLOWED_BRIDGE_SOURCE_CHAIN_IDS.has(id), 'Unsupported source chain'),
  destinationChainId: z.literal(ELYSIUM_MAINNET.id).default(ELYSIUM_MAINNET.id),
  originCurrency: AddressSchema,
  destinationCurrency: AddressSchema.refine(
    (addr) => ALLOWED_BRIDGE_DEST_TOKEN_SET.has(addr.toLowerCase()),
    'Unsupported destination token on Elysium',
  ),
  amount: PositiveUintStringSchema,
  slippageBps: z.number().int().min(10).max(500).optional(),
});

export type BridgeQuoteRequest = z.infer<typeof BridgeQuoteRequestSchema>;

export const BridgeStepTxSchema = z.object({
  to: AddressSchema,
  data: HexDataSchema,
  value: z.string().regex(/^\d+$/, 'Value must be an unsigned integer string'),
  chainId: z.number().int().positive(),
  gas: z.string().regex(/^\d+$/).optional(),
  maxFeePerGas: z.string().regex(/^\d+$/).optional(),
  maxPriorityFeePerGas: z.string().regex(/^\d+$/).optional(),
});

export const BridgeStepSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.literal('transaction'),
  action: z.string().min(1).max(120),
  description: z.string().max(280),
  requestId: z.string().min(1).max(160).optional(),
  tx: BridgeStepTxSchema,
});

export const BridgeQuoteResponseSchema = z.object({
  requestId: z.string().min(1).max(160).nullable(),
  originChainId: z.number().int().positive(),
  destinationChainId: z.literal(ELYSIUM_MAINNET.id),
  originCurrency: AddressSchema,
  destinationCurrency: AddressSchema,
  amountIn: z.string(),
  amountInFormatted: z.string(),
  amountInUsd: z.string().nullable(),
  amountOut: z.string(),
  amountOutFormatted: z.string(),
  amountOutMin: z.string().nullable(),
  amountOutUsd: z.string().nullable(),
  gasFeeUsd: z.string().nullable(),
  relayerFeeUsd: z.string().nullable(),
  priceImpactPct: z.string().nullable(),
  timeEstimateSec: z.number().int().nonnegative(),
  steps: z.array(BridgeStepSchema).min(1).max(4),
});

export type BridgeQuoteResponse = z.infer<typeof BridgeQuoteResponseSchema>;

export const BridgeStatusResponseSchema = z.object({
  requestId: z.string().min(1).max(160),
  status: z.enum(['waiting', 'pending', 'submitted', 'success', 'delayed', 'refund', 'failure']),
  inTxHashes: z.array(z.string()).default([]),
  txHashes: z.array(z.string()).default([]),
  originChainId: z.number().int().positive().nullable().optional(),
  destinationChainId: z.number().int().positive().nullable().optional(),
  details: z.string().max(280).nullable().optional(),
});

export type BridgeStatusResponse = z.infer<typeof BridgeStatusResponseSchema>;
