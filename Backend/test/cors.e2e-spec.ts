import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApplication } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';

const WEB = 'https://app.example.com';

describe('CORS allow-list (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue({ isDatabaseReady: jest.fn().mockResolvedValue(true) })
      .overrideProvider(ConfigService)
      .useValue({
        get: jest.fn((key: string, fallback?: unknown) =>
          key === 'WEB_ORIGINS' ? WEB : key === 'NODE_ENV' ? 'production' : fallback,
        ),
      })
      .compile();
    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers the preflight of an allowed origin', async () => {
    const response = await request(app.getHttpServer())
      .options('/api/v1/auth/login')
      .set('Origin', WEB)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,authorization')
      .expect(204);

    expect(response.headers['access-control-allow-origin']).toBe(WEB);
    expect(response.headers['access-control-allow-headers']).toContain('Authorization');
  });

  it('allows credentials and the X-Auth-Transport header for the cookie refresh flow', async () => {
    const response = await request(app.getHttpServer())
      .options('/api/v1/auth/refresh')
      .set('Origin', WEB)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,x-auth-transport')
      .expect(204);

    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-allow-headers']).toContain('X-Auth-Transport');
  });

  it('does not allow other origins', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('Origin', 'https://evil.example.net')
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
