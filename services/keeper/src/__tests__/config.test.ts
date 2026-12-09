import { describe, expect, it } from 'vitest';
import { getAddress, parseEther } from 'viem';
import { loadKeeperConfig } from '../config.js';

const TEST_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const ADDR_A = getAddress('0x1111111111111111111111111111111111111111');
const ADDR_B = getAddress('0x2222222222222222222222222222222222222222');
const ADDR_C = getAddress('0x3333333333333333333333333333333333333333');
const ADDR_D = getAddress('0x4444444444444444444444444444444444444444');
const ADDR_E = getAddress('0x5555555555555555555555555555555555555555');

function prodEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    RPC_URL: 'https://elysium-mainnet.g.alchemy.com/v2/keyed',
    KEEPER_PRIVATE_KEY: TEST_PK,
    LAUNCH_HOOK_ADDRESS: ADDR_A,
    ASSET_REGISTRY_ADDRESS: ADDR_B,
    DIVIDEND_VAULT_ADDRESS: ADDR_C,
    DAILY_ARENA_ADDRESS: ADDR_D,
    PROTO_BUYBACK_VAULT_ADDRESS: ADDR_E,
    ...overrides,
  };
}

describe('loadKeeperConfig', () => {
  it('loads safe defaults in development with 0.25 HYPE low-gas threshold and dryRun=true', () => {
    const cfg = loadKeeperConfig({ NODE_ENV: 'development' });
    expect(cfg.dryRun).toBe(true);
    expect(cfg.lowGasThresholdWei).toBe(parseEther('0.25'));
    expect(cfg.slippageBps).toBe(100);
    expect(cfg.txDeadlineSeconds).toBe(120);
  });

  it('rejects public Elysium RPC hosts and placeholder endpoints in production', () => {
    expect(() =>
      loadKeeperConfig(prodEnv({ RPC_URL: 'https://rpc.elysium.kinetiq.xyz' })),
    ).toThrow(/public elysium rpc host/i);
    expect(() =>
      loadKeeperConfig(prodEnv({ RPC_URL: 'http://rpc.elysium.kinetiq.xyz:443/rpc' })),
    ).toThrow(/public elysium rpc host/i);
    expect(() =>
      loadKeeperConfig(prodEnv({ RPC_URL: 'https://rpc.example/replace_with_key' })),
    ).toThrow(/placeholder/i);

    const allowed = loadKeeperConfig(
      prodEnv({ RPC_URL: 'https://rpc.elysium.kinetiq.xyz', ALLOW_PUBLIC_RPC: 'true' }),
    );
    expect(allowed.dryRun).toBe(false);
  });

  it('requires KEEPER_PRIVATE_KEY when DRY_RUN=false and requires core contract addresses in prod', () => {
    expect(() =>
      loadKeeperConfig({ NODE_ENV: 'test', DRY_RUN: 'false' }),
    ).toThrow(/KEEPER_PRIVATE_KEY/);

    expect(() =>
      loadKeeperConfig(prodEnv({ LAUNCH_HOOK_ADDRESS: '0x0000000000000000000000000000000000000000' })),
    ).toThrow(/LAUNCH_HOOK_ADDRESS/);

    const ok = loadKeeperConfig(prodEnv());
    expect(ok.keeperAddress).toBe(getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'));
    expect(ok.dryRun).toBe(false);
  });
});
