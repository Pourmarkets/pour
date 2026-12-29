import { type Address, type Chain, defineChain, zeroAddress } from 'viem';

export const DEAD_ADDRESS = '0x000000000000000000000000000000000000dEaD' as const satisfies Address;

/** Live Elysium Uniswap V3 WHYPE / USDC (fee 500) pool used for on-chain HYPE/USD pricing. */
export const ELYSIUM_V3_WHYPE_USDC_500 =
  '0xDa1D723b149736fD1D33373D5596612070c9eFBc' as const satisfies Address;

export const ELYSIUM_ADDRESSES = {
  PoolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1',
  V4Quoter: '0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5',
  UniswapV3Factory: '0x1707327F626496A7b5b3872e7E4d2879Df7d7a9f',
  SwapRouter02: '0x2d01411773c8C24805306E89A41F7855C3c4Fe65',
  UniversalRouter: '0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a',
  Multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  Permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
  SafeL2: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
  ArachnidCreate2: '0x4e59b44847b379578588920cA78FbF26c0B4956C',
  MontraProtocolDirectory: '0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7',
  WHYPE: '0xbA876237B0F021A6c6D852d6c26E107997cC5E81',
  HYPE: zeroAddress,
  KNTQ: '0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0',
  USDC: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65',
  KHYPE: '0x248888D396A546A69A188f3Deb476964e581E9d0',
  UBTC: '0xE9C29585EAe4B9a55b02a9605AEa892B40d972E8',
  WNVDAX: '0x11265018bF2d5a99fb71EFaE73aD670203C1dF44',
  EQSPCX: '0x8264c91CedFE6CC078116083d5a3e198c16B1898',
  WSPYX: '0x437c847644ff22Cbcf0eA56896aA25504Aad93b4',
  EQTSLA: '0x7559191F12413d122493Fe43dE6d0B4544C6579F',
  WQQQX: '0x9039Ebd84eE2a0e198EB265E692390762995872C',
  EQAAPL: '0x60F8bf68d4B85CB9079FE68742edAd328d35f004',
  EQAMZN: '0xA98485140Bc6d87C74B5fd59D11F086221Cef0bC',
  EQGOOG: '0x3ADb8e7a4EDa0A1581b59AA168Aa5dbCB2880f51',
  EQMETA: '0x6a62E27ea23a933990e3B444cC23809314E9991B',
  EQMSFT: '0x05a297057bC92CeA0259D87901a65284E2E32026',
  EQMU: '0x85854E22a602FFF395240d0739D42E51f542018a',
  XAUT0: '0x0e1DD4b12DA3372D89fC69131c45916249bd17aa',
  UETH: '0x7A66A75fe41Bc26867C17fe1bc7D1C076EBd4eCd',
  EQNVDA: '0x5CeFf5C7316067b81B537a9aE011d6882f0A558A',
  EQANT: '0x529F5B123D6782f0A09f59587Bc87D86aDC65652',
  EQSPY: '0xacC8303c19a7D686339304405E0519fC14f90b87',
  EQQQQ: '0x6c4a8a4712c8dEB7d14b97A35c6e96d2e83aE1b7',
} as const satisfies Record<string, Address>;

export const ELYSIUM_MAINNET: Chain = defineChain({
  id: 99_901,
  name: 'Kinetiq Elysium',
  nativeCurrency: {
    name: 'HYPE',
    symbol: 'HYPE',
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: ['https://rpc.elysium.kinetiq.xyz'],
    },
  },
  blockExplorers: {
    default: {
      name: 'Elysium Explorer',
      url: 'https://elysium.kinetiq.xyz',
    },
  },
  contracts: {
    multicall3: {
      address: ELYSIUM_ADDRESSES.Multicall3,
    },
  },
});

export const HYPER_EVM_MAINNET: Chain = defineChain({
  id: 999,
  name: 'HyperEVM',
  nativeCurrency: {
    name: 'HYPE',
    symbol: 'HYPE',
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: ['https://rpc.hyperliquid.xyz/evm'],
    },
  },
  blockExplorers: {
    default: {
      name: 'HyperEVMScan',
      url: 'https://hyperevmscan.io',
    },
  },
  contracts: {
    multicall3: {
      address: ELYSIUM_ADDRESSES.Multicall3,
    },
  },
});

export const ELYSIUM_TESTNET: Chain = defineChain({
  id: 99_801,
  name: 'Kinetiq Elysium Testnet',
  nativeCurrency: {
    name: 'HYPE',
    symbol: 'HYPE',
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: ['https://testnet-rpc.elysium.kinetiq.xyz'],
    },
  },
  blockExplorers: {
    default: {
      name: 'Elysium Testnet Explorer',
      url: 'https://testnet.elysium.kinetiq.xyz',
    },
  },
  contracts: {
    multicall3: {
      address: ELYSIUM_ADDRESSES.Multicall3,
    },
  },
  testnet: true,
});

/** Returns the canonical block explorer base URL from chain `blockExplorers.default` (no trailing slash). */
export function getExplorerBaseUrl(chainId: number = ELYSIUM_MAINNET.id): string {
  const chain = chainId === ELYSIUM_TESTNET.id ? ELYSIUM_TESTNET : ELYSIUM_MAINNET;
  return chain.blockExplorers!.default.url.replace(/\/+$/, '');
}

/** Builds the canonical Elysium block explorer transaction URL (`/tx/<hash>`). */
export function getExplorerTxUrl(txHash: string, chainId: number = ELYSIUM_MAINNET.id): string {
  return `${getExplorerBaseUrl(chainId)}/tx/${txHash}`;
}

/** Builds the canonical Elysium block explorer address URL (`/address/<addr>`). */
export function getExplorerAddressUrl(address: string, chainId: number = ELYSIUM_MAINNET.id): string {
  return `${getExplorerBaseUrl(chainId)}/address/${address}`;
}

/** Verifies at service startup that the configured RPC answers `eth_chainId` with `expectedChainId`. */
export async function assertRpcChainId(
  client: { getChainId(): Promise<number> },
  expectedChainId: number,
  serviceName: string,
): Promise<number> {
  let actualChainId: number;
  try {
    actualChainId = await client.getChainId();
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `[${serviceName}] RPC eth_chainId check failed (expected chain ${expectedChainId}): ${detail}`,
    );
  }
  if (actualChainId !== expectedChainId) {
    throw new Error(
      `[${serviceName}] RPC chainId mismatch: expected ${expectedChainId}, received ${actualChainId}`,
    );
  }
  return actualChainId;
}

export type HardAssetCategory = 'native' | 'crypto' | 'metal' | 'preipo' | 'equity';
export type HardAssetTier = 1 | 2 | 3;

export interface HardAssetMetadata {
  readonly symbol: string;
  readonly name: string;
  readonly address: Address;
  readonly decimals: number;
  readonly category: HardAssetCategory;
  readonly tier: HardAssetTier;
  readonly directQuoteDefault: boolean;
  readonly dividendDefault: boolean;
  readonly accentColor: `#${string}`;
}

export const HARD_ASSET_CATALOG: readonly HardAssetMetadata[] = [
  {
    symbol: 'HYPE',
    name: 'Hyperliquid HYPE',
    address: ELYSIUM_ADDRESSES.HYPE,
    decimals: 18,
    category: 'native',
    tier: 1,
    directQuoteDefault: true,
    dividendDefault: true,
    accentColor: '#F59E0B',
  },
  {
    symbol: 'KNTQ',
    name: 'Kinetiq Governance Token',
    address: ELYSIUM_ADDRESSES.KNTQ,
    decimals: 18,
    category: 'crypto',
    tier: 1,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#7C3AED',
  },
  {
    symbol: 'USDC',
    name: 'USD Coin',
    address: ELYSIUM_ADDRESSES.USDC,
    decimals: 6,
    category: 'crypto',
    tier: 1,
    directQuoteDefault: true,
    dividendDefault: true,
    accentColor: '#2563EB',
  },
  {
    symbol: 'kHYPE',
    name: 'Kinetiq Staked HYPE',
    address: ELYSIUM_ADDRESSES.KHYPE,
    decimals: 18,
    category: 'crypto',
    tier: 1,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#059669',
  },
  {
    symbol: 'UBTC',
    name: 'Unit Bitcoin',
    address: ELYSIUM_ADDRESSES.UBTC,
    decimals: 8,
    category: 'crypto',
    tier: 1,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#D97706',
  },
  {
    symbol: 'wNVDAx',
    name: 'Wrapped NVIDIA',
    address: ELYSIUM_ADDRESSES.WNVDAX,
    decimals: 18,
    category: 'equity',
    tier: 2,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#16A34A',
  },
  {
    symbol: 'EQSPCX',
    name: 'SpaceX Pre-IPO',
    address: ELYSIUM_ADDRESSES.EQSPCX,
    decimals: 8,
    category: 'preipo',
    tier: 2,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#2563EB',
  },
  {
    symbol: 'wSPYx',
    name: 'Wrapped S&P 500 ETF',
    address: ELYSIUM_ADDRESSES.WSPYX,
    decimals: 18,
    category: 'equity',
    tier: 2,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#0EA5E9',
  },
  {
    symbol: 'EQTSLA',
    name: 'Tokenized Tesla',
    address: ELYSIUM_ADDRESSES.EQTSLA,
    decimals: 8,
    category: 'equity',
    tier: 2,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#DC2626',
  },
  {
    symbol: 'wQQQx',
    name: 'Wrapped Nasdaq-100 ETF',
    address: ELYSIUM_ADDRESSES.WQQQX,
    decimals: 18,
    category: 'equity',
    tier: 2,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#7C3AED',
  },
  {
    symbol: 'XAUt0',
    name: 'Tether Gold',
    address: ELYSIUM_ADDRESSES.XAUT0,
    decimals: 6,
    category: 'metal',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#D97706',
  },
  {
    symbol: 'EQAAPL',
    name: 'Tokenized Apple',
    address: ELYSIUM_ADDRESSES.EQAAPL,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#475569',
  },
  {
    symbol: 'EQAMZN',
    name: 'Tokenized Amazon',
    address: ELYSIUM_ADDRESSES.EQAMZN,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#EA580C',
  },
  {
    symbol: 'EQGOOG',
    name: 'Tokenized Alphabet',
    address: ELYSIUM_ADDRESSES.EQGOOG,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#0284C7',
  },
  {
    symbol: 'EQMETA',
    name: 'Tokenized Meta',
    address: ELYSIUM_ADDRESSES.EQMETA,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#1D4ED8',
  },
  {
    symbol: 'EQMSFT',
    name: 'Tokenized Microsoft',
    address: ELYSIUM_ADDRESSES.EQMSFT,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#0D9488',
  },
  {
    symbol: 'EQMU',
    name: 'Tokenized Micron',
    address: ELYSIUM_ADDRESSES.EQMU,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#4F46E5',
  },
  {
    symbol: 'UETH',
    name: 'Unit Ethereum',
    address: ELYSIUM_ADDRESSES.UETH,
    decimals: 18,
    category: 'crypto',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#6366F1',
  },
  {
    symbol: 'EQNVDA',
    name: 'EQX Tokenized NVIDIA',
    address: ELYSIUM_ADDRESSES.EQNVDA,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#16A34A',
  },
  {
    symbol: 'EQANT',
    name: 'EQX Tokenized ANT',
    address: ELYSIUM_ADDRESSES.EQANT,
    decimals: 8,
    category: 'preipo',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#C2410C',
  },
  {
    symbol: 'EQSPY',
    name: 'EQX Tokenized S&P 500 ETF',
    address: ELYSIUM_ADDRESSES.EQSPY,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#0284C7',
  },
  {
    symbol: 'EQQQQ',
    name: 'EQX Tokenized Nasdaq-100 ETF',
    address: ELYSIUM_ADDRESSES.EQQQQ,
    decimals: 8,
    category: 'equity',
    tier: 3,
    directQuoteDefault: false,
    dividendDefault: true,
    accentColor: '#7C3AED',
  },
] as const;

export interface V4DividendPoolSpec {
  readonly symbol: string;
  readonly address: Address;
  readonly poolId: `0x${string}`;
  readonly fee: number;
  readonly tickSpacing: number;
}

/**
 * Live hookless Uniswap V4 native-HYPE pools on Elysium (`PoolManager` `0xE2e1...23F1`)
 * registered in `AssetRegistry` for automatic 1-hop (`HYPE -> asset`, `USDC -> HYPE`)
 * and 2-hop (`USDC -> HYPE -> asset`) dividend conversions.
 */
export const V4_DIVIDEND_POOLS: readonly V4DividendPoolSpec[] = [
  {
    symbol: 'kHYPE',
    address: ELYSIUM_ADDRESSES.KHYPE,
    poolId: '0xd816ef2ae42a2533e16fd371f2d9ecdd0c1a27551d18bcec80ec48b0a7780e7b',
    fee: 100,
    tickSpacing: 1,
  },
  {
    symbol: 'KNTQ',
    address: ELYSIUM_ADDRESSES.KNTQ,
    poolId: '0xf9b8a9101438145d62c9f03156b203c6c573931167e2d36f9061a32575706c8a',
    fee: 3000,
    tickSpacing: 60,
  },
  {
    symbol: 'USDC',
    address: ELYSIUM_ADDRESSES.USDC,
    poolId: '0xb3032695ffb0a66e6342876dd2386835471466cb2bb70f341947d98a69e265cc',
    fee: 3000,
    tickSpacing: 60,
  },
  {
    symbol: 'wSPYx',
    address: ELYSIUM_ADDRESSES.WSPYX,
    poolId: '0xd94125778d903b6eff55896e4b86a1a2ce62a38aca095a3e460d0b4cdc523a85',
    fee: 3000,
    tickSpacing: 60,
  },
  {
    symbol: 'wNVDAx',
    address: ELYSIUM_ADDRESSES.WNVDAX,
    poolId: '0x3c916432c8fe3ad1faaee2223e8d1e3fb3a3894ce93218a86e69884efcc229dc',
    fee: 3000,
    tickSpacing: 60,
  },
  {
    symbol: 'wQQQx',
    address: ELYSIUM_ADDRESSES.WQQQX,
    poolId: '0x8b7d407d46cf79729eb5c6e36d53b065feb5bab7c13ae87dbc6bd35b0a3220d2',
    fee: 3000,
    tickSpacing: 60,
  },
  {
    symbol: 'EQSPCX',
    address: ELYSIUM_ADDRESSES.EQSPCX,
    poolId: '0x1878bbe14eefc6b2f49934ba4df740a37171ce20e3b753f685100ccf839aded0',
    fee: 3000,
    tickSpacing: 60,
  },
  {
    symbol: 'EQTSLA',
    address: ELYSIUM_ADDRESSES.EQTSLA,
    poolId: '0x4f7b165032c4fdea9759c96f8f667fed87e8cf0f17d9cf7046ef5918920b18bd',
    fee: 3000,
    tickSpacing: 60,
  },
  {
    symbol: 'UBTC',
    address: ELYSIUM_ADDRESSES.UBTC,
    poolId: '0xf8422f86d1aee24bd814ecc8b1b34c6d4393f53d045a2a9bdb4ea32557a9bd75',
    fee: 3000,
    tickSpacing: 60,
  },
] as const;

export const V4_DIVIDEND_ROUTED_ADDRESS_SET: ReadonlySet<string> = new Set(
  V4_DIVIDEND_POOLS.map((pool) => pool.address.toLowerCase()),
);

export const ELYSIUM_INDEXER_DEFAULTS = {
  blockTimeMs: 100,
  batchSize: 500n,
  maxLogsPerQuery: 10_000,
  pollIntervalMs: 1_500,
  reorgDepth: 1_024,
  confirmations: 50,
  freshness: {
    syncingAbove: 30,
    delayedAbove: 150,
    staleAbove: 600,
  },
} as const;
