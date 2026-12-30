import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  SITE_CANONICAL_URL,
  SITE_DESCRIPTION,
  SITE_IMAGE_ALT,
  SITE_IMAGE_HEIGHT,
  SITE_IMAGE_URL,
  SITE_IMAGE_WIDTH,
  SITE_TITLE,
  SEO_CACHE_CONTROL,
  buildJsonLd,
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  isPublicSeoPath,
  isSeoReadMethod,
  publicSeoDocument,
  seoCacheHeaders,
} from '../src/lib/site-seo.js';
import {
  handlePublicSeoRequest,
  latestPublicLastmod,
  resolveOgImagePath,
} from '../server/seo-routes.js';

const root = path.resolve(import.meta.dirname, '..');

describe('public SEO documents', () => {
  it('points robots.txt at the sitemap, disallows /api/, and lists only the canonical home page', () => {
    const robots = buildRobotsTxt();
    assert.match(robots, /Sitemap: https:\/\/marketmoverstimeline\.com\/sitemap\.xml/);
    assert.match(robots, /Disallow: \/api\//);
    const sitemap = buildSitemapXml('2026-12-22T17:00:00.000Z');
    assert.match(sitemap, /<loc>https:\/\/marketmoverstimeline\.com\/<\/loc>/);
    assert.match(sitemap, /<lastmod>2026-12-22T17:00:00\.000Z<\/lastmod>/);
    assert.equal(sitemap.includes('/api/'), false);
    assert.equal(sitemap.includes('assets/'), false);
    assert.equal(sitemap.includes('?event='), false);
    assert.equal(buildSitemapXml('not-a-date').includes('<lastmod>'), false);
    assert.equal(buildSitemapXml(null).includes('<lastmod>'), false);
    assert.equal(publicSeoDocument('/robots.txt')?.contentType, 'text/plain; charset=utf-8');
    assert.equal(publicSeoDocument('/sitemap.xml', '2026-12-22')?.body, buildSitemapXml('2026-12-22'));
    assert.equal(publicSeoDocument('/llms.txt')?.body, buildLlmsTxt());
    assert.equal(publicSeoDocument('/api/market/graph'), null);
    assert.equal(publicSeoDocument('/og.png'), null);
    assert.equal(isPublicSeoPath('/og.png'), true);
    assert.equal(isPublicSeoPath('/'), false);
    assert.equal(isSeoReadMethod('GET'), true);
    assert.equal(isSeoReadMethod('HEAD'), true);
    assert.equal(isSeoReadMethod(undefined), true);
    assert.equal(isSeoReadMethod('POST'), false);
    assert.equal(seoCacheHeaders('text/plain')['Cache-Control'], SEO_CACHE_CONTROL);
    assert.match(SEO_CACHE_CONTROL, /^public,/);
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
    assert.match(html, new RegExp(`name="twitter:image:alt" content="${SITE_IMAGE_ALT}"`));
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
      ['#1E242C', '#2546A6', '#F3F6FA', '#B9CBF8', '#C5D0DC']
    );
  });
});

describe('public SEO HTTP routes', () => {
  let server: http.Server;
  let base = '';
  const imagePath = path.join(root, 'public', 'og.png');

  before(async () => {
    server = http.createServer((req, res) => {
      void handlePublicSeoRequest(req, res, {
        imagePath,
        readLastmod: async () =>
          latestPublicLastmod([
            { created_at: new Date('2026-12-01T00:00:00.000Z'), updated_at: null },
            {
              created_at: new Date('2026-12-02T00:00:00.000Z'),
              updated_at: new Date('2026-12-22T17:00:00.000Z'),
            },
            { created_at: new Date('invalid'), updated_at: null },
          ]),
      }).then((handled) => {
        if (!handled) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    base = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('serves XML sitemap with lastmod, robots Disallow, and public cache headers', async () => {
    const sitemap = await fetch(`${base}/sitemap.xml`);
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get('content-type') ?? '', /application\/xml/);
    assert.equal(sitemap.headers.get('cache-control'), SEO_CACHE_CONTROL);
    assert.equal(sitemap.headers.get('cdn-cache-control'), SEO_CACHE_CONTROL);
    const xml = await sitemap.text();
    assert.match(xml, /<loc>https:\/\/marketmoverstimeline\.com\/<\/loc>/);
    assert.match(xml, /<lastmod>2026-12-22T17:00:00\.000Z<\/lastmod>/);
    assert.equal(xml.includes('<html'), false);
    assert.equal(/@|staging|holding|trade/i.test(xml), false);

    const robots = await fetch(`${base}/robots.txt`);
    assert.equal(robots.status, 200);
    assert.match(await robots.text(), /Disallow: \/api\//);

    const llms = await fetch(`${base}/llms.txt`);
    assert.equal(llms.status, 200);
    assert.equal(llms.headers.get('cache-control'), SEO_CACHE_CONTROL);

    const image = await fetch(`${base}/og.png`);
    assert.equal(image.status, 200);
    assert.match(image.headers.get('content-type') ?? '', /image\/png/);
    assert.equal(image.headers.get('cache-control'), SEO_CACHE_CONTROL);
    assert.equal((await image.arrayBuffer()).byteLength > 0, true);
  });

  it('allows HEAD and rejects other methods on the SEO routes', async () => {
    for (const pathname of ['/robots.txt', '/sitemap.xml', '/llms.txt', '/og.png']) {
      const head = await fetch(`${base}${pathname}`, { method: 'HEAD' });
      assert.equal(head.status, 200, pathname);
      assert.equal(await head.text(), '');

      const post = await fetch(`${base}${pathname}`, { method: 'POST' });
      assert.equal(post.status, 405, pathname);
      assert.equal(post.headers.get('allow'), 'GET, HEAD');
    }
  });

  it('returns 404 when the share image is missing and ignores non-SEO paths', async () => {
    const missing = http.createServer((req, res) => {
      void handlePublicSeoRequest(req, res, { imagePath: null }).then((handled) => {
        if (!handled) {
          res.writeHead(418);
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) => missing.listen(0, '127.0.0.1', resolve));
    const address = missing.address();
    assert.ok(address && typeof address === 'object');
    const missingBase = `http://127.0.0.1:${address.port}`;
    try {
      const image = await fetch(`${missingBase}/og.png`);
      assert.equal(image.status, 404);
      const home = await fetch(`${missingBase}/`);
      assert.equal(home.status, 418);
    } finally {
      await new Promise<void>((resolve) => missing.close(() => resolve()));
    }
  });

  it('omits lastmod when the live read fails, and still serves XML', async () => {
    const failing = http.createServer((req, res) => {
      void handlePublicSeoRequest(req, res, {
        readLastmod: async () => {
          throw new Error('v3 store unavailable');
        },
      }).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) => failing.listen(0, '127.0.0.1', resolve));
    const address = failing.address();
    assert.ok(address && typeof address === 'object');
    try {
      const sitemap = await fetch(`http://127.0.0.1:${address.port}/sitemap.xml`);
      assert.equal(sitemap.status, 200);
      const xml = await sitemap.text();
      assert.match(xml, /<urlset /);
      assert.equal(xml.includes('<lastmod>'), false);
    } finally {
      await new Promise<void>((resolve) => failing.close(() => resolve()));
    }
  });

  it('reads lastmod from the default in-memory store when no reader is injected', async () => {
    delete process.env.MOTHERDUCK_TOKEN;
    delete process.env.MMT_ALLOW_PROD;
    const fallback = http.createServer((req, res) => {
      void handlePublicSeoRequest(req, res).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end();
        }
      });
    });
    await new Promise<void>((resolve) => fallback.listen(0, '127.0.0.1', resolve));
    const address = fallback.address();
    assert.ok(address && typeof address === 'object');
    try {
      const sitemap = await fetch(`http://127.0.0.1:${address.port}/sitemap.xml`);
      assert.equal(sitemap.status, 200);
      assert.match(sitemap.headers.get('content-type') ?? '', /application\/xml/);
      const xml = await sitemap.text();
      assert.match(xml, /<loc>https:\/\/marketmoverstimeline\.com\/<\/loc>/);
      assert.equal(xml.includes('<html'), false);
    } finally {
      await new Promise<void>((resolve) => fallback.close(() => resolve()));
    }
  });

  it('resolves the share image from public/ and reports no lastmod for an empty live set', () => {
    const resolved = resolveOgImagePath(root);
    assert.ok(resolved);
    assert.equal(path.basename(resolved), 'og.png');
    assert.equal(resolveOgImagePath(fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-seo-'))), null);
    assert.equal(latestPublicLastmod([]), null);
  });
});
