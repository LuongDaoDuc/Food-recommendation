import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';
import { SPA_CONTENT_SECURITY_POLICY } from '../src/web-static';

/** Same-origin deployment (ch.39): Backend serves Frontend/dist next to /api/v1. */
describe('web client served by the Backend (e2e)', () => {
  let app: INestApplication;
  let dist: string;
  const INDEX = '<!doctype html><html><head><script type="module" src="/assets/app-abc123.js"></script></head><body><div id="root"></div></body></html>';

  beforeAll(async () => {
    dist = mkdtempSync(join(tmpdir(), 'frs-web-'));
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), INDEX);
    writeFileSync(join(dist, 'assets', 'app-abc123.js'), 'console.log(1);');
    writeFileSync(join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');

    // ch.45: Swagger is off by default in production; this suite opts in.
    const settings: Record<string, unknown> = { NODE_ENV: 'production', WEB_DIST_DIR: dist, SWAGGER_ENABLED: true };
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ isDatabaseReady: jest.fn().mockResolvedValue(true) })
      .overrideProvider(ConfigService)
      .useValue({ get: jest.fn((key: string, fallback?: unknown) => settings[key] ?? fallback) })
      .compile();
    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  });

  it('serves index.html at / with a strict CSP and no-cache', async () => {
    const res = await request(app.getHttpServer()).get('/').set('Accept', 'text/html').expect(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toBe(INDEX);
    expect(res.headers['content-security-policy']).toBe(SPA_CONTENT_SECURITY_POLICY);
    // Ch.175: blob: = a picture just picked on this computer, shown before it is sent. Scripts only from this address.
    for (const directive of ["default-src 'self'", "script-src 'self'", "img-src 'self' data: blob: https://img.sndimg.com"]) {
      expect(SPA_CONTENT_SECURITY_POLICY.split('; ')).toContain(directive);
    }
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('answers client-side routes (deep links) with index.html', async () => {
    for (const path of ['/meal-plans/abc', '/verify-email?token=x', '/admin/users']) {
      const res = await request(app.getHttpServer()).get(path).set('Accept', 'text/html,*/*').expect(200);
      expect(res.text).toBe(INDEX);
    }
  });

  it('serves hashed assets as immutable and other files as no-cache', async () => {
    const asset = await request(app.getHttpServer()).get('/assets/app-abc123.js').expect(200);
    expect(asset.headers['content-type']).toContain('javascript');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const icon = await request(app.getHttpServer()).get('/favicon.svg').expect(200);
    expect(icon.headers['cache-control']).toBe('no-cache');
  });

  it('does not turn a missing asset or API route into index.html', async () => {
    const asset = await request(app.getHttpServer()).get('/assets/missing.js').set('Accept', 'text/html').expect(404);
    expect(asset.body.error?.code ?? asset.body.code).toBeDefined();
    const api = await request(app.getHttpServer()).get('/api/v1/no-such-route').set('Accept', 'text/html').expect(404);
    expect(api.headers['content-type']).toContain('application/json');
    const json = await request(app.getHttpServer()).get('/meal-plans').set('Accept', 'application/json').expect(404);
    expect(json.headers['content-type']).toContain('application/json');
    await request(app.getHttpServer()).post('/meal-plans').set('Accept', 'text/html').expect(404);
  });

  it('keeps the API and Swagger working, without the SPA CSP', async () => {
    const health = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(health.headers['content-type']).toContain('application/json');
    expect(health.headers['content-security-policy']).toBeUndefined();
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    const docs = await request(app.getHttpServer()).get('/docs').set('Accept', 'text/html').redirects(1);
    expect(docs.status).toBe(200);
    expect(docs.text).toContain('swagger');
    expect(docs.headers['content-security-policy']).toBeUndefined();
  });

  it('sends no HSTS over plain HTTP', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('answers a missing file such as /favicon.ico with 404, not index.html (ch.45)', async () => {
    for (const accept of ['image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8', 'text/html']) {
      const res = await request(app.getHttpServer()).get('/favicon.ico').set('Accept', accept).expect(404);
      expect(res.text).not.toBe(INDEX);
    }
  });
});

/** ch.45: production defaults (no Swagger) and response compression. */
describe('production defaults: Swagger off, compression on (e2e)', () => {
  let app: INestApplication;
  let dist: string;
  const BIG_JS = `export const data = ${JSON.stringify(Array.from({ length: 400 }, (_, i) => `item-${i}`))};`;

  async function boot(settings: Record<string, unknown>): Promise<INestApplication> {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ isDatabaseReady: jest.fn().mockResolvedValue(true) })
      .overrideProvider(ConfigService)
      .useValue({ get: jest.fn((key: string, fallback?: unknown) => settings[key] ?? fallback) })
      .compile();
    const created = moduleFixture.createNestApplication();
    created.useLogger(false);
    configureApplication(created);
    await created.init();
    return created;
  }

  beforeAll(async () => {
    dist = mkdtempSync(join(tmpdir(), 'frs-web-'));
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');
    writeFileSync(join(dist, 'assets', 'big-abc123.js'), BIG_JS);
    app = await boot({ NODE_ENV: 'production', WEB_DIST_DIR: dist });
  });

  afterAll(async () => {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  });

  it('does not expose Swagger UI or the OpenAPI JSON', async () => {
    const docs = await request(app.getHttpServer()).get('/docs').set('Accept', 'text/html');
    expect(docs.status).toBe(404);
    expect(docs.headers['content-type']).toContain('application/json');
    await request(app.getHttpServer()).get('/docs-json').expect(404);
  });

  it('compresses assets with brotli and keeps the immutable cache header', async () => {
    const res = await request(app.getHttpServer()).get('/assets/big-abc123.js').set('Accept-Encoding', 'gzip, br').expect(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers.vary).toContain('Accept-Encoding');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.text).toBe(BIG_JS);
  });

  it('does not compress when HTTP_COMPRESSION=false', async () => {
    const off = await boot({ NODE_ENV: 'production', WEB_DIST_DIR: dist, HTTP_COMPRESSION: false });
    try {
      const res = await request(off.getHttpServer()).get('/assets/big-abc123.js').set('Accept-Encoding', 'gzip, br').expect(200);
      expect(res.headers['content-encoding']).toBeUndefined();
    } finally {
      await off.close();
    }
  });
});
