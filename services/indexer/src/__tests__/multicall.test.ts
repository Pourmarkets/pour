import { describe, expect, it } from 'vitest';
import {
  DAILY_ARENA_ABI,
  ELYSIUM_ADDRESSES,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  LAUNCH_HOOK_ABI,
  MEME_TOKEN_ABI,
  MULTICALL3_ABI,
  SOCIAL_FEE_VAULT_ABI,
} from '@pour/shared';
import {
  type Address,
  type Hex,
  decodeFunctionData,
  encodeFunctionResult,
  getAddress,
  keccak256,
  toBytes,
  zeroAddress,
  zeroHash,
} from 'viem';
import {
  batchReadArenaSnapshot,
  batchReadPoolStates,
  batchReadTokenMetadata,
  batchReadVaultStates,
  type MulticallClient,
} from '../multicall.js';

const HOOK = getAddress('0x20000000000000000000000000000000000020CC');
const DIV_VAULT = getAddress('0x3000000000000000000000000000000000000003');
const SOCIAL_VAULT = getAddress('0x4000000000000000000000000000000000000004');
const ARENA = getAddress('0x6000000000000000000000000000000000000006');
const TOKEN_A = getAddress('0x111111111111111111111111111111111111901d');
const CREATOR = getAddress('0x8888888888888888888888888888888888888888');
const REWARD = ELYSIUM_ADDRESSES.USDC;

function makePoolId(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}` as Hex;
}

describe('Multicall3 batched state reader', () => {
  it('chunks >100 poolCalls into batches of <=100, preserves allowFailure=true, and handles partial failures', async () => {
    const poolIds = Array.from({ length: 235 }, (_, idx) => makePoolId(idx + 1));
    const chunkSizes: number[] = [];
    const targetsUsed: Address[] = [];

    const client: MulticallClient = {
      call({ to, data }) { return new Promise((resolve) => { resolve((() => {
        targetsUsed.push(getAddress(to));
        const decoded = decodeFunctionData({ abi: MULTICALL3_ABI, data });
        if (decoded.functionName !== 'aggregate3') {
          throw new Error(`Unexpected functionName: ${decoded.functionName}`);
        }
        const calls = decoded.args[0];
        chunkSizes.push(calls.length);

        const returnData = calls.map((entry, idx) => {
          expect(entry.allowFailure).toBe(true);
          if (calls.length === 35 && idx === 10) {
            return { success: false, returnData: '0x' as Hex };
          }
          if (calls.length === 35 && idx === 11) {
            // Unregistered pool returns token = zeroAddress and must map to null
            return {
              success: true,
              returnData: encodeFunctionResult({
                abi: LAUNCH_HOOK_ABI,
                functionName: 'poolConfigs',
                result: [
                  zeroAddress,
                  zeroAddress,
                  zeroAddress,
                  0,
                  0,
                  false,
                  false,
                  false,
                  false,
                  0,
                  zeroAddress,
                  zeroHash,
                ],
              }),
            };
          }
          return {
            success: true,
            returnData: encodeFunctionResult({
              abi: LAUNCH_HOOK_ABI,
              functionName: 'poolConfigs',
              result: [
                TOKEN_A,
                zeroAddress,
                CREATOR,
                1_700_000_000,
                200,
                false,
                true,
                false,
                true,
                2,
                REWARD,
                zeroHash,
              ],
            }),
          };
        });

        return {
          data: encodeFunctionResult({
            abi: MULTICALL3_ABI,
            functionName: 'aggregate3',
            result: returnData,
          }),
        };
      })()); }); },
    };

    const result = await batchReadPoolStates(client, HOOK, poolIds);
    expect(chunkSizes).toEqual([100, 100, 35]);
    expect(targetsUsed.every((addr) => addr === ELYSIUM_ADDRESSES.Multicall3)).toBe(true);
    expect(result.size).toBe(235);
    expect(result.get(poolIds[0]!)?.token).toBe(TOKEN_A);
    expect(result.get(poolIds[0]!)?.antiSniperEnabled).toBe(true);
    expect(result.get(poolIds[210]!)).toBeNull();
    expect(result.get(poolIds[211]!)).toBeNull();
  });

  it('strictly bounds concurrent aggregate3 RPC calls to <= 3 and retries transient 429 errors', async () => {
    const poolIds = Array.from({ length: 450 }, (_, idx) => makePoolId(idx + 1));
    let active = 0;
    let maxActive = 0;
    let attempts = 0;

    const client: MulticallClient = {
      async call({ data }) {
        const currentAttempt = ++attempts;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;

        if (currentAttempt === 2) {
          throw Object.assign(new Error('HTTP 429 rate limited'), { status: 429 });
        }

        const decoded = decodeFunctionData({ abi: MULTICALL3_ABI, data });
        if (decoded.functionName !== 'aggregate3') {
          throw new Error(`Unexpected functionName: ${decoded.functionName}`);
        }
        const calls = decoded.args[0];
        return {
          data: encodeFunctionResult({
            abi: MULTICALL3_ABI,
            functionName: 'aggregate3',
            result: calls.map(() => ({
              success: true,
              returnData: encodeFunctionResult({
                abi: LAUNCH_HOOK_ABI,
                functionName: 'poolConfigs',
                result: [TOKEN_A, zeroAddress, CREATOR, 1000, 200, false, false, false, true, 0, REWARD, zeroHash],
              }),
            })),
          }),
        };
      },
    };

    const result = await batchReadPoolStates(client, HOOK, poolIds, {
      retryOptions: { maxAttempts: 3, baseDelayMs: 5, maxDelayMs: 10 },
    });
    expect(result.size).toBe(450);
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(attempts).toBe(6); // 5 chunks + 1 retry
  });

  it('batches token metadata, dividend/social vaults, and DailyArena snapshots cleanly', async () => {
    const handleHash = keccak256(toBytes('alice'));
    const client: MulticallClient = {
      call({ data }) { return new Promise((resolve) => { resolve((() => {
        const decoded = decodeFunctionData({ abi: MULTICALL3_ABI, data });
        if (decoded.functionName !== 'aggregate3') {
          throw new Error(`Unexpected functionName: ${decoded.functionName}`);
        }
        const calls = decoded.args[0];
        const results = calls.map((c) => {
          const target = getAddress(c.target);
          if (target === TOKEN_A) {
            const fn = decodeFunctionData({ abi: MEME_TOKEN_ABI, data: c.callData });
            if (fn.functionName === 'name') {
              return {
                success: true,
                returnData: encodeFunctionResult({ abi: MEME_TOKEN_ABI, functionName: 'name', result: 'Pour Gold' }),
              };
            }
            return {
              success: true,
              returnData: encodeFunctionResult({ abi: MEME_TOKEN_ABI, functionName: 'symbol', result: 'PGOLD' }),
            };
          }
          if (target === DIV_VAULT) {
            return {
              success: true,
              returnData: encodeFunctionResult({
                abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
                functionName: 'tokenStates',
                result: [zeroAddress, REWARD, 10n ** 36n, 900n * 10n ** 18n, 50n, 10n, 4n, 1000, 900, true],
              }),
            };
          }
          if (target === SOCIAL_VAULT) {
            const fn = decodeFunctionData({ abi: SOCIAL_FEE_VAULT_ABI, data: c.callData });
            if (fn.functionName === 'unclaimed') {
              return {
                success: true,
                returnData: encodeFunctionResult({ abi: SOCIAL_FEE_VAULT_ABI, functionName: 'unclaimed', result: 777n }),
              };
            }
            if (fn.functionName === 'boundWallet') {
              return {
                success: true,
                returnData: encodeFunctionResult({
                  abi: SOCIAL_FEE_VAULT_ABI,
                  functionName: 'boundWallet',
                  result: CREATOR,
                }),
              };
            }
            if (fn.functionName === 'boundXUserId') {
              return {
                success: true,
                returnData: encodeFunctionResult({
                  abi: SOCIAL_FEE_VAULT_ABI,
                  functionName: 'boundXUserId',
                  result: 424242n,
                }),
              };
            }
            return {
              success: true,
              returnData: encodeFunctionResult({
                abi: SOCIAL_FEE_VAULT_ABI,
                functionName: 'firstAccruedAt',
                result: 1_700_000_000n,
              }),
            };
          }
          const fn = decodeFunctionData({ abi: DAILY_ARENA_ABI, data: c.callData });
          switch (fn.functionName) {
            case 'epochPot':
              return {
                success: true,
                returnData: encodeFunctionResult({ abi: DAILY_ARENA_ABI, functionName: 'epochPot', result: 12345n }),
              };
            case 'epochFinalized':
              return {
                success: true,
                returnData: encodeFunctionResult({ abi: DAILY_ARENA_ABI, functionName: 'epochFinalized', result: false }),
              };
            case 'leadingToken':
              return {
                success: true,
                returnData: encodeFunctionResult({ abi: DAILY_ARENA_ABI, functionName: 'leadingToken', result: TOKEN_A }),
              };
            case 'leadingTokenScore':
              return {
                success: true,
                returnData: encodeFunctionResult({
                  abi: DAILY_ARENA_ABI,
                  functionName: 'leadingTokenScore',
                  result: 999n,
                }),
              };
            case 'getTopReferrers':
              return {
                success: true,
                returnData: encodeFunctionResult({
                  abi: DAILY_ARENA_ABI,
                  functionName: 'getTopReferrers',
                  result: [CREATOR, zeroAddress, zeroAddress, zeroAddress, zeroAddress],
                }),
              };
            case 'epochTokenFees':
              return {
                success: true,
                returnData: encodeFunctionResult({ abi: DAILY_ARENA_ABI, functionName: 'epochTokenFees', result: 500n }),
              };
            case 'epochTokenUniqueBuyers':
              return {
                success: true,
                returnData: encodeFunctionResult({
                  abi: DAILY_ARENA_ABI,
                  functionName: 'epochTokenUniqueBuyers',
                  result: 18n,
                }),
              };
            case 'epochTokenCtoBoost':
              return {
                success: true,
                returnData: encodeFunctionResult({
                  abi: DAILY_ARENA_ABI,
                  functionName: 'epochTokenCtoBoost',
                  result: true,
                }),
              };
            case 'epochRefFees':
              return {
                success: true,
                returnData: encodeFunctionResult({ abi: DAILY_ARENA_ABI, functionName: 'epochRefFees', result: 250n }),
              };
            default:
              return {
                success: true,
                returnData: encodeFunctionResult({
                  abi: DAILY_ARENA_ABI,
                  functionName: 'epochRefUniqueUsers',
                  result: 7n,
                }),
              };
          }
        });

        return {
          data: encodeFunctionResult({
            abi: MULTICALL3_ABI,
            functionName: 'aggregate3',
            result: results,
          }),
        };
      })()); }); },
    };

    const meta = await batchReadTokenMetadata(client, [TOKEN_A]);
    expect(meta.get(TOKEN_A)).toEqual({ name: 'Pour Gold', symbol: 'PGOLD' });

    const vaults = await batchReadVaultStates(client, {
      dividendVaultAddress: DIV_VAULT,
      dividendTokens: [TOKEN_A],
      socialFeeVaultAddress: SOCIAL_VAULT,
      socialAccounts: [{ token: TOKEN_A, handleHash, quoteAsset: zeroAddress }],
    });
    expect(vaults.dividendStates.get(TOKEN_A)?.eligibleSupply).toBe(900n * 10n ** 18n);
    expect(vaults.socialStates[0]?.unclaimed).toBe(777n);
    expect(vaults.socialStates[0]?.boundWallet).toBe(CREATOR);
    expect(vaults.socialStates[0]?.boundXUserId).toBe(424242n);

    const arena = await batchReadArenaSnapshot(client, ARENA, 19675n, [TOKEN_A], [CREATOR]);
    expect(arena.potHype).toBe(12345n);
    expect(arena.leadingToken).toBe(TOKEN_A);
    expect(arena.tokens[0]?.uniqueBuyers).toBe(18n);
    expect(arena.tokens[0]?.isCtoBoost).toBe(true);
    expect(arena.referrers[0]?.feesHype).toBe(250n);
  });
});
