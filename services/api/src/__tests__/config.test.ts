import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { describe, expect, it } from 'vitest';
import { zeroAddress } from 'viem';
import { loadApiConfig } from '../config.js';

function createValidEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
    RPC_URL: 'https://rpc.keyed.provider.invalid/v1/abc123',
    CORS_ORIGINS: 'http://localhost:3000',
    LAUNCH_FACTORY_ADDRESS: '0x1111111111111111111111111111111111111111',
    LAUNCH_HOOK_ADDRESS: '0x5555555555555555555555555555555555555555',
    SOCIAL_FEE_VAULT_ADDRESS: '0x2222222222222222222222222222222222222222',
    MEME_TOKEN_IMPLEMENTATION_ADDRESS: '0x3333333333333333333333333333333333333333',
    ...overrides,
  };
}

const TEST_KEY_A = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const TEST_KEY_B = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';

describe('loadApiConfig', () => {
  it('applies canonical defaults and parses valid keys and addresses', () => {
    const config = loadApiConfig(
      createValidEnv({
        ATTESTOR_PRIVATE_KEY: TEST_KEY_A,
        SALT_SIGNER_PRIVATE_KEY: TEST_KEY_B,
        X_CLIENT_ID: 'client-123',
        X_CLIENT_SECRET: 'secret-456',
        X_REDIRECT_URI: 'https://api.pourmarkets.xyz/v1/social/x/callback',
      }),
    );

    expect(config.host).toBe('0.0.0.0');
    expect(config.port).toBe(4000);
    expect(config.chainId).toBe(99901);
    expect(config.rateLimitMax).toBe(120);
    expect(config.rateLimitWindowMs).toBe(60_000);
    expect(config.corsOrigins).toEqual(['http://localhost:3000']);
    expect(config.attestorPrivateKey).toBe(TEST_KEY_A);
    expect(config.saltSignerPrivateKey).toBe(TEST_KEY_B);
    expect(config.xClientId).toBe('client-123');
    expect(config.xClientSecret).toBe('secret-456');
    expect(config.xRedirectUri).toBe('https://api.pourmarkets.xyz/v1/social/x/callback');
  });

  it('supports .env.example alias variables when primary keys are absent', () => {
    const config = loadApiConfig({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://pour:pour@localhost:5432/pour',
      API_HOST: '127.0.0.1',
      API_PORT: '3001',
      ELYSIUM_RPC_URL: 'https://rpc.keyed.provider.invalid/v1/key',
      CORS_ORIGIN: 'http://localhost:3000,http://127.0.0.1:3000',
      LAUNCH_FACTORY_ADDRESS: '0x1111111111111111111111111111111111111111',
      SOCIAL_FEE_VAULT_ADDRESS: '0x2222222222222222222222222222222222222222',
      MEME_TOKEN_IMPL_ADDRESS: '0x3333333333333333333333333333333333333333',
      OAUTH_ATTESTOR_PRIVATE_KEY: TEST_KEY_A,
    });

    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3001);
    expect(config.rpcUrl).toBe('https://rpc.keyed.provider.invalid/v1/key');
    expect(config.corsOrigins).toEqual(['http://localhost:3000', 'http://127.0.0.1:3000']);
    expect(config.contracts.memeTokenImplementation).toBe('0x3333333333333333333333333333333333333333');
    expect(config.attestorPrivateKey).toBe(TEST_KEY_A);
  });

  it('fails closed on missing, empty, or wildcard CORS_ORIGINS in production', () => {
    for (const corsValue of [undefined, '', '   ', '*', 'https://pourmarkets.xyz, *', 'https://*.pourmarkets.xyz']) {
      expect(() =>
        loadApiConfig(
          createValidEnv({
            NODE_ENV: 'production',
            CORS_ORIGINS: corsValue,
          }),
        ),
      ).toThrow(/cors/i);
    }

    const prodConfig = loadApiConfig(
      createValidEnv({
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://pourmarkets.xyz, https://app.pourmarkets.xyz/ ',
      }),
    );
    expect(prodConfig.corsOrigins).toEqual(['https://pourmarkets.xyz', 'https://app.pourmarkets.xyz']);
  });

  it('rejects placeholder/public RPC URLs and zero contract addresses in production', () => {
    expect(() =>
      loadApiConfig(
        createValidEnv({
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://pourmarkets.xyz',
          RPC_URL: 'https://rpc.elysium.kinetiq.xyz',
        }),
      ),
    ).toThrow(/public.*rpc/i);

    expect(() =>
      loadApiConfig(
        createValidEnv({
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://pourmarkets.xyz',
          RPC_URL: 'https://rpc.elysium.example/v1/REPLACE_WITH_KEYED_RPC_KEY',
        }),
      ),
    ).toThrow(/placeholder/i);

    expect(() =>
      loadApiConfig(
        createValidEnv({
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://pourmarkets.xyz',
          LAUNCH_FACTORY_ADDRESS: zeroAddress,
        }),
      ),
    ).toThrow(/zero address/i);

    for (const hookValue of [undefined, zeroAddress]) {
      expect(() =>
        loadApiConfig(
          createValidEnv({
            NODE_ENV: 'production',
            CORS_ORIGINS: 'https://pourmarkets.xyz',
            ALLOW_UNCONFIGURED_CONTRACTS: 'false',
            LAUNCH_HOOK_ADDRESS: hookValue,
          }),
        ),
      ).toThrow(/LAUNCH_HOOK_ADDRESS.*zero address/i);
    }
  });

  it('rejects malformed private keys, invalid DATABASE_URL, and invalid CHAIN_ID', () => {
    expect(() =>
      loadApiConfig(createValidEnv({ ATTESTOR_PRIVATE_KEY: '0x1234' })),
    ).toThrow();

    expect(() =>
      loadApiConfig(createValidEnv({ SALT_SIGNER_PRIVATE_KEY: `0x${'00'.repeat(32)}` })),
    ).toThrow();

    expect(() =>
      loadApiConfig(createValidEnv({ DATABASE_URL: 'mysql://localhost/pour' })),
    ).toThrow();

    expect(() =>
      loadApiConfig(createValidEnv({ CHAIN_ID: '1' })),
    ).toThrow();
  });

  it('defaults trustProxy to false, validates TRUST_PROXY, and restricts HYPE_USD_PRICE to NODE_ENV=test', () => {
    const def = loadApiConfig(createValidEnv());
    expect(def.trustProxy).toBe(false);
    expect(def.hypeUsdPrice).toBeNull();

    // Production/development never uses HYPE_USD_PRICE env fallback
    const devWithPrice = loadApiConfig(createValidEnv({ HYPE_USD_PRICE: '25' }));
    expect(devWithPrice.hypeUsdPrice).toBeNull();

    // Test bootstrap override allowed only in NODE_ENV=test
    const testWithPrice = loadApiConfig(
      createValidEnv({ NODE_ENV: 'test', HYPE_USD_PRICE: '61.50' }),
    );
    expect(testWithPrice.hypeUsdPrice).toBe('61.5');

    expect(loadApiConfig(createValidEnv({ TRUST_PROXY: 'true' })).trustProxy).toBe(true);
    expect(loadApiConfig(createValidEnv({ TRUST_PROXY: 'loopback' })).trustProxy).toBe('loopback');
    expect(loadApiConfig(createValidEnv({ TRUST_PROXY: '2' })).trustProxy).toBe(2);
    expect(loadApiConfig(createValidEnv({ TRUST_PROXY: '10.0.0.0/8, 192.168.1.1' })).trustProxy).toEqual([
      '10.0.0.0/8',
      '192.168.1.1',
    ]);

    expect(() => loadApiConfig(createValidEnv({ TRUST_PROXY: '0' }))).toThrow(/trust_proxy/i);
    expect(() => loadApiConfig(createValidEnv({ TRUST_PROXY: 'not-an-ip' }))).toThrow(/trust_proxy/i);

    // Production defaults TRUST_PROXY to 1 hop when unset, while honoring explicit TRUST_PROXY=false
    const prodDefault = loadApiConfig(
      createValidEnv({ NODE_ENV: 'production', CORS_ORIGINS: 'https://pourmarkets.xyz' }),
    );
    expect(prodDefault.trustProxy).toBe(1);
    const prodDisabled = loadApiConfig(
      createValidEnv({
        NODE_ENV: 'production',
        CORS_ORIGINS: 'https://pourmarkets.xyz',
        TRUST_PROXY: 'false',
      }),
    );
    expect(prodDisabled.trustProxy).toBe(false);
  });

  it('defaults gold asset filters from catalog metal entries when GOLD_ASSET_ADDRESSES is unset', () => {
    const def = loadApiConfig(createValidEnv());
    expect(def.assetFilters.gold).toEqual([ELYSIUM_ADDRESSES.XAUT0]);
    expect(def.assetFilters.silver).toEqual([]);

    const customGold = '0x4444444444444444444444444444444444444444';
    const override = loadApiConfig(createValidEnv({ GOLD_ASSET_ADDRESSES: customGold }));
    expect(override.assetFilters.gold).toEqual([customGold]);
  });

  it('parses and validates POUR_DEPLOYMENTS_JSON and binds flat contracts to the default deployment', () => {
    const deploymentsJson = JSON.stringify([
      {
        id: 'gen-a',
        startBlock: '100',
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
        startBlock: '200',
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
          memeTokenImpl: '0x2222222222222222222222222222222222220009',
        },
      },
    ]);

    const config = loadApiConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://pour:pour@localhost:5432/pour',
      RPC_URL: 'https://rpc.keyed.provider.invalid/v1/abc123',
      CORS_ORIGINS: 'https://pourmarkets.xyz',
      POUR_DEPLOYMENTS_JSON: deploymentsJson,
    });

    expect(config.deployments.map((d) => d.id)).toEqual(['gen-a', 'v4']);
    expect(config.contracts.launchFactory).toBe('0x2222222222222222222222222222222222220001');
    expect(config.contracts.launchHook).toBe('0x2222222222222222222222222222222222220002');
    expect(config.contracts.socialFeeVault).toBe('0x2222222222222222222222222222222222220005');
    expect(config.contracts.memeTokenImplementation).toBe('0x2222222222222222222222222222222222220009');

    expect(() =>
      loadApiConfig(createValidEnv({ POUR_DEPLOYMENTS_JSON: '{invalid-json' })),
    ).toThrow(/POUR_DEPLOYMENTS_JSON/i);
  });
});
