import { describe, expect, it } from 'vitest';
import {
  decodeErrorResult,
  decodeEventLog,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  keccak256,
  toBytes,
  toEventSelector,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from 'viem';
import {
  ASSET_REGISTRY_ABI,
  DAILY_ARENA_ABI,
  ERC20_ABI,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  HARD_ASSET_FILLER_ABI,
  LAUNCH_FACTORY_ABI,
  LAUNCH_HOOK_ABI,
  MEME_TOKEN_ABI,
  MONTRA_REGISTRY_ADAPTER_ABI,
  MULTICALL3_ABI,
  POOL_MANAGER_ABI,
  POUR_ERRORS_ABI,
  POUR_LENS_ABI,
  POUR_BUYBACK_VAULT_ABI,
  REFERRAL_VAULT_ABI,
  SOCIAL_FEE_VAULT_ABI,
  ZAP_ROUTER_ABI,
} from '../abis.js';

describe('POUR typed contract ABIs', () => {
  it('exports non-empty readonly ABI definitions for every core contract', () => {
    const abis = [
      LAUNCH_FACTORY_ABI,
      LAUNCH_HOOK_ABI,
      ZAP_ROUTER_ABI,
      ASSET_REGISTRY_ABI,
      MEME_TOKEN_ABI,
      HARD_ASSET_DIVIDEND_VAULT_ABI,
      HARD_ASSET_FILLER_ABI,
      SOCIAL_FEE_VAULT_ABI,
      REFERRAL_VAULT_ABI,
      DAILY_ARENA_ABI,
      POUR_BUYBACK_VAULT_ABI,
      POUR_LENS_ABI,
      MONTRA_REGISTRY_ADAPTER_ABI,
      MULTICALL3_ABI,
      ERC20_ABI,
      POOL_MANAGER_ABI,
      POUR_ERRORS_ABI,
    ];

    for (const abi of abis) {
      expect(Array.isArray(abi)).toBe(true);
      expect(abi.length).toBeGreaterThan(0);
    }
  });

  it('matches canonical ERC20, Multicall3, and PoolManager Swap selectors', () => {
    expect(toEventSelector('Transfer(address,address,uint256)')).toBe(
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
    );
    expect(toFunctionSelector('decimals()')).toBe('0x313ce567');
    expect(toFunctionSelector('aggregate3((address,bool,bytes)[])')).toBe('0x82ad56cb');

    const erc20Transfer = ERC20_ABI.find((item) => item.type === 'event' && item.name === 'Transfer');
    expect(erc20Transfer).toBeDefined();
    expect(toEventSelector(erc20Transfer!)).toBe(
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
    );

    const multicallAgg3 = MULTICALL3_ABI.find(
      (item) => item.type === 'function' && item.name === 'aggregate3',
    );
    expect(multicallAgg3).toBeDefined();
    expect(toFunctionSelector(multicallAgg3!)).toBe('0x82ad56cb');

    const pmSwap = POOL_MANAGER_ABI.find((item) => item.type === 'event' && item.name === 'Swap');
    expect(pmSwap).toBeDefined();
    expect(toEventSelector(pmSwap!)).toBe(
      toEventSelector('Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)'),
    );
  });

  it('encodes LaunchFactory.launch and decodes TokenLaunched with exact Solidity types', () => {
    const calldata = encodeFunctionData({
      abi: LAUNCH_FACTORY_ABI,
      functionName: 'launch',
      args: [
        {
          name: 'Gold Bullion',
          symbol: 'GOLD',
          quoteAsset: zeroAddress,
          totalFeeBps: 200,
          antiSniperEnabled: true,
          vaultMode: 0,
          dividendRewardAsset: '0x11265018bF2d5a99fb71EFaE73aD670203C1dF44',
          xHandleHash: zeroHash,
          teamSplits: [],
          ctoOriginAddress: zeroAddress,
          userSalt: zeroHash,
          saltSig: '0x',
          saltDeadline: 0n,
          devBuyQuote: 0n,
          minDevTokensOut: 0n,
        },
      ],
    });
    expect(calldata.startsWith('0x')).toBe(true);
    expect(calldata.length).toBeGreaterThan(10);

    const tokenLaunchedEvent = LAUNCH_FACTORY_ABI.find(
      (item) => item.type === 'event' && item.name === 'TokenLaunched',
    );
    expect(tokenLaunchedEvent).toBeDefined();
    expect(toEventSelector(tokenLaunchedEvent!)).toBe(
      toEventSelector('TokenLaunched(address,bytes32,address,address,uint8,address,uint256)'),
    );

    const token = '0x100000000000000000000000000000000000901d';
    const poolId = keccak256(toBytes('pool'));
    const creator = '0x2000000000000000000000000000000000000002';
    const data = encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'uint8' },
        { type: 'address' },
        { type: 'uint256' },
      ],
      [zeroAddress, 0, zeroAddress, 123n],
    );

    const decoded = decodeEventLog({
      abi: LAUNCH_FACTORY_ABI,
      eventName: 'TokenLaunched',
      data,
      topics: [
        toEventSelector(tokenLaunchedEvent!),
        `0x000000000000000000000000${token.slice(2)}`,
        poolId,
        `0x000000000000000000000000${creator.slice(2)}`,
      ],
    });
    expect(decoded.eventName).toBe('TokenLaunched');
    expect(decoded.args.devTokensOut).toBe(123n);
  });

  it('includes SwapRouter02 selectorless-deadline params in ZapRouter & critical hook/vault functions', () => {
    expect(
      LAUNCH_HOOK_ABI.some((item) => item.type === 'function' && item.name === 'executeTokenBuybackBurn'),
    ).toBe(true);
    expect(
      LAUNCH_HOOK_ABI.some((item) => item.type === 'event' && item.name === 'SwapFeeRouted'),
    ).toBe(true);
    expect(
      HARD_ASSET_DIVIDEND_VAULT_ABI.some(
        (item) => item.type === 'function' && item.name === 'convertAndDistribute',
      ),
    ).toBe(true);
    expect(
      SOCIAL_FEE_VAULT_ABI.some(
        (item) => item.type === 'function' && item.name === 'claimWithAttestation',
      ),
    ).toBe(true);
    expect(
      DAILY_ARENA_ABI.some((item) => item.type === 'function' && item.name === 'finalizeEpoch'),
    ).toBe(true);
    expect(
      POUR_BUYBACK_VAULT_ABI.some(
        (item) => item.type === 'function' && item.name === 'executeBuybackBurn',
      ),
    ).toBe(true);
    expect(
      LAUNCH_HOOK_ABI.some((item) => item.type === 'function' && item.name === 'executePourBuybackBurn'),
    ).toBe(true);
    for (const fnName of [
      'POUR_SPLIT_BURN_BPS',
      'POUR_SPLIT_DIVIDEND_BPS',
      'POUR_SPLIT_MARKETING_BPS',
      'POUR_SPLIT_TREASURY_BPS',
    ]) {
      expect(LAUNCH_FACTORY_ABI.some((item) => item.type === 'function' && item.name === fnName)).toBe(true);
      expect(LAUNCH_HOOK_ABI.some((item) => item.type === 'function' && item.name === fnName)).toBe(true);
    }
    expect(
      HARD_ASSET_DIVIDEND_VAULT_ABI.some(
        (item) => item.type === 'function' && item.name === 'REWARD_STREAM_DURATION',
      ),
    ).toBe(true);
    expect(
      POUR_LENS_ABI.some((item) => item.type === 'function' && item.name === 'getTokenOverview'),
    ).toBe(true);
    expect(
      MONTRA_REGISTRY_ADAPTER_ABI.some((item) => item.type === 'function' && item.name === 'isRegistered'),
    ).toBe(true);
    expect(
      ZAP_ROUTER_ABI.some((item) => item.type === 'function' && item.name === 'buyExactHype'),
    ).toBe(true);

    // ERC-20 and ZapRouter custom errors decode cleanly for wallet revert reporting
    const invalidSpenderData = encodeErrorResult({
      abi: ERC20_ABI,
      errorName: 'ERC20InvalidSpender',
      args: [zeroAddress],
    });
    expect(invalidSpenderData.startsWith('0x94280d62')).toBe(true);
    expect(decodeErrorResult({ abi: ERC20_ABI, data: invalidSpenderData }).errorName).toBe(
      'ERC20InvalidSpender',
    );

    const slippageData = encodeErrorResult({
      abi: ZAP_ROUTER_ABI,
      errorName: 'SlippageExceeded',
    });
    expect(decodeErrorResult({ abi: ZAP_ROUTER_ABI, data: slippageData }).errorName).toBe(
      'SlippageExceeded',
    );
  });

  it('aligns DailyArena multi-asset and winner-buyback events verbatim with DailyArena.sol', () => {
    const expectedSignatures: Record<string, string> = {
      AssetPotCredited: 'AssetPotCredited(address,uint256)',
      AssetSwapRecorded:
        'AssetSwapRecorded(uint256,address,address,address,address,uint256,uint256,uint256,uint256,bool)',
      ArenaAssetConverted: 'ArenaAssetConverted(uint256,address,uint256,uint256,uint256,bool)',
      WinnerBuybackQueued: 'WinnerBuybackQueued(uint256,address,address,uint256)',
      WinnerBuybackDispatched: 'WinnerBuybackDispatched(address,address,uint256,uint256)',
    };

    for (const [name, sig] of Object.entries(expectedSignatures)) {
      const ev = DAILY_ARENA_ABI.find((item) => item.type === 'event' && item.name === name);
      expect(ev).toBeDefined();
      expect(toEventSelector(ev!)).toBe(toEventSelector(sig));
    }

    // Verify ArenaAssetConverted parameter names match DailyArena.sol (`assetIn`, `hypeOut`)
    const convertedEv = DAILY_ARENA_ABI.find(
      (item) => item.type === 'event' && item.name === 'ArenaAssetConverted',
    )!;
    const asset = '0x1111111111111111111111111111111111111111';
    const data = encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'bool' }],
      [500n, 120n, 100n, false],
    );
    const decoded = decodeEventLog({
      abi: DAILY_ARENA_ABI,
      eventName: 'ArenaAssetConverted',
      data,
      topics: [
        toEventSelector(convertedEv),
        `0x${(20500n).toString(16).padStart(64, '0')}`,
        `0x000000000000000000000000${asset.slice(2)}`,
      ],
    });
    expect(decoded.args.epoch).toBe(20500n);
    expect(decoded.args.assetIn).toBe(500n);
    expect(decoded.args.hypeOut).toBe(120n);
    expect(decoded.args.minHypeOut).toBe(100n);
    expect(decoded.args.isEmergency).toBe(false);
  });
});
