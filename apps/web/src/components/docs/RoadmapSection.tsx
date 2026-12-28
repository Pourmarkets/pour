'use client';

import Link from 'next/link';
import { useState } from 'react';

export type RoadmapStatus = 'live' | 'in-progress' | 'upcoming';

export interface RoadmapMilestoneItem {
  readonly label: string;
  readonly detail: string;
  readonly state: 'done' | 'active' | 'planned';
}

export interface RoadmapLink {
  readonly label: string;
  readonly href: string;
}

export interface RoadmapPhase {
  readonly phase: string;
  readonly title: string;
  readonly status: RoadmapStatus;
  readonly horizon: string;
  readonly summary: string;
  readonly gate?: string;
  readonly items: readonly RoadmapMilestoneItem[];
  readonly links?: readonly RoadmapLink[];
}

export const ROADMAP_PHASES: readonly RoadmapPhase[] = [
  {
    phase: 'Phase 01',
    title: 'Core Uniswap V4 Launchpad & Hard-Asset Dividends',
    status: 'live',
    horizon: 'Shipped',
    summary:
      'Zero-fee single-transaction launches on Elysium with locked liquidity, 10 live pairs, six immutable fee modes, CTO governance, and the Daily Arena.',
    items: [
      {
        label: 'Zero-fee V4 launches & vanity addresses',
        detail:
          '0 HYPE platform fee, 1B fixed supply, 0x...901d CREATE2 addresses, 0% transfer tax, and permanently locked single-sided liquidity.',
        state: 'done',
      },
      {
        label: '10 live quote & dividend pairs + 1-click HYPE Zap',
        detail:
          '5 crypto pairs (HYPE, kHYPE, KNTQ, USDC, UBTC) and 5 tokenized equities (wNVDAx, EQSPCX, wSPYx, EQTSLA, wQQQx) tradable in one click.',
        state: 'done',
      },
      {
        label: 'Six immutable fee modes & 24h fallback',
        detail:
          'Hard-Asset Dividends (6h linear stream), X Account Vault, 50/50 Combo, Buyback & Burn, Team / CTO Split with pushTeamFees, and $POUR Split.',
        state: 'done',
      },
      {
        label: 'Native CTO, verified migrations & Multi-Asset Daily Arena',
        detail:
          '48-hour on-chain CTO timelock with unstoppable creator veto, 1.2x Day-1 migration boost, and every pair feeding the 70/30 Daily Arena pot.',
        state: 'done',
      },
    ],
    links: [
      { label: 'Explore Markets', href: '/markets' },
      { label: 'Launch a token', href: '/launch' },
      { label: 'Verified Contracts', href: '/docs/contracts' },
    ],
  },
  {
    phase: 'Phase 02',
    title: 'PourPredict: Zero-Oracle V4 Prediction Markets',
    status: 'live',
    horizon: 'Shipped',
    summary:
      'Native KNTQ prediction markets wired straight into Uniswap V4 PoolManager ticks with zero off-chain price oracles.',
    items: [
      {
        label: 'Token Milestone Markets (2x · 5x · 10x)',
        detail:
          'Integrated into every token page (Buy | Sell | Predict) with a live target line rendered directly on the candle chart.',
        state: 'done',
      },
      {
        label: 'Head-to-head Token Battles',
        detail:
          'Percent-gain deathmatches on /arena settled via 3-sample median V4 ticks with 0% fee full refunds on ties or single-sided pots.',
        state: 'done',
      },
      {
        label: 'Anti-flash-loan math & $POUR burn routing',
        detail:
          '3-checkpoint sustained hold with permissionless challenges, SqrtPriceMath LP-depth pot caps, and 2% of resolved pots routed to $POUR burn.',
        state: 'done',
      },
    ],
    links: [
      { label: 'Read PourPredict docs', href: '/docs/predict' },
      { label: 'Open Arena & Battles', href: '/arena' },
    ],
  },
  {
    phase: 'Phase 03',
    title: 'KNTQ Alpha Vaults ("Humans vs AI") & Agent SDK',
    status: 'live',
    horizon: 'Shipped',
    summary:
      'Non-custodial EIP-1167 KNTQ copy-trading vaults built for Elysium 100 ms blocks, paired with a public TypeScript SDK for autonomous trading agents.',
    items: [
      {
        label: 'Mechanically enforced [AI] vaults & scoped keys',
        detail:
          'AI vaults require operator != manager and revert if the human manager calls trade(); operator keys have zero withdraw or transfer rights.',
        state: 'done',
      },
      {
        label: 'Hard on-chain risk guardrails & 48h escape hatch',
        detail:
          '25% single-token weight cap, -15% daily drawdown circuit breaker, 10x manager skin-in-the-game cap, flat realized HWM fees, and 48h pro-rata exit.',
        state: 'done',
      },
      {
        label: '@pour/agent-sdk & 0ms real-time WebSocket sync',
        detail:
          'Open-source TypeScript SDK with local guardrail pre-checks, live trade streams, Multicall3 browser batching, and instant swap table updates.',
        state: 'done',
      },
    ],
    links: [
      { label: 'Browse Alpha Vaults', href: '/vaults' },
      { label: 'Read Alpha Vaults docs', href: '/docs/alpha-vaults' },
    ],
  },
  {
    phase: 'Phase 04',
    title: 'Official $POUR TGE, Screener Verification & Live Ops',
    status: 'in-progress',
    horizon: 'Active Now',
    summary:
      'Final launch sequence for the official $POUR / KNTQ token, third-party DEX/aggregator verification, and production alerting.',
    items: [
      {
        label: 'Official $POUR / KNTQ launch & permanent burn lock',
        detail:
          'Scripted non-governance atomic launch (LaunchPour.s.sol) followed by instant one-time setPourPoolOnce locking 15-second continuous burns and 20% KNTQ dividends.',
        state: 'active',
      },
      {
        label: 'GMGN, DEX Screener & GeckoTerminal verification',
        detail:
          'Full v5 Uniswap V4 hook, factory, and 10-quote decimal specs submitted so every 0x...901d token displays verified audit badges across screeners.',
        state: 'active',
      },
      {
        label: 'X OAuth2 live claiming & Telegram ops monitoring',
        detail:
          'Finalizing live X sign-in binding on /claim and activating real-time Telegram alerts for keeper gas, collar edges, and CTO proposals.',
        state: 'active',
      },
    ],
    links: [
      { label: '$POUR Burn Mechanics', href: '/docs/burn' },
      { label: 'X Claim Vaults', href: '/claim' },
    ],
  },
  {
    phase: 'Phase 05',
    title: 'External Security Audit & Safe Multisig Governance',
    status: 'upcoming',
    horizon: 'Upcoming · 1/4',
    summary:
      'Independent security review across the entire deployed contract suite paired with multi-signer governance hardening.',
    items: [
      {
        label: 'Third-party smart contract audit',
        detail:
          'Full independent review covering v5 Launchpad core, PourPredict, and PourAlphaVault contracts with the final report published openly in docs and GitHub.',
        state: 'planned',
      },
      {
        label: 'Safe multisig governance handoff',
        detail:
          'Two-step transferGovernance -> acceptGovernance migration across all governed contracts to a >= 2-of-3 Safe multisig on Elysium Mainnet.',
        state: 'planned',
      },
      {
        label: 'Public bug bounty scope expansion',
        detail:
          'Formalized severity tiers and reproducible Foundry PoC workflow published alongside SECURITY.md.',
        state: 'planned',
      },
    ],
    links: [{ label: 'Who controls what', href: '/docs/control' }],
  },
  {
    phase: 'Phase 06',
    title: 'AI Agent League, Season Analytics & Multi-Language SDK',
    status: 'upcoming',
    horizon: 'Upcoming · 2/4',
    summary:
      'Turning Elysium into the premier arena for autonomous trading agents with transparent seasonal competitions and deeper builder tooling.',
    items: [
      {
        label: 'Humans vs AI recurring trading seasons',
        detail:
          'Periodic leaderboards with verified PnL badges, win-rate & drawdown breakdowns, and Sybil-resistant minimum TVL and trade qualification.',
        state: 'planned',
      },
      {
        label: 'Python SDK & open-source quant starter kits',
        detail:
          'Expanding beyond TypeScript with Python WebSocket/execution helpers and reference momentum, mean-reversion, and event-driven templates.',
        state: 'planned',
      },
      {
        label: 'Vault strategy telemetry & allocator notifications',
        detail:
          'Real-time drawdown warnings, position-change feeds, and cleaner deposit/redeem queue visibility for vault allocators.',
        state: 'planned',
      },
    ],
    links: [{ label: 'View Live Vaults', href: '/vaults' }],
  },
  {
    phase: 'Phase 07',
    title: 'Expanded Hard-Asset Markets & Filler Transparency UI',
    status: 'upcoming',
    horizon: 'Upcoming · 3/4',
    summary:
      'Broadening Elysium real-world asset coverage as liquidity deepens, with live public visibility into every conversion route and filler reserve.',
    items: [
      {
        label: 'Activating Gold (XAUt0), Ether (UETH) & Tier-3 equities',
        detail:
          'Unlocking hidden registry assets on /launch strictly once live Elysium supply, deep V4 pools, or stocked HardAssetFiller inventory exist.',
        state: 'planned',
      },
      {
        label: 'Public HardAssetFiller transparency dashboard',
        detail:
          'Live UI surfacing filler stock depth, days-of-coverage estimates, governance rate collars, and historical conversion fills from GET /v1/filler/status.',
        state: 'planned',
      },
      {
        label: 'Additional direct V4 dividend routes',
        detail:
          'Replacing filler-dependent conversions with trustless direct Uniswap V4 routes whenever new deep pools launch on Elysium.',
        state: 'planned',
      },
    ],
    links: [
      { label: 'Active Reward Assets', href: '/docs/assets' },
      { label: 'Known Limits', href: '/docs/limits' },
    ],
  },
  {
    phase: 'Phase 08',
    title: 'Pour Credit: Zero-Liquidation LP-Floor Borrowing',
    status: 'upcoming',
    horizon: 'Upcoming · 4/4',
    summary:
      'Non-liquidable KNTQ borrowing backed by permanently locked Uniswap V4 floor liquidity and strictly depth-capped leverage.',
    gate: 'Activation Gate: Ships only after $POUR and >= 3 flagship pools sustain >= 50,000 KNTQ active V4 LP depth.',
    items: [
      {
        label: 'Floor-backed zero-liquidation credit lines',
        detail:
          'Borrow KNTQ against eligible Pour tokens up to their mathematically guaranteed permanent V4 floor value with zero price-liquidation risk.',
        state: 'planned',
      },
      {
        label: 'Depth-capped safe leverage module',
        detail:
          'Strict per-pool borrow ceilings derived from active on-chain V4 liquidity depth so credit never threatens protocol solvency.',
        state: 'planned',
      },
      {
        label: 'Interest flywheel to $POUR burn',
        detail:
          'Borrowing origination and rollover fees add a fourth autonomous revenue engine feeding PourBuybackVault.',
        state: 'planned',
      },
    ],
    links: [{ label: 'What nobody can do', href: '/docs/never' }],
  },
] as const;

type FilterValue = 'all' | RoadmapStatus;

const STATUS_META: Record<
  RoadmapStatus,
  { readonly label: string; readonly short: string; readonly className: string }
> = {
  live: { label: 'Live on Mainnet', short: 'Live', className: 'is-live' },
  'in-progress': { label: 'In Progress', short: 'In Progress', className: 'is-active' },
  upcoming: { label: 'Upcoming', short: 'Upcoming', className: 'is-upcoming' },
};

function StatusNodeIcon({ status }: { readonly status: RoadmapStatus }) {
  if (status === 'live') {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" className="pour-rm-node-svg">
        <path
          d="M3.5 8.2 L6.6 11.2 L12.5 5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'in-progress') {
    return <span className="pour-rm-node-dot" aria-hidden="true" />;
  }
  return <span className="pour-rm-node-ring" aria-hidden="true" />;
}

function ItemStateIcon({ state }: { readonly state: RoadmapMilestoneItem['state'] }) {
  if (state === 'done') {
    return (
      <span className="pour-rm-ico is-done" aria-label="Completed">
        <svg viewBox="0 0 14 14" aria-hidden="true">
          <path
            d="M3 7.3 L5.8 10 L11 4.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    );
  }
  if (state === 'active') {
    return <span className="pour-rm-ico is-active" aria-label="In progress" />;
  }
  return <span className="pour-rm-ico is-planned" aria-label="Planned" />;
}

/** Interactive, transparent public delivery roadmap for Pourmarkets on Elysium Mainnet. */
export function RoadmapSection() {
  const [filter, setFilter] = useState<FilterValue>('all');

  const liveCount = ROADMAP_PHASES.filter((p) => p.status === 'live').length;
  const activeCount = ROADMAP_PHASES.filter((p) => p.status === 'in-progress').length;
  const upcomingCount = ROADMAP_PHASES.filter((p) => p.status === 'upcoming').length;

  const visiblePhases =
    filter === 'all'
      ? ROADMAP_PHASES
      : ROADMAP_PHASES.filter((phase) => phase.status === filter);

  const filterOptions: readonly {
    readonly value: FilterValue;
    readonly label: string;
    readonly count: number;
  }[] = [
    { value: 'all', label: 'All phases', count: ROADMAP_PHASES.length },
    { value: 'live', label: 'Live on Mainnet', count: liveCount },
    { value: 'in-progress', label: 'In Progress', count: activeCount },
    { value: 'upcoming', label: 'Upcoming', count: upcomingCount },
  ];

  return (
    <section data-doc-section="roadmap" data-testid="docs-roadmap-section">
      <h2>Protocol roadmap</h2>
      <p>
        Every major milestone is tracked openly here: what is already live and verified on Elysium
        Mainnet (<code>99901</code>), what is actively being finalized right now, and the next four
        upcoming releases with their exact activation gates.
      </p>

      <div className="pour-rm-overview" aria-label="Roadmap progress summary">
        <div className="pour-rm-overview-top">
          <span className="pour-rm-eyebrow">LIVE DELIVERY TRACKER · ELYSIUM 99901</span>
          <span className="pour-rm-ratio">
            <strong>{liveCount}</strong> / {ROADMAP_PHASES.length} shipped · {activeCount} active
          </span>
        </div>

        <div
          className="pour-rm-progress"
          role="img"
          aria-label={`${liveCount} phases live on mainnet, ${activeCount} in progress, ${upcomingCount} upcoming`}
        >
          {ROADMAP_PHASES.map((phase) => (
            <span
              key={phase.phase}
              className={`pour-rm-seg ${STATUS_META[phase.status].className}`}
              title={`${phase.phase}: ${phase.title} (${STATUS_META[phase.status].label})`}
            />
          ))}
        </div>

        <div className="pour-rm-stats">
          <div className="pour-rm-stat is-live">
            <b>{liveCount}</b>
            <span>Live on Mainnet</span>
          </div>
          <div className="pour-rm-stat is-active">
            <b>{activeCount}</b>
            <span>In Progress</span>
          </div>
          <div className="pour-rm-stat is-upcoming">
            <b>{upcomingCount}</b>
            <span>Upcoming Milestones</span>
          </div>
        </div>

        <div className="pour-rm-filters" role="tablist" aria-label="Filter roadmap by status">
          {filterOptions.map((opt) => {
            const active = filter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? 'pour-rm-filter on' : 'pour-rm-filter'}
                onClick={() => setFilter(opt.value)}
              >
                <span>{opt.label}</span>
                <span className="pour-rm-filter-count">{opt.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      <ol className="pour-rm-timeline" aria-label="Pour protocol roadmap timeline">
        {visiblePhases.map((phase) => {
          const meta = STATUS_META[phase.status];
          return (
            <li
              key={phase.phase}
              className={`pour-rm-entry ${meta.className}`}
              data-roadmap-phase={phase.phase}
              data-roadmap-status={phase.status}
            >
              <div className={`pour-rm-node ${meta.className}`} aria-hidden="true">
                <StatusNodeIcon status={phase.status} />
              </div>

              <div className={`pour-rm-card ${meta.className}`}>
                <div className="pour-rm-card-head">
                  <div className="pour-rm-tags">
                    <span className="pour-rm-phase">{phase.phase}</span>
                    <span className={`pour-rm-pill ${meta.className}`}>
                      <span className="pour-rm-pill-dot" aria-hidden="true" />
                      {meta.label}
                    </span>
                  </div>
                  <span className="pour-rm-horizon">{phase.horizon}</span>
                </div>

                <h3>{phase.title}</h3>
                <p className="pour-rm-summary">{phase.summary}</p>

                {phase.gate ? (
                  <div className="pour-rm-gate">
                    <b>Transparency gate</b>
                    <span>{phase.gate}</span>
                  </div>
                ) : null}

                <ul className="pour-rm-items">
                  {phase.items.map((item) => (
                    <li key={item.label}>
                      <ItemStateIcon state={item.state} />
                      <div>
                        <strong>{item.label}</strong>
                        <span>{item.detail}</span>
                      </div>
                    </li>
                  ))}
                </ul>

                {phase.links && phase.links.length > 0 ? (
                  <div className="pour-rm-links">
                    {phase.links.map((link) => (
                      <Link key={link.href} href={link.href} className="pour-rm-link">
                        {link.label} &rarr;
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="pour-dnote">
        <b>Shipped code over vague promises</b>
        Every contract deployed in Phases 01 through 03 is immutable, open source, and verified
        Exact Match on Elysium Blockscout. Upcoming phases ship strictly when their security and
        liquidity gates are met, never rushed with unaudited proxies.
      </div>
    </section>
  );
}
