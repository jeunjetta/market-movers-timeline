import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  SITE_CANONICAL_URL,
  SITE_DESCRIPTION,
  SITE_IMAGE_ALT,
  SITE_IMAGE_HEIGHT,
  SITE_IMAGE_URL,
  SITE_IMAGE_WIDTH,
  SITE_TITLE,
  buildJsonLd,
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  httpsRedirectTarget,
  publicSeoDocument,
} from '../src/lib/site-seo.js';

const root = path.resolve(import.meta.dirname, '..');

describe('public SEO documents', () => {
  it('points robots.txt at the sitemap and lists only the canonical home page', () => {
    const robots = buildRobotsTxt();
    assert.match(robots, /Sitemap: https:\/\/marketmoverstimeline\.com\/sitemap\.xml/);
    const sitemap = buildSitemapXml();
    assert.match(sitemap, /<loc>https:\/\/marketmoverstimeline\.com\/<\/loc>/);
    assert.equal(sitemap.includes('/api/'), false);
    assert.equal(sitemap.includes('assets/'), false);
    assert.equal(publicSeoDocument('/robots.txt')?.contentType, 'text/plain; charset=utf-8');
    assert.equal(publicSeoDocument('/sitemap.xml')?.body, sitemap);
    assert.equal(publicSeoDocument('/llms.txt')?.body, buildLlmsTxt());
    assert.equal(publicSeoDocument('/api/market/graph'), null);
    assert.match(buildLlmsTxt(), new RegExp(SITE_CANONICAL_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(/holding|trade|karin/i.test(buildLlmsTxt()), false);
  });

  it('describes the site with WebSite and Dataset JSON-LD', () => {
    const graph = buildJsonLd()['@graph'] as Array<Record<string, unknown>>;
    assert.equal(graph[0]?.['@type'], 'WebSite');
    assert.equal(graph[0]?.url, SITE_CANONICAL_URL);
    assert.equal(graph[1]?.['@type'], 'Dataset');
    assert.equal(graph[1]?.isAccessibleForFree, true);
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.equal(html.includes(`<title>${SITE_TITLE}</title>`), true);
    assert.equal(html.includes(`content="${SITE_DESCRIPTION}"`), true);
    assert.match(html, /<link rel="canonical" href="https:\/\/marketmoverstimeline\.com\/"\s*\/>/);
    assert.match(html, new RegExp(`property="og:image" content="${SITE_IMAGE_URL}"`));
    assert.match(html, new RegExp(`property="og:image:width" content="${SITE_IMAGE_WIDTH}"`));
    assert.match(html, new RegExp(`property="og:image:height" content="${SITE_IMAGE_HEIGHT}"`));
    assert.match(html, new RegExp(`name="twitter:image" content="${SITE_IMAGE_URL}"`));
    assert.match(html, new RegExp(`property="og:image:alt" content="${SITE_IMAGE_ALT}"`));
    const png = fs.readFileSync(path.join(root, 'public', 'og.png'));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), SITE_IMAGE_WIDTH);
    assert.equal(png.readUInt32BE(20), SITE_IMAGE_HEIGHT);
    assert.match(html, /name="twitter:card" content="summary_large_image"/);
    assert.match(html, /property="og:url" content="https:\/\/marketmoverstimeline\.com\/"/);
    const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(ld);
    assert.deepEqual(JSON.parse(ld[1]!), buildJsonLd());
    const svg = fs.readFileSync(path.join(root, 'public', 'og.svg'), 'utf8');
    const hexes = svg.match(/#[0-9A-Fa-f]{6}/g) ?? [];
    assert.deepEqual(
      [...new Set(hexes)],
      ['#F8FAFC', '#0F766E', '#142130', '#2546A6', '#526478']
    );
  });

  it('sends public HTTP hosts to HTTPS and leaves local traffic alone', () => {
    assert.equal(
      httpsRedirectTarget({
        forwardedProto: 'http',
        host: 'marketmoverstimeline.com',
        url: '/',
      }),
      'https://marketmoverstimeline.com/'
    );
    assert.equal(
      httpsRedirectTarget({
        forwardedProto: 'HTTP, https',
        host: 'WWW.MarketMoversTimeline.com:80',
        url: '/sitemap.xml',
      }),
      'https://www.marketmoverstimeline.com/sitemap.xml'
    );
    assert.equal(
      httpsRedirectTarget({
        forwardedProto: 'http',
        host: 'marketmoverstimeline.ai.studio',
        url: '/llms.txt',
      }),
      null
    );
    assert.equal(
      httpsRedirectTarget({
        forwardedProto: 'http',
        host: 'marketmoverstimeline.com',
        url: 'llms.txt',
      }),
      'https://marketmoverstimeline.com/llms.txt'
    );
    assert.equal(httpsRedirectTarget({ forwardedProto: 'https', host: 'marketmoverstimeline.com', url: '/' }), null);
    assert.equal(httpsRedirectTarget({ forwardedProto: null, host: 'marketmoverstimeline.com', url: '/' }), null);
    assert.equal(httpsRedirectTarget({ forwardedProto: 'http', host: 'localhost:3000', url: '/' }), null);
    assert.equal(httpsRedirectTarget({ forwardedProto: 'http', host: '127.0.0.1', url: '/' }), null);
    assert.equal(httpsRedirectTarget({ forwardedProto: 'http', host: '', url: '/' }), null);
    assert.equal(
      httpsRedirectTarget({ forwardedProto: 'http', host: 'marketmoverstimeline.com', url: '   ' }),
      'https://marketmoverstimeline.com/'
    );
  });
});
