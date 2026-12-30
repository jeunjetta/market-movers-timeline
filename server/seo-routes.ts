/**
 * Public crawler files for #78. Serves robots, sitemap, llms.txt, and og.png
 * on GET and HEAD only, with a public cache policy. Sitemap lastmod comes from
 * live v3 movers (`staging IS NULL`) and never includes staged or personal rows.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SITE_IMAGE_PATH,
  isPublicSeoPath,
  isSeoReadMethod,
  publicSeoDocument,
  seoCacheHeaders,
} from '../src/lib/site-seo.js';
import { getDefaultDuckDbStore, type PublicMover } from './duckdb-store.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface SeoMoverStamp {
  created_at: Date;
  updated_at: Date | null;
}

export interface SeoRouteOptions {
  readLastmod?: () => Promise<string | null>;
  imagePath?: string | null;
}

/** Latest live-row edit time, as a sitemap W3C datetime. */
export function latestPublicLastmod(movers: readonly SeoMoverStamp[]): string | null {
  let latest = Number.NEGATIVE_INFINITY;
  for (const mover of movers) {
    const stamp = mover.updated_at ?? mover.created_at;
    const ms = stamp instanceof Date ? stamp.getTime() : Number.NaN;
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return Number.isFinite(latest) ? new Date(latest).toISOString() : null;
}

export function resolveOgImagePath(root = APP_ROOT): string | null {
  for (const candidate of [path.join(root, 'dist', 'og.png'), path.join(root, 'public', 'og.png')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

async function readLiveLastmod(): Promise<string | null> {
  const movers: PublicMover[] = await getDefaultDuckDbStore().getAllPublicMovers();
  return latestPublicLastmod(movers);
}

function endSeo(
  res: http.ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string | Buffer | undefined,
  head: boolean
): void {
  res.writeHead(status, headers);
  if (head || body === undefined) res.end();
  else res.end(body);
}

/**
 * Handle a public SEO path. Returns false when the path belongs to the app.
 */
export async function handlePublicSeoRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: SeoRouteOptions = {}
): Promise<boolean> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (!isPublicSeoPath(pathname)) return false;

  const head = (req.method ?? 'GET').toUpperCase() === 'HEAD';
  if (!isSeoReadMethod(req.method)) {
    endSeo(
      res,
      405,
      {
        Allow: 'GET, HEAD',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
      'Method Not Allowed',
      head
    );
    return true;
  }

  if (pathname === SITE_IMAGE_PATH) {
    const imagePath = options.imagePath === undefined ? resolveOgImagePath() : options.imagePath;
    if (!imagePath) {
      endSeo(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found', head);
      return true;
    }
    const body = fs.readFileSync(imagePath);
    endSeo(
      res,
      200,
      {
        ...seoCacheHeaders('image/png'),
        'Content-Length': String(body.length),
      },
      body,
      head
    );
    return true;
  }

  let lastmod: string | null = null;
  if (pathname === '/sitemap.xml') {
    try {
      lastmod = options.readLastmod ? await options.readLastmod() : await readLiveLastmod();
    } catch {
      lastmod = null;
    }
  }

  const seo = publicSeoDocument(pathname, lastmod);
  if (!seo) return false;
  endSeo(res, 200, seoCacheHeaders(seo.contentType), seo.body, head);
  return true;
}
