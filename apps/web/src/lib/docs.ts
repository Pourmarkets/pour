export type DocSlug =
  | 'what'
  | 'quick-start'
  | 'roadmap'
  | 'launch'
  | 'pairs'
  | 'sniper'
  | 'cto'
  | 'trade'
  | 'fees'
  | 'predict'
  | 'alpha-vaults'
  | 'modes'
  | 'dividends'
  | 'assets'
  | 'x-vault'
  | 'referrals'
  | 'arena'
  | 'burn'
  | 'control'
  | 'never'
  | 'contracts'
  | 'offchain'
  | 'limits'
  | 'faq'
  | 'glossary';

export interface DocNavItem {
  readonly id: string;
  readonly slug: DocSlug;
  readonly label: string;
  readonly summary: string;
  readonly keywords: string;
}

export interface DocNavGroup {
  readonly title: string;
  readonly items: readonly DocNavItem[];
}

export const DOC_GROUPS: readonly DocNavGroup[] = [
  {
    title: 'Start here',
    items: [
      {
        id: 'd-what',
        slug: 'what',
        label: 'What Pour is',
        summary: 'Zero-fee token launches on Elysium with locked Uniswap V4 liquidity and real-asset dividends.',
        keywords:
          'pour token launchpad elysium one transaction bonding curve migration launch fee 0 hype 1,000,000,000 fixed supply liquidity locked forever bitcoin stocks memes real inside',
      },
      {
        id: 'd-quick',
        slug: 'quick-start',
        label: 'Quick start',
        summary: 'Step-by-step guide to launching a token or buying with HYPE on Elysium.',
        keywords:
          'quick start connect wallet elysium launch name ticker picture pair swap fee 1% 5% buy token markets hype dividends',
      },
      {
        id: 'd-roadmap',
        slug: 'roadmap',
        label: 'Roadmap',
        summary:
          'Live delivery tracker showing what is shipped on Elysium Mainnet, what is in progress, and the next 4 upcoming milestones.',
        keywords:
          'roadmap shipped live mainnet in progress upcoming tge pour launch audit safe multisig ai agent league python sdk hard assets filler dashboard pour credit borrowing milestones transparency',
      },
    ],
  },
  {
    title: 'Launching',
    items: [
      {
        id: 'd-launch',
        slug: 'launch',
        label: 'How a launch works',
        summary: 'What happens in the single launch transaction, vanity 901d addresses, and optional creator buy.',
        keywords:
          'launch transaction 901d vanity address 1,000,000,000 minted uniswap v4 pool fixed forever no owner no mint no tax no pause no blacklist buying at launch 10% cap anti-sniper',
      },
      {
        id: 'd-pairs',
        slug: 'pairs',
        label: 'Pairs and opening price',
        summary: 'Opening valuation, 142.5x single-sided pool range, and supported quote assets.',
        keywords:
          'pairs opening price 142.5x hype khype kntq usdc bitcoin ubtc nvidia wnvdax spacex eqspcx s&p 500 wspyx tesla eqtsla nasdaq 100 wqqqx presets governance',
      },
      {
        id: 'd-sniper',
        slug: 'sniper',
        label: 'Anti-sniper window',
        summary: 'Optional 15-minute launch shield starting at 99% on buys and decaying linearly.',
        keywords:
          'anti-sniper window optional 15 minutes 99% straight line buys sells normal fee arena burn bots first block',
      },
      {
        id: 'd-cto',
        slug: 'cto',
        label: 'Community takeover',
        summary: 'Community CTO takeovers and verified token migrations with timelock and creator veto.',
        keywords:
          'community takeover cto migrate migrated migration community cto abandoned relaunch native pour 7 days 0.10% mode 0 1 2 3 4 mode 5 pour split 48-hour timelock creator veto 14-day cooldown 3 active proposals 1.2x boost daily arena first day 0% creator supply',
      },
    ],
  },
  {
    title: 'Trading',
    items: [
      {
        id: 'd-trade',
        slug: 'trade',
        label: 'Buying and selling',
        summary: 'One-transaction HYPE zap routing into any pair and zero transfer tax.',
        keywords:
          'buying selling trade hype pair asset one transaction keep pair asset wallet-to-wallet transfers no tax fees pool',
      },
      {
        id: 'd-fees',
        slug: 'fees',
        label: 'Fees and where they go',
        summary: 'Immutable 0.40% protocol split across burn, referrer, treasury, and Daily Arena.',
        keywords:
          'fees 1% 2% 3% 5% 0.40% protocol fee 0.60% whats inside 0.14% pour burn 0.10% referrer treasury 0.06% arena fixed forever',
      },
      {
        id: 'd-predict',
        slug: 'predict',
        label: 'PourPredict',
        summary:
          'Zero-oracle KNTQ prediction markets for token milestones (2x/5x/10x) and head-to-head Token Battles.',
        keywords:
          'pourpredict predict prediction market polymarket kntq milestone 2x 5x 10x token battles deathmatch zero oracle uniswap v4 ticks 3 checkpoints challenge sqrtpricemath lp cap 3% fee 2% pour burn refund',
      },
      {
        id: 'd-vaults',
        slug: 'alpha-vaults',
        label: 'KNTQ Alpha Vaults',
        summary:
          'Non-custodial Humans vs AI KNTQ copy-trading vaults with scoped operator keys, daily circuit breakers, and @pour/agent-sdk.',
        keywords:
          'alpha vaults kntq humans vs ai agents copy trading eip-1167 operator key scoped trade only 25% weight cap 15% drawdown circuit breaker 10x skin in the game high water mark hwm 20% performance fee 48h emergency pro rata redeem agent sdk',
      },
    ],
  },
  {
    title: "What's inside",
    items: [
      {
        id: 'd-modes',
        slug: 'modes',
        label: 'The six fee modes',
        summary: 'Immutable fee routing modes chosen once at launch: dividends, X vault, combo, burn, team, or POUR split.',
        keywords:
          'six fee modes holder dividends x account vault half and half combo buy back and burn team split 1 to 5 wallets 100% pour split 50% 20% 15%',
      },
      {
        id: 'd-div',
        slug: 'dividends',
        label: 'Holder dividends',
        summary: 'How fees convert into reward assets, stream over 6 hours, and fall back after 24 hours.',
        keywords:
          'holder dividends vault batches 6 hours claim balance transfer excluded burn address no withdraw backup conversion 24 hours 30-minute twap 3% price impact uniswap v3',
      },
      {
        id: 'd-assets',
        slug: 'assets',
        label: 'Reward assets',
        summary: 'Active dividend assets backed by live Uniswap V4/V3 routes or stocked HardAssetFiller rates.',
        keywords:
          'reward assets hype khype kntq usdc bitcoin nvidia spacex tesla s&p 500 nasdaq 100 filler inventory published rate governance bounds 3% spread ether gold',
      },
      {
        id: 'd-x',
        slug: 'x-vault',
        label: 'X account vault',
        summary: 'Fee escrow for any X handle with OAuth first-claim binding and a 60-day rolling sweep timer.',
        keywords:
          'x account vault login oauth bind wallet claim 60 days buyback burn sweep timer resets claim page',
      },
    ],
  },
  {
    title: 'Rewards',
    items: [
      {
        id: 'd-ref',
        slug: 'referrals',
        label: 'Referrals',
        summary: 'Earn 0.10% of every referred trade (25% of the protocol fee) with zero extra cost to traders.',
        keywords:
          'referrals ref link address 0.10% trade 25% protocol fee credited settles zero extra cost self-referrals',
      },
      {
        id: 'd-arena',
        slug: 'arena',
        label: 'Daily Arena',
        summary: 'Daily UTC HYPE pot split 70/30 between the top token burn and top 5 referrers.',
        keywords:
          'daily arena pot hype 70% winning token buyback burn 30% top 5 referrers 40 25 15 10 rollover score fees square root 15 buyers 0.25 hype wash trading 50% cap 20% cap utc midnight 15 minutes no admin',
      },
      {
        id: 'd-burn',
        slug: 'burn',
        label: '$POUR buyback and burn',
        summary: 'Permanent $POUR buyback vault with no withdraw path, one-time instant pool lock, and 15s cooldown.',
        keywords:
          'pour buyback burn 0.14% dead address no withdraw setpourpoolonce permanent lock 15s cooldown factory authorized kntq pool on-chain totals',
      },
    ],
  },
  {
    title: 'Transparency',
    items: [
      {
        id: 'd-control',
        slug: 'control',
        label: 'Who controls what',
        summary: 'Exact on-chain permissions for Governance, Treasury, Keeper, X login signer, and Creators or CTO leads.',
        keywords:
          'who controls what governance lists assets pairs conversion limits filler rate ranges keeper 48-hour timelock native cto propose execute reject treasury 0.10% x login signer emergency revoke 24-hour rotation creator cto lead logo details lower swap fee 0.40% lock fee veto',
      },
      {
        id: 'd-never',
        slug: 'never',
        label: 'What nobody can do',
        summary: 'Immutable guarantees enforced by non-upgradeable contracts.',
        keywords:
          'what nobody can do upgrade proxy remove pool liquidity mint pause freeze blacklist withdraw dividend x referral arena burn vaults 0.40% protocol fee raise swap fee take back x account',
      },
      {
        id: 'd-contracts',
        slug: 'contracts',
        label: 'Contracts and addresses',
        summary: 'Deployed Pour contracts and Elysium protocol addresses on chain ID 99901.',
        keywords:
          'contracts addresses elysium mainnet 99901 explorer open source launchfactory launchhook zaprouter hardassetdividendvault socialfeevault referralvault dailyarena migration registry directory uniswap v4 poolmanager swaprouter02 whype',
      },
      {
        id: 'd-offchain',
        slug: 'offchain',
        label: 'If a server goes down',
        summary: 'What keeps working directly on-chain if the website, indexer, or keeper stops.',
        keywords:
          'server goes down offchain trading claiming launching on-chain arena settlement backup 24 hours twap filler x claims linked accounts no analytics tracking',
      },
      {
        id: 'd-limits',
        slug: 'limits',
        label: 'Known limits',
        summary: 'Plain statement of audit status, filler-only assets, V4 TWAP limits, and pool bounds.',
        keywords:
          'known limits external audit unit invariant fork tests gold xaut0 hardassetfiller keeper bounds hookless uniswap v4 twap emergency fallback 142.5x buy back and burn',
      },
    ],
  },
  {
    title: 'Help',
    items: [
      {
        id: 'd-faq',
        slug: 'faq',
        label: 'FAQ',
        summary: 'Answers to common questions about launch fees, supply, liquidity locks, dividends, and wallets.',
        keywords:
          'faq cost launch free tokens 1,000,000,000 liquidity pulled dividends 6 hours trade hype usdc wallets metamask rabby okx coinbase phantom phone',
      },
      {
        id: 'd-terms',
        slug: 'glossary',
        label: 'Glossary',
        summary: 'Plain definitions for Pair, What is inside, Keeper, Filler, Burn, and Takeover.',
        keywords:
          'glossary terms pair whats inside keeper filler burn takeover migration',
      },
    ],
  },
] as const;

export const ALL_DOC_SECTIONS: readonly DocNavItem[] = DOC_GROUPS.flatMap((group) => group.items);

export const DEFAULT_DOC_SLUG: DocSlug = 'what';

export const DOC_LEGACY_ID_TO_SLUG: Readonly<Record<string, DocSlug>> = Object.fromEntries(
  ALL_DOC_SECTIONS.map((item) => [item.id, item.slug]),
);

const DOC_BY_SLUG = new Map<string, DocNavItem>(
  ALL_DOC_SECTIONS.map((item) => [item.slug, item]),
);

export function getDocSectionBySlug(slug: string): DocNavItem | null {
  return DOC_BY_SLUG.get(slug) ?? null;
}

export function getDocHref(slug: DocSlug): string {
  return `/docs/${slug}`;
}

export function resolveLegacyDocHash(rawHash: string): DocSlug | null {
  const cleaned = rawHash.replace(/^#/, '').trim();
  if (!cleaned) return null;
  const fromLegacy = DOC_LEGACY_ID_TO_SLUG[cleaned];
  if (fromLegacy) return fromLegacy;
  const direct = DOC_BY_SLUG.get(cleaned);
  return direct ? direct.slug : null;
}
