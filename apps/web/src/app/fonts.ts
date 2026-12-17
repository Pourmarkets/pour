import localFont from 'next/font/local';

export const anybody = localFont({
  src: './fonts/anybody-latin-standard-normal.woff2',
  weight: '300 900',
  display: 'optional',
  preload: true,
  adjustFontFallback: 'Arial',
  variable: '--font-display',
  declarations: [{ prop: 'font-stretch', value: '50% 150%' }],
});

export const instrumentSans = localFont({
  src: './fonts/instrument-sans-latin-standard-normal.woff2',
  weight: '400 700',
  display: 'optional',
  preload: true,
  adjustFontFallback: 'Arial',
  variable: '--font-sans',
  declarations: [{ prop: 'font-stretch', value: '75% 100%' }],
});

export const jetbrains = localFont({
  src: './fonts/jetbrains-mono-latin-wght-normal.woff2',
  weight: '400 700',
  display: 'optional',
  preload: true,
  variable: '--font-mono',
});
