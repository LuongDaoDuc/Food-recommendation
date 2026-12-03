import { ConfigService } from '@nestjs/config';
import express from 'express';
import request from 'supertest';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliDecompressSync } from 'node:zlib';
import { swaggerEnabled } from './app.setup';
import { COMPRESSION_THRESHOLD_BYTES, httpCompression } from './http-compression';
import { FILE_LIKE } from './web-static';

const BIG = JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `Món ăn số ${i}` })) });

function appWith(path: string, body: string) {
  const app = express();
  app.use(httpCompression());
  app.get(path, (_req, res) => { res.type('application/json').send(body); });
  return app;
}

describe('httpCompression (ch.45)', () => {
  it('prefers brotli, sets Vary and round-trips the body', async () => {
    // Raw wire bytes: Node's http (superagent would decode br transparently).
    const server = appWith('/api/v1/recipes', BIG).listen(0);
    try {
      const port = (server.address() as AddressInfo).port;
      const { headers, body } = await new Promise<{ headers: Record<string, unknown>; body: Buffer }>((ok, fail) => {
        get({ host: '127.0.0.1', port, path: '/api/v1/recipes', headers: { 'Accept-Encoding': 'gzip, br' } }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => ok({ headers: res.headers, body: Buffer.concat(chunks) }));
        }).on('error', fail);
      });
      expect(headers['content-encoding']).toBe('br');
      expect(headers.vary).toContain('Accept-Encoding');
      expect(body.length).toBeLessThan(Buffer.byteLength(BIG) / 3);
      expect(brotliDecompressSync(body).toString('utf8')).toBe(BIG);
    } finally {
      server.close();
    }
  });

  it('falls back to gzip when brotli is not accepted', async () => {
    const res = await request(appWith('/api/v1/recipes', BIG)).get('/api/v1/recipes').set('Accept-Encoding', 'gzip');
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.text).toBe(BIG);
  });

  it('never compresses /api/v1/auth/* (tokens; BREACH)', async () => {
    const res = await request(appWith('/api/v1/auth/login', BIG)).get('/api/v1/auth/login').set('Accept-Encoding', 'gzip, br');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.text).toBe(BIG);
  });

  it('leaves bodies under the threshold alone', async () => {
    const small = JSON.stringify('x'.repeat(COMPRESSION_THRESHOLD_BYTES - 3)); // 1023 bytes
    const res = await request(appWith('/api/v1/health', small)).get('/api/v1/health').set('Accept-Encoding', 'br');
    expect(res.headers['content-encoding']).toBeUndefined();
  });
});

describe('swaggerEnabled (ch.45)', () => {
  const cfg = (s: Record<string, unknown>) => ({ get: (k: string, f?: unknown) => s[k] ?? f }) as unknown as ConfigService;
  it('is off in production unless SWAGGER_ENABLED=true', () => {
    expect(swaggerEnabled(cfg({ NODE_ENV: 'production' }))).toBe(false);
    expect(swaggerEnabled(cfg({ NODE_ENV: 'production', SWAGGER_ENABLED: true }))).toBe(true);
    expect(swaggerEnabled(cfg({ NODE_ENV: 'production', SWAGGER_ENABLED: 'true' }))).toBe(true);
    expect(swaggerEnabled(cfg({}))).toBe(true);
    expect(swaggerEnabled(cfg({ NODE_ENV: 'development', SWAGGER_ENABLED: false }))).toBe(false);
  });
});

describe('FILE_LIKE (SPA fallback guard, ch.45)', () => {
  it('matches file paths but not client routes', () => {
    for (const p of ['/favicon.ico', '/robots.txt', '/apple-touch-icon.png']) expect(FILE_LIKE.test(p)).toBe(true);
    for (const p of ['/', '/meal-plans/0f8c6c1e-1b2a-4c3d-9e8f-123456789abc', '/verify-email', '/admin/users']) expect(FILE_LIKE.test(p)).toBe(false);
  });
});
