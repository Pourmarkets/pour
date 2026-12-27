import { ELYSIUM_ADDRESSES } from '@pour/shared';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { type QuoteAssetClipConfig, applySlippageBps } from './dividendLoop.js';
import { formatKeeperError } from './errors.js';

export interface PourBuybackOnChainState {
  readonly configLocked: boolean;
  readonly pourToken: Address;
  readonly pourPoolId: Hex;
  readonly pourQuoteAsset?: Address;
  readonly pendingHype: bigint;
  readonly maxClipHype: bigint;
  readonly cooldownSeconds: number;
  readonly lastBurnAt: number;
  readonly whype: Address;
}

export interface BuybackLoopGateway {
  getVaultState(): Promise<PourBuybackOnChainState>;
  getPendingErc20State(asset: Address): Promise<{ readonly pending: bigint; readonly lastConvertAt: number }>;
  getQuoteAssetConfig(asset: Address): Promise<QuoteAssetClipConfig | null>;
  getPairRoute?(
    quoteAsset: Address,
    rewardAsset: Address,
  ): Promise<{ readonly venue: number; readonly maxClipQuote: bigint } | null>;
  quoteErc20ToHypeOut(asset: Address, clipAmount: bigint): Promise<bigint>;
  quoteHypeToErc20Out?(asset: Address, clipAmount: bigint): Promise<bigint>;
  quoteHypeToPourOut(pourToken: Address, clipAmount: bigint): Promise<bigint>;
  quoteQuoteToPourOut?(pourToken: Address, quoteAsset: Address, clipAmount: bigint): Promise<bigint>;
  sendConvertErc20ToHype(params: {
    readonly asset: Address;
    readonly clipAmount: bigint;
    readonly minHypeOut: bigint;
    readonly deadline: bigint;
  }): Promise<Hex>;
  sendConvertHypeToPourQuote?(params: {
    readonly clipAmount: bigint;
    readonly minQuoteOut: bigint;
    readonly deadline: bigint;
  }): Promise<Hex>;
  sendExecuteBuybackBurn(params: {
    readonly clipAmount: bigint;
    readonly minPourOut: bigint;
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
  readonly supportsErc20PourQuote?: boolean;
  readonly now?: () => number;
}

export interface BuybackActionReport {
  readonly kind: 'convert_erc20' | 'convert_hype_to_pour_quote' | 'burn_pour';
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

  let vaultState: PourBuybackOnChainState;
  try {
    vaultState = await options.gateway.getVaultState();
  } catch (error: unknown) {
    return [
      {
        kind: 'burn_pour',
        asset: zeroAddress,
        status: 'failed',
        error: formatKeeperError(error),
      },
    ];
  }

  const whypeAddr = getAddress(vaultState.whype || ELYSIUM_ADDRESSES.WHYPE);
  const kntqAddr = getAddress(ELYSIUM_ADDRESSES.KNTQ);
  const pourQuoteAsset = vaultState.pourQuoteAsset ? getAddress(vaultState.pourQuoteAsset) : zeroAddress;
  const usesErc20PourQuote = vaultState.configLocked && pourQuoteAsset !== zeroAddress;
  // Preserve KNTQ pre-TGE on deployments that support ERC-20 $POUR quotes so launch-minute fees are not
  // double-swapped KNTQ -> HYPE -> KNTQ before SetPourPool confirms.
  const supportsErc20PourQuote =
    options.supportsErc20PourQuote ??
    (vaultState.pourQuoteAsset !== undefined || Boolean(options.gateway.sendConvertHypeToPourQuote));
  const preserveKntqPreTge = !vaultState.configLocked && supportsErc20PourQuote;

  // Phase A: Convert non-pourQuote ERC-20 protocol fees into native HYPE (keep pourQuoteAsset e.g. KNTQ directly for burns)
  for (const rawAsset of options.erc20QuoteAssets) {
    const asset = getAddress(rawAsset);
    if (asset === zeroAddress) continue;
    if (usesErc20PourQuote && asset === pourQuoteAsset) continue;
    if (preserveKntqPreTge && asset === kntqAddr) continue;

    try {
      const { pending, lastConvertAt } = await options.gateway.getPendingErc20State(asset);

      // Matches PourBuybackVault.sol: WHYPE 1:1 unwraps bypass AssetRegistry clip/cooldown gates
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

      const [quoteCfg, pairRoute] = await Promise.all([
        options.gateway.getQuoteAssetConfig(asset),
        options.gateway.getPairRoute
          ? options.gateway.getPairRoute(asset, zeroAddress)
          : Promise.resolve(null),
      ]);
      const baseMaxClip = quoteCfg?.maxClipQuote ?? 0n;
      const routeMaxClip = pairRoute?.maxClipQuote ?? 0n;
      const effectiveMaxClip =
        routeMaxClip > 0n && (baseMaxClip === 0n || routeMaxClip < baseMaxClip)
          ? routeMaxClip
          : baseMaxClip;
      if (!quoteCfg || effectiveMaxClip <= 0n) {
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

      const clipAmount = pending > effectiveMaxClip ? effectiveMaxClip : pending;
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
        error: formatKeeperError(error),
      });
    }
  }

  // Phase A2: When $POUR is paired with an ERC-20 quote (e.g. KNTQ), convert accrued native HYPE into pourQuoteAsset
  if (
    usesErc20PourQuote &&
    options.gateway.quoteHypeToErc20Out &&
    options.gateway.sendConvertHypeToPourQuote &&
    vaultState.pendingHype >= options.minBurnHypeWei &&
    vaultState.maxClipHype > 0n
  ) {
    try {
      const [{ lastConvertAt }, pairRoute] = await Promise.all([
        options.gateway.getPendingErc20State(zeroAddress),
        options.gateway.getPairRoute
          ? options.gateway.getPairRoute(zeroAddress, pourQuoteAsset)
          : Promise.resolve(null),
      ]);
      const routeMax = pairRoute?.maxClipQuote ?? 0n;
      const effectiveMaxHype =
        routeMax > 0n && routeMax < vaultState.maxClipHype ? routeMax : vaultState.maxClipHype;
      if (
        lastConvertAt !== 0 &&
        vaultState.cooldownSeconds > 0 &&
        nowSeconds < lastConvertAt + vaultState.cooldownSeconds
      ) {
        reports.push({
          kind: 'convert_hype_to_pour_quote',
          asset: pourQuoteAsset,
          status: 'skipped_cooldown',
          clipAmount: vaultState.pendingHype,
        });
      } else {
        const clipAmount =
          vaultState.pendingHype > effectiveMaxHype ? effectiveMaxHype : vaultState.pendingHype;
        const expectedQuote = await options.gateway.quoteHypeToErc20Out(pourQuoteAsset, clipAmount);
        const minQuoteOut = applySlippageBps(expectedQuote, options.slippageBps);
        if (minQuoteOut <= 0n) {
          reports.push({
            kind: 'convert_hype_to_pour_quote',
            asset: pourQuoteAsset,
            status: 'skipped_zero_min_out',
            clipAmount,
          });
        } else if (options.dryRun) {
          reports.push({
            kind: 'convert_hype_to_pour_quote',
            asset: pourQuoteAsset,
            status: 'dry_run',
            clipAmount,
            minOut: minQuoteOut,
          });
        } else {
          const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);
          const txHash = await options.gateway.sendConvertHypeToPourQuote({
            clipAmount,
            minQuoteOut,
            deadline,
          });
          reports.push({
            kind: 'convert_hype_to_pour_quote',
            asset: pourQuoteAsset,
            status: 'executed',
            clipAmount,
            minOut: minQuoteOut,
            txHash,
          });
        }
      }
    } catch (error: unknown) {
      reports.push({
        kind: 'convert_hype_to_pour_quote',
        asset: pourQuoteAsset,
        status: 'failed',
        error: formatKeeperError(error),
      });
    }
  }

  // Phase B: Post-TGE clipped $POUR buyback and burn to 0xdead (native HYPE or ERC-20 pourQuoteAsset such as KNTQ)
  const pourToken = getAddress(vaultState.pourToken);
  if (!vaultState.configLocked || pourToken === zeroAddress) {
    reports.push({ kind: 'burn_pour', asset: pourToken, status: 'skipped_pre_tge' });
    return reports;
  }

  try {
    let availableBalance: bigint;
    let maxClip: bigint;
    let minThreshold: bigint;
    let clipAmount: bigint;

    if (usesErc20PourQuote) {
      const [{ pending }, quoteCfg] = await Promise.all([
        options.gateway.getPendingErc20State(pourQuoteAsset),
        options.gateway.getQuoteAssetConfig(pourQuoteAsset),
      ]);
      if (!quoteCfg || quoteCfg.maxClipQuote <= 0n) {
        reports.push({ kind: 'burn_pour', asset: pourToken, status: 'skipped_invalid_clip_config' });
        return reports;
      }
      availableBalance = pending;
      maxClip = quoteCfg.maxClipQuote;
      minThreshold = options.minBurnHypeWei > 0n ? 1n : quoteCfg.minConvertAmount;

      if (availableBalance <= 0n || availableBalance < minThreshold) {
        reports.push({
          kind: 'burn_pour',
          asset: pourToken,
          status: 'skipped_below_threshold',
          clipAmount: availableBalance,
        });
        return reports;
      }
      // Clip before quoting to HYPE so large surge balances do not revert V4Quoter and stall burns.
      clipAmount = availableBalance > maxClip ? maxClip : availableBalance;
      if (options.minBurnHypeWei > 0n) {
        const hypeValue = await options.gateway.quoteErc20ToHypeOut(pourQuoteAsset, clipAmount);
        if (hypeValue < options.minBurnHypeWei) {
          reports.push({
            kind: 'burn_pour',
            asset: pourToken,
            status: 'skipped_below_threshold',
            clipAmount,
          });
          return reports;
        }
      }
    } else {
      if (vaultState.maxClipHype <= 0n) {
        reports.push({ kind: 'burn_pour', asset: pourToken, status: 'skipped_invalid_clip_config' });
        return reports;
      }
      availableBalance = vaultState.pendingHype;
      maxClip = vaultState.maxClipHype;
      minThreshold = options.minBurnHypeWei;

      if (availableBalance <= 0n || availableBalance < minThreshold) {
        reports.push({
          kind: 'burn_pour',
          asset: pourToken,
          status: 'skipped_below_threshold',
          clipAmount: availableBalance,
        });
        return reports;
      }
      clipAmount = availableBalance > maxClip ? maxClip : availableBalance;
    }

    if (
      vaultState.lastBurnAt !== 0 &&
      vaultState.cooldownSeconds > 0 &&
      nowSeconds < vaultState.lastBurnAt + vaultState.cooldownSeconds
    ) {
      reports.push({
        kind: 'burn_pour',
        asset: pourToken,
        status: 'skipped_cooldown',
        clipAmount: availableBalance,
      });
      return reports;
    }

    const expectedPour = usesErc20PourQuote
      ? options.gateway.quoteQuoteToPourOut
        ? await options.gateway.quoteQuoteToPourOut(pourToken, pourQuoteAsset, clipAmount)
        : 0n
      : await options.gateway.quoteHypeToPourOut(pourToken, clipAmount);
    const minPourOut = applySlippageBps(expectedPour, options.slippageBps);

    if (minPourOut <= 0n) {
      reports.push({ kind: 'burn_pour', asset: pourToken, status: 'skipped_zero_min_out', clipAmount });
      return reports;
    }

    if (options.dryRun) {
      reports.push({ kind: 'burn_pour', asset: pourToken, status: 'dry_run', clipAmount, minOut: minPourOut });
      return reports;
    }

    const deadline = BigInt(nowSeconds + options.txDeadlineSeconds);
    const txHash = await options.gateway.sendExecuteBuybackBurn({
      clipAmount,
      minPourOut,
      deadline,
    });
    reports.push({
      kind: 'burn_pour',
      asset: pourToken,
      status: 'executed',
      clipAmount,
      minOut: minPourOut,
      txHash,
    });
  } catch (error: unknown) {
    reports.push({
      kind: 'burn_pour',
      asset: pourToken,
      status: 'failed',
      error: formatKeeperError(error),
    });
  }

  return reports;
}
