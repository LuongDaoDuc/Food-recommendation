import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateEnvironment } from './environment.validation';

describe('validateEnvironment', () => {
  it('applies non-secret defaults', () => {
    expect(validateEnvironment({})).toMatchObject({
      NODE_ENV: 'development',
      APP_LOG_LEVEL: 'info',
      PORT: 3000,
      APP_VERSION: '0.1.0',
    });
  });

  it('normalizes and validates a configured port', () => {
    expect(validateEnvironment({ PORT: '4200' }).PORT).toBe(4200);
  });

  it('accepts a PostgreSQL connection URL without requiring it for liveness', () => {
    const databaseUrl = 'postgresql://localhost:5432/food_recommendation';

    expect(validateEnvironment({ DATABASE_URL: databaseUrl }).DATABASE_URL).toBe(
      databaseUrl,
    );
    expect(validateEnvironment({})).not.toHaveProperty('DATABASE_URL');
  });

  it('accepts a strong JWT secret and requires one in production', () => {
    const jwtSecret = 'a-test-secret-with-at-least-32-bytes';

    expect(
      validateEnvironment({ JWT_SECRET: jwtSecret }).JWT_SECRET,
    ).toBe(jwtSecret);
    expect(() =>
      validateEnvironment({ NODE_ENV: 'production' }),
    ).toThrow('JWT_SECRET is required in production.');
  });

  it('allows the dev-log e-mail delivery only in development', () => {
    expect(validateEnvironment({}).EMAIL_DELIVERY).toBe('disabled');
    expect(
      validateEnvironment({ NODE_ENV: 'development', EMAIL_DELIVERY: 'dev-log' }).EMAIL_DELIVERY,
    ).toBe('dev-log');
    expect(() =>
      validateEnvironment({ NODE_ENV: 'test', EMAIL_DELIVERY: 'dev-log' }),
    ).toThrow('only allowed when NODE_ENV=development');
    expect(() =>
      validateEnvironment({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-test-secret-with-at-least-32-bytes',
        EMAIL_DELIVERY: 'dev-log',
      }),
    ).toThrow('only allowed when NODE_ENV=development');
  });

  describe('EMAIL_DELIVERY=smtp', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const base = {
      EMAIL_DELIVERY: 'smtp',
      SMTP_HOST: 'smtp.example.com',
      EMAIL_FROM: 'Food Rec <no-reply@example.com>',
      EMAIL_OUTBOX_KEY: key,
    };
    const prod = {
      ...base,
      NODE_ENV: 'production',
      JWT_SECRET: 'a-test-secret-with-at-least-32-bytes',
      APP_PUBLIC_URL: 'https://app.example.com',
    };

    it('applies defaults (port 587 STARTTLS, first web origin as public URL)', () => {
      expect(validateEnvironment({ ...base, WEB_ORIGINS: 'http://localhost:5173' })).toMatchObject({
        EMAIL_DELIVERY: 'smtp',
        SMTP_PORT: 587,
        SMTP_SECURE: false,
        EMAIL_OUTBOX_KEY_ID: 'env-v1',
        APP_PUBLIC_URL: 'http://localhost:5173',
        EMAIL_WORKER_INTERVAL_MS: 5000,
      });
    });

    it('uses implicit TLS on port 465 and accepts a hex key and sub-path URL', () => {
      const env = validateEnvironment({
        ...prod,
        SMTP_PORT: '465',
        EMAIL_OUTBOX_KEY: 'ab'.repeat(32),
        APP_PUBLIC_URL: 'https://example.com/app/',
      });
      expect(env).toMatchObject({ SMTP_PORT: 465, SMTP_SECURE: true, APP_PUBLIC_URL: 'https://example.com/app' });
    });

    it.each([
      [{ SMTP_HOST: undefined }, 'SMTP_HOST is required'],
      [{ EMAIL_FROM: 'not-an-address' }, 'EMAIL_FROM'],
      [{ EMAIL_OUTBOX_KEY: undefined }, 'EMAIL_OUTBOX_KEY is required'],
      [{ EMAIL_OUTBOX_KEY: Buffer.alloc(16).toString('base64') }, 'exactly 32 bytes'],
      [{ SMTP_USER: 'user@example.com' }, 'set together'],
      [{ SMTP_SECURE: 'yes' }, 'SMTP_SECURE'],
      [{ EMAIL_WORKER_INTERVAL_MS: '10' }, 'EMAIL_WORKER_INTERVAL_MS'],
      [{ APP_PUBLIC_URL: 'ftp://x.example.com' }, 'APP_PUBLIC_URL must be an http(s) URL'],
    ])('rejects %p', (override, message) => {
      expect(() => validateEnvironment({ ...base, ...override })).toThrow(message);
    });

    it('requires an https APP_PUBLIC_URL in production', () => {
      expect(() => validateEnvironment({ ...prod, APP_PUBLIC_URL: undefined })).toThrow('APP_PUBLIC_URL is required');
      expect(() => validateEnvironment({ ...prod, APP_PUBLIC_URL: 'http://app.example.com' })).toThrow('https');
      expect(validateEnvironment(prod).APP_PUBLIC_URL).toBe('https://app.example.com');
    });

    it('never echoes secrets in error messages', () => {
      const secret = 'super-secret-password-value';
      try {
        validateEnvironment({ ...base, SMTP_USER: '', SMTP_PASSWORD: secret });
      } catch (error) {
        expect(String(error)).not.toContain(secret);
        return;
      }
      throw new Error('expected a validation error');
    });
  });

  it('accepts a list of web origins', () => {
    const origins = 'http://localhost:5173, https://app.example.com';
    expect(validateEnvironment({ WEB_ORIGINS: origins }).WEB_ORIGINS).toBe(origins);
  });

  it('defaults TRUST_PROXY to 0 and accepts a hop count', () => {
    expect(validateEnvironment({}).TRUST_PROXY).toBe(0);
    expect(validateEnvironment({ TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(validateEnvironment({ TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(0);
  });

  it('keeps the address to listen on when set; unset or empty means every interface (ch.174)', () => {
    expect(validateEnvironment({ LISTEN_HOST: '127.0.0.1' }).LISTEN_HOST).toBe('127.0.0.1');
    expect(validateEnvironment({ LISTEN_HOST: '::1' }).LISTEN_HOST).toBe('::1');
    expect(validateEnvironment({}).LISTEN_HOST).toBeUndefined();
    expect(validateEnvironment({ LISTEN_HOST: '' }).LISTEN_HOST).toBeFalsy();
  });

  it('turns Swagger off by default only in production (ch.45)', () => {
    const prod = { NODE_ENV: 'production', JWT_SECRET: 'a-test-secret-with-at-least-32-bytes' };
    expect(validateEnvironment({}).SWAGGER_ENABLED).toBe(true);
    expect(validateEnvironment({ NODE_ENV: 'test' }).SWAGGER_ENABLED).toBe(true);
    expect(validateEnvironment(prod).SWAGGER_ENABLED).toBe(false);
    expect(validateEnvironment({ ...prod, SWAGGER_ENABLED: 'true' }).SWAGGER_ENABLED).toBe(true);
    expect(validateEnvironment({ SWAGGER_ENABLED: 'false' }).SWAGGER_ENABLED).toBe(false);
  });

  it('enables HTTP_COMPRESSION by default and accepts false (ch.45)', () => {
    expect(validateEnvironment({}).HTTP_COMPRESSION).toBe(true);
    expect(validateEnvironment({ HTTP_COMPRESSION: 'false' }).HTTP_COMPRESSION).toBe(false);
    expect(validateEnvironment({ HTTP_COMPRESSION: '' }).HTTP_COMPRESSION).toBe(true);
  });

  it('defaults RATE_LIMIT_STORE to postgres and accepts memory (ch.47)', () => {
    expect(validateEnvironment({}).RATE_LIMIT_STORE).toBe('postgres');
    expect(validateEnvironment({ RATE_LIMIT_STORE: 'memory' }).RATE_LIMIT_STORE).toBe('memory');
  });

  it('resolves WEB_DIST_DIR to an absolute folder that holds index.html', () => {
    const dir = mkdtempSync(join(tmpdir(), 'frs-dist-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html>');
      expect(validateEnvironment({ WEB_DIST_DIR: dir }).WEB_DIST_DIR).toBe(dir);
      expect(validateEnvironment({})).not.toHaveProperty('WEB_DIST_DIR');
      expect(() => validateEnvironment({ WEB_DIST_DIR: join(dir, 'missing') })).toThrow('WEB_DIST_DIR');
      rmSync(join(dir, 'index.html'));
      expect(() => validateEnvironment({ WEB_DIST_DIR: dir })).toThrow('index.html');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { TRUST_PROXY: 'true' },
    { TRUST_PROXY: '-1' },
    { TRUST_PROXY: '11' },
    { LISTEN_HOST: 'localhost' },
    { LISTEN_HOST: '127.0.0.1:3200' },
    { SWAGGER_ENABLED: 'yes' },
    { HTTP_COMPRESSION: '1' },
    { RATE_LIMIT_STORE: 'redis' },
    { WEB_ORIGINS: '*' },
    { WEB_ORIGINS: 'https://app.example.com/' },
    { WEB_ORIGINS: 'https://app.example.com/path' },
    { WEB_ORIGINS: 'ftp://app.example.com' },
    { EMAIL_DELIVERY: 'sendmail' },
    { NODE_ENV: 'staging' },
    { APP_LOG_LEVEL: 'trace' },
    { PORT: '70000' },
    { PORT: 'not-a-port' },
    { APP_VERSION: '' },
    { DATABASE_URL: 'mysql://localhost:3306/database' },
    { DATABASE_URL: 'not-a-url' },
    { JWT_SECRET: 'short' },
    { JWT_SECRET: '                                ' },
    { ML_SERVICE_URL: 'ftp://localhost:8001' },
    { ML_SERVICE_URL: 'not-a-url' },
    { ML_SERVICE_TIMEOUT_MS: '50' },
    { ML_SERVICE_TOKEN: 'short' },
  ])('rejects invalid configuration %#', (configuration) => {
    expect(() => validateEnvironment(configuration)).toThrow();
  });
});
