# POUR Token, Pair & Social Metadata Submission Guide

Reference checklist for registering POUR ecosystem tokens, Uniswap V4 pools, and social link previews across **DEX Screener**, **GeckoTerminal**, **GMGN**, and **X (Twitter) Cards**.

---

## 1. Canonical Chain & Protocol Identifiers

| Parameter | Value |
| --- | --- |
| Network Name | Kinetiq Elysium |
| Chain ID | `99901` (`0x1863d`) |
| Native Currency | `HYPE` (18 decimals, zero-address sentinel `0x0000000000000000000000000000000000000000`) |
| Wrapped Native Currency (`WHYPE`) | `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` |
| Block Explorer | `https://elysium.kinetiq.xyz` |
| DEX Protocol | Uniswap V4 (`PoolManager` at `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1`) |
| Canonical `PoolKey` Parameters | `fee = 0` (dynamic hook fees via `beforeSwapReturnDelta` / `afterSwapReturnDelta`), `tickSpacing = 200` |
| Token Fixed Supply | `1,000,000,000` (`18` decimals, immutable, minted into permanent single-sided V4 LP) |
| Vanity Token Address Suffix | `0x...901d` |
| Official `$POUR` Pair & Dividend Asset | `KNTQ` (`0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0`, `18` decimals) |

---

## 2. Canonical Token Icon & Endpoint Specification

POUR token metadata is anchored in PostgreSQL (`services/api`) and served over hardened binary routes with immutable cache busting:

- **Icon Upload (`PUT /v1/tokens/:addr/image`):**
  - Creator signs an EIP-191 timestamped upload authorization (`x-pour-signature`, `x-pour-timestamp`).
  - Accepted MIME types enforced by magic-byte inspection: `image/png`, `image/jpeg`, `image/webp`. Inline SVG or `data:` URI payloads are strictly rejected (`services/api/src/images.ts`).
- **Icon Delivery (`GET /v1/tokens/:addr/image?v=<sha256_prefix_12>`):**
  - Returns `ETag: "<sha256>"`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`.
  - When queried with the active `?v=<sha256_prefix_12>` tag, sets `Cache-Control: public, max-age=31536000, immutable`.
- **Canonical Metadata JSON (`GET /v1/tokens/:addr`):**
  - Returns `token` summary (`address`, `poolId`, `name`, `symbol`, `quoteAsset`, `vaultMode`, `dividendRewardAsset`, `xHandle`, `ctoOriginAddress`, `imageUrl`, `priceUsd`, `marketCapUsd`, `volume24hUsd`), `recentSwaps`, and `recentConversions`.

### Quote Asset Decimal Reference (Do Not Hardcode `18`)
When verifying external explorer or screener price/liquidity indexing on non-HYPE pools, confirm quote token decimals match chain state:

| Quote Asset | Contract Address | Decimals |
| --- | --- | --- |
| `HYPE` (Native) | `0x0000000000000000000000000000000000000000` | `18` |
| `KNTQ` | `0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0` | `18` |
| `USDC` | `0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65` | `6` |
| `kHYPE` | `0x248888D396A546A69A188f3Deb476964e581E9d0` | `18` |
| `UBTC` | `0xE9C29585EAe4B9a55b02a9605AEa892B40d972E8` | `8` |
| `wNVDAx` | `0x11265018bF2d5a99fb71EFaE73aD670203C1dF44` | `18` |
| `EQSPCX` | `0x8264c91CedFE6CC078116083d5a3e198c16B1898` | `8` |
| `wSPYx` | `0x437c847644ff22Cbcf0eA56896aA25504Aad93b4` | `18` |
| `EQTSLA` | `0x7559191F12413d122493Fe43dE6d0B4544C6579F` | `8` |
| `wQQQx` | `0x9039Ebd84eE2a0e198EB265E692390762995872C` | `18` |

---

## 3. External Screener & Aggregator Submissions

### DEX Screener
1. Confirm Blockscout displays **`Exact match`** verification for `MemeToken`, `LaunchFactory`, and `LaunchHook`.
2. Verify the Uniswap V4 `PoolId` (returned in `TokenLaunched` event and `GET /v1/tokens/:addr`) shows indexed swap history on Elysium (`99901`).
3. Submit Enhanced Token Info package:
   - **Chain:** `elysium` (Chain ID `99901`)
   - **Token Address:** `0x...901d`
   - **Pair / Pool ID:** 32-byte `poolId`
   - **Logo URL:** `https://api.pourmarkets.xyz/v1/tokens/<address>/image?v=<tag>` (square 1:1 PNG/WebP, >= 512x512 recommended)
   - **Website:** `https://pourmarkets.xyz/token/<address>`
   - **Social Links:** Verified X handle URL (`https://x.com/<handle>` when `xHandle` is configured)

### GeckoTerminal (CoinGecko On-Chain)
1. Request Elysium Uniswap V4 factory/hook indexing for `PoolManager` (`0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1`) paired with `LaunchHook`.
2. Submit pool & token metadata update with:
   - Verified contract addresses (`PoolManager`, `LaunchHook`, `LaunchFactory`, `MemeToken` implementation).
   - Direct PNG/JPEG/WebP logo link from `/v1/tokens/:addr/image?v=<tag>` (non-redirecting `200 OK`, no `data:` URI).
   - Project page `https://pourmarkets.xyz/token/<address>` and verified X profile if bound in `SocialFeeVault`.

### GMGN
1. Provide Kinetiq Elysium (`99901`) `PoolManager` + `LaunchFactory` + `LaunchHook` ABI & Topic0 signature specs (`TokenLaunched`, `SwapFeeRouted`, and Uniswap V4 `Swap`).
2. Confirm GMGN security scanner recognizes Pour's immutable launchpad pattern:
   - `MemeToken` EIP-1167 clones have zero owner, zero mint, zero pause, zero blacklist, and `0%` transfer tax.
   - `LaunchHook` is non-upgradeable, holds permanently locked LP with zero removal function, and enforces dynamic swap fees (`1%` / `2%` / `3%` / `5%` plus optional 15-minute Anti-Sniper decay on buys) with `poolKey.fee == 0` and `tickSpacing == 200`.
   - Exact decimal scaling across `6`, `8`, and `18` decimal quote pools.
3. Submit verified token page (`https://pourmarkets.xyz/token/<address>`), logo asset (`/v1/tokens/:addr/image?v=<tag>`), and X social link.

---

## 4. OpenGraph & X (Twitter) Card Verification (`?v=1`)

`apps/web` defines canonical OpenGraph and X Card tags in `apps/web/src/app/layout.tsx` (`metadataBase`, `twitter.card = "summary_large_image"`) and per-token dynamic titles/descriptions in `apps/web/src/app/token/[address]/page.tsx`.

Before public launch campaigns, verify every primary share URL with a clean `?v=1` cache-busting parameter in social debuggers:

- **Home:** `https://pourmarkets.xyz/?v=1`
- **Markets:** `https://pourmarkets.xyz/markets?v=1`
- **Launch Wizard:** `https://pourmarkets.xyz/launch?v=1`
- **Daily Arena & Token Battles:** `https://pourmarkets.xyz/arena?v=1`
- **KNTQ Alpha Vaults (`Humans vs AI`):** `https://pourmarkets.xyz/vaults?v=1`
- **Claim Vaults:** `https://pourmarkets.xyz/claim?v=1`
- **CTO & Migrations:** `https://pourmarkets.xyz/cto?v=1`
- **Public Roadmap:** `https://pourmarkets.xyz/docs/roadmap?v=1`
- **Showcase Token:** `https://pourmarkets.xyz/token/0x...901d?v=1`

### Verification Checklist
- [x] `NEXT_PUBLIC_SITE_URL` matches the canonical production origin (`https://pourmarkets.xyz`) so `metadataBase` resolves absolute URLs cleanly.
- [x] `og:title`, `og:description`, and `twitter:card` (`summary_large_image`) render in raw SSR HTML (`curl -s https://pourmarkets.xyz/?v=1`).
- [x] Token avatar routes return `HTTP 200`, valid binary `Content-Type` (`image/png`, `image/jpeg`, or `image/webp`), and immutable cache headers when `?v=<tag>` is attached.
- [x] Zero `data:image/*` base64 strings appear anywhere in SSR HTML or OpenGraph metadata tags.
- [ ] If preview metadata changes post-launch (e.g. for `$POUR` TGE), bump the query version (`?v=1` -> `?v=2`) when re-scraping X Card / Telegram / Discord preview caches.
