import type { MetadataRoute } from 'next';
import { getWebConfig } from '@/lib/config';
import { ALL_DOC_SECTIONS, getDocHref } from '@/lib/docs';

const PUBLIC_ROUTES = [
  '/',
  '/markets',
  '/swap',
  '/launch',
  '/arena',
  '/vaults',
  '/fees',
  '/claim',
  '/cto',
  '/docs',
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = getWebConfig().siteUrl;

  const coreEntries: MetadataRoute.Sitemap = PUBLIC_ROUTES.map((route) => ({
    url: `${baseUrl}${route === '/' ? '' : route}`,
    changeFrequency:
      route === '/' || route === '/markets' || route === '/arena' || route === '/vaults'
        ? 'hourly'
        : 'daily',
    priority:
      route === '/'
        ? 1
        : route === '/markets' || route === '/launch' || route === '/vaults'
          ? 0.9
          : 0.7,
  }));

  const docEntries: MetadataRoute.Sitemap = ALL_DOC_SECTIONS.map((section) => ({
    url: `${baseUrl}${getDocHref(section.slug)}`,
    changeFrequency: 'daily',
    priority: 0.7,
  }));

  return [...coreEntries, ...docEntries];
}
