import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { type QuoteAssetClipConfig, applySlippageBps } from './dividendLoop.js';

export interface ProtoBuybackOnChainState {
  readonly configLocked: boolean;
  readonly protoToken: Address;
  readonly protoPoolId: Hex;
  readonly pendingHype: bigint;
  readonly maxClipHype: bigint;
  readonly cooldownSeconds: number;
  readonly lastBurnAt: number;
  readonly whype: Address;
}

export interface BuybackLoopGateway {
  getVaultState(): Promise<ProtoBuybackOnChainState>;
  getPendingErc20State(asset: Address): Promise<{ readonly pending: bigint; readonly lastConvertAt: number }>;
  getQuoteAssetConfig(asset: Address): Promise<QuoteAssetClipConfig | null>;
  quoteErc20ToHypeOut(asset: Address, clipAmount: bigint): Promise<bigint>;
  quoteHypeToProtoOut(protoToken: Address, clipAmount: bigint): Promise<bigint>;
  sendConvertErc20ToHype(params: {
    readonly asset: Address;
    readonly clipAmount: bigint;
    readonly minHypeOut: bigint;
    readonly deadline: bigint;
  }): Promise<Hex>;
  sendExecuteBuybackBurn(params: {
    readonly clipAmount: bigint;
    readonly minProtoOut: bigint;
    readonly deadline: bigint;
  }): Promise<Hex>;
}

export interface BuybackLoopOptions {
  readonly gateway: BuybackLoopGateway;
  readonly erc20QuoteAssets: readonly Address[];
  readonly minBurnHypeWei: bigint;
  readonly slippageBps: number;
  readonly txDeadlineSeconds: number;
  readonly dryRun: boolean;
  readonly now?: () => number;
}

export interface BuybackActionReport {
  readonly kind: 'convert_erc20' | 'burn_pour';
  readonly asset: Address;
  readonly status:
    | 'executed'
    | 'dry_run'
    | 'skipped_pre_tge'
    | 'skipped_below_threshold'
    | 'skipped_cooldown'
    | 'skipped_invalid_clip_config'
    | 'skipped_zero_min_out'
    | 'failed';
  readonly clipAmount?: bigint;
  readonly minOut?: bigint;
  readonly txHash?: Hex;
  readonly error?: string;
}

/** Converts non-HYPE ERC-20 protocol fees to native HYPE and executes clipped post-TGE `$POUR` burns to `0xdead`. */
export async function runBuybackLoop(options: BuybackLoopOptions): Promise<readonly BuybackActionReport[]> {
  const nowSeconds = (options.now ?? (() => Math.floor(Date.now() / 1000)))();
  const reports: BuybackActionReport[] = [];

  let vaultState: ProtoBuybackOnChainState;
  try {
    vaultState = await options.gateway.getVaultState();
  } catch (error: unknown) {
    return [
      {
        kind: 'burn_pour',
        asset: zeroAddress,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      },
    ];
  }

  const whypeAddr = getAddress(vaultState.whype || ELYSIUM_ADDRESSES.WHYPE);

  // Phase A: Convert accumulated ERC-20 quote fees into native HYPE (runs both pre-TGE and post-TGE)
  for (const rawAsset of options.erc20QuoteAssets) {
    const asset = getAddress(rawAsset);
    if (asset === zeroAddress) continue;

    try {
      const { pending, lastConvertAt } = await options.gateway.getPendingErc20State(asset);

      // Matches ProtoBuybackVault.sol: WHYPE 1:1 unwraps bypass AssetRegistry clip/cooldown gates
      if (asset === whypeAddr) {
        if (pending <= 0n) {
          reports.push({ kind: 'convert_erc20', asset, status: 'skipped_below_threshold', clipAmount: pending });
          continue;
        }
        const clipAmount = pending;
        const minHypeOut = clipAmount;
        if (options.dryRun) {
          reports.push({ kind: 'convert_erc20', asset, status: 'dry_run', clipAmount, minOut: minHypeOut });
          continue;
        }
        const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);
        const txHash = await options.gateway.sendConvertErc20ToHype({
          asset,
          clipAmount,
          minHypeOut,
          deadline,
        });
        reports.push({ kind: 'convert_erc20', asset, status: 'executed', clipAmount, minOut: minHypeOut, txHash });
        continue;
      }

      const quoteCfg = await options.gateway.getQuoteAssetConfig(asset);
      if (!quoteCfg || quoteCfg.maxClipQuote <= 0n) {
        reports.push({ kind: 'convert_erc20', asset, status: 'skipped_invalid_clip_config' });
        continue;
      }
      if (pending <= 0n || pending < quoteCfg.minConvertAmount) {
        reports.push({ kind: 'convert_erc20', asset, status: 'skipped_below_threshold', clipAmount: pending });
        continue;
      }
      if (
        lastConvertAt !== 0 &&
        quoteCfg.cooldownSeconds > 0 &&
        nowSeconds < lastConvertAt + quoteCfg.cooldownSeconds
      ) {
        reports.push({ kind: 'convert_erc20', asset, status: 'skipped_cooldown', clipAmount: pending });
        continue;
      }

      const clipAmount = pending > quoteCfg.maxClipQuote ? quoteCfg.maxClipQuote : pending;
      const expectedOut = await options.gateway.quoteErc20ToHypeOut(asset, clipAmount);
      const minHypeOut = applySlippageBps(expectedOut, options.slippageBps);

      if (minHypeOut <= 0n) {
        reports.push({ kind: 'convert_erc20', asset, status: 'skipped_zero_min_out', clipAmount });
        continue;
      }

      if (options.dryRun) {
        reports.push({ kind: 'convert_erc20', asset, status: 'dry_run', clipAmount, minOut: minHypeOut });
        continue;
      }

      const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);
      const txHash = await options.gateway.sendConvertErc20ToHype({
        asset,
        clipAmount,
        minHypeOut,
        deadline,
      });
      reports.push({
        kind: 'convert_erc20',
        asset,
        status: 'executed',
        clipAmount,
        minOut: minHypeOut,
        txHash,
      });
    } catch (error: unknown) {
      reports.push({
        kind: 'convert_erc20',
        asset,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Phase B: Post-TGE clipped native HYPE -> $POUR buyback and burn to 0xdead
  const protoToken = getAddress(vaultState.protoToken);
  if (!vaultState.configLocked || protoToken === zeroAddress) {
    reports.push({ kind: 'burn_pour', asset: protoToken, status: 'skipped_pre_tge' });
    return reports;
  }

  try {
    if (vaultState.maxClipHype <= 0n) {
      reports.push({ kind: 'burn_pour', asset: protoToken, status: 'skipped_invalid_clip_config' });
      return reports;
    }

    if (vaultState.pendingHype <= 0n || vaultState.pendingHype < options.minBurnHypeWei) {
      reports.push({
        kind: 'burn_pour',
        asset: protoToken,
        status: 'skipped_below_threshold',
        clipAmount: vaultState.pendingHype,
      });
      return reports;
    }

    if (
      vaultState.lastBurnAt !== 0 &&
      vaultState.cooldownSeconds > 0 &&
      nowSeconds < vaultState.lastBurnAt + vaultState.cooldownSeconds
    ) {
      reports.push({
        kind: 'burn_pour',
        asset: protoToken,
        status: 'skipped_cooldown',
        clipAmount: vaultState.pendingHype,
      });
      return reports;
    }

    const clipAmount =
      vaultState.pendingHype > vaultState.maxClipHype ? vaultState.maxClipHype : vaultState.pendingHype;
    const expectedProto = await options.gateway.quoteHypeToProtoOut(protoToken, clipAmount);
    const minProtoOut = applySlippageBps(expectedProto, options.slippageBps);

    if (minProtoOut <= 0n) {
      reports.push({ kind: 'burn_pour', asset: protoToken, status: 'skipped_zero_min_out', clipAmount });
      return reports;
    }

    if (options.dryRun) {
      reports.push({ kind: 'burn_pour', asset: protoToken, status: 'dry_run', clipAmount, minOut: minProtoOut });
      return reports;
    }

    const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);
    const txHash = await options.gateway.sendExecuteBuybackBurn({
      clipAmount,
      minProtoOut,
      deadline,
    });
    reports.push({
      kind: 'burn_pour',
      asset: protoToken,
      status: 'executed',
      clipAmount,
      minOut: minProtoOut,
      txHash,
    });
  } catch (error: unknown) {
    reports.push({
      kind: 'burn_pour',
      asset: protoToken,
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return reports;
}
