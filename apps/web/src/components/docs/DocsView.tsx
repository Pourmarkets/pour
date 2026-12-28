'use client';

import {
  ASSET_REGISTRY_ABI,
  ELYSIUM_ADDRESSES,
  HARD_ASSET_DIVIDEND_VAULT_ABI,
  LAUNCH_FACTORY_ABI,
  LAUNCH_HOOK_ABI,
  getExplorerAddressUrl,
} from '@pour/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { type Address, getAddress, isAddress, zeroAddress } from 'viem';
import { WagmiContext, useReadContract, useReadContracts } from 'wagmi';
import { RoadmapSection } from '@/components/docs/RoadmapSection';
import { useMounted } from '@/hooks/useMounted';
import { getWebConfig } from '@/lib/config';
import {
  ALL_DOC_SECTIONS,
  DEFAULT_DOC_SLUG,
  DOC_GROUPS,
  type DocSlug,
  getDocHref,
  resolveLegacyDocHash,
} from '@/lib/docs';
import {
  DIVIDEND_REWARD_OPTIONS,
  getFillerOnlyDividendAssets,
  hasNonZeroPairRoute,
} from '@/lib/launch';

export { DOC_GROUPS };

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

function shortRefAddress(addr: Address): string {
  return `${addr.slice(0, 6)}\u2026${addr.slice(-4)}`;
}

const NON_HYPE_REWARD_CANDIDATES = DIVIDEND_REWARD_OPTIONS.filter(
  (asset) => getAddress(asset.address) !== zeroAddress,
);

const USDC_QUOTE_ADDRESS = getAddress(ELYSIUM_ADDRESSES.USDC);

function DocsFillerLimitsContent({
  dexRoutableAddresses,
}: {
  readonly dexRoutableAddresses?: ReadonlySet<string> | null;
}) {
  const fillerOnlyAssets = useMemo(
    () => getFillerOnlyDividendAssets(dexRoutableAddresses),
    [dexRoutableAddresses],
  );
  return (
    <li data-testid="docs-filler-only-limits">
      Assets without an active Uniswap V4 or V3 route on Elysium convert only through{' '}
      <code>HardAssetFiller</code> at the keeper&apos;s published rate inside governance bounds,
      and have no emergency TWAP backup if the keeper stops:{' '}
      <span data-testid="docs-filler-only-assets">
        {fillerOnlyAssets.map((asset) => asset.symbol).join(', ')}
      </span>
      .
    </li>
  );
}

function DocsFillerLimitsLive() {
  const mounted = useMounted();
  const webConfig = getWebConfig();
  const dividendVault = webConfig.contracts.dividendVault;
  const liveReadsEnabled =
    mounted && webConfig.appLive && webConfig.contractsConfigured && dividendVault !== zeroAddress;

  const { data: registryData } = useReadContract({
    address: dividendVault,
    abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
    functionName: 'assetRegistry',
    chainId: webConfig.chainId,
    query: { enabled: liveReadsEnabled },
  });

  const assetRegistryAddress =
    typeof registryData === 'string' &&
    isAddress(registryData) &&
    getAddress(registryData) !== zeroAddress
      ? getAddress(registryData)
      : undefined;

  const routeContracts = useMemo(() => {
    if (!assetRegistryAddress) return [];
    return [
      ...NON_HYPE_REWARD_CANDIDATES.map((asset) => ({
        address: assetRegistryAddress,
        abi: ASSET_REGISTRY_ABI,
        functionName: 'getPairRoute' as const,
        args: [zeroAddress, getAddress(asset.address)] as const,
        chainId: webConfig.chainId,
      })),
      ...NON_HYPE_REWARD_CANDIDATES.map((asset) => ({
        address: assetRegistryAddress,
        abi: ASSET_REGISTRY_ABI,
        functionName: 'getPairRoute' as const,
        args: [USDC_QUOTE_ADDRESS, getAddress(asset.address)] as const,
        chainId: webConfig.chainId,
      })),
    ];
  }, [assetRegistryAddress, webConfig.chainId]);

  const { data: routeResults } = useReadContracts({
    contracts: routeContracts,
    query: {
      enabled: liveReadsEnabled && Boolean(assetRegistryAddress) && routeContracts.length > 0,
    },
  });

  const dexRoutableAddresses = useMemo(() => {
    const count = NON_HYPE_REWARD_CANDIDATES.length;
    if (!Array.isArray(routeResults) || routeResults.length !== count * 2) {
      return null;
    }
    if (!routeResults.every((entry) => entry?.status === 'success')) {
      return null;
    }
    const routable = new Set<string>();
    for (let i = 0; i < count; i += 1) {
      if (hasNonZeroPairRoute(routeResults[i]?.result) || hasNonZeroPairRoute(routeResults[count + i]?.result)) {
        routable.add(getAddress(NON_HYPE_REWARD_CANDIDATES[i]!.address).toLowerCase());
      }
    }
    return routable;
  }, [routeResults]);

  return <DocsFillerLimitsContent dexRoutableAddresses={dexRoutableAddresses} />;
}

function parseOptionalAddress(value: unknown): Address | null {
  if (typeof value !== 'string' || !isAddress(value)) return null;
  const checksummed = getAddress(value);
  return checksummed === zeroAddress ? null : checksummed;
}

function DocsDeployedContractsRows({
  baseEntries,
}: {
  readonly baseEntries: readonly { readonly label: string; readonly address: Address }[];
}) {
  const webConfig = getWebConfig();
  return (
    <DocsDeployedContractsTableBody
      baseEntries={baseEntries}
      chainId={webConfig.chainId}
    />
  );
}

function DocsDeployedContractsTableBody({
  baseEntries,
  chainId,
  derivedEntries = [],
}: {
  readonly baseEntries: readonly { readonly label: string; readonly address: Address }[];
  readonly chainId: 99901 | 99801;
  readonly derivedEntries?: readonly { readonly label: string; readonly address: Address }[];
}) {
  const rows = [...baseEntries, ...derivedEntries];
  return (
    <tbody>
      {rows.map((contract) => (
        <tr key={contract.label}>
          <td>{contract.label}</td>
          <td className="font-mono">
            <a
              href={getExplorerAddressUrl(contract.address, chainId)}
              target="_blank"
              rel="noopener noreferrer"
              title={contract.address}
            >
              {shortRefAddress(contract.address)}
            </a>
          </td>
        </tr>
      ))}
    </tbody>
  );
}

function DocsDeployedContractsLive({
  baseEntries,
}: {
  readonly baseEntries: readonly { readonly label: string; readonly address: Address }[];
}) {
  const mounted = useMounted();
  const webConfig = getWebConfig();
  const contracts = useMemo(() => {
    const list: Array<{
      readonly address: Address;
      readonly abi: readonly unknown[];
      readonly functionName: string;
      readonly chainId: number;
    }> = [];
    if (webConfig.contracts.launchHook !== zeroAddress) {
      list.push({
        address: webConfig.contracts.launchHook,
        abi: LAUNCH_HOOK_ABI,
        functionName: 'pourBuybackVault',
        chainId: webConfig.chainId,
      });
    }
    if (webConfig.contracts.dividendVault !== zeroAddress) {
      list.push(
        {
          address: webConfig.contracts.dividendVault,
          abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
          functionName: 'assetRegistry',
          chainId: webConfig.chainId,
        },
        {
          address: webConfig.contracts.dividendVault,
          abi: HARD_ASSET_DIVIDEND_VAULT_ABI,
          functionName: 'filler',
          chainId: webConfig.chainId,
        },
      );
    }
    if (webConfig.contracts.launchFactory !== zeroAddress) {
      list.push({
        address: webConfig.contracts.launchFactory,
        abi: LAUNCH_FACTORY_ABI,
        functionName: 'memeTokenImpl',
        chainId: webConfig.chainId,
      });
    }
    return list;
  }, [webConfig.chainId, webConfig.contracts]);

  const { data } = useReadContracts({
    contracts: contracts as never,
    query: {
      enabled: mounted && webConfig.contractsConfigured && contracts.length > 0,
      meta: { skipBlockRefresh: true },
    },
  });

  const readData = data as
    | readonly { readonly status?: string; readonly result?: unknown }[]
    | undefined;

  const derivedEntries = useMemo(() => {
    if (!Array.isArray(readData) || readData.length !== contracts.length) return [];
    const labelMap: Record<string, string> = {
      pourBuybackVault: 'PourBuybackVault',
      assetRegistry: 'AssetRegistry',
      filler: 'HardAssetFiller',
      memeTokenImpl: 'MemeToken (Impl)',
    };
    const out: { readonly label: string; readonly address: Address }[] = [];
    for (let i = 0; i < contracts.length; i += 1) {
      const entry = readData[i];
      if (entry?.status !== 'success') continue;
      const addr = parseOptionalAddress(entry.result);
      const label = labelMap[contracts[i]!.functionName];
      if (addr && label) {
        out.push({ label, address: addr });
      }
    }
    return out;
  }, [contracts, readData]);

  return (
    <DocsDeployedContractsTableBody
      baseEntries={baseEntries}
      chainId={webConfig.chainId}
      derivedEntries={derivedEntries}
    />
  );
}

function DocsDeployedContractsBody({
  baseEntries,
}: {
  readonly baseEntries: readonly { readonly label: string; readonly address: Address }[];
}) {
  const wagmiConfig = useContext(WagmiContext);
  const webConfig = getWebConfig();
  if (!wagmiConfig || !webConfig.contractsConfigured) {
    return <DocsDeployedContractsRows baseEntries={baseEntries} />;
  }
  return <DocsDeployedContractsLive baseEntries={baseEntries} />;
}

function DocsFillerLimitsItem() {
  const wagmiConfig = useContext(WagmiContext);
  const webConfig = getWebConfig();
  if (
    !wagmiConfig ||
    !webConfig.appLive ||
    !webConfig.contractsConfigured ||
    webConfig.contracts.dividendVault === zeroAddress
  ) {
    return <DocsFillerLimitsContent />;
  }
  return <DocsFillerLimitsLive />;
}

export interface DocsViewProps {
  readonly activeSlug?: DocSlug;
}

/** Route-based 25-section Pour documentation with sticky sidebar, live search across all sections, visual roadmap, and explorer-linked contracts. */
export function DocsView({ activeSlug = DEFAULT_DOC_SLUG }: DocsViewProps) {
  const router = useRouter();
  const [query, setQuery] = useState('');

  const webConfig = getWebConfig();

  const deployedPourContracts = useMemo(() => {
    if (!webConfig.contractsConfigured) return [];
    const entries: readonly { readonly label: string; readonly address: Address }[] = [
      { label: 'LaunchFactory', address: webConfig.contracts.launchFactory },
      { label: 'LaunchHook', address: webConfig.contracts.launchHook },
      { label: 'ZapRouter', address: webConfig.contracts.zapRouter },
      { label: 'HardAssetDividendVault', address: webConfig.contracts.dividendVault },
      { label: 'SocialFeeVault', address: webConfig.contracts.socialFeeVault },
      { label: 'ReferralVault', address: webConfig.contracts.referralVault },
      { label: 'DailyArena', address: webConfig.contracts.dailyArena },
      { label: 'Migration adapter', address: webConfig.contracts.montraRegistry },
      { label: 'PourLens', address: webConfig.contracts.pourLens },
      { label: 'PourPredict', address: webConfig.contracts.pourPredict },
      { label: 'PourAlphaVaultFactory', address: webConfig.contracts.pourAlphaVaultFactory },
    ];
    return entries.filter((entry) => entry.address !== zeroAddress);
  }, [webConfig.contracts, webConfig.contractsConfigured]);

  // Redirect legacy /docs#d-... links cleanly to the matching /docs/<slug> route.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const redirectHash = (): void => {
      const targetSlug = resolveLegacyDocHash(window.location.hash);
      if (targetSlug) {
        router.replace(getDocHref(targetSlug));
      }
    };
    redirectHash();
    window.addEventListener('hashchange', redirectHash);
    return () => {
      window.removeEventListener('hashchange', redirectHash);
    };
  }, [router]);

  const normalizedQuery = query.trim().toLowerCase();

  const visibleSlugs = useMemo(() => {
    const set = new Set<DocSlug>();
    for (const item of ALL_DOC_SECTIONS) {
      if (!normalizedQuery) {
        set.add(item.slug);
        continue;
      }
      const inLabel = item.label.toLowerCase().includes(normalizedQuery);
      const inSummary = item.summary.toLowerCase().includes(normalizedQuery);
      const inKeywords = item.keywords.toLowerCase().includes(normalizedQuery);
      if (inLabel || inSummary || inKeywords) {
        set.add(item.slug);
      }
    }
    return set;
  }, [normalizedQuery]);

  const firstVisibleSection = useMemo(
    () => ALL_DOC_SECTIONS.find((item) => visibleSlugs.has(item.slug)) ?? null,
    [visibleSlugs],
  );

  const activeIndex = ALL_DOC_SECTIONS.findIndex((item) => item.slug === activeSlug);
  const currentIndex = activeIndex >= 0 ? activeIndex : 0;
  const prevSection = currentIndex > 0 ? ALL_DOC_SECTIONS[currentIndex - 1] ?? null : null;
  const nextSection =
    currentIndex < ALL_DOC_SECTIONS.length - 1 ? ALL_DOC_SECTIONS[currentIndex + 1] ?? null : null;

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter' && firstVisibleSection) {
      event.preventDefault();
      router.push(getDocHref(firstVisibleSection.slug));
    }
  }

  function renderSection(slug: DocSlug): ReactNode {
    switch (slug) {
      case 'what':
        return (
          <section data-doc-section="what">
            <h2>What Pour is</h2>
            <p>
              Pour is Elysium&apos;s full-stack <code>KNTQ</code> meme economy. It starts with a
              zero-fee Uniswap V4 token launchpad where you launch in one transaction and the whole
              supply goes straight into permanently locked liquidity. There is no bonding curve, no
              migration step and no launch fee.
            </p>
            <p>
              Every trade pays a small fee that runs the protocol and feeds whatever the creator
              chose at launch, including real-asset holder dividends in bitcoin, stocks, or KNTQ. On
              top of the launchpad, Pour runs{' '}
              <Link href="/docs/predict">PourPredict markets</Link> (zero-oracle V4 predictions)
              and <Link href="/docs/alpha-vaults">Alpha Vaults</Link> (Humans vs AI copy-trading
              vaults), all feeding the same permanent <code>$POUR</code> buyback-and-burn flywheel.
            </p>
            <div className="pour-dfacts">
              <div>
                <b>0 HYPE</b>
                <span>Launch fee. You pay network gas only.</span>
              </div>
              <div>
                <b>1,000,000,000</b>
                <span>Fixed supply. All of it starts in the pool.</span>
              </div>
              <div>
                <b>Forever</b>
                <span>The pool&apos;s liquidity can never be removed.</span>
              </div>
            </div>
            <p className="pour-dsmall">
              Want to see everything shipped so far and what is coming next? Read the{' '}
              <Link href="/docs/roadmap">public Protocol Roadmap</Link>.
            </p>
          </section>
        );

      case 'roadmap':
        return <RoadmapSection />;

      case 'quick-start':
        return (
          <section data-doc-section="quick-start">
            <h2>Quick start</h2>
            <h3>Launch a token</h3>
            <ol className="pour-dsteps">
              <li>Connect a wallet and make sure it&apos;s on Elysium.</li>
              <li>
                Open <Link href="/launch">Launch</Link>, add a name, a ticker and a picture.
              </li>
              <li>Pick the pair, what&apos;s inside, and a swap fee from 1% to 5%.</li>
              <li>Sign one transaction. Your token is live and tradable right away.</li>
            </ol>
            <h3>Buy a token</h3>
            <ol className="pour-dsteps">
              <li>
                Find it on <Link href="/markets">Markets</Link>.
              </li>
              <li>
                Enter how much HYPE to spend. Pour swaps into the pair asset for you if needed.
              </li>
              <li>
                Confirm in your wallet. If the token pays dividends, you start earning while you hold.
              </li>
            </ol>
          </section>
        );

      case 'launch':
        return (
          <section data-doc-section="launch">
            <h2>How a launch works</h2>
            <p>When you press Launch, one transaction does all of this:</p>
            <ol className="pour-dsteps">
              <li>
                A new token is created at an address ending in <code>901d</code>, so Pour tokens are
                easy to spot.
              </li>
              <li>
                Exactly 1,000,000,000 tokens are minted. None go to the creator or a team.
              </li>
              <li>
                A Uniswap V4 pool opens with the full supply as liquidity, paired with the asset you
                picked.
              </li>
              <li>If you chose to buy at launch, that buy happens in the same transaction.</li>
            </ol>
            <div className="pour-dnote">
              <b>Fixed forever</b>
              The token has no owner, no mint, no tax, no pause and no blacklist. The name and ticker
              never change. The pool&apos;s liquidity is held by a contract that has no way to remove
              it.
            </div>
            <h3>Buying at launch</h3>
            <p>
              You can buy your own token in the launch transaction. It&apos;s capped at 10% of supply,
              skips the anti-sniper fee and still pays the normal swap fee.
            </p>
          </section>
        );

      case 'pairs':
        return (
          <section data-doc-section="pairs">
            <h2>Pairs and opening price</h2>
            <p>
              Every token trades against one pair asset, picked at launch and fixed after that. Each
              pair starts at a preset price, and the pool&apos;s liquidity covers a range of about
              142.5x from there.
            </p>
            <div className="pour-dtable">
              <table>
                <thead>
                  <tr>
                    <th>Pair</th>
                    <th>Opening value</th>
                    <th>Value when the pool sells out</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>HYPE</td>
                    <td>~42.3 HYPE</td>
                    <td>~6,026 HYPE</td>
                  </tr>
                  <tr>
                    <td>kHYPE</td>
                    <td>~41.4 kHYPE</td>
                    <td>~5,906 kHYPE</td>
                  </tr>
                  <tr>
                    <td>KNTQ</td>
                    <td>~13,410 KNTQ</td>
                    <td>~1.91M KNTQ</td>
                  </tr>
                  <tr>
                    <td>USDC</td>
                    <td>~3,030 USDC</td>
                    <td>~431,946 USDC</td>
                  </tr>
                  <tr>
                    <td>Bitcoin (UBTC)</td>
                    <td>~0.0591 BTC</td>
                    <td>~8.43 BTC</td>
                  </tr>
                  <tr>
                    <td>NVIDIA (wNVDAx)</td>
                    <td>~19.8 shares</td>
                    <td>~2,818 shares</td>
                  </tr>
                  <tr>
                    <td>SpaceX (EQSPCX)</td>
                    <td>~18.0 shares</td>
                    <td>~2,568 shares</td>
                  </tr>
                  <tr>
                    <td>S&amp;P 500 (wSPYx)</td>
                    <td>~3.84 shares</td>
                    <td>~547 shares</td>
                  </tr>
                  <tr>
                    <td>Tesla (EQTSLA)</td>
                    <td>~7.18 shares</td>
                    <td>~1,023 shares</td>
                  </tr>
                  <tr>
                    <td>Nasdaq 100 (wQQQx)</td>
                    <td>~4.16 shares</td>
                    <td>~592 shares</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Governance can list more pairs once they have live supply and liquidity on Elysium, and
              adjust presets. A change only applies to tokens launched after it. Existing pools keep
              the range they started with.
            </p>
          </section>
        );

      case 'sniper':
        return (
          <section data-doc-section="sniper">
            <h2>Anti-sniper window</h2>
            <p>
              Optional. For the first 15 minutes, buys pay a higher fee that starts at 99% and falls
              in a straight line to the normal fee. Sells pay the normal fee the whole time. The extra
              sniper excess fee routes 50/50 to the Daily Arena pot and $POUR burn on HYPE pools, and
              100% to the $POUR burn on non-HYPE pools (0% goes to the token creator or holders). It
              keeps bots from grabbing most of the supply in the first block.
            </p>
          </section>
        );

      case 'cto':
        return (
          <section data-doc-section="cto">
            <h2>Community takeovers</h2>
            <p>
              Pour supports two distinct takeover badges so traders can tell provenance at a glance:
              {' '}<strong>Migrated</strong> for abandoned tokens migrated to Pour, and{' '}
              <strong>Community CTO</strong> for native Pour tokens taken over on-chain.
            </p>
            <h3>Native POUR CTO (Community CTO)</h3>
            <p>
              When a Pour token appears abandoned, a community member can apply at{' '}
              <code>/cto</code> to take over stewardship. Eligibility and safety rules are enforced
              on-chain:
            </p>
            <ul className="pour-dlist">
              <li>
                The token must be at least <strong>7 days old</strong>, and the applicant must hold
                at least <strong>0.10%</strong> of supply.
              </li>
              <li>
                Only Modes 0 to 4 are eligible. Mode 5 (<strong>$POUR Split</strong>) is permanently
                ineligible for CTO takeovers.
              </li>
              <li>
                <strong>0% creator supply is never automatic grounds for takeover.</strong>{' '}
                Governance reviews abandonment evidence and community proof before proposing.
              </li>
              <li>
                In Mode 4 (<code>TEAM_CTO_SPLIT</code>), execution redirects future creator fees and
                transfers creator authority (logo, details, and lowering or locking the swap fee).
                In Modes 0 to 3, only creator authority transfers; Dividends, X-Handle escrow, and
                Buyback-and-Burn routing stay untouched. Already-accrued and pending pre-CTO fees
                always go to the original creator or team.
              </li>
              <li>
                Every proposal enters a <strong>48-hour public on-chain timelock</strong>. The
                current creator has an unstoppable <strong>veto</strong> during the timelock, which
                triggers a <strong>14-day cooldown</strong> before another proposal can be filed for
                that token.
              </li>
              <li>
                At most <strong>3 active CTO proposals</strong> can be open globally across Pour at
                the same time.
              </li>
            </ul>
            <h3>Migrated tokens (Migrated)</h3>
            <p>
              If an existing token was abandoned, its community can relaunch it on Pour. You paste
              the original address, and Pour verifies it on-chain against the migration registry.
            </p>
            <ul className="pour-dlist">
              <li>Each original token can be relaunched once.</li>
              <li>The new token carries the Migrated badge.</li>
              <li>It gets a 1.2x boost in the Daily Arena ranking on its first day.</li>
            </ul>
          </section>
        );

      case 'trade':
        return (
          <section data-doc-section="trade">
            <h2>Buying and selling</h2>
            <p>
              You can trade any Pour token with HYPE, whatever its pair. Pour swaps HYPE into the pair
              asset first, then trades in the token&apos;s pool, all in one transaction. When you
              sell, you can take HYPE back or keep the pair asset.
            </p>
            <p>Wallet-to-wallet transfers have no tax. Fees only apply to trades in the pool.</p>
          </section>
        );

      case 'fees':
        return (
          <section data-doc-section="fees">
            <h2>Fees and where they go</h2>
            <p>
              The creator picks a swap fee of 1%, 2%, 3% or 5% at launch. They can lower it later,
              down to 0.40%, but never raise it, and they can lock it for good. Of every trade, 0.40%
              is the protocol fee and the rest goes to what&apos;s inside.
            </p>
            <div className="pour-dsplit" aria-label="Where a 1% fee goes">
              <div style={{ '--w': '60%', '--c': '#F0A81C' } as CSSProperties}>
                <b>0.60%</b>
                <span>What&apos;s inside</span>
              </div>
              <div style={{ '--w': '14%', '--c': '#EA7317' } as CSSProperties}>
                <b>0.14%</b>
                <span>$POUR burn</span>
              </div>
              <div style={{ '--w': '10%', '--c': '#5FD6B5' } as CSSProperties}>
                <b>0.10%</b>
                <span>Referrer</span>
              </div>
              <div style={{ '--w': '10%', '--c': '#8A93D8' } as CSSProperties}>
                <b>0.10%</b>
                <span>Treasury</span>
              </div>
              <div style={{ '--w': '6%', '--c': '#C81E1E', color: '#F5F2EB' } as CSSProperties}>
                <b>0.06%</b>
                <span>Arena</span>
              </div>
            </div>
            <p className="pour-dsmall">
              Example with a 1% fee. On a trade without a referrer, the referral share goes half to
              the Arena and half to the $POUR burn across all pairs. All pairs feed the Daily Arena:
              HYPE pools credit the pot directly, while non-HYPE pools accrue per quote asset and
              convert to HYPE in safe batches before epoch settlement. Trade volume across markets,
              token pages and the Arena is measured in gross quote volume before fees.
            </p>
            <div className="pour-dnote">
              <b>Fixed forever</b>
              The 0.40% protocol fee and its split are written into the contract. Nobody can change
              them.
            </div>
          </section>
        );

      case 'predict':
        return (
          <section data-doc-section="predict">
            <h2>PourPredict</h2>
            <p>
              PourPredict lets traders bet <code>KNTQ</code> on live Pour token outcomes directly
              against Uniswap V4 <code>PoolManager</code> ticks, with zero off-chain price oracles
              and zero admin overrides.
            </p>
            <div className="pour-dmodes">
              <div>
                <b>Token Milestone Markets</b>
                <span>
                  Open the <code>Predict</code> tab on any token page to bet YES or NO on +100%
                  (2x), +400% (5x), or +900% (10x) targets. The target renders live on the chart.
                </span>
              </div>
              <div>
                <b>Token Battles (Deathmatches)</b>
                <span>
                  Head-to-head percent-gain races between two Pour tokens on{' '}
                  <Link href="/arena">Arena</Link>, settled using 3-sample median V4 ticks.
                </span>
              </div>
            </div>
            <h3>How manipulation is blocked on-chain</h3>
            <ul className="pour-dlist">
              <li>
                <b>3-checkpoint sustained hold:</b> Milestone YES requires holding at or above the
                target tick across 3 consecutive checkpoints after betting closes. Anyone can call{' '}
                <code>challengeCheckpoint()</code> permissionlessly if the tick drops below target.
              </li>
              <li>
                <b>Mathematical LP-depth pot cap:</b> Maximum market pot size is capped using exact
                Uniswap V4 <code>SqrtPriceMath</code> quote-to-target cost converted to KNTQ via{' '}
                <code>AssetRegistry</code>, keeping manipulation mathematically unprofitable.
              </li>
              <li>
                <b>Fair refunds &amp; 3% resolved fee:</b> Minimum bet is 5 KNTQ. Single-sided pots,
                exact ties, or missed windows refund 100% with 0% fee. Resolved markets take 3%
                (2% to <code>PourBuybackVault</code> for $POUR burn, 1% to the token creator on
                Milestones or treasury on Battles).
              </li>
            </ul>
          </section>
        );

      case 'alpha-vaults':
        return (
          <section data-doc-section="alpha-vaults">
            <h2>KNTQ Alpha Vaults</h2>
            <p>
              Alpha Vaults are non-custodial <code>KNTQ</code> copy-trading vaults on{' '}
              <Link href="/vaults">Vaults</Link>, deployed as gas-efficient EIP-1167 clones for both
              human managers and autonomous AI trading agents.
            </p>
            <h3>Hard on-chain risk guardrails</h3>
            <ul className="pour-dlist">
              <li>
                <b>Mechanically enforced [AI] badge:</b> Vaults marked as AI agents require a
                separate <code>operator != manager</code> wallet and revert if the human manager
                tries to call <code>trade()</code>.
              </li>
              <li>
                <b>Scoped trade-only operator keys:</b> An AI operator can only swap authorized
                KNTQ-quoted Pour pools through Uniswap V4 <code>PoolManager</code>. It has zero
                withdraw, transfer, or sweep rights.
              </li>
              <li>
                <b>Anti-self-rug, concentration &amp; circuit breaker:</b> Reverts on any token
                created by the manager or operator, enforces a 15-minute minimum token age, caps
                each token at 25% of book value (max 8 open positions), and halts operator trading
                automatically at a -15% daily drawdown.
              </li>
              <li>
                <b>10x skin-in-the-game &amp; realized-only HWM fees:</b> Managers seed at least 100
                KNTQ and external TVL caps at 10x active manager equity. Deposits (&gt;= 10 KNTQ)
                and performance fees (20% total: 15% manager, 5% $POUR burn) settle strictly when
                flat (100% liquid KNTQ) above High-Water Mark.
              </li>
              <li>
                <b>48-hour pro-rata escape hatch:</b> If a pending redeem stays unfilled past 48
                hours while positions are open, anyone can call{' '}
                <code>emergencyProRataRedeem()</code> to burn their shares and receive their exact
                pro-rata slice of liquid KNTQ plus every open meme token directly.
              </li>
            </ul>
            <div className="pour-dnote">
              <b>Build an AI agent with @pour/agent-sdk</b>
              Quant and AI builders can plug into live 100 ms Elysium trade streams and trade from a
              scoped operator key in minutes using <code>@pour/agent-sdk</code> in our open-source
              monorepo.
            </div>
          </section>
        );

      case 'modes':
        return (
          <section data-doc-section="modes">
            <h2>The six fee modes</h2>
            <p>
              The creator decides at launch where their share of every trade goes. It can never be
              changed afterwards.
            </p>
            <div className="pour-dmodes">
              <div>
                <b>Holder dividends</b>
                <span>Fees are turned into a real asset and paid to holders.</span>
              </div>
              <div>
                <b>X account vault</b>
                <span>Fees build up for an X account, which claims by logging in with X.</span>
              </div>
              <div>
                <b>Half and half</b>
                <span>Half to holders as dividends, half to an X account.</span>
              </div>
              <div>
                <b>Buy back and burn</b>
                <span>Fees buy the token and burn it, so supply only goes down.</span>
              </div>
              <div>
                <b>Team split</b>
                <span>
                  Fees go to 1 to 5 wallets with fixed shares that add up to 100%, auto-delivered
                  permissionlessly via <code>pushTeamFees</code> or claimable anytime in Portfolio.
                </span>
              </div>
              <div>
                <b>POUR split</b>
                <span>
                  Only for $POUR (paired with KNTQ): 50% burn, 20% KNTQ dividends, 15% marketing,
                  15% treasury.
                </span>
              </div>
            </div>
          </section>
        );

      case 'dividends':
        return (
          <section data-doc-section="dividends">
            <h2>Holder dividends</h2>
            <ol className="pour-dsteps">
              <li>Creator fees collect in the dividend vault, still in the pair asset.</li>
              <li>
                They are converted into the reward asset in small batches. If the reward is the pair
                asset, no swap is needed.
              </li>
              <li>
                Each batch is paid out evenly over 6 hours, so nobody can buy right before a payout
                and take it.
              </li>
              <li>
                Holders claim whenever they like. Rewards follow your balance, so they move with every
                transfer.
              </li>
            </ol>
            <p>
              The pool itself, Pour&apos;s contracts and the burn address never earn dividends, so all
              of it goes to real holders.
            </p>
            <p>
              On the launch form you can pay holders in the pair asset or any active asset Pour can
              convert the fees into. The choice is fixed at launch, and the vault has no withdraw
              function.
            </p>
            <h3>If conversions stop</h3>
            <p>
              After a 24-hour stall, anyone can trigger the fallback converter. Uniswap V3 routes
              use a 30-minute TWAP bound. Uniswap V4 routes use the stocked HardAssetFiller when a
              fresh rate exists, or swap directly on Uniswap V4 bounded by governance rate collars
              (or a V3 TWAP when configured) and the asset&apos;s max impact cap. Filler-only assets
              with no V4 or V3 route still require filler stock and a fresh rate.
            </p>
          </section>
        );

      case 'assets':
        return (
          <section data-doc-section="assets">
            <h2>Reward assets</h2>
            <p>
              Every token can pay holders in its own pair asset, or in any asset with a live swap
              route or stocked filler rate today.
            </p>
            <div className="pour-dchips">
              <span>HYPE</span>
              <span>kHYPE</span>
              <span>KNTQ</span>
              <span>USDC</span>
              <span>Bitcoin</span>
              <span>NVIDIA</span>
              <span>SpaceX</span>
              <span>Tesla</span>
              <span>S&amp;P 500</span>
              <span>Nasdaq 100</span>
            </div>
            <p className="pour-dsmall">
              For assets paid through the filler, the filler contract holds inventory and swaps at a
              fresh published rate inside governance bounds, with a spread capped at 3% in code.
              Additional assets registered in the contracts (such as Ether, Gold, and more tokenized
              stocks) stay hidden on the launch form until they have live supply, filler stock, and a
              fresh rate, or a live swap route.
            </p>
          </section>
        );

      case 'x-vault':
        return (
          <section data-doc-section="x-vault">
            <h2>X account vault</h2>
            <p>
              A token can send its fees to an X account, even if that person has never used a wallet.
            </p>
            <ul className="pour-dlist">
              <li>
                The first claim needs a login with X. That links the account to a wallet for good.
                X sign-in claiming activates once X OAuth credentials are configured; accrued fees
                remain safely escrowed on-chain in the meantime.
              </li>
              <li>
                After that, the wallet claims directly. The owner can move the link to a new wallet
                themselves.
              </li>
              <li>
                If nobody claims within 60 days of the first fee, anyone can turn the balance into a
                buyback and burn of the token. After a sweep, the 60-day timer resets so any new fees
                start their own 60-day claim window.
              </li>
            </ul>
            <p>
              Anyone can check if an account has fees waiting on{' '}
              <Link href="/claim">the Claim page</Link>.
            </p>
          </section>
        );

      case 'referrals':
        return (
          <section data-doc-section="referrals">
            <h2>Referrals</h2>
            <p>
              Share any Pour link with your address added. Whenever someone trades through it, you
              earn 0.10% of every trade (25% of the protocol fee), credited as the trade settles. It
              costs the trader nothing extra. Direct same-wallet self-referrals don&apos;t count;
              using a second wallet collects the 0.10% referrer share for an effective 0.30%
              protocol fee.
            </p>
          </section>
        );

      case 'arena':
        return (
          <section data-doc-section="arena">
            <h2>Daily Arena</h2>
            <p>
              Every day, a pot of HYPE goes to the best token and the best referrers. It&apos;s funded
              by trades across all pairs. HYPE pools add directly to the pot; non-HYPE pairs
              (KNTQ, USDC, kHYPE, stocks, etc.) accrue per quote asset and convert to HYPE in safe
              batches (at least 0.05 HYPE, gas under 5%, collar/TWAP-guarded, with a 24-hour
              permissionless trigger) shortly before UTC midnight so eligible volume credits that
              day&apos;s Arena. Small non-HYPE volume below the 0.05 HYPE batch minimum rolls into
              the next day&apos;s Arena once enough accumulates.
            </p>
            <ul className="pour-dlist">
              <li>
                <b>The winning token</b> gets up to 70% of the pot, spent on buying back and burning
                that token (for non-HYPE pairs, converted via on-chain collar/TWAP floors with a
                24-hour permissionless fallback).
              </li>
              <li>
                <b>The top 5 referrers</b> share up to 30%, split 40, 25, 15, 10 and 10.
              </li>
              <li>Whatever isn&apos;t paid rolls into the next day.</li>
            </ul>
            <h3>How tokens are ranked</h3>
            <p>
              Score is fees made that day times the square root of real buyers. A token needs at least
              15 different wallets that each bought 0.25 HYPE or more. Referrers need 5. Smart-contract
              wallets and ERC-4337 accounts earn Arena buyer volume and unique-buyer credit when
              trading through Pour&apos;s ZapRouter.
            </p>
            <div className="pour-dnote">
              <b>Wash trading can&apos;t win</b>
              A token&apos;s prize is capped at 50% of the fees it paid that day, and a
              referrer&apos;s at 20%. So faking volume always costs more than it earns.
            </div>
            <p>
              The day ends at UTC midnight. Anyone can submit the winners in the next 15 minutes, and
              the contract checks the scores itself. The Arena has no admin.
            </p>
          </section>
        );

      case 'burn':
        return (
          <section data-doc-section="burn">
            <h2>$POUR buyback and burn</h2>
            <p>
              0.14% of every trade, plus the shares redirected above, buys $POUR on its KNTQ pool
              and sends it to the burn address. The vault that holds this money has no withdraw
              function, so it can only ever become burned $POUR. Governance locks the $POUR pool
              once permanently via <code>setPourPoolOnce</code> with no waiting period, and only a
              token launched through Pour&apos;s factory with an authorized direct-quote pool (KNTQ
              for $POUR) can be locked. Buyback clips run with a 15-second cooldown, and running
              totals spent and $POUR burned are public on-chain.
            </p>
          </section>
        );

      case 'control':
        return (
          <section data-doc-section="control">
            <h2>Who controls what</h2>
            <div className="pour-dtable">
              <table>
                <thead>
                  <tr>
                    <th>Role</th>
                    <th>What it can do</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Governance</td>
                    <td>
                      Lists assets and pairs, sets conversion limits and filler rate ranges, and
                      replaces the keeper. Locks the $POUR buyback pool once permanently via{' '}
                      <code>setPourPoolOnce</code> with no waiting period (only an authorized Pour
                      factory pool is accepted). For native CTOs (Modes 0 to 4 only), governance
                      can reject applications or propose and execute eligible takeovers after a
                      48-hour timelock (up to 3 active globally, blocked by creator veto and a
                      14-day cooldown).
                    </td>
                  </tr>
                  <tr>
                    <td>Treasury</td>
                    <td>
                      Receives the 0.10% treasury fee (auto-delivered permissionlessly via{' '}
                      <code>pushTeamFees</code> or claimable anytime via{' '}
                      <code>claimTeamFees</code> in Portfolio) and funds the filler.
                    </td>
                  </tr>
                  <tr>
                    <td>Keeper</td>
                    <td>
                      An automated wallet that runs conversions, burns and Arena settlement inside
                      fixed limits. It can&apos;t withdraw anything.
                    </td>
                  </tr>
                  <tr>
                    <td>X login signer</td>
                    <td>
                      Signs first-time X claims. If the key leaks, governance can revoke it
                      immediately to pause new bindings while already-linked accounts keep claiming,
                      then rotate to a replacement after a 24-hour waiting period.
                    </td>
                  </tr>
                  <tr>
                    <td>Creator (or CTO lead)</td>
                    <td>
                      Can update the token logo and details, lower the swap fee down to 0.40% (never
                      raise it), permanently lock the swap fee, and veto any pending native CTO
                      proposal during its 48-hour timelock. Nothing else after launch.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        );

      case 'never':
        return (
          <section data-doc-section="never">
            <h2>What nobody can do</h2>
            <p>Not governance, not the keeper, not the team and not the creator.</p>
            <ul className="pour-dlist check">
              <li>Upgrade a contract. There are no upgradeable proxies.</li>
              <li>Remove or move pool liquidity.</li>
              <li>Mint more of any token, or pause, freeze or blacklist anyone.</li>
              <li>Withdraw from the dividend, X, referral, Arena, burn, PourPredict or Alpha Vault contracts.</li>
              <li>Override PourPredict outcomes off-chain or let an Alpha Vault AI operator withdraw depositor funds.</li>
              <li>Change the 0.40% protocol fee or its split.</li>
              <li>
                Change a token&apos;s fee mode, reward asset or X account after launch (Mode 4 team
                wallets can only change through an executed native CTO after the 48-hour timelock
                with no creator veto).
              </li>
              <li>Raise a token&apos;s swap fee.</li>
              <li>Take back an X account once it&apos;s linked to a wallet.</li>
            </ul>
          </section>
        );

      case 'contracts':
        return (
          <section data-doc-section="contracts">
            <h2>Contracts and addresses</h2>
            {deployedPourContracts.length > 0 ? (
              <>
                <p>
                  Verified Pour protocol contracts on {webConfig.chain.name}. Each address links to
                  the Elysium explorer. The code is open source.
                </p>
                <div className="pour-dtable" data-testid="docs-deployed-contracts">
                  <table>
                    <thead>
                      <tr>
                        <th>Pour contract</th>
                        <th>Address</th>
                      </tr>
                    </thead>
                    <DocsDeployedContractsBody baseEntries={deployedPourContracts} />
                  </table>
                </div>
              </>
            ) : (
              <p>
                Pour&apos;s contract addresses will be listed here after mainnet deployment, each
                linked to its verified source on the Elysium explorer. The code is open source.
              </p>
            )}
            <div className="pour-dtable">
              <table>
                <thead>
                  <tr>
                    <th>Elysium component</th>
                    <th>Address</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Uniswap V4 PoolManager</td>
                    <td className="font-mono">
                      <a
                        href={getExplorerAddressUrl(ELYSIUM_ADDRESSES.PoolManager, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={ELYSIUM_ADDRESSES.PoolManager}
                      >
                        {shortRefAddress(ELYSIUM_ADDRESSES.PoolManager)}
                      </a>
                    </td>
                  </tr>
                  <tr>
                    <td>Uniswap V3 SwapRouter02</td>
                    <td className="font-mono">
                      <a
                        href={getExplorerAddressUrl(ELYSIUM_ADDRESSES.SwapRouter02, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={ELYSIUM_ADDRESSES.SwapRouter02}
                      >
                        {shortRefAddress(ELYSIUM_ADDRESSES.SwapRouter02)}
                      </a>
                    </td>
                  </tr>
                  <tr>
                    <td>WHYPE</td>
                    <td className="font-mono">
                      <a
                        href={getExplorerAddressUrl(ELYSIUM_ADDRESSES.WHYPE, webConfig.chainId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={ELYSIUM_ADDRESSES.WHYPE}
                      >
                        {shortRefAddress(ELYSIUM_ADDRESSES.WHYPE)}
                      </a>
                    </td>
                  </tr>
                  <tr>
                    <td>Migration registry</td>
                    <td className="font-mono">
                      <a
                        href={getExplorerAddressUrl(
                          ELYSIUM_ADDRESSES.MontraProtocolDirectory,
                          webConfig.chainId,
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={ELYSIUM_ADDRESSES.MontraProtocolDirectory}
                      >
                        {shortRefAddress(ELYSIUM_ADDRESSES.MontraProtocolDirectory)}
                      </a>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="pour-dsmall">
              Network: {webConfig.chain.name}, chain ID {webConfig.chainId}.
            </p>
          </section>
        );

      case 'offchain':
        return (
          <section data-doc-section="offchain">
            <h2>If a server goes down</h2>
            <p>
              The site, the live feed and the keeper run on servers. The contracts don&apos;t need
              them to stay safe.
            </p>
            <ul className="pour-dlist">
              <li>Trading, claiming and launching still work directly on-chain.</li>
              <li>Arena settlement is open to anyone.</li>
              <li>
                Dividend conversions wait. After 24 hours the public backup uses a 30-minute TWAP on
                V3 routes. On V4 routes it uses the stocked filler when a fresh rate exists, or swaps
                directly on Uniswap V4 bounded by governance rate collars (or a V3 TWAP when
                configured) and the max impact cap.
              </li>
              <li>First-time X claims wait for the login service. Linked accounts aren&apos;t affected.</li>
              <li>
                PourPredict checkpoint challenges, market finalization and winning claims are all
                permissionless directly on-chain.
              </li>
              <li>
                Alpha Vault depositors can always cancel pending requests or trigger{' '}
                <code>emergencyProRataRedeem()</code> after 48 hours to exit directly on-chain.
              </li>
            </ul>
            <p>The site loads no analytics or tracking scripts.</p>
          </section>
        );

      case 'limits':
        return (
          <section data-doc-section="limits">
            <h2>Known limits</h2>
            <p>Stated plainly so nobody is surprised later.</p>
            <ul className="pour-dlist">
              <li>No external audit has been done yet. The code has unit, invariant and fork tests.</li>
              <li>
                Gold (XAUt0) currently has zero live supply and no active pool on Elysium, so gold
                pairs and gold dividends stay hidden until live supply and pricing exist.
              </li>
              <DocsFillerLimitsItem />
              <li>
                Hookless Uniswap V4 pools have no on-chain TWAP price history. After a 24-hour stall,
                the emergency fallback for V4-routed dividend assets uses HardAssetFiller when
                stocked with a fresh rate; otherwise it swaps directly on Uniswap V4 with a minimum
                output floor set by the max of governance rate collars, a configured V3 TWAP, and the
                impact-discounted V4 spot quote (reverting if no on-chain collar or V3 TWAP exists).
              </li>
              <li>
                Normal conversions take their minimum price from the keeper, inside batch size and
                cooldown limits.
              </li>
              <li>
                Dividend math rolls accumulator division remainders forward into the next 6-hour
                stream, while per-holder floor rounding can leave under 1 wei per holder per
                settlement in the vault so payouts stay solvent.
              </li>
              <li>
                Each pool covers about 142.5x its opening price. Past that, there are no tokens left
                to buy.
              </li>
              <li>Buy back and burn mode needs the keeper to run.</li>
            </ul>
          </section>
        );

      case 'faq':
        return (
          <section data-doc-section="faq">
            <h2>FAQ</h2>
            <details>
              <summary>Does it cost anything to launch?</summary>
              <p>No launch fee. You pay Elysium gas, plus whatever you choose to buy at launch.</p>
            </details>
            <details>
              <summary>Does the creator get free tokens?</summary>
              <p>
                No. All 1,000,000,000 tokens start in the pool. A creator only holds tokens they buy.
              </p>
            </details>
            <details>
              <summary>Can the liquidity be pulled?</summary>
              <p>No. The pool&apos;s liquidity is held by a contract with no way to remove it.</p>
            </details>
            <details>
              <summary>When do I get dividends?</summary>
              <p>
                Each converted batch pays out over 6 hours. You can claim any time, and your share
                follows your balance.
              </p>
            </details>
            <details>
              <summary>Can I trade with HYPE if the token is paired with USDC?</summary>
              <p>Yes. Pour swaps HYPE into USDC for you in the same transaction.</p>
            </details>
            <details>
              <summary>What wallets work?</summary>
              <p>
                Any browser wallet, like MetaMask, Rabby, OKX, Coinbase Wallet or Phantom. On a phone,
                open the site in your wallet app&apos;s browser.
              </p>
            </details>
          </section>
        );

      case 'glossary':
        return (
          <section data-doc-section="glossary">
            <h2>Glossary</h2>
            <dl className="pour-dterms">
              <dt>Pair</dt>
              <dd>The asset a token trades against, like HYPE or a stock.</dd>
              <dt>What&apos;s inside</dt>
              <dd>Where the creator&apos;s share of fees goes.</dd>
              <dt>Keeper</dt>
              <dd>An automated wallet that runs routine jobs inside fixed limits.</dd>
              <dt>Filler</dt>
              <dd>A contract that supplies reward assets that trade thinly on Elysium.</dd>
              <dt>Burn</dt>
              <dd>Sending tokens to an address nobody controls, removing them for good.</dd>
              <dt>Takeover</dt>
              <dd>Taking over an abandoned Pour token on-chain or migrating an existing token to Pour.</dd>
              <dt>PourPredict</dt>
              <dd>Zero-oracle KNTQ prediction markets resolved directly from Uniswap V4 pool ticks.</dd>
              <dt>Alpha Vault</dt>
              <dd>Non-custodial KNTQ copy-trading vault run by a human manager or a scoped AI agent.</dd>
            </dl>
          </section>
        );
    }
  }

  return (
    <div className="pour-dgrid">
      <aside className="pour-dside" aria-label="Docs sections">
        <label className="pour-dsearch block" htmlFor="dq">
          <span className="sr-only">Search the docs</span>
          <input
            id="dq"
            type="search"
            placeholder="Search the docs"
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
        </label>

        <nav className="pour-dnav" id="dnav" aria-label="Documentation navigation">
          {DOC_GROUPS.map((group) => {
            const visibleItems = group.items.filter((item) => visibleSlugs.has(item.slug));
            if (visibleItems.length === 0) return null;
            return (
              <div key={group.title} className="contents">
                <p>{group.title}</p>
                {visibleItems.map((item) => (
                  <Link
                    key={item.slug}
                    href={getDocHref(item.slug)}
                    aria-current={activeSlug === item.slug ? 'page' : undefined}
                    className={activeSlug === item.slug ? 'on' : undefined}
                  >
                    {item.label}
                  </Link>
                ))}
              </div>
            );
          })}

          {visibleSlugs.size === 0 && (
            <span className="pour-dempty" role="status">
              Nothing matches that. Try another word.
            </span>
          )}
        </nav>
      </aside>

      <article className="pour-dbody" id="dbody">
        <header className="pour-dhead">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <path d={CAT_BODY_PATH} fill="#F0A81C" />
            <g stroke="#12100E" strokeWidth="5.5" fill="none" strokeLinecap="round">
              <path d="M29 57 Q36 48.5 43 57" />
              <path d="M57 57 Q64 48.5 71 57" />
            </g>
            <path d="M45.5 66 H54.5 L50 71.5 Z" fill="#12100E" />
          </svg>
          <div>
            <h1>How Pour works</h1>
            <p>
              Everything about launching, trading and getting paid on Pour, and exactly who can
              change what. If a rule is fixed in the contracts, it says so.
            </p>
          </div>
        </header>

        {renderSection(activeSlug)}

        {(prevSection || nextSection) && (
          <nav
            aria-label="Section pagination"
            className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-6 text-sm font-semibold"
          >
            {prevSection ? (
              <Link href={getDocHref(prevSection.slug)} className="pour-btn pour-btn-sm">
                &larr; {prevSection.label}
              </Link>
            ) : (
              <span />
            )}
            {nextSection ? (
              <Link href={getDocHref(nextSection.slug)} className="pour-btn pour-btn-sm">
                {nextSection.label} &rarr;
              </Link>
            ) : null}
          </nav>
        )}

        <footer className="pour-dfoot">
          <span>
            Something unclear?{' '}
            <a
              href="https://x.com/pourmarketsxyz"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[var(--ink)]"
            >
              Ask on X.
            </a>
          </span>
          <Link className="pour-btn pour-btn-sm" href="/launch">
            Launch a token
          </Link>
        </footer>
      </article>
    </div>
  );
}
