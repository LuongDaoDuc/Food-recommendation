/**
 * DB helpers for the Playwright UI tests (chapter 37). The browser tests drive
 * the real UI; this script only does what a browser cannot:
 *
 *   admin <email>                 create a verified demo admin, print {email, password}
 *   user <email>                  (ch.43) create a verified demo user, print {email, password}
 *   old-password-user <email>     (ch.81) same, with a letters-only password as the earlier policy allowed
 *   exists <email>                (ch.43) print {email, exists}
 *   state <email>                 print sessions by revoke reason + audit event types of one account
 *   cleanup <run> [guestId ...]   delete demo.user.<run>* / demo.admin.<run>* and the given guest sessions
 *                                 (ch.131: and the recipes those admins hid)
 *   dead-letter <email>           (ch.42) create an UNVERIFIED demo user whose verification e-mail is a
 *                                 dead_letter outbox row (smtp_550, payload purged, as the worker leaves
 *                                 it); print {email, password, outboxId}
 *   reset-rate-limits             (ch.47) delete the auth.rate_limit_buckets rows of the loopback
 *                                 addresses (127.0.0.1, ::ffff:127.0.0.1, ::1) only; print {deleted}.
 *                                 Since the counters live in PostgreSQL, restarting the Backend no
 *                                 longer resets them (guest.create allows 30 per hour), so the UI
 *                                 test run calls this once before it starts (e2e/global-setup.ts).
 *   user-plan <email>             (ch.134) add one empty 1-day plan to that demo account (needs no ML);
 *                                 print {planId}
 *   premium <email> [year]        (ch.138; year: ch.164) give that demo account a running 1-month (12-month) Premium subscription (no payment
 *                                 row; the VNPay flow has its own test); print {endsAt}
 *   guest-plan <guestId>          (ch.82) add one empty 1-day plan to that guest session (needs no ML);
 *                                 print {planId}
 *   set-dishes <guestId> <planId> <recipeId> [recipeId ...]
 *                                 (ch.75) give the first meals of that guest's plan these dishes, so that a
 *                                 test knows what the page must show; print {updated}
 *   forget-filters <guestId> <planId>
 *                                 (ch.75) set that guest plan's preference_filters to NULL, as plans made
 *                                 before ch.58 have it; print {updated, isNull, otherPlansWithNull}
 *                                 (the last one only counts rows; those plans are not read or changed)
 *
 * Only demo.user.* / demo.admin.* emails are accepted (the user's real accounts
 * are never touched). Passwords are random and only printed to the caller.
 *
 * Run from Backend/: npx ts-node scripts/ui-test-fixtures.ts <command> ...
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';

// UI_NO_DOTENV=1: everything comes from the environment (a scratch database).
if (process.env.UI_NO_DOTENV !== '1') config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const DEMO = /^demo\.(user|admin)\.[a-z0-9]+(\.[a-z0-9]+)?@example\.com$/;
const RUN = /^[a-z0-9]{4,20}$/;
/** Same strings RateLimitGuard hashes for a local browser (request.ip). */
const LOOPBACK_KEYS = ['127.0.0.1', '::ffff:127.0.0.1', '::1'];

function demoEmail(email: string | undefined): string {
  const e = (email ?? '').trim().toLowerCase();
  if (!DEMO.test(e)) throw new Error(`Refusing non-demo email: ${email}`);
  return e;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const prisma = createPrismaClient();
  try {
    if (command === 'admin') {
      const email = demoEmail(args[0]);
      if (!email.startsWith('demo.admin.')) throw new Error('admin email must start with demo.admin.');
      const password = `${randomBytes(18).toString('base64url')}-1`;
      await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }), { email, password, role: 'admin' });
      console.log(JSON.stringify({ email, password }));
    } else if (command === 'user') {
      const email = demoEmail(args[0]);
      if (!email.startsWith('demo.user.')) throw new Error('user email must start with demo.user.');
      const password = `${randomBytes(18).toString('base64url')}-1`;
      await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }), { email, password, role: 'user' });
      console.log(JSON.stringify({ email, password }));
    } else if (command === 'old-password-user') {
      const email = demoEmail(args[0]);
      if (!email.startsWith('demo.user.')) throw new Error('old-password-user email must start with demo.user.');
      // Letters only: allowed before ch.81, refused for new passwords now.
      const password = Array.from(randomBytes(20), (b) => String.fromCharCode(97 + (b % 26))).join('');
      await prisma.user.create({
        data: {
          id: randomUUID(), emailNormalized: email, emailDisplay: email, role: 'user', isActive: true,
          emailVerifiedAt: new Date(), passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
        },
      });
      console.log(JSON.stringify({ email, password }));
    } else if (command === 'exists') {
      const email = demoEmail(args[0]);
      const user = await prisma.user.findUnique({ where: { emailNormalized: email }, select: { id: true } });
      console.log(JSON.stringify({ email, exists: user !== null }));
    } else if (command === 'state') {
      const email = demoEmail(args[0]);
      const user = await prisma.user.findUnique({ where: { emailNormalized: email }, select: { id: true } });
      if (!user) throw new Error('no such user');
      const sessions = await prisma.session.groupBy({ by: ['revokeReason'], where: { userId: user.id }, _count: { _all: true } });
      const audit = await prisma.auditEvent.findMany({ where: { targetUserId: user.id }, select: { eventType: true } });
      const plans = await prisma.mealPlan.count({ where: { userId: user.id } });
      console.log(JSON.stringify({
        sessionsByRevokeReason: Object.fromEntries(sessions.map((s) => [s.revokeReason ?? 'active', s._count._all])),
        auditEventTypes: [...new Set(audit.map((a) => a.eventType))].sort(),
        mealPlans: plans,
      }));
    } else if (command === 'cleanup') {
      const run = (args[0] ?? '').toLowerCase();
      if (!RUN.test(run)) throw new Error('bad run id');
      const guestIds = args.slice(1).filter((g) => /^[0-9a-f-]{36}$/i.test(g));
      const users = await prisma.user.findMany({
        where: { OR: [{ emailNormalized: { startsWith: `demo.user.${run}` } }, { emailNormalized: { startsWith: `demo.admin.${run}` } }] },
        select: { id: true, emailNormalized: true },
      });
      const ids = users.filter((u) => DEMO.test(u.emailNormalized)).map((u) => u.id);
      // Ch.132: guest questions of this run. Account questions go with the account (cascade). A guest
      // question is found by its session, by a demo.guest.<run> address while open, or by the
      // ticket id in the audit event of a demo administrator who answered or closed it.
      const handled = await prisma.auditEvent.findMany({
        where: { actorUserId: { in: ids }, eventType: { in: ['admin.support_replied', 'admin.support_closed'] } },
        select: { metadata: true },
      });
      const handledIds = handled.map((e) => (e.metadata as { ticketId?: unknown } | null)?.ticketId)
        .filter((id): id is string => typeof id === 'string');
      const q = await prisma.supportTicket.deleteMany({
        where: {
          userId: null,
          OR: [{ id: { in: handledIds } }, { guestSessionId: { in: guestIds } }, { contactEmail: { startsWith: `demo.guest.${run}` } }],
        },
      });
      const g = guestIds.length ? await prisma.guestSession.deleteMany({ where: { id: { in: guestIds } } }) : { count: 0 };
      const removed = await prisma.$transaction([
        prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: { in: ids } }, { actorUserId: { in: ids } }] } }),
        // Ch.131: a recipe a demo admin hid and the test did not unhide (hidden_by has no foreign key).
        prisma.hiddenRecipe.deleteMany({ where: { hiddenBy: { in: ids } } }),
        // Ch.133: announcements a demo admin published (created_by has no foreign key); reads go with them.
        prisma.announcement.deleteMany({ where: { createdBy: { in: ids } } }),
        prisma.mealPlan.deleteMany({ where: { userId: { in: ids } } }),
        // Ch.137: payments of demo accounts (sandbox, test data) and discount codes a demo admin added (created_by has no foreign key).
        prisma.payment.deleteMany({ where: { userId: { in: ids } } }),
        prisma.discountCode.deleteMany({ where: { createdBy: { in: ids } } }),
        // Ch.138: sponsors, products and campaigns a demo admin added (created_by has no foreign key); their daily
        // counts go with the campaigns (cascade). Campaigns first: products and campaigns restrict deleting a sponsor.
        prisma.sponsorCampaign.deleteMany({ where: { createdBy: { in: ids } } }),
        prisma.sponsoredProduct.deleteMany({ where: { createdBy: { in: ids } } }),
        prisma.sponsor.deleteMany({ where: { createdBy: { in: ids } } }),
        prisma.user.deleteMany({ where: { id: { in: ids } } }),
      ]);
      // Ch.138: the three sponsor deletes are the 7th to 9th steps of the transaction.
      const [campaigns, products, sponsors] = removed.slice(6, 9).map((r) => r.count);
      console.log(JSON.stringify({ guestSessions: g.count, users: ids.length, guestQuestions: q.count, sponsors, sponsoredProducts: products, sponsorCampaigns: campaigns }));
    } else if (command === 'dead-letter') {
      const email = demoEmail(args[0]);
      if (!email.startsWith('demo.user.')) throw new Error('dead-letter email must start with demo.user.');
      const password = `${randomBytes(18).toString('base64url')}-1`;
      const userId = randomUUID();
      const outboxId = randomUUID();
      const now = new Date();
      const created = new Date(now.getTime() - 5 * 60_000);
      await prisma.$transaction([
        prisma.user.create({
          data: {
            id: userId, emailNormalized: email, emailDisplay: email, role: 'user', isActive: true, emailVerifiedAt: null,
            passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
          },
        }),
        prisma.emailOutbox.create({
          data: {
            id: outboxId, userId, messageType: 'verify_email', status: 'dead_letter', attemptCount: 1, maxAttempts: 5,
            nextAttemptAt: created, payloadExpiresAt: new Date(created.getTime() + 24 * 3_600_000),
            payloadPurgedAt: now, lastErrorCode: 'smtp_550', createdAt: created, finishedAt: now,
          },
        }),
      ]);
      console.log(JSON.stringify({ email, password, outboxId }));
    } else if (command === 'user-plan') {
      // demoEmail only builds demo.* addresses, so this never touches a real account.
      const user = await prisma.user.findUnique({ where: { emailNormalized: demoEmail(args[0]) }, select: { id: true } });
      if (!user) throw new Error('no such demo account');
      const planId = randomUUID();
      await prisma.$executeRaw`
        INSERT INTO "app"."meal_plans"
          ("id","user_id","start_date","days","meals_per_day","target_daily_calories","goal","strategy")
        VALUES (${planId}::uuid, ${user.id}::uuid, CURRENT_DATE, 1, 3, 2000, 'custom', 'test')`;
      console.log(JSON.stringify({ planId }));
    } else if (command === 'user-plan-private') {
      // Ch.150: a plan with a note, health conditions, blood type and a potassium limit, to check that
      // a share link shows none of them. One dish (Food.com 38), so the page has a dish row.
      const user = await prisma.user.findUnique({ where: { emailNormalized: demoEmail(args[0]) }, select: { id: true } });
      if (!user) throw new Error('no such demo account');
      const planId = randomUUID();
      await prisma.mealPlan.create({
        data: {
          id: planId, userId: user.id, startDate: new Date(new Date().toISOString().slice(0, 10)), days: 1, mealsPerDay: 3,
          targetDailyCalories: 2000, goal: 'maintain', strategy: 'test', name: 'Shared plan',
          note: 'Private note after my check-up',
          preferenceFilters: { cuisines: [], dietary: [], bloodType: 'A', conditions: ['hypertension'], potassiumLimitMg: 2000 },
          items: {
            create: [{
              id: randomUUID(), dayIndex: 0, position: 0, slot: 'lunch', recipeId: 38, recipeName: 'Low-Fat Berry Blue Frozen Dessert',
              calories: 170.9, servings: 1, suggestedServings: 1, targetCalories: 2000, fiberG: 3.6, sugarG: 30,
            }],
          },
        },
      });
      console.log(JSON.stringify({ planId }));
    } else if (command === 'premium') {
      const user = await prisma.user.findUnique({ where: { emailNormalized: demoEmail(args[0]) }, select: { id: true } });
      if (!user) throw new Error('no such demo account');
      const endsAt = new Date(Date.now() + (args[1] === 'year' ? 365 : 30) * 86_400_000);
      await prisma.subscription.create({
        data: { id: randomUUID(), userId: user.id, planCode: args[1] === 'year' ? 'premium_year' : 'premium_month', priceVnd: args[1] === 'year' ? 490000 : 49000, startsAt: new Date(Date.now() - 60_000), endsAt },
      });
      console.log(JSON.stringify({ endsAt: endsAt.toISOString() }));
    } else if (command === 'guest-plan') {
      const guest = await prisma.guestSession.findUnique({ where: { id: args[0] ?? '' }, select: { id: true } });
      if (!guest) throw new Error('no such guest session');
      const planId = randomUUID();
      await prisma.$executeRaw`
        INSERT INTO "app"."meal_plans"
          ("id","guest_session_id","start_date","days","meals_per_day","target_daily_calories","goal","strategy")
        VALUES (${planId}::uuid, ${guest.id}::uuid, CURRENT_DATE, 1, 3, 2000, 'custom', 'test')`;
      console.log(JSON.stringify({ planId }));
    } else if (command === 'set-dishes' || command === 'forget-filters') {
      const [guestSessionId, planId, ...recipeIds] = args;
      if (!guestSessionId || !planId) throw new Error('guestId and planId are required.');
      // Accounts' plans have no guest session, so this can never match one.
      const plan = await prisma.mealPlan.findFirst({
        where: { id: planId, guestSessionId, userId: null },
        include: { items: { orderBy: [{ dayIndex: 'asc' }, { position: 'asc' }] } },
      });
      if (!plan) throw new Error('no such guest plan');
      if (command === 'set-dishes') {
        const ids = recipeIds.map(Number);
        if (!ids.length || ids.length > plan.items.length || !ids.every((id) => Number.isInteger(id) && id > 0)) {
          throw new Error('bad recipe ids');
        }
        await prisma.$transaction(ids.map((recipeId, i) => prisma.mealPlanItem.update({
          where: { id: plan.items[i].id }, data: { recipeId, recipeName: `test dish ${recipeId}`, servings: 1.5 },
        })));
        console.log(JSON.stringify({ updated: ids.length }));
      } else {
        const updated = await prisma.$executeRaw`
          UPDATE "app"."meal_plans" SET "preference_filters" = NULL
          WHERE "id" = ${plan.id}::uuid AND "guest_session_id" = ${guestSessionId}::uuid`;
        const [row] = await prisma.$queryRaw<Array<{ is_null: boolean; others: number }>>`
          SELECT (SELECT "preference_filters" IS NULL FROM "app"."meal_plans" WHERE "id" = ${plan.id}::uuid) AS is_null,
                 (SELECT count(*)::int FROM "app"."meal_plans"
                  WHERE "preference_filters" IS NULL AND "id" <> ${plan.id}::uuid) AS others`;
        console.log(JSON.stringify({ updated, isNull: row.is_null, otherPlansWithNull: row.others }));
      }
    } else if (command === 'reset-rate-limits') {
      const hashes = LOOPBACK_KEYS.map((k) => createHash('sha256').update(k, 'utf8').digest());
      let deleted = 0;
      for (const h of hashes) {
        deleted += await prisma.$executeRaw`DELETE FROM "auth"."rate_limit_buckets" WHERE "key_hash" = ${h}`;
      }
      console.log(JSON.stringify({ deleted }));
    } else {
      throw new Error(
        'usage: admin <email> | user <email> | exists <email> | state <email> | cleanup <run> [guestId...] | ' +
          'dead-letter <email> | user-plan <email> | premium <email> [year] | guest-plan <guestId> | set-dishes <guestId> <planId> <recipeId...> | forget-filters <guestId> <planId> | ' +
          'reset-rate-limits',
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
