import Link from 'next/link';
import { PourMark } from '@/components/brand/PourMark';

export interface OpeningSoonGateProps {
  readonly section?: string;
  readonly description?: string;
}

/** Pre-launch placeholder rendered on interactive app routes while NEXT_PUBLIC_APP_LIVE is false. */
export function OpeningSoonGate({
  section = 'Elysium launchpad',
  description = 'Launching, trading, and wallet actions open once contracts go live on Elysium. Read the docs or follow along from home.',
}: OpeningSoonGateProps) {
  return (
    <div className="pour-page flex items-center justify-center" data-tone="paper">
      <div className="mx-auto w-full max-w-[680px] px-6">
        <section
          aria-label="Opening soon"
          data-testid="opening-soon-gate"
          className="pour-card-lg px-6 py-14 text-center sm:px-12"
        >
          <PourMark
            size={88}
            expression="sleep"
            title="The Pour cat, sleeping"
            className="mx-auto mb-5"
          />
          <p className="font-mono text-xs font-semibold tracking-[0.08em] text-[var(--ink2)] uppercase">
            {section}
          </p>

          <h1
            className="mt-3 font-display text-[clamp(38px,5.6vw,64px)] leading-[0.95] text-[var(--ink)]"
            style={{ fontVariationSettings: "'wdth' 80" }}
          >
            Opening soon.
          </h1>

          <p className="mx-auto mt-4 max-w-md text-base leading-relaxed text-[var(--ink2)]">
            {description}
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link href="/" className="pour-btn pour-btn-solid">
              Back home
            </Link>
            <Link href="/docs" className="pour-btn">
              Read the docs
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
