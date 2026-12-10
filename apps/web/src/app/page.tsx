import { GoldenGooseMark } from '@/components/brand/GoldenGooseMark';
import { PourLogo } from '@/components/brand/PourLogo';

const ASSET_PILLS = [
  { label: 'Gold · XAUT0', className: 'badge-asset badge-gold' },
  { label: 'Silver · SLVR', className: 'badge-asset badge-silver' },
  { label: 'SpaceX · EQSPCX', className: 'badge-asset badge-spacex' },
  { label: 'Live Dividends', className: 'badge-asset badge-emerald' },
  { label: 'X-Claimable', className: 'badge-asset badge-x-claim' },
  { label: 'Montra CTO', className: 'badge-asset badge-cto' },
] as const;

export default function HomePage() {
  return (
    <main className="foundry-surface min-h-screen px-4 py-8 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl space-y-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EAE2D6] pb-5">
          <PourLogo />
          <div className="inline-flex items-center gap-2 rounded-full border border-[#EAE2D6] bg-white px-3 py-1.5 text-xs font-medium text-[#6B655D]">
            <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
            <span>Kinetiq Elysium</span>
            <span className="font-mono tabular-nums text-[#141210]">99901</span>
          </div>
        </header>

        <section className="card-porcelain rounded-3xl p-6 sm:p-10">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-start sm:justify-between">
            <div className="max-w-2xl space-y-4">
              <div className="inline-flex items-center gap-2 rounded-full border border-[#EAE2D6] bg-[#F4EFE6] px-3 py-1 text-xs font-semibold text-[#6B655D]">
                <span>Sunlit Foundry</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-[#141210]">0x...901d</span>
              </div>

              <h1 className="font-display text-3xl font-extrabold tracking-tight text-[#141210] sm:text-5xl sm:leading-[1.06]">
                Pour Memes Into Real Gold, Silver &amp; SpaceX.
              </h1>

              <p className="text-base leading-relaxed text-[#6B655D] sm:text-lg">
                Direct-to-Pool Uniswap V4 launches on Elysium with 20+ hard-asset dividend
                vaults, fees claimable by any X handle, and instant 25% on-chain referral
                kickbacks.
              </p>

              <div className="flex flex-wrap gap-2 pt-1">
                {ASSET_PILLS.map((pill) => (
                  <span key={pill.label} className={pill.className}>
                    {pill.label}
                  </span>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <span className="btn-molten inline-flex items-center rounded-xl px-5 py-2.5 text-sm">
                  Launch Token — 0 HYPE
                </span>
                <span className="btn-porcelain inline-flex items-center rounded-xl px-4 py-2.5 text-sm">
                  Montra CTO
                </span>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-center rounded-2xl border border-[#EAE2D6] bg-[#FAF7F2] px-6 py-5 text-center">
              <GoldenGooseMark size={72} title="Daily Arena Golden Goose" />
              <span className="mt-3 font-display text-sm font-bold text-[#141210]">
                Daily HYPE Arena
              </span>
              <span className="mt-0.5 font-mono text-xs tabular-nums text-[#6B655D]">
                0.40% Protocol Fee
              </span>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
