import localFont from 'next/font/local';

export const bricolage = localFont({
  src: './fonts/bricolage-grotesque-latin-wght-normal.woff2',
  weight: '400 800',
  display: 'swap',
  variable: '--font-display',
});

export const jakarta = localFont({
  src: './fonts/plus-jakarta-sans-latin-wght-normal.woff2',
  weight: '400 700',
  display: 'swap',
  variable: '--font-sans',
});

export const jetbrains = localFont({
  src: './fonts/jetbrains-mono-latin-wght-normal.woff2',
  weight: '400 700',
  display: 'swap',
  variable: '--font-mono',
});
