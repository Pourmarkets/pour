import { describe, expect, it } from 'vitest';
import { ELYSIUM_INDEXER_DEFAULTS, ELYSIUM_ADDRESSES } from '@pour/shared';
import { zeroAddress } from 'viem';
import { loadIndexerConfig } from '../config.js';

function createValidEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    CHAIN_ID: '99901',
    ELYSIUM_RPC_URL: 'https://rpc.keyed.provider.example/v1/abc123',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    LAUNCH_FACTORY_ADDRESS: '0x1111111111111111111111111111111111111111',
    LAUNCH_HOOK_ADDRESS: '0x2222222222222222222222222222222222222222',
    HARD_ASSET_DIVIDEND_VAULT_ADDRESS: '0x3333333333333333333333333333333333333333',
    SOCIAL_FEE_VAULT_ADDRESS: '0x4444444444444444444444444444444444444444',
    REFERRAL_VAULT_ADDRESS: '0x5555555555555555555555555555555555555555',
    DAILY_ARENA_ADDRESS: '0x6666666666666666666666666666666666666666',
    POUR_BUYBACK_VAULT_ADDRESS: '0x7777777777777777777777777777777777777777',
    ...overrides,
  };
}

describe('loadIndexerConfig', () => {
  it('applies canonical Elysium ~100 ms blocks defaults from @pour/shared', () => {
    const config = loadIndexerConfig(createValidEnv());

    expect(config.chainId).toBe(99901);
    expect(config.batchSize).toBe(ELYSIUM_INDEXER_DEFAULTS.batchSize);
    expect(config.pollIntervalMs).toBe(ELYSIUM_INDEXER_DEFAULTS.pollIntervalMs);
    expect(config.reorgDepth).toBe(ELYSIUM_INDEXER_DEFAULTS.reorgDepth);
    expect(config.confirmations).toBe(ELYSIUM_INDEXER_DEFAULTS.confirmations);
    expect(config.freshness).toEqual(ELYSIUM_INDEXER_DEFAULTS.freshness);
    expect(config.contracts.poolManager).toBe(ELYSIUM_ADDRESSES.PoolManager);
    expect(config.startBlock).toBe(0n);
  });

  it('rejects public Elysium RPC hostnames across scheme, port, case, and path in production unless opted in', () => {
    const publicVariants = [
      'https://rpc.elysium.kinetiq.xyz',
      'https://rpc.elysium.kinetiq.xyz/',
      'http://rpc.elysium.kinetiq.xyz',
      'https://rpc.elysium.kinetiq.xyz:443',
      'https://rpc.elysium.kinetiq.xyz/rpc',
      'https://RPC.ELYSIUM.KINETIQ.XYZ/v1',
      'https://testnet-rpc.elysium.kinetiq.xyz/rpc',
    ];

    for (const url of publicVariants) {
      expect(() =>
        loadIndexerConfig(
          createValidEnv({
            NODE_ENV: 'production',
            ELYSIUM_RPC_URL: url,
          }),
        ),
      ).toThrow(/public.*rpc/i);
    }
  });

  it('rejects non-HTTP(S) RPC URL schemes like ws:// or wss://', () => {
    expect(() =>
      loadIndexerConfig(
        createValidEnv({
          ELYSIUM_RPC_URL: 'ws://rpc.keyed.provider.invalid/v1/abc123',
        }),
      ),
    ).toThrow(/http/i);

    expect(() =>
      loadIndexerConfig(
        createValidEnv({
          NODE_ENV: 'production',
          ELYSIUM_RPC_URL: 'wss://rpc.elysium.kinetiq.xyz/ws',
        }),
      ),
    ).toThrow(/http/i);
  });

  it('allows public Elysium RPC in production when ALLOW_PUBLIC_RPC=true', () => {
    const config = loadIndexerConfig(
      createValidEnv({
        NODE_ENV: 'production',
        ELYSIUM_RPC_URL: 'https://rpc.elysium.kinetiq.xyz',
        ALLOW_PUBLIC_RPC: 'true',
      }),
    );

    expect(config.rpcUrl).toBe('https://rpc.elysium.kinetiq.xyz');
  });

  it('rejects placeholder RPC URLs and zero contract addresses in production', () => {
    expect(() =>
      loadIndexerConfig(
        createValidEnv({
          NODE_ENV: 'production',
          ELYSIUM_RPC_URL: 'https://rpc.elysium.example/v1/REPLACE_WITH_KEYED_RPC_KEY',
        }),
      ),
    ).toThrow(/placeholder|rpc/i);

    expect(() =>
      loadIndexerConfig(
        createValidEnv({
          NODE_ENV: 'production',
          ELYSIUM_RPC_URL: 'https://dedicated.elysium-rpc.invalid/v1/secret-key',
          LAUNCH_FACTORY_ADDRESS: zeroAddress,
        }),
      ),
    ).toThrow(/zero address/i);
  });

  it('selects testnet RPC when CHAIN_ID is 99801 and validates numeric overrides', () => {
    const config = loadIndexerConfig(
      createValidEnv({
        CHAIN_ID: '99801',
        ELYSIUM_RPC_URL: undefined,
        ELYSIUM_TESTNET_RPC_URL: 'https://testnet-keyed.rpc.invalid/v1/key',
        START_BLOCK: '125000',
        INDEXER_BATCH_SIZE: '250',
        INDEXER_POLL_INTERVAL_MS: '1000',
        HYPE_USD_PRICE: '31.5',
      }),
    );

    expect(config.chainId).toBe(99801);
    expect(config.rpcUrl).toBe('https://testnet-keyed.rpc.invalid/v1/key');
    expect(config.startBlock).toBe(125_000n);
    expect(config.batchSize).toBe(250n);
    expect(config.pollIntervalMs).toBe(1000);
    // HYPE_USD_PRICE is ignored outside NODE_ENV=test so production never falls back to static env constants
    expect(config.hypeUsdPrice).toBeNull();

    const testBootstrap = loadIndexerConfig(
      createValidEnv({
        NODE_ENV: 'test',
        HYPE_USD_PRICE: '31.5',
      }),
    );
    expect(testBootstrap.hypeUsdPrice).toBe('31.5');
  });

  it('fails closed on invalid contract addresses, missing DATABASE_URL, or invalid CHAIN_ID', () => {
    expect(() => loadIndexerConfig(createValidEnv({ DATABASE_URL: '' }))).toThrow();
    expect(() => loadIndexerConfig(createValidEnv({ LAUNCH_HOOK_ADDRESS: '0xnotanaddress' }))).toThrow();
    expect(() => loadIndexerConfig(createValidEnv({ CHAIN_ID: '1' }))).toThrow();
    expect(() => loadIndexerConfig(createValidEnv({ LAUNCH_FACTORY_ADDRESS: undefined }))).toThrow(
      /LAUNCH_FACTORY_ADDRESS/i,
    );
  });

  it('parses multi-deployment POUR_DEPLOYMENTS_JSON without requiring flat contract env vars', () => {
    const deploymentsJson = JSON.stringify([
      {
        id: 'gen-a',
        startBlock: '1000',
        isDefault: false,
        supportsCto: false,
        supportsMultiAssetArena: false,
        contracts: {
          launchFactory: '0x1111111111111111111111111111111111110001',
          launchHook: '0x1111111111111111111111111111111111110002',
          zapRouter: '0x1111111111111111111111111111111111110003',
          dividendVault: '0x1111111111111111111111111111111111110004',
          socialFeeVault: '0x1111111111111111111111111111111111110005',
          referralVault: '0x1111111111111111111111111111111111110006',
          dailyArena: '0x1111111111111111111111111111111111110007',
        },
      },
      {
        id: 'v4',
        startBlock: '5000',
        isDefault: true,
        supportsCto: true,
        supportsMultiAssetArena: true,
        contracts: {
          launchFactory: '0x2222222222222222222222222222222222220001',
          launchHook: '0x2222222222222222222222222222222222220002',
          zapRouter: '0x2222222222222222222222222222222222220003',
          dividendVault: '0x2222222222222222222222222222222222220004',
          socialFeeVault: '0x2222222222222222222222222222222222220005',
          referralVault: '0x2222222222222222222222222222222222220006',
          dailyArena: '0x2222222222222222222222222222222222220007',
          pourBuybackVault: '0x2222222222222222222222222222222222220008',
        },
      },
    ]);

    const config = loadIndexerConfig({
      NODE_ENV: 'production',
      CHAIN_ID: '99901',
      ELYSIUM_RPC_URL: 'https://dedicated.elysium-rpc.invalid/v1/key',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      POUR_DEPLOYMENTS_JSON: deploymentsJson,
    });

    expect(config.deployments).toHaveLength(2);
    expect(config.deployments[0]?.id).toBe('gen-a');
    expect(config.deployments[0]?.startBlock).toBe(1000n);
    expect(config.deployments[0]?.supportsCto).toBe(false);
    expect(config.deployments[0]?.contracts.pourBuybackVault).toBeNull();
    expect(config.deployments[0]?.contracts.poolManager).toBe(ELYSIUM_ADDRESSES.PoolManager);
    expect(config.startBlock).toBe(5000n);
    expect(config.contracts.launchFactory).toBe('0x2222222222222222222222222222222222220001');
  });
});
