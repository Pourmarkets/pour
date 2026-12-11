import type { MetadataRoute } from 'next';
import { getWebConfig } from '@/lib/config';

const PUBLIC_ROUTES = ['/', '/launch', '/arena', '/claim', '/cto', '/portfolio', '/docs'] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = getWebConfig().siteUrl;
  return PUBLIC_ROUTES.map((route) => ({
    url: `${baseUrl}${route === '/' ? '' : route}`,
    changeFrequency: route === '/' || route === '/arena' ? 'hourly' : 'daily',
    priority: route === '/' ? 1 : route === '/launch' ? 0.9 : 0.7,
  }));
}
