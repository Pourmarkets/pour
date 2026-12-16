import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { ImageResponse } = require('next/dist/compiled/@vercel/og/index.node.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const brandDir = path.join(webRoot, 'public', 'brand');
const outPath = path.join(brandDir, 'pour-og-1200x630.png');

const WIDTH = 1200;
const HEIGHT = 630;
const MAX_BYTES = 300 * 1024;

function loadSvgDataUri(filename) {
  const svg = fs.readFileSync(path.join(brandDir, filename));
  return `data:image/svg+xml;base64,${svg.toString('base64')}`;
}

function loadFont(specifier) {
  return fs.readFileSync(require.resolve(specifier));
}

function buildWaveBackdropUri() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="170" viewBox="0 0 1200 170" preserveAspectRatio="none">
  <defs>
    <linearGradient id="w1" x1="0" y1="0" x2="1" y2="0.6">
      <stop offset="0%" stop-color="#EAB308" stop-opacity="0.22"/>
      <stop offset="55%" stop-color="#D99116" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#EA7317" stop-opacity="0.22"/>
    </linearGradient>
    <linearGradient id="w2" x1="0" y1="0" x2="1" y2="0.4">
      <stop offset="0%" stop-color="#EA7317" stop-opacity="0.72"/>
      <stop offset="50%" stop-color="#D99116" stop-opacity="0.82"/>
      <stop offset="100%" stop-color="#EAB308" stop-opacity="0.88"/>
    </linearGradient>
    <linearGradient id="w3" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#EA7317"/>
      <stop offset="55%" stop-color="#D99116"/>
      <stop offset="100%" stop-color="#EAB308"/>
    </linearGradient>
  </defs>
  <path d="M0 92 C210 44, 420 122, 660 88 C890 54, 1050 96, 1200 72 L1200 170 L0 170 Z" fill="url(#w1)"/>
  <path d="M0 116 C260 86, 480 142, 760 112 C960 90, 1090 124, 1200 104 L1200 170 L0 170 Z" fill="url(#w2)"/>
  <path d="M0 140 C240 124, 520 158, 820 136 C1000 122, 1110 144, 1200 132 L1200 170 L0 170 Z" fill="url(#w3)"/>
</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function el(type, props, ...children) {
  const flat = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  return {
    type,
    props: {
      ...props,
      children: flat.length === 0 ? undefined : flat.length === 1 ? flat[0] : flat,
    },
  };
}

async function main() {
  const anybodyBlack = loadFont('@fontsource/anybody/files/anybody-latin-900-normal.woff');
  const instrumentMedium = loadFont('@fontsource/instrument-sans/files/instrument-sans-latin-500-normal.woff');
  const jetbrainsMedium = loadFont('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff');

  const mascotUri = loadSvgDataUri('pour-mark-molten.svg');
  const lockupUri = loadSvgDataUri('pour-lockup-light.svg');
  const waveUri = buildWaveBackdropUri();

  // All typography and the mascot stay strictly inside the center 1000x500 safe area (x: 100..1100, y: 65..565).
  const tree = el(
    'div',
    {
      style: {
        width: `${WIDTH}px`,
        height: `${HEIGHT}px`,
        display: 'flex',
        position: 'relative',
        overflow: 'hidden',
        backgroundColor: '#FAF7F2',
        backgroundImage:
          'radial-gradient(circle at 82% 46%, rgba(234, 179, 8, 0.22) 0%, rgba(217, 145, 22, 0.08) 38%, rgba(250, 247, 242, 0) 68%)',
      },
    },
    // Top molten bar framing the card cleanly on light timelines
    el('div', {
      style: {
        position: 'absolute',
        top: '0px',
        left: '0px',
        width: `${WIDTH}px`,
        height: '8px',
        backgroundImage: 'linear-gradient(90deg, #EA7317 0%, #D99116 55%, #EAB308 100%)',
      },
    }),
    // Molten wave motif along bottom edge outside the text safe zone
    el('img', {
      src: waveUri,
      width: WIDTH,
      height: 170,
      style: {
        position: 'absolute',
        bottom: '0px',
        left: '0px',
        width: `${WIDTH}px`,
        height: '170px',
      },
    }),
    // Safe-area container: 1000x480 centered inside 1200x630 (x: 100..1100, y: 65..545)
    el(
      'div',
      {
        style: {
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          width: '1000px',
          height: '480px',
          marginTop: '65px',
          marginLeft: '100px',
        },
      },
      // Top row: brand lockup (left) + pourmarkets.xyz (right corner)
      el(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
          },
        },
        el('img', {
          src: lockupUri,
          width: 162,
          height: 48,
          style: { width: '162px', height: '48px' },
        }),
        el(
          'div',
          {
            style: {
              display: 'flex',
              fontFamily: 'JetBrains Mono',
              fontWeight: 500,
              fontSize: '21px',
              letterSpacing: '0.02em',
              color: '#574E42',
            },
          },
          'pourmarkets.xyz',
        ),
      ),
      // Main hero row: headline + subtitle (left) and Pour content mascot (right)
      el(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
            marginBottom: '44px',
          },
        },
        // Left copy column
        el(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              width: '656px',
            },
          },
          el(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                fontFamily: 'Anybody',
                fontWeight: 900,
                fontSize: '66px',
                lineHeight: 0.98,
                letterSpacing: '-0.02em',
                color: '#12100E',
              },
            },
            el('span', {}, 'Memes with'),
            el('span', {}, 'something real'),
            el('span', {}, 'inside.'),
          ),
          el(
            'div',
            {
              style: {
                display: 'flex',
                marginTop: '26px',
                fontFamily: 'Instrument Sans',
                fontWeight: 500,
                fontSize: '25px',
                lineHeight: 1.35,
                color: '#574E42',
                whiteSpace: 'nowrap',
              },
            },
            'Launch on Elysium. Holders earn bitcoin or stocks.',
          ),
        ),
        // Right mascot frame
        el(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '296px',
              height: '296px',
              borderRadius: '64px',
              backgroundColor: '#F6EEDD',
              border: '3px solid rgba(217, 145, 22, 0.28)',
              boxShadow: '0 24px 54px -22px rgba(201, 130, 18, 0.34)',
            },
          },
          el('img', {
            src: mascotUri,
            width: 228,
            height: 228,
            style: { width: '228px', height: '228px' },
          }),
        ),
      ),
    ),
  );

  const response = new ImageResponse(tree, {
    width: WIDTH,
    height: HEIGHT,
    fonts: [
      { name: 'Anybody', data: anybodyBlack, weight: 900, style: 'normal' },
      { name: 'Instrument Sans', data: instrumentMedium, weight: 500, style: 'normal' },
      { name: 'JetBrains Mono', data: jetbrainsMedium, weight: 500, style: 'normal' },
    ],
  });

  const png = Buffer.from(await response.arrayBuffer());

  // Assert exact PNG signature, 1200x630 IHDR dimensions, and < 300 KB size budget.
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!png.subarray(0, 8).equals(pngSig)) {
    throw new Error('Generated buffer is not a valid PNG');
  }
  const actualW = png.readUInt32BE(16);
  const actualH = png.readUInt32BE(20);
  if (actualW !== WIDTH || actualH !== HEIGHT) {
    throw new Error(`Expected ${WIDTH}x${HEIGHT} PNG, got ${actualW}x${actualH}`);
  }
  if (png.length >= MAX_BYTES) {
    throw new Error(`Generated PNG (${png.length} bytes) exceeds 300 KB limit`);
  }

  fs.writeFileSync(outPath, png);
  console.log(
    `Generated ${path.relative(webRoot, outPath)} (${actualW}x${actualH}, ${(png.length / 1024).toFixed(1)} KB)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
