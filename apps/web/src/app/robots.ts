import type { MetadataRoute } from 'next';
import { getWebConfig } from '@/lib/config';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getWebConfig().siteUrl;
  return {
    rules: {
      userAgent: '*',
      allow: '/',
    },
    sitemap: `${baseUrl}/sitemap.xml`,
    host: baseUrl,
  };
}
