'use client';

import {
  ELYSIUM_ADDRESSES,
  hashXHandle,
  normalizeXHandle,
} from '@pour/shared';
import {
  AtSign,
  Coins,
  Flame,
  Layers,
  Plus,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { type Address, getAddress, zeroAddress } from 'viem';
import { AssetBadge } from '@/components/ui/AssetBadge';
import {
  BURN_VAULT_ADDRESS,
  HARD_ASSET_LAUNCH_OPTIONS,
  MAX_TEAM_SPLITS,
  type TeamSplitRowInput,
  type VaultModeId,
  validateTeamSplits,
} from '@/lib/launch';

type AssetFilterCategory = 'all' | 'metal' | 'equity' | 'crypto';

const VAULT_MODES: readonly {
  readonly id: VaultModeId;
  readonly code: string;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: typeof Coins;
}[] = [
  {
    id: 0,
    code: 'Mode A',
    title: 'Hard-Asset Dividends',
    subtitle: '100% creator fees stream to holders in Gold, Silver, SpaceX, NVDA, or HYPE.',
    icon: Coins,
  },
  {
    id: 1,
    code: 'Mode B',
    title: 'X-Handle Escrow',
    subtitle: '100% creator fees held for any @handle with 60-day OAuth2 PKCE claim window.',
    icon: AtSign,
  },
  {
    id: 2,
    code: 'Mode C',
    title: 'Combo 50/50',
    subtitle: '50% Hard-Asset holder dividends + 50% X-handle fee escrow.',
    icon: Layers,
  },
  {
    id: 3,
    code: 'Mode D',
    title: 'Buyback & Burn',
    subtitle: '100% creator fees buy back and permanently burn supply to 0xdead.',
    icon: Flame,
  },
  {
    id: 4,
    code: 'Mode E',
    title: 'Team / CTO Split',
    subtitle: 'Route 100% creator fees across 1 to 5 EVM wallets summing to 10,000 bps.',
    icon: Users,
  },
] as const;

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
  readonly contractsConfigured: boolean;
  readonly className?: string;
}

/** Tactile 5-mode fee routing selector for Hard Assets, X-Handle Escrow, Combo, Burn, and Team Splits. */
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
  contractsConfigured,
  className = '',
}: VaultModeSelectorProps) {
  const [assetCategory, setAssetCategory] = useState<AssetFilterCategory>('all');

  const usesDividends = vaultMode === 0 || vaultMode === 2;
  const usesXEscrow = vaultMode === 1 || vaultMode === 2;
  const usesTeamSplits = vaultMode === 4;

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
      return { valid: false, normalized: '', hash: null as string | null, error: null as string | null };
    }
    try {
      const normalized = normalizeXHandle(xHandle);
      return {
        valid: true,
        normalized,
        hash: hashXHandle(normalized),
        error: null,
      };
    } catch {
      return {
        valid: false,
        normalized: '',
        hash: null,
        error: 'Enter a valid 1-15 character X handle (letters, numbers, underscores).',
      };
    }
  }, [xHandle]);

  const splitValidation = useMemo(() => validateTeamSplits(teamSplits), [teamSplits]);

  function handleAddRecipient(): void {
    if (teamSplits.length >= MAX_TEAM_SPLITS) return;
    onTeamSplitsChange([...teamSplits, { account: '', bps: '0' }]);
  }

  function handleRemoveRecipient(index: number): void {
    if (teamSplits.length <= 1) return;
    onTeamSplitsChange(teamSplits.filter((_, idx) => idx !== index));
  }

  function handleUpdateRecipient(
    index: number,
    patch: Partial<TeamSplitRowInput>,
  ): void {
    onTeamSplitsChange(
      teamSplits.map((row, idx) => (idx === index ? { ...row, ...patch } : row)),
    );
  }

  function handleDistributeEvenly(): void {
    const count = teamSplits.length;
    if (count === 0) return;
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
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {VAULT_MODES.map((mode) => {
          const Icon = mode.icon;
          const active = vaultMode === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              aria-pressed={active}
              onClick={() => onVaultModeChange(mode.id)}
              className={`flex cursor-pointer flex-col justify-between rounded-2xl border p-3.5 text-left transition-all ${
                active
                  ? 'border-[#F59E0B] bg-gradient-to-br from-[#FFFBEB] via-white to-[#FAF7F2] shadow-sm ring-1 ring-[#F59E0B]/40'
                  : 'border-[#EAE2D6] bg-white hover:border-[#D9CEBC] hover:bg-[#FAF7F2]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-display text-sm font-extrabold text-[#141210]">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${active ? 'text-[#B45309]' : 'text-[#6B655D]'}`}
                    aria-hidden="true"
                  />
                  <span>{mode.title}</span>
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${
                    active
                      ? 'bg-[#FEF3C7] text-[#B45309]'
                      : 'bg-[#F4EFE6] text-[#6B655D]'
                  }`}
                >
                  {mode.code}
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#6B655D]">{mode.subtitle}</p>
            </button>
          );
        })}
      </div>

      {usesDividends && (
        <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-display text-sm font-extrabold text-[#141210]">
                Hard-Asset Dividend Reward
              </h4>
              <p className="text-xs text-[#6B655D]">
                {vaultMode === 2
                  ? '50% of creator fees convert into this asset for holders.'
                  : '100% of creator fees convert into this asset for holders.'}
              </p>
            </div>

            <div role="group" aria-label="Filter hard assets" className="flex flex-wrap gap-1.5">
              {categoryButtons.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={assetCategory === key}
                  onClick={() => setAssetCategory(key)}
                  className={`cursor-pointer rounded-xl border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    assetCategory === key
                      ? 'border-[#141210] bg-[#141210] text-white'
                      : 'border-[#EAE2D6] bg-white text-[#6B655D] hover:text-[#141210]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredAssets.length === 0 ? (
            <p className="mt-3 rounded-xl border border-[#EAE2D6] bg-white px-3.5 py-3 text-xs text-[#6B655D]">
              No matching hard-asset options on this network. Select &quot;All&quot;, Equities, or Crypto.
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {filteredAssets.map((asset) => {
                const selected =
                  getAddress(dividendRewardAsset) === getAddress(asset.address);
                return (
                  <button
                    key={asset.address}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`${asset.name} (${asset.symbol})`}
                    onClick={() => onDividendRewardAssetChange(asset.address)}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-all ${
                      selected
                        ? 'border-[#F59E0B] bg-[#FFFBEB] ring-1 ring-[#F59E0B]/40'
                        : 'border-[#EAE2D6] bg-white hover:border-[#D9CEBC]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <AssetBadge address={asset.address} size="sm" />
                        {asset.isPreviewBullion && (
                          <span className="rounded bg-[#F4EFE6] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#6B655D]">
                            Preview
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-xs font-medium text-[#6B655D]">
                        {asset.name}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] font-bold text-[#141210]">
                      {asset.symbol}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {usesXEscrow && (
        <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <label
                htmlFor="launch-x-handle"
                className="font-display text-sm font-extrabold text-[#141210]"
              >
                Beneficiary X Handle
              </label>
              <p className="text-xs text-[#6B655D]">
                Escrowed non-custodially for 60 days; claimable once the owner verifies via X OAuth2 PKCE.
              </p>
            </div>
            {xValidation.valid && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#D1FAE5] px-2.5 py-0.5 text-[11px] font-bold text-[#047857]">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                <span>@{xValidation.normalized}</span>
              </span>
            )}
          </div>

          <div className="mt-3 flex items-center rounded-xl border border-[#EAE2D6] bg-white px-3 focus-within:border-[#F59E0B]">
            <span className="font-mono text-sm font-bold text-[#6B655D]">@</span>
            <input
              id="launch-x-handle"
              type="text"
              value={xHandle}
              onChange={(event) => onXHandleChange(event.target.value)}
              placeholder="pourmarkets"
              maxLength={16}
              className="w-full bg-transparent px-2 py-2.5 font-mono text-sm text-[#141210] placeholder:text-[#6B655D]/60 focus:outline-none"
            />
          </div>

          {xValidation.error && (
            <p role="alert" className="mt-2 text-xs font-semibold text-[#B91C1C]">
              {xValidation.error}
            </p>
          )}

          {xValidation.hash && (
            <p className="mt-2 break-all font-mono text-[11px] text-[#6B655D]">
              keccak256 handleHash: <span className="text-[#141210]">{xValidation.hash}</span>
            </p>
          )}
        </div>
      )}

      {vaultMode === 3 && (
        <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FEE2E2] text-[#B91C1C]">
              <Flame className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-1">
              <h4 className="font-display text-sm font-extrabold text-[#141210]">
                100% Creator Fees Buy Back &amp; Burn to Dead Address
              </h4>
              <p className="text-xs leading-relaxed text-[#6B655D]">
                Every swap routes the creator share into automated clipped buybacks sent permanently to{' '}
                <span className="break-all font-mono font-semibold text-[#141210]">
                  {BURN_VAULT_ADDRESS}
                </span>
                .
              </p>
            </div>
          </div>
        </div>
      )}

      {usesTeamSplits && (
        <div className="rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-display text-sm font-extrabold text-[#141210]">
                Team / CTO Fee Split Recipients (1–{MAX_TEAM_SPLITS})
              </h4>
              <p className="text-xs text-[#6B655D]">
                Pull-claimable quote fees split across recipient wallets summing to exactly 10,000 bps.
              </p>
            </div>

            <span
              className={`rounded-full border px-2.5 py-1 font-mono text-xs font-bold tabular-nums ${
                splitValidation.valid
                  ? 'border-[#047857]/20 bg-[#ECFDF5] text-[#047857]'
                  : 'border-[#B45309]/25 bg-[#FEF3C7] text-[#B45309]'
              }`}
            >
              {splitValidation.totalBps.toLocaleString('en-US')} / 10,000 bps
            </span>
          </div>

          <div className="mt-3 space-y-2.5">
            {teamSplits.map((row, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2 rounded-xl border border-[#EAE2D6] bg-white p-3 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor={`split-account-${idx}`}
                    className="block text-[11px] font-semibold text-[#6B655D]"
                  >
                    Recipient #{idx + 1} Wallet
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
                    className="mt-1 w-full rounded-lg border border-[#EAE2D6] bg-[#FAF7F2] px-2.5 py-1.5 font-mono text-xs text-[#141210] focus:border-[#F59E0B] focus:outline-none"
                  />
                </div>

                <div className="flex items-end gap-2 sm:w-44">
                  <div className="flex-1">
                    <label
                      htmlFor={`split-bps-${idx}`}
                      className="block text-[11px] font-semibold text-[#6B655D]"
                    >
                      Share (bps)
                    </label>
                    <input
                      id={`split-bps-${idx}`}
                      aria-label={`Recipient #${idx + 1} allocation bps`}
                      type="number"
                      min={1}
                      max={10_000}
                      step={1}
                      value={row.bps}
                      onChange={(event) =>
                        handleUpdateRecipient(idx, { bps: event.target.value })
                      }
                      className="mt-1 w-full rounded-lg border border-[#EAE2D6] bg-[#FAF7F2] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#141210] focus:border-[#F59E0B] focus:outline-none"
                    />
                  </div>

                  {teamSplits.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveRecipient(idx)}
                      aria-label={`Remove recipient #${idx + 1}`}
                      className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[#EAE2D6] bg-[#FAF7F2] text-[#6B655D] hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {splitValidation.error && (
            <p role="alert" className="mt-2.5 text-xs font-semibold text-[#B91C1C]">
              {splitValidation.error}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {teamSplits.length < MAX_TEAM_SPLITS && (
              <button
                type="button"
                onClick={handleAddRecipient}
                className="btn-porcelain inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add Recipient</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleDistributeEvenly}
              className="btn-porcelain inline-flex cursor-pointer items-center rounded-xl px-3 py-1.5 text-xs"
            >
              Split Evenly (100%)
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
