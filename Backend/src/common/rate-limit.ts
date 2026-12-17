import { createHash } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  SetMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';

export interface RateLimitRule {
  /** Bucket name (one counter per name and client). */
  name: string;
  limit: number;
  windowMs: number;
  /**
   * Set for routes of signed-in accounts and guests: `limit` then counts per
   * account or guest session, so people behind one address do not use up each
   * other's requests, and `ipLimit` counts the address as a whole (new guest
   * sessions must not give unlimited requests). Without a caller: per address.
   */
  ipLimit?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

const RATE_LIMIT_KEY = 'rate-limit-rule';
/** Attach a fixed-window limit to a route (per client IP, see RateLimitRule.ipLimit). */
export const RateLimit = (rule: RateLimitRule) => SetMetadata(RATE_LIMIT_KEY, rule);

/**
 * Limits of the routes that make the ML service work (L9, chapter 84). It
 * answers on one machine: a meal plan needs several requests of about a second.
 */
export const ML_RATE_LIMITS = {
  createPlan: { name: 'ml.create_plan', limit: 6, ipLimit: 30, windowMs: 60_000 },
  swapDish: { name: 'ml.swap_dish', limit: 20, ipLimit: 100, windowMs: 60_000 },
  recommend: { name: 'ml.recommend', limit: 20, ipLimit: 100, windowMs: 60_000 },
  search: { name: 'ml.search', limit: 120, windowMs: 60_000 },
  similar: { name: 'ml.similar', limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, RateLimitRule>;

/**
 * Ch.117: recipe translations. A meal plan page asks again every few seconds while dishes are being
 * translated, so the limit is higher than the ML routes'; DeepL spending has its own daily cap.
 */
export const TRANSLATION_RATE_LIMIT = { name: 'recipe.translation', limit: 120, windowMs: 60_000 } as const satisfies RateLimitRule;

export type RateLimitStoreKind = 'postgres' | 'memory';
export const RATE_LIMIT_STORE_KIND = Symbol('RATE_LIMIT_STORE_KIND');

/** How often expired rows of auth.rate_limit_buckets are deleted. */
export const RATE_LIMIT_CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

/**
 * In-memory fixed-window counter. Correct for one Backend process only; it is
 * the store when RATE_LIMIT_STORE=memory and the fallback when PostgreSQL
 * cannot be reached.
 */
@Injectable()
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  hit(key: string, limit: number, windowMs: number, now = Date.now()): RateLimitResult {
    if (this.buckets.size > 10_000) {
      for (const [k, b] of this.buckets) if (b.resetAt <= now) this.buckets.delete(k);
    }
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    return {
      allowed: bucket.count <= limit,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
}

/** SHA-256 of the client key: the table never holds a raw IP address. */
export function hashRateLimitKey(key: string): Buffer {
  return createHash('sha256').update(key, 'utf8').digest();
}

interface BucketRow {
  count: number;
  retry_ms: number;
}

/**
 * Fixed-window counter shared by every Backend instance through
 * auth.rate_limit_buckets. One atomic INSERT ... ON CONFLICT per request: the
 * row lock serialises concurrent hits on the same key, and the window is
 * measured with the database clock, so instances with skewed clocks agree.
 *
 * If the query fails (database down, migration not applied yet) the request
 * is counted by the in-memory limiter instead, so limits degrade to
 * per-process rather than disappearing; a warning is logged once per outage.
 */
@Injectable()
export class SharedRateLimiter implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('RateLimit');
  private degraded = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly memory: RateLimiter,
    @Inject(RATE_LIMIT_STORE_KIND) readonly store: RateLimitStoreKind,
  ) {}

  /** Number of requests answered by the fallback since start (for tests/demo). */
  fallbackHits = 0;

  async hit(name: string, clientKey: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    if (this.store === 'memory') return this.memory.hit(`${name}:${clientKey}`, limit, windowMs);
    try {
      const rows = await this.prisma.$queryRaw<BucketRow[]>`
        INSERT INTO "auth"."rate_limit_buckets" AS b ("name", "key_hash", "count", "window_ends_at")
        VALUES (${name}, ${hashRateLimitKey(clientKey)}, 1,
                clock_timestamp() + make_interval(secs => ${windowMs}::double precision / 1000))
        ON CONFLICT ("name", "key_hash") DO UPDATE SET
          "count" = CASE WHEN b."window_ends_at" <= clock_timestamp() THEN 1
                         ELSE LEAST(b."count", 2147483646) + 1 END,
          "window_ends_at" = CASE WHEN b."window_ends_at" <= clock_timestamp() THEN EXCLUDED."window_ends_at"
                                  ELSE b."window_ends_at" END
        RETURNING "count",
                  (EXTRACT(EPOCH FROM ("window_ends_at" - clock_timestamp())) * 1000)::float8 AS retry_ms`;
      const row = rows[0];
      if (this.degraded) {
        this.degraded = false;
        this.logger.log('Shared rate-limit store is reachable again.');
      }
      return {
        allowed: Number(row.count) <= limit,
        retryAfterSeconds: Math.max(1, Math.ceil(Number(row.retry_ms) / 1000)),
      };
    } catch (error) {
      if (!this.degraded) {
        this.degraded = true;
        const type = error instanceof Error ? error.name : 'unknown error';
        this.logger.warn(`Shared rate-limit store failed (${type}); counting in memory for this process.`);
      }
      this.fallbackHits += 1;
      return this.memory.hit(`${name}:${clientKey}`, limit, windowMs);
    }
  }

  /** Deletes buckets whose window ended more than a minute ago. */
  async purgeExpired(): Promise<number> {
    if (this.store === 'memory') return 0;
    try {
      return await this.prisma.$executeRaw`
        DELETE FROM "auth"."rate_limit_buckets"
        WHERE "window_ends_at" < clock_timestamp() - INTERVAL '1 minute'`;
    } catch {
      return 0;
    }
  }

  onApplicationBootstrap(): void {
    if (this.store === 'memory') return;
    this.timer = setInterval(() => void this.purgeExpired(), RATE_LIMIT_CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export function rateLimitStoreFromConfig(config: ConfigService): RateLimitStoreKind {
  return config.get<string>('RATE_LIMIT_STORE') === 'memory' ? 'memory' : 'postgres';
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  /** Disabled under Jest (NODE_ENV=test) so functional tests are not throttled; RATE_LIMIT_FORCE=1 re-enables it. */
  enabled = process.env.NODE_ENV !== 'test' || process.env.RATE_LIMIT_FORCE === '1';

  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: SharedRateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<RateLimitRule | undefined>(RATE_LIMIT_KEY, context.getHandler());
    if (!rule || !this.enabled) return true;
    const http = context.switchToHttp();
    // `user` and `guest` are set by the global AccessGuard, which runs first.
    const request = http.getRequest<Request & { user?: { id: string }; guest?: { id: string } }>();
    const ip = request.ip ?? request.socket?.remoteAddress ?? 'unknown';
    const caller = request.user ? `user:${request.user.id}` : request.guest ? `guest:${request.guest.id}` : null;
    const perCaller = rule.ipLimit !== undefined && caller !== null;
    const checks: Array<[name: string, key: string, limit: number]> = [
      [rule.name, perCaller ? caller : ip, rule.limit],
    ];
    if (perCaller) checks.push([`${rule.name}.ip`, ip, rule.ipLimit!]);
    for (const [name, key, limit] of checks) {
      const result = await this.limiter.hit(name, key, limit, rule.windowMs);
      if (!result.allowed) {
        http.getResponse<Response>().setHeader('Retry-After', String(result.retryAfterSeconds));
        throw new HttpException(
          {
            code: 'rate_limited',
            message: `Too many requests; try again in ${result.retryAfterSeconds} s.`,
            details: { retryAfterSeconds: result.retryAfterSeconds },
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    return true;
  }
}
