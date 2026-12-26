import { isIP } from 'node:net';
import { assertWebDist, resolveWebDistDir } from '../web-static';

export type AppEnvironment = 'development' | 'test' | 'production';
export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error';

const APP_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'development',
  'test',
  'production',
]);
const APP_LOG_LEVELS: ReadonlySet<string> = new Set([
  'debug',
  'info',
  'warn',
  'error',
]);

function isAppEnvironment(value: unknown): value is AppEnvironment {
  return typeof value === 'string' && APP_ENVIRONMENTS.has(value);
}

function isAppLogLevel(value: unknown): value is AppLogLevel {
  return typeof value === 'string' && APP_LOG_LEVELS.has(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** "true"/"false" (or a boolean); undefined/"" = not set. */
function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new Error(`${name} must be true or false.`);
}

/**
 * EMAIL_DELIVERY=smtp settings. Secrets (SMTP_PASSWORD, EMAIL_OUTBOX_KEY) are
 * checked for shape only and never echoed in error messages.
 */
function validateSmtp(input: Record<string, unknown>, appEnvironment: AppEnvironment): Record<string, unknown> {
  if (!nonEmptyString(input.SMTP_HOST)) {
    throw new Error('SMTP_HOST is required when EMAIL_DELIVERY=smtp.');
  }
  const port = Number(input.SMTP_PORT ?? '587');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }
  const rawSecure = input.SMTP_SECURE;
  if (rawSecure !== undefined && rawSecure !== 'true' && rawSecure !== 'false' && typeof rawSecure !== 'boolean') {
    throw new Error('SMTP_SECURE must be true or false.');
  }
  const secure = rawSecure === undefined ? port === 465 : rawSecure === true || rawSecure === 'true';

  const user = input.SMTP_USER;
  const password = input.SMTP_PASSWORD;
  if ((user === undefined) !== (password === undefined)) {
    throw new Error('SMTP_USER and SMTP_PASSWORD must be set together.');
  }
  if (user !== undefined && (!nonEmptyString(user) || !nonEmptyString(password))) {
    throw new Error('SMTP_USER and SMTP_PASSWORD must be non-empty.');
  }

  const from = input.EMAIL_FROM;
  // "Name <addr@domain>" or a bare address.
  if (!nonEmptyString(from) || !/^(?:[^<>]*<[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>|[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)$/.test(from.trim())) {
    throw new Error('EMAIL_FROM must be an address such as "Food Rec <no-reply@example.com>".');
  }

  const key = input.EMAIL_OUTBOX_KEY;
  if (!nonEmptyString(key)) {
    throw new Error('EMAIL_OUTBOX_KEY is required when EMAIL_DELIVERY=smtp (32 random bytes, base64).');
  }
  const trimmedKey = key.trim();
  const keyBytes = /^[0-9a-fA-F]{64}$/.test(trimmedKey)
    ? 32
    : /^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmedKey)
      ? Buffer.from(trimmedKey, 'base64').length
      : 0;
  if (keyBytes !== 32) {
    throw new Error('EMAIL_OUTBOX_KEY must encode exactly 32 bytes (base64 or 64 hex characters).');
  }
  const keyId = input.EMAIL_OUTBOX_KEY_ID ?? 'env-v1';
  if (!nonEmptyString(keyId) || keyId.length > 128) {
    throw new Error('EMAIL_OUTBOX_KEY_ID must be a non-empty string of at most 128 characters.');
  }

  const webOrigins = typeof input.WEB_ORIGINS === 'string' ? input.WEB_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean) : [];
  const publicUrlRaw = input.APP_PUBLIC_URL ?? (appEnvironment === 'production' ? undefined : (webOrigins[0] ?? 'http://localhost:5173'));
  if (publicUrlRaw === undefined) {
    throw new Error('APP_PUBLIC_URL is required in production when EMAIL_DELIVERY=smtp.');
  }
  let publicUrl: URL | null = null;
  try {
    publicUrl = typeof publicUrlRaw === 'string' ? new URL(publicUrlRaw) : null;
  } catch {
    publicUrl = null;
  }
  if (!publicUrl || !['http:', 'https:'].includes(publicUrl.protocol)) {
    throw new Error('APP_PUBLIC_URL must be an http(s) URL such as https://app.example.com.');
  }
  if (appEnvironment === 'production' && publicUrl.protocol !== 'https:') {
    throw new Error('APP_PUBLIC_URL must use https in production.');
  }

  const interval = Number(input.EMAIL_WORKER_INTERVAL_MS ?? '5000');
  if (!Number.isInteger(interval) || interval < 500 || interval > 600000) {
    throw new Error('EMAIL_WORKER_INTERVAL_MS must be an integer from 500 to 600000.');
  }

  return {
    SMTP_HOST: input.SMTP_HOST.trim(),
    SMTP_PORT: port,
    SMTP_SECURE: secure,
    EMAIL_FROM: from.trim(),
    EMAIL_OUTBOX_KEY_ID: keyId,
    APP_PUBLIC_URL: publicUrl.origin + publicUrl.pathname.replace(/\/+$/, ''),
    EMAIL_WORKER_INTERVAL_MS: interval,
  };
}

export function validateEnvironment(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const appEnvironment = input.NODE_ENV ?? 'development';
  if (!isAppEnvironment(appEnvironment)) {
    throw new Error('NODE_ENV must be development, test, or production.');
  }

  const appLogLevel = input.APP_LOG_LEVEL ?? 'info';
  if (!isAppLogLevel(appLogLevel)) {
    throw new Error('APP_LOG_LEVEL must be debug, info, warn, or error.');
  }

  const rawPort = input.PORT ?? '3000';
  const port = typeof rawPort === 'number' ? rawPort : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  // Ch.174: an address, not a name: "localhost" would listen on only one of 127.0.0.1 and ::1.
  const listenHost = input.LISTEN_HOST;
  if (listenHost !== undefined && listenHost !== '' && (typeof listenHost !== 'string' || isIP(listenHost) === 0)) {
    throw new Error('LISTEN_HOST must be an IP address such as 127.0.0.1.');
  }

  const appVersion = input.APP_VERSION ?? '0.1.0';
  if (
    typeof appVersion !== 'string' ||
    appVersion.trim().length === 0 ||
    appVersion.length > 32
  ) {
    throw new Error('APP_VERSION must be a non-empty string of at most 32 characters.');
  }

  const jwtSecret = input.JWT_SECRET;
  if (
    jwtSecret !== undefined &&
    (typeof jwtSecret !== 'string' ||
      jwtSecret.trim().length === 0 ||
      Buffer.byteLength(jwtSecret, 'utf8') < 32)
  ) {
    throw new Error('JWT_SECRET must contain at least 32 bytes.');
  }
  if (appEnvironment === 'production' && typeof jwtSecret !== 'string') {
    throw new Error('JWT_SECRET is required in production.');
  }

  const databaseUrl = input.DATABASE_URL;
  if (databaseUrl !== undefined) {
    if (typeof databaseUrl !== 'string' || databaseUrl.trim().length === 0) {
      throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
    }

    let parsedDatabaseUrl: URL;
    try {
      parsedDatabaseUrl = new URL(databaseUrl);
    } catch {
      throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
    }

    if (
      !['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol) ||
      parsedDatabaseUrl.hostname.length === 0
    ) {
      throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
    }
  }

  const mlServiceUrl = input.ML_SERVICE_URL ?? 'http://127.0.0.1:8001';
  let parsedMlUrl: URL | null = null;
  try {
    parsedMlUrl = typeof mlServiceUrl === 'string' ? new URL(mlServiceUrl) : null;
  } catch {
    parsedMlUrl = null;
  }
  if (!parsedMlUrl || !['http:', 'https:'].includes(parsedMlUrl.protocol)) {
    throw new Error('ML_SERVICE_URL must be an http(s) URL.');
  }

  const rawMlTimeout = input.ML_SERVICE_TIMEOUT_MS ?? '15000';
  const mlTimeout =
    typeof rawMlTimeout === 'number' ? rawMlTimeout : Number(rawMlTimeout);
  if (!Number.isInteger(mlTimeout) || mlTimeout < 100 || mlTimeout > 120000) {
    throw new Error('ML_SERVICE_TIMEOUT_MS must be an integer from 100 to 120000.');
  }

  const mlToken = input.ML_SERVICE_TOKEN;
  if (
    mlToken !== undefined &&
    (typeof mlToken !== 'string' || mlToken.trim().length < 16)
  ) {
    throw new Error('ML_SERVICE_TOKEN must contain at least 16 characters.');
  }

  const emailDelivery = input.EMAIL_DELIVERY ?? 'disabled';
  if (emailDelivery !== 'disabled' && emailDelivery !== 'dev-log' && emailDelivery !== 'smtp') {
    throw new Error('EMAIL_DELIVERY must be disabled, dev-log or smtp.');
  }
  if (emailDelivery === 'dev-log' && appEnvironment !== 'development') {
    throw new Error('EMAIL_DELIVERY=dev-log is only allowed when NODE_ENV=development.');
  }
  const smtp = emailDelivery === 'smtp' ? validateSmtp(input, appEnvironment) : {};

  const appTimeZone = input.APP_TIME_ZONE ?? 'Asia/Ho_Chi_Minh';
  try {
    if (typeof appTimeZone !== 'string') throw new Error();
    new Intl.DateTimeFormat('en-CA', { timeZone: appTimeZone });
  } catch {
    throw new Error('APP_TIME_ZONE must be an IANA time zone such as Asia/Ho_Chi_Minh.');
  }

  const guestRetentionRaw = input.GUEST_RETENTION_DAYS ?? '7';
  const guestRetentionDays = Number(guestRetentionRaw);
  if (!Number.isInteger(guestRetentionDays) || guestRetentionDays < 0 || guestRetentionDays > 365) {
    throw new Error('GUEST_RETENTION_DAYS must be an integer from 0 to 365.');
  }

  const auditRetentionDays = Number(input.AUDIT_RETENTION_DAYS ?? '180');
  if (!Number.isInteger(auditRetentionDays) || auditRetentionDays < 30 || auditRetentionDays > 3650) {
    throw new Error('AUDIT_RETENTION_DAYS must be an integer from 30 to 3650.');
  }

  // Chapter 89: days an ended session or e-mail token is kept (default 30, user decision).
  const sessionRetentionDays = Number(input.SESSION_RETENTION_DAYS ?? '30');
  if (!Number.isInteger(sessionRetentionDays) || sessionRetentionDays < 1 || sessionRetentionDays > 3650) {
    throw new Error('SESSION_RETENTION_DAYS must be an integer from 1 to 3650.');
  }

  const cookieSecure = input.AUTH_COOKIE_SECURE;
  if (cookieSecure !== undefined && cookieSecure !== 'true' && cookieSecure !== 'false' && typeof cookieSecure !== 'boolean') {
    throw new Error('AUTH_COOKIE_SECURE must be true or false.');
  }
  if (appEnvironment === 'production' && (cookieSecure === 'false' || cookieSecure === false)) {
    throw new Error('AUTH_COOKIE_SECURE=false is not allowed when NODE_ENV=production.');
  }

  const webOrigins = input.WEB_ORIGINS;
  if (webOrigins !== undefined) {
    if (typeof webOrigins !== 'string') {
      throw new Error('WEB_ORIGINS must be a comma-separated list of origins.');
    }
    for (const origin of webOrigins.split(',').map((o) => o.trim()).filter(Boolean)) {
      let parsed: URL | null = null;
      try {
        parsed = new URL(origin);
      } catch {
        parsed = null;
      }
      if (
        !parsed ||
        !['http:', 'https:'].includes(parsed.protocol) ||
        parsed.origin !== origin
      ) {
        throw new Error('WEB_ORIGINS entries must be origins like https://app.example.com (no "*", path or trailing slash).');
      }
    }
  }

  const trustProxyRaw = input.TRUST_PROXY ?? '0';
  const trustProxy = trustProxyRaw === 'false' ? 0 : Number(trustProxyRaw);
  if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 10) {
    throw new Error('TRUST_PROXY must be the number of reverse-proxy hops, an integer from 0 to 10.');
  }

  const rateLimitStore = input.RATE_LIMIT_STORE === undefined || input.RATE_LIMIT_STORE === '' ? 'postgres' : input.RATE_LIMIT_STORE;
  if (rateLimitStore !== 'postgres' && rateLimitStore !== 'memory') {
    throw new Error('RATE_LIMIT_STORE must be postgres or memory.');
  }

  const swaggerEnabled = optionalBoolean(input.SWAGGER_ENABLED, 'SWAGGER_ENABLED');
  const httpCompression = optionalBoolean(input.HTTP_COMPRESSION, 'HTTP_COMPRESSION') ?? true;

  let webDistDir: string | undefined;
  if (input.WEB_DIST_DIR !== undefined && input.WEB_DIST_DIR !== '') {
    if (typeof input.WEB_DIST_DIR !== 'string') throw new Error('WEB_DIST_DIR must be a folder path.');
    webDistDir = resolveWebDistDir(input.WEB_DIST_DIR.trim());
    assertWebDist(webDistDir);
  }

  return {
    ...input,
    ...smtp,
    TRUST_PROXY: trustProxy,
    // Default for Swagger: off in production, on elsewhere (ch.45).
    SWAGGER_ENABLED: swaggerEnabled ?? appEnvironment !== 'production',
    HTTP_COMPRESSION: httpCompression,
    RATE_LIMIT_STORE: rateLimitStore,
    ...(webDistDir ? { WEB_DIST_DIR: webDistDir } : {}),
    EMAIL_DELIVERY: emailDelivery,
    APP_TIME_ZONE: appTimeZone,
    GUEST_RETENTION_DAYS: guestRetentionDays,
    AUDIT_RETENTION_DAYS: auditRetentionDays,
    SESSION_RETENTION_DAYS: sessionRetentionDays,
    NODE_ENV: appEnvironment,
    APP_LOG_LEVEL: appLogLevel,
    PORT: port,
    APP_VERSION: appVersion,
    ML_SERVICE_URL: mlServiceUrl,
    ML_SERVICE_TIMEOUT_MS: mlTimeout,
  };
}
