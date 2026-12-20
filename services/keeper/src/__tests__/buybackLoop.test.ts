import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Hex, getAddress, parseEther, zeroAddress } from 'viem';
import { LowGasAlerter } from '../alerts.js';
import { type BuybackLoopGateway, runBuybackLoop } from '../buybackLoop.js';
import { MAX_KEEPER_TARGET_TOKENS, PostgresKeeperTargetsProvider } from '../gateway.js';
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

  it('caps ERC-20 buyback clipAmount by route.maxClipQuote and sanitizes burn_pour errors (BK-M8, BK-L5)', async () => {
    const now = 1_700_000_500;
    const sendConvert = vi.fn(() => Promise.resolve(TX_HASH));
    const quoteErc20 = vi.fn((_asset, clip: bigint) => Promise.resolve(clip * 3n));

    const gw = makeBuybackGateway({
      getPendingErc20State: vi.fn(() => Promise.resolve({ pending: parseEther('20'), lastConvertAt: 1_700_000_000 })),
      getQuoteAssetConfig: vi.fn(() =>
        Promise.resolve({
          minConvertAmount: parseEther('1'),
          maxClipQuote: parseEther('10'),
          cooldownSeconds: 300,
          maxImpactBps: 300,
        }),
      ),
      getPairRoute: vi.fn(() => Promise.resolve({ venue: 2, maxClipQuote: parseEther('4') })),
      quoteErc20ToHypeOut: quoteErc20,
      sendConvertErc20ToHype: sendConvert,
      sendExecuteBuybackBurn: vi.fn(() =>
        Promise.reject(new Error('rpc fail https://user:secret@rpc.example.com/v1/supersecretkey')),
      ),
    });

    const reports = await runBuybackLoop({
      gateway: gw,
      erc20QuoteAssets: [ELYSIUM_ADDRESSES.KNTQ],
      minBurnHypeWei: parseEther('0.1'),
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => now,
    });

    expect(gw.getPairRoute).toHaveBeenCalledWith(ELYSIUM_ADDRESSES.KNTQ, zeroAddress);
    expect(quoteErc20).toHaveBeenCalledWith(ELYSIUM_ADDRESSES.KNTQ, parseEther('4'));
    expect(sendConvert).toHaveBeenCalledWith({
      asset: ELYSIUM_ADDRESSES.KNTQ,
      clipAmount: parseEther('4'),
      minHypeOut: (parseEther('12') * 9900n) / 10000n,
      deadline: BigInt(now + 120),
    });
    expect(reports[0]).toMatchObject({ kind: 'convert_erc20', status: 'executed', clipAmount: parseEther('4') });

    // Phase B error must be sanitized through formatKeeperError
    expect(reports[1]).toMatchObject({ kind: 'burn_pour', status: 'failed' });
    expect(reports[1]?.error).not.toContain('secret');
  });

  it('loads >500 tokens, includes Mode 1/2/3 ERC-20 buyback candidates, and queries distinct referrers (BK-H3, BK-H4)', async () => {
    const TOK_M1 = getAddress('0x100000000000000000000000000000000000901d');
    const TOK_M2 = getAddress('0x200000000000000000000000000000000000901d');
    const TOK_M3 = getAddress('0x300000000000000000000000000000000000901d');
    const TOK_M0 = getAddress('0x400000000000000000000000000000000000901d');
    const REF_A = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

    const observedLimits: number[] = [];
    let selectDistinctCalled = false;
    let queryIdx = 0;

    const makeChain = (rows: unknown[]) => ({
      from: () => ({
        orderBy: () => ({
          limit: (n: number) => {
            observedLimits.push(n);
            return Promise.resolve(rows);
          },
        }),
        where: () => ({
          orderBy: () => ({
            limit: (n: number) => {
              observedLimits.push(n);
              return Promise.resolve(rows);
            },
          }),
          limit: (n: number) => {
            observedLimits.push(n);
            return Promise.resolve(rows);
          },
        }),
      }),
    });

    const mockDb = {
      select: () => {
        const idx = queryIdx++;
        if (idx === 0) {
          return makeChain([
            { address: TOK_M1, poolId: `0x${'01'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.USDC, vaultMode: 1 },
            { address: TOK_M2, poolId: `0x${'02'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.UBTC, vaultMode: 2 },
            { address: TOK_M3, poolId: `0x${'03'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.KNTQ, vaultMode: 3 },
            { address: TOK_M0, poolId: `0x${'04'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.USDC, vaultMode: 0 },
          ]);
        }
        return makeChain([]);
      },
      selectDistinct: () => {
        selectDistinctCalled = true;
        return makeChain([{ referrer: REF_A, quoteAsset: ELYSIUM_ADDRESSES.USDC }]);
      },
    };

    const provider = new PostgresKeeperTargetsProvider(mockDb as never);
    const snapshot = await provider.getTargets(1_700_000_500);

    expect(MAX_KEEPER_TARGET_TOKENS).toBeGreaterThanOrEqual(5_000);
    expect(observedLimits[0]).toBe(MAX_KEEPER_TARGET_TOKENS);
    expect(selectDistinctCalled).toBe(true);
    expect(snapshot.poolIds).toEqual([
      { poolId: `0x${'01'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.USDC },
      { poolId: `0x${'02'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.UBTC },
      { poolId: `0x${'03'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.KNTQ },
      { poolId: `0x${'04'.repeat(32)}`, quoteAsset: ELYSIUM_ADDRESSES.USDC },
    ]);
    // All tokens across every quote asset are included so non-HYPE Arena winners also execute token buybacks
    expect(snapshot.buybackCandidates).toEqual([
      { token: TOK_M1, quoteAsset: ELYSIUM_ADDRESSES.USDC },
      { token: TOK_M2, quoteAsset: ELYSIUM_ADDRESSES.UBTC },
      { token: TOK_M3, quoteAsset: ELYSIUM_ADDRESSES.KNTQ },
      { token: '0x400000000000000000000000000000000000901d', quoteAsset: ELYSIUM_ADDRESSES.USDC },
    ]);
    expect(snapshot.referralTargets).toEqual([{ referrer: REF_A, quoteAsset: ELYSIUM_ADDRESSES.USDC }]);
  });

  it('fires $POUR buyback burn at >= 0.075 HYPE, skips below it, respects 15s cooldown, and isolates conversion failures', async () => {
    const t0 = 1_700_001_000;
    const minBurn = parseEther('0.075');

    // 1. Native HYPE path: skips at 0.0749 HYPE, fires at exact 0.075 HYPE
    const belowGw = makeBuybackGateway({
      getVaultState: vi.fn(() =>
        Promise.resolve({
          configLocked: true,
          pourToken: POUR_TOKEN,
          pourPoolId: POOL_ID,
          pendingHype: minBurn - 1n,
          maxClipHype: parseEther('50'),
          cooldownSeconds: 15,
          lastBurnAt: 0,
          whype: ELYSIUM_ADDRESSES.WHYPE,
        }),
      ),
    });
    const belowRes = await runBuybackLoop({
      gateway: belowGw,
      erc20QuoteAssets: [],
      minBurnHypeWei: minBurn,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => t0,
    });
    expect(belowRes).toEqual([
      { kind: 'burn_pour', asset: POUR_TOKEN, status: 'skipped_below_threshold', clipAmount: minBurn - 1n },
    ]);
    expect(belowGw.sendExecuteBuybackBurn).not.toHaveBeenCalled();

    const exactGw = makeBuybackGateway({
      getVaultState: vi.fn(() =>
        Promise.resolve({
          configLocked: true,
          pourToken: POUR_TOKEN,
          pourPoolId: POOL_ID,
          pendingHype: minBurn,
          maxClipHype: parseEther('50'),
          cooldownSeconds: 15,
          lastBurnAt: 0,
          whype: ELYSIUM_ADDRESSES.WHYPE,
        }),
      ),
    });
    const exactRes = await runBuybackLoop({
      gateway: exactGw,
      erc20QuoteAssets: [],
      minBurnHypeWei: minBurn,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => t0,
    });
    expect(exactRes[0]).toMatchObject({ kind: 'burn_pour', status: 'executed', clipAmount: minBurn });
    expect(exactGw.sendExecuteBuybackBurn).toHaveBeenCalledTimes(1);

    // 2. KNTQ-paired $POUR: skips below 0.075 HYPE value, respects 15s cooldown (+14s skipped, +15s executes),
    //    and still executes Phase B even if Phase A2 HYPE->KNTQ conversion fails (e.g. collar edge)
    const kntq = ELYSIUM_ADDRESSES.KNTQ;
    const mkKntqGw = (lastBurnAt: number, hypeVal: bigint) =>
      makeBuybackGateway({
        getVaultState: vi.fn(() =>
          Promise.resolve({
            configLocked: true,
            pourToken: POUR_TOKEN,
            pourPoolId: POOL_ID,
            pourQuoteAsset: kntq,
            pendingHype: parseEther('0.2'),
            maxClipHype: parseEther('50'),
            cooldownSeconds: 15,
            lastBurnAt,
            whype: ELYSIUM_ADDRESSES.WHYPE,
          }),
        ),
        getPendingErc20State: vi.fn(() => Promise.resolve({ pending: parseEther('25'), lastConvertAt: 0 })),
        getQuoteAssetConfig: vi.fn(() =>
          Promise.resolve({
            minConvertAmount: parseEther('5'),
            maxClipQuote: parseEther('10000'),
            cooldownSeconds: 15,
            maxImpactBps: 100,
          }),
        ),
        quoteErc20ToHypeOut: vi.fn(() => Promise.resolve(hypeVal)),
        quoteHypeToErc20Out: vi.fn(() => Promise.reject(new Error('collar edge'))),
        sendConvertHypeToPourQuote: vi.fn(() => Promise.resolve(TX_HASH)),
        quoteQuoteToPourOut: vi.fn(() => Promise.resolve(parseEther('1000'))),
      });

    const kntqBelow = mkKntqGw(0, minBurn - 1n);
    const kntqBelowRes = await runBuybackLoop({
      gateway: kntqBelow,
      erc20QuoteAssets: [kntq],
      minBurnHypeWei: minBurn,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => t0,
    });
    expect(kntqBelowRes.find((r) => r.kind === 'convert_hype_to_pour_quote')?.status).toBe('failed');
    expect(kntqBelowRes.find((r) => r.kind === 'burn_pour')?.status).toBe('skipped_below_threshold');

    const kntqCool = mkKntqGw(t0 - 14, minBurn);
    const kntqCoolRes = await runBuybackLoop({
      gateway: kntqCool,
      erc20QuoteAssets: [kntq],
      minBurnHypeWei: minBurn,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => t0,
    });
    expect(kntqCoolRes.find((r) => r.kind === 'burn_pour')?.status).toBe('skipped_cooldown');

    const kntqReady = mkKntqGw(t0 - 15, minBurn);
    const kntqReadyRes = await runBuybackLoop({
      gateway: kntqReady,
      erc20QuoteAssets: [kntq],
      minBurnHypeWei: minBurn,
      slippageBps: 100,
      txDeadlineSeconds: 120,
      dryRun: false,
      now: () => t0,
    });
    expect(kntqReadyRes.find((r) => r.kind === 'convert_hype_to_pour_quote')?.status).toBe('failed');
    expect(kntqReadyRes.find((r) => r.kind === 'burn_pour')).toMatchObject({
      status: 'executed',
      clipAmount: parseEther('25'),
      minOut: parseEther('990'),
    });
    expect(kntqReady.sendExecuteBuybackBurn).toHaveBeenCalledTimes(1);
  });
});
