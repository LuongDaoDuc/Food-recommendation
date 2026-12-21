import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { addDailyCount } from '../common/daily-counts';
import { withDatabase } from '../common/prisma-errors';
import { DEFAULT_TIME_ZONE } from '../common/time-zone';
import { PrismaService } from '../prisma/prisma.service';

/** Trial period of a guest session in days (7 from chapter 33; 3 from chapter 93, user decision). */
export const GUEST_TRIAL_DAYS = 3;
export const GUEST_TRIAL_MS = GUEST_TRIAL_DAYS * 24 * 60 * 60 * 1000;
/** Longest guest meal plan: no longer than the trial, so every day can still be opened (chapter 93). */
export const GUEST_MAX_PLAN_DAYS = GUEST_TRIAL_DAYS;
/**
 * Ch.158 (logic review, user decision 2026-12-21): meal plans one guest session can make in its trial (a team choice,
 * no source). Before there was no limit, so a guest could make more plans than a Free account (4 a month).
 */
export const GUEST_MAX_PLANS = 2;
/** Days an expired guest session, no longer usable, is kept before deletion (30 until chapter 82; user decision). */
export const DEFAULT_GUEST_RETENTION_DAYS = 7;
export const DAY_MS = 24 * 60 * 60 * 1000;

const TOKEN_PATTERN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i;

export type GuestValidation =
  | { status: 'ok'; id: string; expiresAt: Date }
  | { status: 'expired'; id: string; expiresAt: Date }
  | { status: 'invalid' };

function sha256(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(createHash('sha256').update(value, 'utf8').digest());
}

/**
 * Guest sessions: an anonymous trial identity stored in app.guest_sessions.
 * The token "<sessionId>.<secret>" is returned once; only its SHA-256 is
 * stored. No IP address, e-mail or body metric is kept on the session.
 */
@Injectable()
export class GuestSessionService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async create(now: Date = new Date()): Promise<{ token: string; id: string; expiresAt: Date }> {
    const id = randomUUID();
    const token = `${id}.${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(now.getTime() + GUEST_TRIAL_MS);
    await withDatabase(() =>
      this.prisma.guestSession.create({
        data: { id, tokenHash: sha256(token), createdAt: now, lastSeenAt: now, expiresAt },
      }),
    );
    // Ch.135 (A6): counted per day without the session id, so the count outlives the session.
    await addDailyCount(this.prisma, 'guest_sessions', this.config?.get<string>('APP_TIME_ZONE') ?? DEFAULT_TIME_ZONE, now);
    return { token, id, expiresAt };
  }

  /**
   * Ch.158: takes one of the session's GUEST_MAX_PLANS plans before the plan is made, in one conditional statement
   * so two requests at once cannot both take the last one. Returns the function that gives it back when making
   * the plan failed.
   */
  async reservePlan(id: string): Promise<() => Promise<void>> {
    const rows = await withDatabase(() => this.prisma.$queryRaw<{ plans_made: number }[]>`
      UPDATE "app"."guest_sessions" SET "plans_made" = "plans_made" + 1
      WHERE "id" = ${id}::uuid AND "plans_made" < ${GUEST_MAX_PLANS}
      RETURNING "plans_made"`);
    if (rows.length === 0) {
      throw new ForbiddenException({
        code: 'guest_plan_limit_reached',
        message: `A guest can make ${GUEST_MAX_PLANS} meal plans; create a free account to make more.`,
        details: { limit: GUEST_MAX_PLANS },
      });
    }
    return async () => {
      await withDatabase(() => this.prisma.$executeRaw`
        UPDATE "app"."guest_sessions" SET "plans_made" = "plans_made" - 1
        WHERE "id" = ${id}::uuid AND "plans_made" > 0`);
    };
  }

  async validate(token: unknown, now: Date = new Date()): Promise<GuestValidation> {
    if (typeof token !== 'string' || token.length > 200) return { status: 'invalid' };
    const match = TOKEN_PATTERN.exec(token);
    if (!match) return { status: 'invalid' };
    const session = await withDatabase(() =>
      this.prisma.guestSession.findUnique({
        where: { id: match[1].toLowerCase() },
        select: { id: true, tokenHash: true, expiresAt: true, lastSeenAt: true },
      }),
    );
    if (!session) return { status: 'invalid' };
    const stored = Buffer.from(session.tokenHash);
    const presented = Buffer.from(sha256(token));
    if (stored.length !== presented.length || !timingSafeEqual(stored, presented)) {
      return { status: 'invalid' };
    }
    if (session.expiresAt <= now) {
      return { status: 'expired', id: session.id, expiresAt: session.expiresAt };
    }
    // Coarse activity marker (at most one write per minute per session).
    if (now.getTime() - session.lastSeenAt.getTime() > 60_000) {
      await withDatabase(() =>
        this.prisma.guestSession.update({ where: { id: session.id }, data: { lastSeenAt: now } }),
      );
    }
    return { status: 'ok', id: session.id, expiresAt: session.expiresAt };
  }

  async summary(id: string, now: Date = new Date()) {
    const session = await withDatabase(() =>
      this.prisma.guestSession.findUniqueOrThrow({
        where: { id },
        select: { createdAt: true, expiresAt: true, _count: { select: { mealPlans: true } } },
      }),
    );
    return {
      createdAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      remainingSeconds: Math.max(0, Math.floor((session.expiresAt.getTime() - now.getTime()) / 1000)),
      mealPlans: session._count.mealPlans,
    };
  }

  /** End the trial early; the guest's meal plans are deleted with it (ON DELETE CASCADE). */
  async end(id: string): Promise<void> {
    await withDatabase(() => this.prisma.guestSession.deleteMany({ where: { id } }));
  }

  /**
   * Delete guest sessions whose trial ended more than `retentionDays` ago;
   * their meal plans go with them (ON DELETE CASCADE). Returns the count.
   */
  async purgeExpired(retentionDays: number, now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
    const deleted = await withDatabase(() =>
      this.prisma.guestSession.deleteMany({ where: { expiresAt: { lt: cutoff } } }),
    );
    return deleted.count;
  }

  async savePreferences(id: string, preferences: Prisma.InputJsonObject): Promise<void> {
    await withDatabase(() => this.prisma.guestSession.update({ where: { id }, data: { preferences } }));
  }
}
