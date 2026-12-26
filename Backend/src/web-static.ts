import { INestApplication } from '@nestjs/common';
import express, { NextFunction, Request, Response } from 'express';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

/**
 * Same-origin deployment (ch.39): the Backend serves the built web client
 * (Frontend/dist) next to /api/v1, so the browser talks to one origin, no CORS
 * is needed and the refresh cookie (Path=/api/v1/auth, SameSite=Strict,
 * Secure) works exactly as behind the Vite dev proxy.
 *
 * - /assets/* (content-hashed by Vite): Cache-Control immutable, 1 year.
 * - Any other GET/HEAD that asks for HTML and is not /api or /docs gets
 *   index.html (client-side routes such as /meal-plans/<id>), no-cache, with
 *   a strict Content-Security-Policy (the build has no inline script/style).
 * - Paths that look like files (/favicon.ico) are never answered with the SPA
 *   (ch.45; before, a missing icon came back as index.html with 200).
 * - Everything else falls through to Nest (JSON 404 {code, message, details}).
 */

/** CSP for the SPA document. connect-src 'self' = API on the same origin only. */
export const SPA_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  // Recipe photos are linked from Food.com's image CDN (the only host in recipe_enrichment.csv). blob: is the preview
  // of a picture just picked on /admin/sponsored (ch.175); only the page's own script can make such an address.
  "img-src 'self' data: blob: https://img.sndimg.com",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const API_OR_DOCS = /^\/(api|docs)(\/|-|$)/;
/** Last path segment has an extension (client routes never do). */
export const FILE_LIKE = /\.[A-Za-z0-9]+$/;

/** Absolute WEB_DIST_DIR (relative paths resolve against the working directory). */
export function resolveWebDistDir(raw: string): string {
  return isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
}

/** Throws when the folder is not a built web client (no index.html). */
export function assertWebDist(dir: string): void {
  const index = join(dir, 'index.html');
  if (!existsSync(dir) || !statSync(dir).isDirectory() || !existsSync(index)) {
    throw new Error('WEB_DIST_DIR must be a folder containing index.html (run "npm run build" in Frontend/).');
  }
}

/** Headers for every response (API, docs and web client). */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // HSTS only over HTTPS (req.secure honours TRUST_PROXY behind a TLS proxy).
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
}

export function mountWebClient(app: INestApplication, distDir: string): void {
  assertWebDist(distDir);
  const indexFile = join(distDir, 'index.html');

  app.use(
    express.static(distDir, {
      index: false,
      redirect: false,
      fallthrough: true,
      setHeaders: (res, filePath) => {
        const rel = filePath.slice(distDir.length).replace(/\\/g, '/');
        res.setHeader(
          'Cache-Control',
          rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    }),
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (API_OR_DOCS.test(req.path) || req.path.startsWith('/assets/')) return next();
    // A missing file (/favicon.ico, /robots.txt…) is a 404, not the SPA:
    // browsers send Accept: */* for icons, which req.accepts('html') matches.
    if (FILE_LIKE.test(req.path)) return next();
    if (!req.accepts('html')) return next();
    res.sendFile(indexFile, {
      headers: {
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': SPA_CONTENT_SECURITY_POLICY,
      },
    }, (error) => {
      if (error) next(error);
    });
  });
}
