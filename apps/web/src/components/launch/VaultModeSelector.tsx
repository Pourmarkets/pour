'use client';

import {
  BPS_DENOMINATOR,
  ELYSIUM_ADDRESSES,
  computePourCreatorSplit,
  normalizeXHandle,
} from '@pour/shared';
import {
  AtSign,
  Coins,
  Flame,
  Layers,
  PieChart,
  Plus,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { type Address, getAddress, zeroAddress } from 'viem';
import { EditorialCollapse } from '@/components/motion/MotionPrimitives';
import { AssetBadge } from '@/components/ui/AssetBadge';
import {
  BURN_VAULT_ADDRESS,
  HARD_ASSET_LAUNCH_OPTIONS,
  MAX_TEAM_SPLITS,
  type TeamSplitRowInput,
  type VaultModeId,
  validatePourSplitWallets,
  validateTeamSplits,
} from '@/lib/launch';

type AssetFilterCategory = 'all' | 'metal' | 'equity' | 'crypto';

function formatBpsAsPercent(bpsValue: number): string {
  return (bpsValue / 100).toFixed(2).replace(/\.?0+$/, '');
}

function bpsInputToPercentDisplay(rawBps: string): string {
  const trimmed = rawBps.trim();
  if (trimmed.length === 0) return '';
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return '0';
  return formatBpsAsPercent(parsed);
}

function percentInputToBpsString(rawPercent: string): string {
  const trimmed = rawPercent.trim();
  if (trimmed.length === 0) return '0';
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return '0';
  return String(Math.round(parsed * 100));
}

const VAULT_MODES: readonly {
  readonly id: VaultModeId;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: typeof Coins;
}[] = [
  {
    id: 0,
    title: 'Hard-Asset Dividends',
    subtitle: 'Holders earn SpaceX, NVIDIA, Gold, or HYPE automatically.',
    icon: Coins,
  },
  {
    id: 1,
    title: 'X Creator Vault',
    subtitle: 'Route fees to any @handle — claimable by signing in on X.',
    icon: AtSign,
  },
  {
    id: 2,
    title: '50/50 Combo',
    subtitle: 'Half to holders in hard assets, half to an X handle.',
    icon: Layers,
  },
  {
    id: 3,
    title: 'Buyback & Burn',
    subtitle: 'Every creator fee buys back and burns supply forever.',
    icon: Flame,
  },
  {
    id: 4,
    title: 'Team / CTO Split',
    subtitle: 'Split fees across 1–5 wallets (totals 100%).',
    icon: Users,
  },
  {
    id: 5,
    title: 'POUR Split (50/20/15/15)',
    subtitle: '50% POUR burn, 20% HYPE dividends, 15% marketing, 15% treasury.',
    icon: PieChart,
  },
] as const;

const POUR_SPLIT_PREVIEW = computePourCreatorSplit(BPS_DENOMINATOR);

export interface VaultModeSelectorProps {
  readonly vaultMode: VaultModeId;
  readonly onVaultModeChange: (mode: VaultModeId) => void;
  readonly quoteAsset: Address;
  readonly dividendRewardAsset: Address;
  readonly onDividendRewardAssetChange: (asset: Address) => void;
  readonly xHandle: string;
  readonly onXHandleChange: (raw: string) => void;
  readonly teamSplits: readonly TeamSplitRowInput[];
  readonly onTeamSplitsChange: (rows: readonly TeamSplitRowInput[]) => void;
  readonly pourMarketingWallet?: string;
  readonly onPourMarketingWalletChange?: (value: string) => void;
  readonly pourTreasuryWallet?: string;
  readonly onPourTreasuryWalletChange?: (value: string) => void;
  readonly contractsConfigured: boolean;
  readonly className?: string;
}

/** Clean 6-mode fee routing selector with plain-English copy and theme-adaptive surfaces. */
export function VaultModeSelector({
  vaultMode,
  onVaultModeChange,
  quoteAsset,
  dividendRewardAsset,
  onDividendRewardAssetChange,
  xHandle,
  onXHandleChange,
  teamSplits,
  onTeamSplitsChange,
  pourMarketingWallet = '',
  onPourMarketingWalletChange,
  pourTreasuryWallet = '',
  onPourTreasuryWalletChange,
  contractsConfigured,
  className = '',
}: VaultModeSelectorProps) {
  const [assetCategory, setAssetCategory] = useState<AssetFilterCategory>('all');
  const [percentDrafts, setPercentDrafts] = useState<Record<number, string>>({});

  const usesDividends = vaultMode === 0 || vaultMode === 2;
  const usesXEscrow = vaultMode === 1 || vaultMode === 2;
  const usesTeamSplits = vaultMode === 4;
  const usesPourSplit = vaultMode === 5;

  const filteredAssets = useMemo(() => {
    const whypeLower = ELYSIUM_ADDRESSES.WHYPE.toLowerCase();
    const isNativeQuote = quoteAsset.toLowerCase() === zeroAddress;
    return HARD_ASSET_LAUNCH_OPTIONS.filter((asset) => {
      if (contractsConfigured && asset.isPreviewBullion) {
        return false;
      }
      if (isNativeQuote && asset.address.toLowerCase() === whypeLower) {
        return false;
      }
      if (assetCategory === 'all') return true;
      if (assetCategory === 'metal') return asset.category === 'metal';
      if (assetCategory === 'equity') {
        return asset.category === 'equity' || asset.category === 'preipo';
      }
      return asset.category === 'crypto' || asset.category === 'native';
    });
  }, [assetCategory, contractsConfigured, quoteAsset]);

  const categoryButtons = (
    contractsConfigured
      ? ([
          ['all', 'All'],
          ['equity', 'Equities & SpaceX'],
          ['crypto', 'HYPE & Crypto'],
        ] as const)
      : ([
          ['all', 'All'],
          ['metal', 'Gold & Silver'],
          ['equity', 'Equities & SpaceX'],
          ['crypto', 'HYPE & Crypto'],
        ] as const)
  );

  const xValidation = useMemo(() => {
    if (xHandle.trim().length === 0) {
      return { valid: false, normalized: '', error: null as string | null };
    }
    try {
      const normalized = normalizeXHandle(xHandle);
      return {
        valid: true,
        normalized,
        error: null,
      };
    } catch {
      return {
        valid: false,
        normalized: '',
        error: 'Enter 1–15 letters, numbers, or underscores.',
      };
    }
  }, [xHandle]);

  const splitValidation = useMemo(() => validateTeamSplits(teamSplits), [teamSplits]);
  const pourSplitValidation = useMemo(
    () => validatePourSplitWallets(pourMarketingWallet, pourTreasuryWallet),
    [pourMarketingWallet, pourTreasuryWallet],
  );

  function handleAddRecipient(): void {
    if (teamSplits.length >= MAX_TEAM_SPLITS) return;
    setPercentDrafts({});
    onTeamSplitsChange([...teamSplits, { account: '', bps: '0' }]);
  }

  function handleRemoveRecipient(index: number): void {
    if (teamSplits.length <= 1) return;
    setPercentDrafts({});
    const remaining = teamSplits.filter((_, idx) => idx !== index);
    if (remaining.length === 1 && remaining[0]) {
      onTeamSplitsChange([{ ...remaining[0], bps: '10000' }]);
      return;
    }
    onTeamSplitsChange(remaining);
  }

  function handleUpdateRecipient(index: number, patch: Partial<TeamSplitRowInput>): void {
    onTeamSplitsChange(
      teamSplits.map((row, idx) => (idx === index ? { ...row, ...patch } : row)),
    );
  }

  function handlePercentChange(index: number, raw: string): void {
    const cleaned = raw.replace(/,/g, '.');
    if (cleaned !== '' && !/^\d{0,3}(\.\d{0,2})?$/.test(cleaned)) {
      return;
    }
    const numeric = Number(cleaned);
    if (cleaned !== '' && Number.isFinite(numeric) && numeric > 100) {
      return;
    }
    setPercentDrafts((prev) => ({ ...prev, [index]: cleaned }));
    handleUpdateRecipient(index, { bps: percentInputToBpsString(cleaned) });
  }

  function handlePercentBlur(index: number): void {
    setPercentDrafts((prev) => {
      if (!(index in prev)) return prev;
      const next = { ...prev };
      delete next[index];
      return next;
    });
  }

  function handleDistributeEvenly(): void {
    const count = teamSplits.length;
    if (count === 0) return;
    setPercentDrafts({});
    const base = Math.floor(10_000 / count);
    const remainder = 10_000 - base * count;
    onTeamSplitsChange(
      teamSplits.map((row, idx) => ({
        ...row,
        bps: String(idx === 0 ? base + remainder : base),
      })),
    );
  }

  return (
    <div className={`space-y-4 ${className}`.trim()}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {VAULT_MODES.map((mode) => {
          const Icon = mode.icon;
          const active = vaultMode === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              aria-pressed={active}
              onClick={() => onVaultModeChange(mode.id)}
              className={`flex cursor-pointer flex-col justify-between rounded-xl border p-3.5 text-left transition-all ${
                active
                  ? 'border-[var(--pour-accent)] bg-[var(--pour-accent-soft)] ring-1 ring-[var(--pour-accent)]/35'
                  : 'border-hairline bg-[var(--pour-surface)] hover:border-[var(--pour-border-strong)] hover:bg-[var(--pour-surface-secondary)]/60'
              }`}
            >
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
                <Icon
                  className={`h-4 w-4 shrink-0 ${active ? 'text-[var(--pour-accent)]' : 'text-ink-muted'}`}
                  aria-hidden="true"
                />
                <span>{mode.title}</span>
              </span>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">{mode.subtitle}</p>
            </button>
          );
        })}
      </div>

      <EditorialCollapse open={usesDividends}>
        <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-ink">Reward asset for holders</h4>
              <p className="text-[11px] text-ink-secondary">
                {vaultMode === 2
                  ? 'Half of creator fees convert into this asset.'
                  : 'All creator fees convert into this asset.'}
              </p>
            </div>

            <div role="group" aria-label="Filter hard assets" className="flex flex-wrap gap-1">
              {categoryButtons.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={assetCategory === key}
                  onClick={() => setAssetCategory(key)}
                  className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    assetCategory === key
                      ? 'bg-[var(--pour-ink)] text-[var(--pour-canvas)]'
                      : 'border border-hairline bg-[var(--pour-surface)] text-ink-secondary hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredAssets.length === 0 ? (
            <p className="mt-3 rounded-lg border border-hairline bg-[var(--pour-surface)] px-3 py-2.5 text-xs text-ink-secondary">
              No matching assets on this network. Switch to &quot;All&quot; to see live assets.
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {filteredAssets.map((asset) => {
                const selected = getAddress(dividendRewardAsset) === getAddress(asset.address);
                return (
                  <button
                    key={asset.address}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`${asset.name} (${asset.symbol})`}
                    onClick={() => onDividendRewardAssetChange(asset.address)}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-all ${
                      selected
                        ? 'border-[var(--pour-accent)] bg-[var(--pour-surface)] ring-1 ring-[var(--pour-accent)]/35'
                        : 'border-hairline bg-[var(--pour-surface)] hover:border-[var(--pour-border-strong)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <AssetBadge address={asset.address} size="sm" />
                        {asset.isPreviewBullion && (
                          <span className="rounded bg-[var(--pour-surface-secondary)] px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                            Preview
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-[11px] text-ink-secondary">{asset.name}</p>
                    </div>
                    <span className="shrink-0 font-mono text-xs font-semibold text-ink">
                      {asset.symbol}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </EditorialCollapse>

      <EditorialCollapse open={usesXEscrow}>
        <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <label htmlFor="launch-x-handle" className="text-xs font-semibold text-ink">
                Beneficiary X handle
              </label>
              <p className="text-[11px] text-ink-secondary">
                Held safely on-chain for 60 days until the owner signs in with X to claim.
              </p>
            </div>
            {xValidation.valid && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--pour-positive)]">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                <span>@{xValidation.normalized}</span>
              </span>
            )}
          </div>

          <div className="input-group-porcelain mt-3 flex items-center rounded-xl px-3.5">
            <span className="select-none font-mono text-sm font-semibold text-ink-muted">@</span>
            <input
              id="launch-x-handle"
              type="text"
              value={xHandle}
              onChange={(event) => onXHandleChange(event.target.value)}
              placeholder="pourmarkets"
              maxLength={16}
              className="w-full px-2 py-2.5 font-mono text-sm text-ink placeholder:text-ink-muted"
            />
          </div>

          {xValidation.error && (
            <p role="alert" className="mt-2 text-xs font-medium text-[var(--pour-negative)]">
              {xValidation.error}
            </p>
          )}
        </div>
      </EditorialCollapse>

      <EditorialCollapse open={vaultMode === 3}>
        <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--pour-accent-soft)] text-[var(--pour-accent)]">
              <Flame className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-1">
              <h4 className="text-xs font-semibold text-ink">Permanent buyback and burn</h4>
              <p className="text-xs leading-relaxed text-ink-secondary">
                Creator fees buy back this token on-chain and burn it permanently to{' '}
                <span className="break-all font-mono text-ink">{BURN_VAULT_ADDRESS}</span>.
              </p>
            </div>
          </div>
        </div>
      </EditorialCollapse>

      <EditorialCollapse open={usesTeamSplits}>
        <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-ink">
                Fee recipients (1–{MAX_TEAM_SPLITS} wallets)
              </h4>
              <p className="text-[11px] text-ink-secondary">
                Shares must total 100%. Recipients claim anytime on-chain.
              </p>
            </div>

            <span
              className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                splitValidation.valid
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-[var(--pour-positive)]'
                  : 'border-amber-500/30 bg-amber-500/10 text-[var(--pour-accent-text)]'
              }`}
            >
              {formatBpsAsPercent(splitValidation.totalBps)}% / 100%
            </span>
          </div>

          <div className="mt-3 space-y-2">
            {teamSplits.map((row, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2 rounded-xl border border-hairline bg-[var(--pour-surface)] p-3 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor={`split-account-${idx}`}
                    className="block text-[11px] text-ink-secondary"
                  >
                    Recipient #{idx + 1} wallet
                  </label>
                  <input
                    id={`split-account-${idx}`}
                    aria-label={`Recipient #${idx + 1} wallet address`}
                    type="text"
                    value={row.account}
                    onChange={(event) =>
                      handleUpdateRecipient(idx, { account: event.target.value })
                    }
                    placeholder="0x..."
                    className="input-porcelain mt-1 w-full rounded-lg px-2.5 py-1.5 font-mono text-xs placeholder:text-ink-muted"
                  />
                </div>

                <div className="flex items-end gap-2 sm:w-44">
                  <div className="flex-1">
                    <label
                      htmlFor={`split-bps-${idx}`}
                      className="block text-[11px] text-ink-secondary"
                    >
                      Share (%)
                    </label>
                    <div className="input-group-porcelain mt-1 flex items-center rounded-lg px-2.5">
                      <input
                        id={`split-bps-${idx}`}
                        aria-label={`Recipient #${idx + 1} share percent`}
                        type="text"
                        inputMode="decimal"
                        value={
                          percentDrafts[idx] !== undefined
                            ? percentDrafts[idx]
                            : bpsInputToPercentDisplay(row.bps)
                        }
                        onChange={(event) => handlePercentChange(idx, event.target.value)}
                        onBlur={() => handlePercentBlur(idx)}
                        placeholder="50"
                        className="w-full py-1.5 font-mono text-xs tabular-nums text-ink placeholder:text-ink-muted"
                      />
                      <span className="select-none pl-1 font-mono text-xs text-ink-muted">%</span>
                    </div>
                  </div>

                  {teamSplits.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveRecipient(idx)}
                      aria-label={`Remove recipient #${idx + 1}`}
                      className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-hairline bg-[var(--pour-surface-secondary)] text-ink-secondary hover:text-[var(--pour-negative)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {splitValidation.error && (
            <p role="alert" className="mt-2 text-xs font-medium text-[var(--pour-negative)]">
              {splitValidation.error}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {teamSplits.length < MAX_TEAM_SPLITS && (
              <button
                type="button"
                onClick={handleAddRecipient}
                className="btn-porcelain inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add wallet</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleDistributeEvenly}
              className="btn-porcelain inline-flex cursor-pointer items-center rounded-lg px-3 py-1.5 text-xs"
            >
              Split evenly
            </button>
          </div>
        </div>
      </EditorialCollapse>

      {/* POUR Split (50/20/15/15) Preview & Immutable Wallets */}
      <EditorialCollapse open={usesPourSplit}>
        <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/55 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-ink">POUR Creator Fee Split</p>
              <p className="text-[11px] text-ink-secondary">
                Fixed on-chain split across burn, HYPE dividends, marketing, and treasury.
              </p>
            </div>
            <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[var(--pour-positive)]">
              {formatBpsAsPercent(pourSplitValidation.totalBps)}% / 100%
            </span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-hairline bg-[var(--pour-surface)] p-2.5">
              <p className="font-mono text-sm font-bold tabular-nums text-ink">
                {formatBpsAsPercent(Number(POUR_SPLIT_PREVIEW.burnCut))}%
              </p>
              <p className="mt-0.5 text-[11px] font-medium text-ink">POUR Burn</p>
              <p className="text-[10px] text-ink-muted">PourBuybackVault</p>
            </div>
            <div className="rounded-xl border border-hairline bg-[var(--pour-surface)] p-2.5">
              <p className="font-mono text-sm font-bold tabular-nums text-ink">
                {formatBpsAsPercent(Number(POUR_SPLIT_PREVIEW.dividendCut))}%
              </p>
              <p className="mt-0.5 text-[11px] font-medium text-ink">HYPE Dividends</p>
              <p className="text-[10px] text-ink-muted">Holder pull claims</p>
            </div>
            <div className="rounded-xl border border-hairline bg-[var(--pour-surface)] p-2.5">
              <p className="font-mono text-sm font-bold tabular-nums text-ink">
                {formatBpsAsPercent(Number(POUR_SPLIT_PREVIEW.marketingCut))}%
              </p>
              <p className="mt-0.5 text-[11px] font-medium text-ink">Marketing</p>
              <p className="text-[10px] text-ink-muted">Locked at launch</p>
            </div>
            <div className="rounded-xl border border-hairline bg-[var(--pour-surface)] p-2.5">
              <p className="font-mono text-sm font-bold tabular-nums text-ink">
                {formatBpsAsPercent(Number(POUR_SPLIT_PREVIEW.treasuryCut))}%
              </p>
              <p className="mt-0.5 text-[11px] font-medium text-ink">Treasury</p>
              <p className="text-[10px] text-ink-muted">Locked at launch</p>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-xl border border-hairline bg-[var(--pour-surface)] p-3">
              <label
                htmlFor="pour-split-marketing-wallet"
                className="block text-[11px] font-medium text-ink-secondary"
              >
                Marketing wallet ({formatBpsAsPercent(Number(POUR_SPLIT_PREVIEW.marketingCut))}%)
              </label>
              <input
                id="pour-split-marketing-wallet"
                aria-label="Marketing wallet address"
                type="text"
                value={pourMarketingWallet}
                onChange={(event) => onPourMarketingWalletChange?.(event.target.value)}
                placeholder="0x..."
                className="input-porcelain mt-1 w-full rounded-lg px-2.5 py-1.5 font-mono text-xs placeholder:text-ink-muted"
              />
            </div>

            <div className="rounded-xl border border-hairline bg-[var(--pour-surface)] p-3">
              <label
                htmlFor="pour-split-treasury-wallet"
                className="block text-[11px] font-medium text-ink-secondary"
              >
                Treasury wallet ({formatBpsAsPercent(Number(POUR_SPLIT_PREVIEW.treasuryCut))}%)
              </label>
              <input
                id="pour-split-treasury-wallet"
                aria-label="Treasury wallet address"
                type="text"
                value={pourTreasuryWallet}
                onChange={(event) => onPourTreasuryWalletChange?.(event.target.value)}
                placeholder="0x..."
                className="input-porcelain mt-1 w-full rounded-lg px-2.5 py-1.5 font-mono text-xs placeholder:text-ink-muted"
              />
            </div>
          </div>

          <p className="mt-2.5 text-[11px] text-ink-secondary">
            Both wallets lock on-chain at launch and cannot be changed afterward. Protocol fee stays fixed at 0.40%.
          </p>

          {(pourMarketingWallet.trim().length > 0 || pourTreasuryWallet.trim().length > 0) &&
            pourSplitValidation.error && (
              <p role="alert" className="mt-2 text-xs font-medium text-[var(--pour-negative)]">
                {pourSplitValidation.error}
              </p>
            )}
        </div>
      </EditorialCollapse>
    </div>
  );
}
