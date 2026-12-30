/**
 * Public SEO documents for the one indexed home page.
 * Copy stays on public market data. No personal notes, trades, or holdings.
 */

export const SITE_ORIGIN = 'https://marketmoverstimeline.com';
export const SITE_CANONICAL_URL = `${SITE_ORIGIN}/`;
export const SITE_NAME = 'MarketMoversTimeline';
export const SITE_TITLE = 'MarketMoversTimeline — Coinbase BTC/USD market timeline';
export const SITE_DESCRIPTION =
  'Public timeline of market-moving events plotted on the Coinbase BTC/USD price, with a causal knowledge graph. Event times are shown in US Eastern (ET).';
export const SITE_IMAGE_PATH = '/og.png';
export const SITE_IMAGE_URL = `${SITE_ORIGIN}${SITE_IMAGE_PATH}`;
export const SITE_IMAGE_ALT = 'MarketMoversTimeline, a Coinbase BTC/USD market timeline';
export const SITE_IMAGE_WIDTH = 1200;
export const SITE_IMAGE_HEIGHT = 630;

/** Origin cache policy for robots, sitemap, llms.txt, and the share image. */
export const SEO_CACHE_CONTROL = 'public, max-age=3600';

export const PUBLIC_SEO_PATHS = ['/robots.txt', '/sitemap.xml', '/llms.txt', SITE_IMAGE_PATH] as const;

const SITEMAP_LASTMOD = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/;

export function isPublicSeoPath(pathname: string): boolean {
  return (PUBLIC_SEO_PATHS as readonly string[]).includes(pathname);
}

export function isSeoReadMethod(method: string | undefined): boolean {
  const normalized = (method ?? 'GET').toUpperCase();
  return normalized === 'GET' || normalized === 'HEAD';
}

export function seoCacheHeaders(contentType: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'Cache-Control': SEO_CACHE_CONTROL,
    // Google frontends rewrite Cache-Control to private when they set GAESA.
    // CDN headers keep the public policy visible to Cloudflare.
    'CDN-Cache-Control': SEO_CACHE_CONTROL,
    'Cloudflare-CDN-Cache-Control': SEO_CACHE_CONTROL,
  };
}

export function buildRobotsTxt(): string {
  return `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`;
}

export function buildSitemapXml(lastmod?: string | null): string {
  const lastmodTag =
    lastmod && SITEMAP_LASTMOD.test(lastmod) ? `\n    <lastmod>${lastmod}</lastmod>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${SITE_CANONICAL_URL}</loc>${lastmodTag}\n  </url>\n</urlset>\n`;
}

export function buildLlmsTxt(): string {
  return [
    `# ${SITE_NAME}`,
    '',
    '> Public Coinbase BTC/USD market timeline and causal knowledge graph.',
    '',
    'Event times are shown in US Eastern (ET). Prices are Coinbase BTC/USD candles. The page shows public market events only.',
    '',
    '## Canonical page',
    `- ${SITE_CANONICAL_URL}`,
    '',
  ].join('\n');
}

export function buildJsonLd(): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${SITE_ORIGIN}/#website`,
        name: SITE_NAME,
        url: SITE_CANONICAL_URL,
        description: SITE_DESCRIPTION,
      },
      {
        '@type': 'Dataset',
        '@id': `${SITE_ORIGIN}/#dataset`,
        name: 'Coinbase BTC/USD market timeline',
        description:
          'Public market events compared with Coinbase BTC/USD prices. Times are shown in US Eastern (ET).',
        url: SITE_CANONICAL_URL,
        isAccessibleForFree: true,
        creator: {
          '@type': 'Organization',
          name: SITE_NAME,
          url: SITE_CANONICAL_URL,
        },
      },
    ],
  };
}

export interface SeoDocument {
  contentType: string;
  body: string;
}

/** Bodies for the public crawler files. Other paths stay with the app. */
export function publicSeoDocument(pathname: string, lastmod?: string | null): SeoDocument | null {
  if (pathname === '/robots.txt') {
    return { contentType: 'text/plain; charset=utf-8', body: buildRobotsTxt() };
  }
  if (pathname === '/sitemap.xml') {
    return { contentType: 'application/xml; charset=utf-8', body: buildSitemapXml(lastmod) };
  }
  if (pathname === '/llms.txt') {
    return { contentType: 'text/plain; charset=utf-8', body: buildLlmsTxt() };
  }
  return null;
}
