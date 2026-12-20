import { describe, expect, it, vi } from 'vitest';
import { getAddress, parseEther, parseGwei, zeroAddress } from 'viem';
import { LowGasAlerter } from '../alerts.js';
import { loadKeeperConfig } from '../config.js';
import { assertGasPriceWithinCeiling } from '../gateway.js';
import { KeeperRunner } from '../runner.js';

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
    POUR_BUYBACK_VAULT_ADDRESS: ADDR_E,
    ...overrides,
  };
}

describe('loadKeeperConfig', () => {
  it('loads safe defaults in development with 0.25 HYPE low-gas threshold and dryRun=true', () => {
    const cfg = loadKeeperConfig({ NODE_ENV: 'development' });
    expect(cfg.dryRun).toBe(true);
    expect(cfg.loopIntervalMs).toBe(10_000);
    expect(cfg.minBurnHypeWei).toBe(parseEther('0.075'));
    expect(cfg.minPushHypeWei).toBe(parseEther('0.05'));
    expect(cfg.lowGasThresholdWei).toBe(parseEther('0.25'));
    expect(cfg.maxFeePerGasWei).toBe(parseGwei('50'));
    expect(cfg.slippageBps).toBe(100);
    expect(cfg.txDeadlineSeconds).toBe(120);
    expect(cfg.stallAlertSeconds).toBe(21_600);
  });

  it('accepts TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID aliases and KEEPER_STALL_ALERT_SECONDS override', () => {
    const aliasCfg = loadKeeperConfig({
      NODE_ENV: 'development',
      TELEGRAM_BOT_TOKEN: 'alias-bot',
      TELEGRAM_CHAT_ID: '-100999',
      KEEPER_STALL_ALERT_SECONDS: '3600',
    });
    expect(aliasCfg.telegramBotToken).toBe('alias-bot');
    expect(aliasCfg.telegramChatId).toBe('-100999');
    expect(aliasCfg.stallAlertSeconds).toBe(3600);

    const primaryCfg = loadKeeperConfig({
      NODE_ENV: 'development',
      TELEGRAM_OPS_BOT_TOKEN: 'ops-bot',
      TELEGRAM_OPS_CHAT_ID: '-100111',
      TELEGRAM_BOT_TOKEN: 'alias-bot',
      TELEGRAM_CHAT_ID: '-100999',
    });
    expect(primaryCfg.telegramBotToken).toBe('ops-bot');
    expect(primaryCfg.telegramChatId).toBe('-100111');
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

    const ok = loadKeeperConfig(
      prodEnv({
        DIVIDEND_VAULT_ADDRESS: undefined,
        HARD_ASSET_DIVIDEND_VAULT_ADDRESS: ADDR_C,
        KEEPER_MAX_FEE_PER_GAS_GWEI: '25',
      }),
    );
    expect(ok.keeperAddress).toBe(getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'));
    expect(ok.contracts.dividendVault).toBe(ADDR_C);
    expect(ok.maxFeePerGasWei).toBe(parseGwei('25'));
    expect(ok.dryRun).toBe(false);
  });

  it('enforces KEEPER_MAX_FEE_PER_GAS_GWEI ceiling before tx submission and runs arenaLoop first in KeeperRunner', async () => {
    await expect(assertGasPriceWithinCeiling(() => Promise.resolve(parseGwei('50')), parseGwei('50'))).resolves.toBe(
      parseGwei('50'),
    );
    await expect(assertGasPriceWithinCeiling(() => Promise.resolve(parseGwei('51')), parseGwei('50'))).rejects.toThrow(
      /KEEPER_MAX_FEE_PER_GAS_GWEI/,
    );

    const callOrder: string[] = [];
    const runner = new KeeperRunner({
      keeperAddress: null,
      getKeeperBalance: vi.fn(() => Promise.resolve(parseEther('1'))),
      lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
      targetsProvider: {
        getTargets() {
          return Promise.resolve({
            quoteAssets: [zeroAddress],
            erc20QuoteAssets: [],
            arenaEpochs: [1n],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [ADDR_A],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          });
        },
      },
      arenaGateway: {
        getEpochState: vi.fn(() => {
          callOrder.push('arena');
          return Promise.resolve({
            epoch: 1n,
            finalized: true,
            potHype: 0n,
            leadingToken: zeroAddress,
            leadingTokenScore: 0n,
            topReferrers: [],
            pendingHookArenaPot: 0n,
          });
        }),
        getTokenScore: vi.fn(() => Promise.resolve(0n)),
        getReferrerScore: vi.fn(() => Promise.resolve(0n)),
        sendFlushArenaPot: vi.fn(),
        sendProposeTokenWinner: vi.fn(),
        sendProposeTopReferrer: vi.fn(),
        sendFinalizeEpoch: vi.fn(),
      },
      hookGateway: {
        getPendingProtocolFees: vi.fn(() => {
          callOrder.push('hook');
          return Promise.reject(new Error('RPC https://rpc.keyed.invalid/v1/secret_token failed'));
        }),
        getPendingArenaPot: vi.fn(() => Promise.resolve(0n)),
        getPendingPoolCreatorFees: vi.fn(() => Promise.resolve(0n)),
        getPendingReferralFees: vi.fn(() => Promise.resolve(0n)),
        getTokenBuybackState: vi.fn(() => Promise.resolve({ pending: 0n, lastBuybackAt: 0 })),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        quoteTokenBuybackOut: vi.fn(() => Promise.resolve(0n)),
        sendFlushProtocolFees: vi.fn(),
        sendFlushArenaPot: vi.fn(),
        sendFlushPoolCreatorFees: vi.fn(),
        sendFlushReferralFees: vi.fn(),
        sendExecuteTokenBuybackBurn: vi.fn(),
      },
      dividendGateway: {
        getTokenState: vi.fn(() => {
          callOrder.push('dividend');
          return Promise.resolve(null);
        }),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        getFillerQuoteState: vi.fn(() => Promise.resolve(null)),
        quoteDexSwap: vi.fn(() => Promise.resolve(0n)),
        sendConvertAndDistribute: vi.fn(),
        sendEmergencyConvertWithTwap: vi.fn(),
      },
      buybackGateway: {
        getVaultState: vi.fn(() => {
          callOrder.push('buyback');
          return Promise.resolve({
            configLocked: false,
            pourToken: zeroAddress,
            pourPoolId: `0x${'00'.repeat(32)}` as const,
            pendingHype: 0n,
            maxClipHype: 0n,
            cooldownSeconds: 0,
            lastBurnAt: 0,
            whype: zeroAddress,
          });
        }),
        getPendingErc20State: vi.fn(() => Promise.resolve({ pending: 0n, lastConvertAt: 0 })),
        getQuoteAssetConfig: vi.fn(() => Promise.resolve(null)),
        quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(0n)),
        quoteHypeToPourOut: vi.fn(() => Promise.resolve(0n)),
        sendConvertErc20ToHype: vi.fn(),
        sendExecuteBuybackBurn: vi.fn(),
      },
      loopIntervalMs: 15_000,
      minFlushWei: 1n,
      minBurnHypeWei: 1n,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: true,
      now: () => 200_000,
    });

    const report = await runner.runOnce();
    expect(callOrder).toEqual(['arena', 'hook', 'dividend', 'buyback']);
    expect(report.hookActions[0]?.status).toBe('failed');
    expect(report.hookActions[0]?.reason).not.toContain('secret_token');
    expect(report.hookActions[0]?.reason).toContain('[redacted-url]');
  });
});
