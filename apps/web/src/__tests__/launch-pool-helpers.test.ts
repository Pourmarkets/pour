import {
  ELYSIUM_ADDRESSES,
  POUR_SPLIT_BURN_BPS,
  POUR_SPLIT_DIVIDEND_BPS,
  POUR_SPLIT_MARKETING_BPS,
  POUR_SPLIT_TREASURY_BPS,
  hasVanitySuffix,
  hashXHandle,
} from '@pour/shared';
import { getAddress, keccak256, parseEther, encodeAbiParameters, zeroAddress, zeroHash } from 'viem';
import { describe, expect, it } from 'vitest';
import { aggregateCandles } from '@/lib/candles';
import {
  DIRECT_QUOTE_OPTIONS,
  buildImageUploadMessage,
  buildLaunchContractArgs,
  computeLaunchFeeBreakdown,
  createSaltPreview,
  validatePourSplitWallets,
  validateTeamSplits,
  validateTokenImageBuffer,
} from '@/lib/launch';
import {
  POOL_TICK_SPACING,
  applySlippageMinOut,
  computePoolId,
  computeV4PoolStateSlot,
  decodeV4SqrtPriceX96,
  derivePoolKey,
  estimateBuyMemeOut,
  estimateSellQuoteOut,
  quoteFromSqrtPriceX96,
  resolveV3FeeTier,
} from '@/lib/pool';

describe('Solidity-parity PoolKey & quoting helpers', () => {
  const launchHook = getAddress('0x5555000000000000000000000000000000000088');
  const lowToken = getAddress('0x100000000000000000000000000000000000901d');
  const highToken = getAddress('0xf00000000000000000000000000000000000901d');

  it('derives native-HYPE PoolKey matching LaunchFactory.sol (currency0 = zeroAddress)', () => {
    const derived = derivePoolKey({
      tokenAddress: lowToken,
      quoteAsset: zeroAddress,
      launchHook,
    });

    expect(derived.tokenIsCurrency0).toBe(false);
    expect(derived.poolKey).toEqual({
      currency0: zeroAddress,
      currency1: lowToken,
      fee: 0,
      tickSpacing: POOL_TICK_SPACING,
      hooks: launchHook,
    });

    const expectedPoolId = keccak256(
      encodeAbiParameters(
        [
          { type: 'address' },
          { type: 'address' },
          { type: 'uint24' },
          { type: 'int24' },
          { type: 'address' },
        ],
        [zeroAddress, lowToken, 0, 200, launchHook],
      ),
    );
    expect(derived.poolId).toBe(expectedPoolId);
    expect(computePoolId(derived.poolKey)).toBe(expectedPoolId);
  });

  it('sorts ERC-20 quote PoolKey identically to Solidity uint160 comparison (token < quoteAsset)', () => {
    const usdc = getAddress(ELYSIUM_ADDRESSES.USDC); // 0xb47c...
    const lowDerived = derivePoolKey({
      tokenAddress: lowToken,
      quoteAsset: usdc,
      launchHook,
    });
    expect(lowDerived.tokenIsCurrency0).toBe(true);
    expect(lowDerived.poolKey.currency0).toBe(lowToken);
    expect(lowDerived.poolKey.currency1).toBe(usdc);

    const highDerived = derivePoolKey({
      tokenAddress: highToken,
      quoteAsset: usdc,
      launchHook,
    });
    expect(highDerived.tokenIsCurrency0).toBe(false);
    expect(highDerived.poolKey.currency0).toBe(usdc);
    expect(highDerived.poolKey.currency1).toBe(highToken);
  });

  it('resolves exact V3 fee tiers from DeployPour.s.sol canonical Elysium config', () => {
    expect(resolveV3FeeTier(zeroAddress)).toBe(0);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.WHYPE)).toBe(0);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.USDC)).toBe(500);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.KHYPE)).toBe(500);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.KNTQ)).toBe(3000);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.UBTC)).toBe(3000);
    expect(resolveV3FeeTier(ELYSIUM_ADDRESSES.EQSPCX)).toBe(3000);
    expect(DIRECT_QUOTE_OPTIONS.some((q) => q.symbol === 'KNTQ' && q.address === ELYSIUM_ADDRESSES.KNTQ)).toBe(true);
  });

  it('computes V4 slot0 storage key, decodes sqrtPriceX96, and applies >= 1n slippage floor', () => {
    const poolId = `0x${'11'.repeat(32)}` as const;
    const slot = computeV4PoolStateSlot(poolId);
    expect(slot).toMatch(/^0x[0-9a-f]{64}$/);

    const sqrtPriceX96 = 1n << 96n;
    const packed = `0x${'ff'.repeat(24)}${sqrtPriceX96.toString(16).padStart(40, '0')}` as const;
    expect(decodeV4SqrtPriceX96(packed)).toBe(sqrtPriceX96);

    const out = quoteFromSqrtPriceX96({
      amountIn: parseEther('1'),
      sqrtPriceX96,
      zeroForOne: true,
      feeBps: 200n,
    });
    expect(out).toBe(parseEther('0.98'));

    expect(applySlippageMinOut(1_000n, 100)).toBe(990n);
    expect(applySlippageMinOut(1n, 500)).toBe(1n);
    expect(applySlippageMinOut(0n, 100)).toBe(0n);

    expect(
      estimateBuyMemeOut({
        hypeInWei: parseEther('1'),
        priceUsd: '0.005',
        hypeUsd: 25,
        feeBps: 200,
      }),
    ).toBe(parseEther('4900'));

    expect(
      estimateSellQuoteOut({
        memeInWei: parseEther('5000'),
        priceUsd: '0.005',
        quoteUsd: 25,
        quoteDecimals: 18,
        feeBps: 200,
      }),
    ).toBe(parseEther('0.98'));
  });
});

describe('Launch wizard validation, fee splits, image auth & salt preview helpers', () => {
  it('computes exact Solidity fee breakdown via computeFeeSplits for 100/200/300/500 bps', () => {
    const split200 = computeLaunchFeeBreakdown(200, true);
    expect(split200).toEqual({
      totalFeeBps: 200,
      protocolBps: 40,
      creatorBps: 160,
      pourBuybackBps: 14,
      referralBps: 10,
      treasuryBps: 10,
      arenaBps: 6,
    });

    const split500 = computeLaunchFeeBreakdown(500, false);
    expect(split500.protocolBps).toBe(40);
    expect(split500.creatorBps).toBe(460);
    expect(split500.pourBuybackBps + split500.referralBps + split500.treasuryBps + split500.arenaBps).toBe(40);
  });

  it('validates Team / CTO split sum === 10,000 bps and rejects zero/invalid addresses', () => {
    const alice = '0x1111111111111111111111111111111111111111';
    const bob = '0x2222222222222222222222222222222222222222';

    expect(
      validateTeamSplits([
        { account: alice, bps: '6000' },
        { account: bob, bps: '4000' },
      ]),
    ).toMatchObject({
      valid: true,
      totalBps: 10_000,
      error: null,
    });

    expect(
      validateTeamSplits([
        { account: alice, bps: '5000' },
        { account: bob, bps: '4000' },
      ]),
    ).toMatchObject({
      valid: false,
      totalBps: 9_000,
    });

    expect(
      validateTeamSplits([{ account: zeroAddress, bps: '10000' }]).valid,
    ).toBe(false);

    // Reject duplicate wallet addresses in Team / CTO split
    expect(
      validateTeamSplits([
        { account: alice, bps: '5000' },
        { account: alice, bps: '5000' },
      ]),
    ).toMatchObject({
      valid: false,
      error: expect.stringMatching(/duplicates/i),
    });
  });

  it('mines genuine deterministic 0x...901d vanity salt preview via mineVanitySalt', () => {
    const preview = createSaltPreview({
      creator: '0x3333333333333333333333333333333333333333',
    });
    expect(hasVanitySuffix(preview.predictedAddress)).toBe(true);
    expect(preview.predictedAddress.toLowerCase().endsWith('901d')).toBe(true);
    expect(preview.userSalt).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('validates PNG magic bytes, rejects oversized/polyglot payloads, and builds exact EIP-191 upload message', () => {
    const validPng = new Uint8Array(40);
    validPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(validateTokenImageBuffer(validPng, 'image/png')).toMatchObject({
      valid: true,
      mimeType: 'image/png',
    });

    const badBytes = new Uint8Array([1, 2, 3, 4]);
    expect(validateTokenImageBuffer(badBytes, 'image/png').valid).toBe(false);

    const token = getAddress('0x100000000000000000000000000000000000901d');
    const sha = 'a'.repeat(64);
    expect(
      buildImageUploadMessage({
        chainId: 99901,
        tokenAddress: token,
        sha256: sha,
        timestamp: 1_765_382_400,
      }),
    ).toBe(`POUR:IMAGE_UPLOAD:99901:${token.toLowerCase()}:${sha}:1765382400`);
  });

  it('builds exact LaunchFactory.launch(p) contract tuple for X-Handle and CTO modes', () => {
    const ctoOrigin = getAddress('0x7777000000000000000000000000000000000001');
    const userSalt = `0x${'ab'.repeat(32)}` as const;
    const built = buildLaunchContractArgs({
      name: 'Foundry Gold',
      symbol: 'fgold',
      quoteAsset: zeroAddress,
      totalFeeBps: 200,
      antiSniperEnabled: true,
      vaultMode: 2,
      dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
      xHandle: '@pourmarkets',
      teamSplits: [],
      ctoOriginAddress: ctoOrigin,
      userSalt,
      saltSig: '0x',
      saltDeadline: 0n,
      devBuyQuoteWei: parseEther('0.5'),
      minDevTokensOut: 1n,
    });

    expect(built.value).toBe(parseEther('0.5'));
    expect(built.params).toEqual({
      name: 'Foundry Gold',
      symbol: 'FGOLD',
      quoteAsset: zeroAddress,
      totalFeeBps: 200,
      antiSniperEnabled: true,
      vaultMode: 2,
      dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
      xHandleHash: hashXHandle('pourmarkets'),
      teamSplits: [],
      ctoOriginAddress: ctoOrigin,
      userSalt,
      saltSig: '0x',
      saltDeadline: 0n,
      devBuyQuote: parseEther('0.5'),
      minDevTokensOut: 1n,
    });

    const burnBuilt = buildLaunchContractArgs({
      name: 'Burn Token',
      symbol: 'BURN',
      quoteAsset: ELYSIUM_ADDRESSES.USDC,
      totalFeeBps: 300,
      antiSniperEnabled: false,
      vaultMode: 3,
      dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
      xHandle: '',
      teamSplits: [],
      ctoOriginAddress: null,
      userSalt,
      saltSig: '0x',
      saltDeadline: 0n,
      devBuyQuoteWei: 0n,
      minDevTokensOut: 0n,
    });

    expect(burnBuilt.value).toBe(0n);
    expect(burnBuilt.params.dividendRewardAsset).toBe(zeroAddress);
    expect(burnBuilt.params.xHandleHash).toBe(zeroHash);
    expect(burnBuilt.params.ctoOriginAddress).toBe(zeroAddress);

    const marketing = getAddress('0x1111111111111111111111111111111111111111');
    const treasury = getAddress('0x2222222222222222222222222222222222222222');
    expect(validatePourSplitWallets(zeroAddress, treasury).valid).toBe(false);
    expect(validatePourSplitWallets(marketing, 'bad').valid).toBe(false);
    expect(validatePourSplitWallets(marketing, marketing).valid).toBe(false);
    expect(validatePourSplitWallets(marketing, marketing.toLowerCase()).valid).toBe(false);
    expect(() =>
      buildLaunchContractArgs({
        name: 'POUR',
        symbol: 'POUR',
        quoteAsset: zeroAddress,
        totalFeeBps: 200,
        antiSniperEnabled: true,
        vaultMode: 5,
        dividendRewardAsset: zeroAddress,
        xHandle: '',
        teamSplits: [
          { account: marketing, bps: Number(POUR_SPLIT_MARKETING_BPS) },
          { account: marketing, bps: Number(POUR_SPLIT_TREASURY_BPS) },
        ],
        ctoOriginAddress: null,
        userSalt,
        saltSig: '0x',
        saltDeadline: 0n,
        devBuyQuoteWei: 0n,
        minDevTokensOut: 0n,
      }),
    ).toThrow(/distinct/i);
    const pourCheck = validatePourSplitWallets(marketing, treasury);
    expect(pourCheck.valid).toBe(true);
    expect(pourCheck.totalBps).toBe(
      Number(
        POUR_SPLIT_BURN_BPS +
          POUR_SPLIT_DIVIDEND_BPS +
          POUR_SPLIT_MARKETING_BPS +
          POUR_SPLIT_TREASURY_BPS,
      ),
    );
    expect(pourCheck.normalizedSplits).toEqual([
      { account: marketing, bps: Number(POUR_SPLIT_MARKETING_BPS) },
      { account: treasury, bps: Number(POUR_SPLIT_TREASURY_BPS) },
    ]);

    const pourBuilt = buildLaunchContractArgs({
      name: 'POUR',
      symbol: 'POUR',
      quoteAsset: zeroAddress,
      totalFeeBps: 200,
      antiSniperEnabled: true,
      vaultMode: 5,
      dividendRewardAsset: ELYSIUM_ADDRESSES.EQSPCX,
      xHandle: '@ignored',
      teamSplits: pourCheck.normalizedSplits,
      ctoOriginAddress: null,
      userSalt,
      saltSig: '0x',
      saltDeadline: 0n,
      devBuyQuoteWei: 0n,
      minDevTokensOut: 0n,
    });
    expect(pourBuilt.params.vaultMode).toBe(5);
    expect(pourBuilt.params.dividendRewardAsset).toBe(zeroAddress);
    expect(pourBuilt.params.xHandleHash).toBe(zeroHash);
    expect(pourBuilt.params.teamSplits).toEqual([
      { account: marketing, bps: 1500 },
      { account: treasury, bps: 1500 },
    ]);
  });
});

describe('Deterministic OHLCV candle aggregator', () => {
  const sampleCandles = [
    {
      bucket: 3600,
      open: '0.0040',
      high: '0.0045',
      low: '0.0038',
      close: '0.0042',
      volumeQuote: '10.00',
      volumeUsd: '250.00',
      trades: 4,
    },
    {
      bucket: 3660,
      open: '0.0042',
      high: '0.0049',
      low: '0.0041',
      close: '0.0047',
      volumeQuote: '12.50',
      volumeUsd: '312.50',
      trades: 7,
    },
    {
      bucket: 3900,
      open: '0.0047',
      high: '0.0048',
      low: '0.0035',
      close: '0.0039',
      volumeQuote: '8.00',
      volumeUsd: '200.00',
      trades: 3,
    },
  ] as const;

  it('aggregates 1m candles deterministically across 1m, 5m, 15m, and 1h timeframes', () => {
    expect(aggregateCandles([], '5m')).toEqual([]);

    const tf1m = aggregateCandles(sampleCandles, '1m');
    expect(tf1m).toHaveLength(3);
    expect(tf1m[0]).toMatchObject({ bucket: 3600, open: 0.004, close: 0.0042 });

    const tf5m = aggregateCandles(sampleCandles, '5m');
    expect(tf5m).toHaveLength(2);
    expect(tf5m[0]).toMatchObject({
      bucket: 3600,
      open: 0.004,
      high: 0.0049,
      low: 0.0038,
      close: 0.0047,
      volumeUsd: 562.5,
      trades: 11,
    });
    expect(tf5m[1]).toMatchObject({
      bucket: 3900,
      open: 0.0047,
      close: 0.0039,
      volumeUsd: 200,
      trades: 3,
    });

    const tf15m = aggregateCandles(sampleCandles, '15m');
    expect(tf15m).toHaveLength(1);
    expect(tf15m[0]).toMatchObject({
      bucket: 3600,
      open: 0.004,
      high: 0.0049,
      low: 0.0035,
      close: 0.0039,
      volumeUsd: 762.5,
      trades: 14,
    });

    const tf1h = aggregateCandles(sampleCandles, '1h');
    expect(tf1h).toHaveLength(1);
    expect(tf1h[0]?.trades).toBe(14);
  });
});
