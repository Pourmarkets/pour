import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Hex, getAddress, parseEther, zeroAddress } from 'viem';
import { LowGasAlerter } from '../alerts.js';
import { type BuybackLoopGateway, runBuybackLoop } from '../buybackLoop.js';
import { KeeperRunner } from '../runner.js';

const POUR_TOKEN = getAddress('0x900000000000000000000000000000000000901d');
const POOL_ID = `0x${'99'.repeat(32)}` as Hex;
const TX_HASH = `0x${'ee'.repeat(32)}` as Hex;

function makeBuybackGateway(overrides: Partial<BuybackLoopGateway> = {}): BuybackLoopGateway {
  return {
    getVaultState: vi.fn(() => Promise.resolve({
      configLocked: true,
      pourToken: POUR_TOKEN,
      pourPoolId: POOL_ID,
      pendingHype: parseEther('12'),
      maxClipHype: parseEther('5'),
      cooldownSeconds: 300,
      lastBurnAt: 1_700_000_000,
      whype: ELYSIUM_ADDRESSES.WHYPE,
    })),
    getPendingErc20State: vi.fn(() => Promise.resolve({ pending: parseEther('3'), lastConvertAt: 1_700_000_000 })),
    getQuoteAssetConfig: vi.fn(() => Promise.resolve({
      minConvertAmount: parseEther('1'),
      maxClipQuote: parseEther('2'),
      cooldownSeconds: 300,
      maxImpactBps: 300,
    })),
    quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(parseEther('10'))),
    quoteHypeToPourOut: vi.fn(() => Promise.resolve(parseEther('50000'))),
    sendConvertErc20ToHype: vi.fn(() => Promise.resolve(TX_HASH)),
    sendExecuteBuybackBurn: vi.fn(() => Promise.resolve(TX_HASH)),
    ...overrides,
  };
}

describe('runBuybackLoop & KeeperRunner', () => {
  it('converts WHYPE 1:1 and ERC-20 via DEX, skips burn pre-TGE, and executes clipped post-TGE $POUR burn', async () => {
    const now = 1_700_000_500;
    const gw = makeBuybackGateway();

    const reports = await runBuybackLoop({
      gateway: gw,
      erc20QuoteAssets: [ELYSIUM_ADDRESSES.WHYPE, ELYSIUM_ADDRESSES.USDC],
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(reports.map((r) => `${r.kind}:${r.status}`)).toEqual([
      'convert_erc20:executed',
      'convert_erc20:executed',
      'burn_pour:executed',
    ]);
    // WHYPE uses exact 1:1 unwrap without AssetRegistry clip/cooldown gates
    expect(gw.sendConvertErc20ToHype).toHaveBeenNthCalledWith(1, {
      asset: ELYSIUM_ADDRESSES.WHYPE,
      clipAmount: parseEther('3'),
      minHypeOut: parseEther('3'),
      deadline: BigInt(now + 120),
    });
    // Post-TGE burn clipped to maxClipHype=5 HYPE with 1% slippage floor
    expect(gw.sendExecuteBuybackBurn).toHaveBeenCalledWith({
      clipAmount: parseEther('5'),
      minPourOut: parseEther('49500'),
      deadline: BigInt(now + 120),
    });

    // Pre-TGE unlocked vault skips $POUR burn cleanly
    const preTgeGw = makeBuybackGateway({
      getVaultState: vi.fn(() => Promise.resolve({
        configLocked: false,
        pourToken: zeroAddress,
        pourPoolId: `0x${'00'.repeat(32)}` as Hex,
        pendingHype: parseEther('10'),
        maxClipHype: parseEther('5'),
        cooldownSeconds: 300,
        lastBurnAt: 0,
        whype: ELYSIUM_ADDRESSES.WHYPE,
      })),
    });
    const preTge = await runBuybackLoop({
      gateway: preTgeGw,
      erc20QuoteAssets: [],
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });
    expect(preTge[0]).toMatchObject({ kind: 'burn_pour', status: 'skipped_pre_tge' });
    expect(preTgeGw.sendExecuteBuybackBurn).not.toHaveBeenCalled();
  });

  it('isolates per-loop failures and deduplicates overlapping KeeperRunner ticks', async () => {
    const now = 1_700_000_500;
    let targetCalls = 0;
    const runner = new KeeperRunner({
      keeperAddress: getAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'),
      getKeeperBalance: vi.fn(() => Promise.resolve(parseEther('0.20'))),
      lowGasAlerter: new LowGasAlerter({ chainId: 99901, dryRun: true }),
      targetsProvider: {
        async getTargets() {
          targetCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return {
            quoteAssets: [],
            erc20QuoteAssets: [],
            arenaEpochs: [],
            poolIds: [],
            referralTargets: [],
            dividendTokens: [],
            buybackCandidates: [],
            arenaCandidateTokens: [],
            arenaCandidateReferrers: [],
          };
        },
      },
      hookGateway: {} as never,
      dividendGateway: {} as never,
      arenaGateway: {} as never,
      buybackGateway: makeBuybackGateway({
        getVaultState: vi.fn(() => {
          return Promise.reject(new Error('rpc timeout'));
        }),
      }),
      loopIntervalMs: 60_000,
      minFlushWei: parseEther('0.001'),
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: true,
      now: () => now,
    });

    const [rep1, rep2] = await Promise.all([runner.runOnce(), runner.runOnce()]);
    expect(rep1).toBe(rep2);
    expect(targetCalls).toBe(1);
    expect(rep1.gasCheck?.isLow).toBe(true);
    expect(rep1.gasCheck?.alertStatus).toBe('skipped_dry_run');
    expect(rep1.buybackActions[0]?.status).toBe('failed');
    await runner.stop();
  });
});
