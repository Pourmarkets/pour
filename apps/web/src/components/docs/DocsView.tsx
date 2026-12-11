'use client';

import { motion, useScroll, useSpring } from 'framer-motion';
import {
  ArrowRight,
  AtSign,
  BookOpen,
  Coins,
  ExternalLink,
  Flame,
  Gift,
  Layers,
  Lock,
  PieChart,
  Rocket,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EditorialReveal, SEGMENT_SPRING } from '@/components/motion/MotionPrimitives';

interface DocSectionLink {
  readonly id: string;
  readonly label: string;
}

const DOC_SECTIONS: readonly DocSectionLink[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'launching', label: 'Launching a Token' },
  { id: 'vaults', label: 'The 6 Fee Vaults' },
  { id: 'trading', label: 'Trading & Referrals' },
  { id: 'arena', label: 'Daily Buyback Arena' },
  { id: 'x-claims', label: 'X Creator Claims' },
  { id: 'migrate', label: 'Migrating from Montra' },
  { id: 'security', label: 'Fees & Security' },
] as const;

const VAULT_CARDS = [
  {
    icon: Coins,
    name: 'Hard-Asset Dividends',
    summary:
      'Every creator swap fee automatically converts into a real Elysium asset like SpaceX (EQSPCX), NVIDIA (wNVDAx), Tesla (EQTSLA), kHYPE, UBTC, or HYPE and streams pro-rata to holders.',
  },
  {
    icon: AtSign,
    name: 'X Creator Vault',
    summary:
      'Route creator fees to any X (@handle) even if they have never connected a wallet. Funds sit safely on-chain for 60 days until the owner signs in with X to claim.',
  },
  {
    icon: Layers,
    name: '50/50 Combo',
    summary:
      'Split creator fees evenly: 50% goes to holders as hard-asset dividends, and 50% goes into an X Creator Vault for the tagged @handle.',
  },
  {
    icon: Flame,
    name: 'Buyback & Burn',
    summary:
      '100% of creator swap fees buy back the token on-chain and burn it permanently to the dead address — shrinking supply with every trade.',
  },
  {
    icon: Users,
    name: 'Team / CTO Split',
    summary:
      'Divide creator fees across 1 to 5 wallet addresses totaling 100%. Ideal for community takeovers, multisigs, and contributor teams.',
  },
  {
    icon: PieChart,
    name: 'POUR Split (50/20/15/15)',
    summary:
      'Routes 50% of creator fees to POUR buyback-and-burn, 20% to holder HYPE dividends, 15% to an immutable marketing wallet, and 15% to an immutable treasury wallet.',
  },
] as const;

const FEE_TIERS = [
  { total: '1.00%', vault: '0.60%', protocol: '0.40%', note: 'Tight spread for high-frequency pools' },
  { total: '2.00%', vault: '1.60%', protocol: '0.40%', note: 'Balanced default for most launches' },
  { total: '3.00%', vault: '2.60%', protocol: '0.40%', note: 'Higher yield for dividend or burn vaults' },
  { total: '5.00%', vault: '4.60%', protocol: '0.40%', note: 'Maximum reward flow for active communities' },
] as const;

/** Clean, human-readable POUR protocol documentation with sticky scroll-spy navigation and quick links. */
export function DocsView() {
  const [activeSection, setActiveSection] = useState<string>('overview');
  const { scrollYProgress } = useScroll();
  const smoothProgress = useSpring(scrollYProgress, {
    stiffness: 220,
    damping: 32,
    restDelta: 0.001,
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: '-18% 0px -65% 0px', threshold: 0 },
    );
    for (const section of DOC_SECTIONS) {
      const el = document.getElementById(section.id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  return (
    <div className="space-y-8">
      {/* Sleek 2px molten-gold reading progress bar pinned below sticky Navbar */}
      <motion.div
        aria-hidden="true"
        style={{ scaleX: smoothProgress }}
        className="bg-molten-gold pointer-events-none fixed inset-x-0 top-[58px] z-30 h-[2px] origin-left"
      />

      {/* Header */}
      <EditorialReveal>
        <header className="card-porcelain rounded-2xl p-6 sm:p-8">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl space-y-2.5">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-[var(--pour-surface-secondary)] px-3 py-1 text-xs font-medium text-ink-secondary">
                <BookOpen className="h-3.5 w-3.5 text-[var(--pour-accent)]" aria-hidden="true" />
                <span>POUR Protocol Guide · Kinetiq Elysium (99901)</span>
              </div>

              <h1 className="font-serif-editorial text-4xl leading-[1.06] text-ink sm:text-5xl">
                How <span className="italic text-molten-gold">POUR</span> works.
              </h1>

              <p className="text-sm leading-relaxed text-ink-secondary sm:text-[15px]">
                Everything you need to launch a token, earn hard-asset dividends, claim X creator
                fees, or compete in the Daily HYPE Buyback Arena — written in plain English.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                href="/launch"
                className="btn-editorial-primary inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs sm:text-sm"
              >
                <Rocket className="h-4 w-4" aria-hidden="true" />
                <span>Launch a token</span>
              </Link>
              <a
                href="https://github.com/Pourmarkets/pour"
                target="_blank"
                rel="noopener noreferrer"
                className="btn-porcelain inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs sm:text-sm"
              >
                <span>Open-Source Code</span>
                <ExternalLink className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
              </a>
            </div>
          </div>
        </header>
      </EditorialReveal>

      {/* Main 2-column Documentation Layout */}
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        {/* Sticky Table of Contents */}
        <aside className="lg:sticky lg:top-20 lg:col-span-3">
          <nav
            aria-label="Documentation sections"
            className="card-porcelain rounded-2xl p-4"
          >
            <p className="px-2.5 pb-2 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
              On this page
            </p>
            <ul className="space-y-1">
              {DOC_SECTIONS.map((section) => {
                const active = activeSection === section.id;
                return (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      onClick={() => setActiveSection(section.id)}
                      className={`relative block rounded-lg py-2 pr-2.5 pl-3.5 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[var(--pour-surface-secondary)] font-semibold text-ink'
                          : 'text-ink-secondary hover:bg-[var(--pour-surface-secondary)]/60 hover:text-ink'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="pour-docs-toc-active"
                          transition={SEGMENT_SPRING}
                          aria-hidden="true"
                          className="absolute top-1.5 bottom-1.5 left-1 w-[2.5px] rounded-full bg-[var(--pour-accent)]"
                        />
                      )}
                      <span>{section.label}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
        </aside>

        {/* Documentation Body */}
        <div className="min-w-0 space-y-6 lg:col-span-9">
          {/* 1. Overview */}
          <section id="overview" className="card-porcelain scroll-mt-24 space-y-4 rounded-2xl p-6 sm:p-8">
            <h2 className="font-serif-editorial text-3xl text-ink">Overview</h2>
            <p className="text-sm leading-relaxed text-ink-secondary">
              POUR (<span className="font-mono text-ink">pourmarkets.xyz</span>) is an open-source,
              non-custodial token launchpad built on Kinetiq Elysium. Instead of trapping new tokens
              on an illiquid bonding curve, every launch opens directly inside a permanently locked
              Uniswap V4 liquidity pool from block one.
            </p>

            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
              <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
                <p className="font-mono text-lg font-bold text-ink">0 HYPE</p>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Zero platform fee to launch. You only pay normal Elysium network gas.
                </p>
              </div>
              <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
                <p className="font-mono text-lg font-bold text-ink">0x...901d</p>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Every token deploys to a matching vanity address ending in{' '}
                  <span className="font-mono text-ink">901d</span>.
                </p>
              </div>
              <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/65 p-4">
                <p className="font-mono text-lg font-bold text-ink">1,000,000,000</p>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Fixed supply, zero transfer tax, and liquidity locked forever in Uniswap V4.
                </p>
              </div>
            </div>
          </section>

          {/* 2. Launching a Token */}
          <section id="launching" className="card-porcelain scroll-mt-24 space-y-4 rounded-2xl p-6 sm:p-8">
            <h2 className="font-serif-editorial text-3xl text-ink">Launching a Token</h2>
            <p className="text-sm leading-relaxed text-ink-secondary">
              Launching takes two quick steps and one wallet signature. All core parameters are
              locked on-chain at creation so traders always know the rules cannot be secretly
              changed later.
            </p>

            <ol className="space-y-3 text-sm text-ink-secondary">
              <li className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <p className="font-semibold text-ink">1. Identity &amp; Trading Pair</p>
                <p className="mt-1 text-xs leading-relaxed">
                  Pick your token name, ticker, optional artwork, and the base currency your pool
                  trades against (HYPE, KNTQ, USDC, kHYPE, UBTC, wNVDAx, EQSPCX, wSPYx, EQTSLA, or wQQQx).
                </p>
              </li>
              <li className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <p className="font-semibold text-ink">2. Economics, Fee Vault &amp; Protections</p>
                <p className="mt-1 text-xs leading-relaxed">
                  Choose one of the six fee vaults and pick a swap fee between 1% and 5%. Optional
                  extras include the <strong>Anti-Sniper Shield</strong> (starts at 99% on buys and
                  decays linearly over 15 minutes so bots cannot front-run your pool) and an{' '}
                  <strong>optional first buy</strong> capped strictly at 10% of supply inside your
                  launch transaction.
                </p>
              </li>
            </ol>

            <div className="pt-1">
              <Link
                href="/launch"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--pour-accent-text)] hover:underline"
              >
                <span>Open the Launch Wizard</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </section>

          {/* 3. The 6 Fee Vaults */}
          <section id="vaults" className="card-porcelain scroll-mt-24 space-y-4 rounded-2xl p-6 sm:p-8">
            <h2 className="font-serif-editorial text-3xl text-ink">The 6 Fee Vaults</h2>
            <p className="text-sm leading-relaxed text-ink-secondary">
              Every swap on a POUR pool pays a fixed 0.40% protocol fee, and the entire remainder of
              your chosen swap fee routes automatically into the vault you pick at launch:
            </p>

            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
              {VAULT_CARDS.map((vault) => {
                const Icon = vault.icon;
                return (
                  <div
                    key={vault.name}
                    className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4"
                  >
                    <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                      <Icon className="h-4 w-4 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
                      <span>{vault.name}</span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                      {vault.summary}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 4. Trading & Referrals */}
          <section id="trading" className="card-porcelain scroll-mt-24 space-y-4 rounded-2xl p-6 sm:p-8">
            <h2 className="font-serif-editorial text-3xl text-ink">Trading &amp; Instant Referrals</h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Zap className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
                  <span>1-Click HYPE Zap</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                  Trade any POUR token with native HYPE — even if its pool is quoted in USDC,
                  SpaceX, or NVIDIA. POUR handles the conversion in a single click. When
                  selling, flip <strong>Keep Quote Asset</strong> on if you prefer receiving the
                  pool&apos;s quote asset directly instead of HYPE.
                </p>
              </div>

              <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Gift className="h-4 w-4 text-[var(--pour-accent)]" aria-hidden="true" />
                  <span>25% Instant HYPE Referrals</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                  Share any <span className="font-mono text-ink">pourmarkets.xyz</span> link with{' '}
                  <span className="font-mono text-ink">?ref=YOUR_ADDRESS</span>. Whenever someone
                  trades through your link, 25% of the protocol fee accrues to your address in the
                  same block at zero extra cost to the trader. Self-referrals are ignored on-chain.
                </p>
              </div>
            </div>
          </section>

          {/* 5. Daily Buyback Arena */}
          <section id="arena" className="card-porcelain scroll-mt-24 space-y-4 rounded-2xl p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif-editorial text-3xl text-ink">Daily HYPE Buyback Arena</h2>
              <Link
                href="/arena"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--pour-accent-text)] hover:underline"
              >
                <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>View live leaderboard</span>
              </Link>
            </div>

            <p className="text-sm leading-relaxed text-ink-secondary">
              Every native HYPE trade automatically contributes to the Daily Buyback Pot. Every 24
              hours at UTC midnight, the epoch closes and opens a 15-minute permissionless challenge
              window before payouts finalize on-chain.
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <p className="text-xs font-semibold text-ink">Payout Split</p>
                <ul className="mt-2 space-y-1.5 text-xs text-ink-secondary">
                  <li>• <strong>70%</strong> buys back and burns the #1 ranked token of the day.</li>
                  <li>• <strong>30%</strong> splits across the Top 5 referrers (40% / 25% / 15% / 10% / 10%).</li>
                  <li>• Any unused remainder automatically rolls into tomorrow&apos;s pot.</li>
                </ul>
              </div>

              <div className="rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <p className="text-xs font-semibold text-ink">Anti-Wash Fairness Rules</p>
                <ul className="mt-2 space-y-1.5 text-xs text-ink-secondary">
                  <li>• Ranking score uses <span className="font-mono text-ink">fees × √uniqueBuyers</span> so real distribution beats single-wallet volume.</li>
                  <li>• Tokens need <strong>≥ 15 unique buyers</strong> (≥ 0.25 HYPE each); referrers need ≥ 5.</li>
                  <li>• Buyback payout is strictly capped at <strong>50% of the token&apos;s epoch fees</strong> (20% for referrers) — wash-trading always loses money.</li>
                </ul>
              </div>
            </div>
          </section>

          {/* 6. X Creator Claims */}
          <section id="x-claims" className="card-porcelain scroll-mt-24 space-y-4 rounded-2xl p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif-editorial text-3xl text-ink">X Creator Claims</h2>
              <Link
                href="/claim"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--pour-accent-text)] hover:underline"
              >
                <span>Check unclaimed vaults</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            <p className="text-sm leading-relaxed text-ink-secondary">
              Anyone can launch a community token that routes fees to an X creator&apos;s{' '}
              <span className="font-mono text-ink">@handle</span>. The creator does not need to
              approve the launch or connect a wallet beforehand — fees are held safely in a
              dedicated on-chain vault.
            </p>
            <p className="text-sm leading-relaxed text-ink-secondary">
              To claim, the handle owner connects a wallet on{' '}
              <Link href="/claim" className="font-medium text-ink underline">
                /claim
              </Link>{' '}
              and signs in once with X. That links their wallet on-chain permanently so future
              claims take one click. If fees remain unclaimed for 60 days, anyone can trigger the
              expiry sweep so the balance buys back and burns the token instead of staying stuck
              forever.
            </p>
          </section>

          {/* 7. Migrating from Montra */}
          <section id="migrate" className="card-porcelain scroll-mt-24 space-y-4 rounded-2xl p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif-editorial text-3xl text-ink">Migrating from Montra</h2>
              <Link
                href="/cto"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--pour-accent-text)] hover:underline"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Verify Montra token</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>

            <p className="text-sm leading-relaxed text-ink-secondary">
              If a community is taking over an abandoned token originally launched on Montra (a
              Community Takeover / CTO), they can migrate to POUR with on-chain proof of origin:
            </p>
            <ul className="space-y-2 text-xs leading-relaxed text-ink-secondary">
              <li>
                • Paste the original Montra contract address on{' '}
                <Link href="/cto" className="font-medium text-ink underline">
                  /cto
                </Link>{' '}
                to verify on-chain that it is a real Montra token and has not been migrated before.
              </li>
              <li>
                • Relaunch on POUR for <strong>0 HYPE</strong> to receive a permanent{' '}
                <strong>Verified Montra CTO</strong> badge (one-time per original token).
              </li>
              <li>
                • Verified migrations receive a <strong>1.2x ranking boost</strong> in the Daily
                Buyback Arena during their first 24 hours live, with the exact same 50% anti-wash
                cap and 15-buyer rule intact.
              </li>
            </ul>
          </section>

          {/* 8. Fees & Security */}
          <section id="security" className="card-porcelain scroll-mt-24 space-y-5 rounded-2xl p-6 sm:p-8">
            <h2 className="font-serif-editorial text-3xl text-ink">Fees &amp; Security</h2>

            <div className="overflow-x-auto rounded-xl border border-hairline">
              <table className="w-full min-w-[520px] text-left text-xs">
                <thead className="border-b border-hairline bg-[var(--pour-surface-secondary)] text-[11px] font-semibold text-ink-muted uppercase">
                  <tr>
                    <th className="px-4 py-3">Swap Fee Tier</th>
                    <th className="px-4 py-3">To Token Vault</th>
                    <th className="px-4 py-3">Protocol Fee</th>
                    <th className="px-4 py-3">Best For</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--pour-border)]">
                  {FEE_TIERS.map((row) => (
                    <tr key={row.total} className="bg-[var(--pour-surface)]">
                      <td className="px-4 py-3 font-mono font-semibold text-ink">{row.total}</td>
                      <td className="px-4 py-3 font-mono font-semibold text-[var(--pour-positive)]">
                        {row.vault}
                      </td>
                      <td className="px-4 py-3 font-mono text-ink-secondary">{row.protocol}</td>
                      <td className="px-4 py-3 text-ink-secondary">{row.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex items-start gap-2.5 rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pour-accent)]" aria-hidden="true" />
                <div className="text-xs leading-relaxed text-ink-secondary">
                  <p className="font-semibold text-ink">Self-Custodial Claims</p>
                  <p className="mt-1">
                    Dividends, referrals, team splits, and Arena prizes stay in immutable vaults
                    until the rightful owner pulls them. No admin can withdraw user balances.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2.5 rounded-xl border border-hairline bg-[var(--pour-surface-secondary)]/60 p-4">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pour-positive)]" aria-hidden="true" />
                <div className="text-xs leading-relaxed text-ink-secondary">
                  <p className="font-semibold text-ink">0% Token Transfer Tax</p>
                  <p className="mt-1">
                    Standard ERC-20 transfers between wallets carry zero tax. Fees apply only on
                    Uniswap V4 pool swaps and are enforced automatically on-chain.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
