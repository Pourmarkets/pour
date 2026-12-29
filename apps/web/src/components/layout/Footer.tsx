import Link from 'next/link';

const CAT_BODY_PATH =
  'M50 90 C29 90 14 78 14 59 C14 51 16 45 19 40 L22 9 L45 27 C47 26.6 48.5 26.5 50 26.5 C51.5 26.5 53 26.6 55 27 L78 9 L81 40 C84 45 86 51 86 59 C86 78 71 90 50 90 Z';

export interface FooterProps {
  readonly className?: string;
}

/** Espresso footer with wide variable display line, sleeping cat emblem, and core links. */
export function Footer({ className = '' }: FooterProps) {
  return (
    <footer data-tone="esp" className={`pour-footer ${className}`.trim()}>
      <div className="pour-footer-wrap">
        <p className="pour-footer-big">
          Launch it.
          <br />
          Let it purr.
        </p>

        <div className="pour-footer-row">
          <svg
            width="90"
            height="90"
            viewBox="0 0 100 100"
            className="w-[90px] shrink-0"
            role="img"
            aria-label="Pour sleeping cat"
          >
            <path d={CAT_BODY_PATH} fill="#F5F2EB" />
            <g stroke="#12100E" strokeWidth="5" strokeLinecap="round">
              <path d="M30 57 H42" />
              <path d="M58 57 H70" />
            </g>
            <path d="M45.5 66 H54.5 L50 71.5 Z" fill="#12100E" />
            <path
              d="M86 6 H95 L86 15 H95"
              fill="none"
              stroke="#F0A81C"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>

          <nav aria-label="Footer">
            <Link href="/markets">Markets</Link>
            <Link href="/swap">Swap</Link>
            <Link href="/launch">Launch</Link>
            <Link href="/arena">Arena</Link>
            <Link href="/docs">Docs</Link>
            <a href="https://x.com/pourmarketsxyz" target="_blank" rel="noopener noreferrer">
              X
            </a>
          </nav>

          <span>pourmarkets.xyz · Built on Elysium</span>
        </div>
      </div>
    </footer>
  );
}
