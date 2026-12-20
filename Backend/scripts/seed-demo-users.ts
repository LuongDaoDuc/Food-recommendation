/**
 * Chapter 141: put demo accounts straight into PostgreSQL so the Admin pages can be tried with volume
 * (user decision 2026-12-20). Every account is demo.user.seed.NNN@example.com; nothing else is touched.
 *
 *   seed [count=100] [seed=20261220]   create the accounts (refuses when seed accounts already exist); print a summary
 *   summary                            print the same summary of what is in the database now
 *   cleanup                            delete every demo.user.seed.* account, its sample payments first (payments keep
 *                                      their row with user_id NULL when a user is deleted), then the accounts
 *                                      (profiles, consents, subscriptions go with them); print what was deleted
 *
 * What a seed account gets (random from a fixed seed, so a run can be repeated):
 * - role user; status: about 77 % active, 10 % e-mail not verified, 8 % disabled, 5 % locked for 7 days;
 *   created over the last 90 days, last sign-in between then and now (none when not verified);
 * - one shared random password (argon2id, as at registration), printed once and never stored elsewhere;
 * - 30 % of the active accounts are Premium now (1 or 12 months), 5 % had Premium that ended;
 *   each Premium period has a SAMPLE payment: status paid, bank code SAMPLE, txn_ref SEED…, and no VNPay
 *   transaction number, so the refund route refuses it (payment_not_refundable) and nothing reaches VNPay;
 *   prices are the current ones of app.service_plans;
 * - about 80 % of the verified accounts have a health profile (adults 18–45, BMI 17–36, goals allowed for the BMI
 *   category, 0–2 common health conditions; metrics from the same calculator as the API); a quarter of those share
 *   their health data with administrators (current consent text version).
 * Not touched: daily counts of the Activity page, audit log, meal plans, the real accounts.
 *
 * Run from Backend/: npx ts-node scripts/seed-demo-users.ts <command> ...
 * UI_NO_DOTENV=1: DATABASE_URL comes from the environment (a scratch database).
 */
import { config } from 'dotenv';
import { join } from 'node:path';
if (process.env.UI_NO_DOTENV !== '1') config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import {
  ACTIVITY_LEVELS, ALLOWED_GOALS, checkHealthInput, Gender, Goal, HealthInput,
} from '../src/nutrition/nutrition.calculator';
import { HealthCondition } from '../src/nutrition/health-conditions';
import { HEALTH_SHARING_TEXT_VERSION } from '../src/privacy/health-sharing';

const PREFIX = 'demo.user.seed.';
const SEED_EMAIL = /^demo\.user\.seed\.\d{3}@example\.com$/;
const DAY = 86_400_000;
/** Conditions that need no stage, type or doctor's number (those come with kidney disease and stones). */
const SIMPLE_CONDITIONS: HealthCondition[] = [
  'hypertension', 'high_blood_lipids', 'type2_diabetes', 'iron_deficiency', 'osteoporosis',
  'lactose_intolerance', 'gout', 'fatty_liver', 'reflux_gastritis',
];

/** mulberry32: small, fixed-seed generator (the same seed gives the same accounts). */
function generator(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (min: number, max: number) => min + (max - min) * next();
  const int = (min: number, max: number) => Math.floor(between(min, max + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)];
  const shuffle = <T>(items: T[]): T[] => {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  };
  return { next, between, int, pick, shuffle };
}

/** yyyyMMddHHmmss in GMT+7, as vnp_CreateDate. */
function vnpDate(date: Date): string {
  return new Date(date.getTime() + 7 * 3_600_000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

type Status = 'active' | 'unverified' | 'disabled' | 'locked';

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const prisma = createPrismaClient();
  const seedUsers = async () => (await prisma.user.findMany({
    where: { emailNormalized: { startsWith: PREFIX } }, select: { id: true, emailNormalized: true },
  })).filter((u) => SEED_EMAIL.test(u.emailNormalized));

  const summary = async () => {
    const users = await seedUsers();
    const ids = users.map((u) => u.id);
    const now = new Date();
    const rows = await prisma.user.findMany({
      where: { id: { in: ids } },
      select: { isActive: true, emailVerifiedAt: true, lockedUntil: true, createdAt: true, lastLoginAt: true },
    });
    const status = (r: (typeof rows)[number]): Status => (!r.isActive ? 'disabled'
      : r.lockedUntil && r.lockedUntil > now ? 'locked' : !r.emailVerifiedAt ? 'unverified' : 'active');
    const byStatus: Record<string, number> = {};
    for (const r of rows) byStatus[status(r)] = (byStatus[status(r)] ?? 0) + 1;
    const subs = await prisma.subscription.findMany({ where: { userId: { in: ids } }, select: { userId: true, planCode: true, endsAt: true } });
    const premiumNow = new Set(subs.filter((s) => s.endsAt > now).map((s) => s.userId));
    const payments = await prisma.payment.findMany({
      where: { userId: { in: ids } }, select: { status: true, amountVnd: true, bankCode: true, gatewayTxnNo: true, txnRef: true },
    });
    const health = await prisma.healthProfile.findMany({ where: { userId: { in: ids } }, select: { bmiCategory: true, conditions: true } });
    const bmi: Record<string, number> = {};
    for (const h of health) bmi[h.bmiCategory] = (bmi[h.bmiCategory] ?? 0) + 1;
    const sharing = await prisma.healthSharingConsent.count({ where: { userId: { in: ids }, withdrawnAt: null } });
    const created = rows.map((r) => r.createdAt.getTime());
    return {
      accounts: users.length,
      byStatus,
      createdFrom: created.length ? new Date(Math.min(...created)).toISOString() : null,
      createdTo: created.length ? new Date(Math.max(...created)).toISOString() : null,
      neverSignedIn: rows.filter((r) => !r.lastLoginAt).length,
      premiumNow: premiumNow.size,
      premiumByPlan: Object.fromEntries(['premium_month', 'premium_year'].map((p) => [p, subs.filter((s) => s.planCode === p && s.endsAt > now).length])),
      premiumEnded: new Set(subs.filter((s) => s.endsAt <= now && !premiumNow.has(s.userId)).map((s) => s.userId)).size,
      payments: payments.length,
      paymentsPaidVnd: payments.filter((p) => p.status === 'paid').reduce((sum, p) => sum + p.amountVnd, 0),
      paymentsAllSample: payments.every((p) => p.bankCode === 'SAMPLE' && p.gatewayTxnNo === null && p.txnRef.startsWith('SEED')),
      healthProfiles: health.length,
      bmiCategories: bmi,
      withConditions: health.filter((h) => h.conditions.length > 0).length,
      sharingHealth: sharing,
    };
  };

  try {
    if (command === 'summary') {
      console.log(JSON.stringify(await summary(), null, 2));
      return;
    }

    if (command === 'cleanup') {
      const users = await seedUsers();
      const ids = users.map((u) => u.id);
      const deleted = await prisma.$transaction(async (tx) => {
        const payments = await tx.payment.deleteMany({
          where: { OR: [{ userId: { in: ids } }, { userId: null, txnRef: { startsWith: 'SEED' }, bankCode: 'SAMPLE' }] },
        });
        const accounts = await tx.user.deleteMany({ where: { id: { in: ids } } });
        return { payments: payments.count, accounts: accounts.count };
      });
      console.log(JSON.stringify({ ...deleted, left: (await seedUsers()).length }));
      return;
    }

    if (command !== 'seed') throw new Error('Usage: seed [count] [seed] | summary | cleanup');
    const count = Number(args[0] ?? 100);
    const seed = Number(args[1] ?? 20261220);
    if (!Number.isInteger(count) || count < 1 || count > 999) throw new Error('count must be 1–999');
    if ((await seedUsers()).length > 0) throw new Error('Seed accounts already exist: run cleanup first.');
    const prices = Object.fromEntries((await prisma.servicePlan.findMany({ select: { code: true, months: true, priceVnd: true } }))
      .map((p) => [p.code, p]));
    if (!prices.premium_month || !prices.premium_year) throw new Error('app.service_plans has no Premium plans');

    const r = generator(seed);
    const now = Date.now();
    const password = randomBytes(12).toString('base64url');
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

    // Exact shares, then shuffled: counts do not drift with the seed.
    const share = (p: number) => Math.round(count * p);
    const statuses: Status[] = r.shuffle([
      ...Array<Status>(share(0.10)).fill('unverified'), ...Array<Status>(share(0.08)).fill('disabled'),
      ...Array<Status>(share(0.05)).fill('locked'),
    ].concat(Array<Status>(count).fill('active')).slice(0, count));
    const active = statuses.map((s, i) => (s === 'active' ? i : -1)).filter((i) => i >= 0);
    const premiumOrder = r.shuffle([...active]);
    const premiumNow = new Set(premiumOrder.slice(0, share(0.30)));
    const premiumEnded = new Set(premiumOrder.slice(share(0.30), share(0.30) + share(0.05)));

    let made = 0;
    for (let i = 0; i < count; i++) {
      const status = statuses[i];
      const id = randomUUID();
      const email = `${PREFIX}${String(i + 1).padStart(3, '0')}@example.com`;
      const createdAt = new Date(now - r.between(0.5, 90) * DAY);
      const verified = status !== 'unverified';
      const lastLoginAt = verified ? new Date(createdAt.getTime() + r.next() * (now - createdAt.getTime())) : null;
      await prisma.$transaction(async (tx) => {
        await tx.user.create({
          data: {
            id, emailNormalized: email, emailDisplay: email, passwordHash, role: 'user',
            isActive: status !== 'disabled',
            emailVerifiedAt: verified ? new Date(createdAt.getTime() + r.between(1, 30) * 60_000) : null,
            lockedUntil: status === 'locked' ? new Date(now + 7 * DAY) : null,
            failedLoginCount: status === 'locked' ? 5 : 0,
            createdAt, updatedAt: createdAt, lastLoginAt,
          },
        });

        if (verified && r.next() < 0.8) {
          const gender: Gender = r.next() < 0.5 ? 'male' : 'female';
          const heightCm = Math.round(gender === 'male' ? r.between(160, 185) : r.between(150, 172));
          const bmiWanted = r.between(17, 36);
          const weightKg = Math.round(bmiWanted * (heightCm / 100) ** 2 * 10) / 10;
          const conditions = r.next() < 0.35
            ? [...new Set(Array.from({ length: r.int(1, 2) }, () => r.pick(SIMPLE_CONDITIONS)))]
            : [];
          const base: Omit<HealthInput, 'goal'> = {
            gender, age: r.int(18, 45), heightCm, weightKg, activityLevel: r.pick(ACTIVITY_LEVELS), conditions,
          };
          const category = checkHealthInput({ ...base, goal: 'maintain' }).bmiCategory;
          let goal: Goal = r.pick(ALLOWED_GOALS[category]);
          let metrics;
          try {
            metrics = checkHealthInput({ ...base, goal });
          } catch {
            goal = 'maintain'; // No deficit possible at this weight: the API asks for another goal; maintain always works.
            metrics = checkHealthInput({ ...base, goal });
          }
          await tx.healthProfile.create({
            data: {
              userId: id, gender, age: base.age, heightCm, weightKg, activityLevel: base.activityLevel, goal, conditions,
              bmi: metrics.bmi, bmiCategory: metrics.bmiCategory, bodyFatPercentage: metrics.bodyFatPercentage,
              bodyFatCategory: metrics.bodyFatCategory, bmrKcal: metrics.bmrKcal, tdeeKcal: metrics.tdeeKcal,
              targetDailyCalories: metrics.targetDailyCalories, createdAt, updatedAt: createdAt,
            },
          });
          if (r.next() < 0.25) {
            await tx.healthSharingConsent.create({
              data: {
                id: randomUUID(), userId: id, textVersion: HEALTH_SHARING_TEXT_VERSION,
                grantedAt: new Date(createdAt.getTime() + r.next() * (now - createdAt.getTime())),
              },
            });
          }
        }

        if (premiumNow.has(i) || premiumEnded.has(i)) {
          const plan = premiumNow.has(i) && r.next() < 0.3 ? prices.premium_year : prices.premium_month;
          const ageDays = (now - createdAt.getTime()) / DAY;
          // Now: started within the last 25 days (still running). Ended: started 35–90 days ago, one month, so over.
          const startsAt = premiumNow.has(i)
            ? new Date(now - r.between(0, Math.min(25, ageDays)) * DAY)
            : new Date(createdAt.getTime() + r.between(0, Math.max(0, ageDays - 31)) * DAY);
          if (premiumEnded.has(i) && ageDays < 32) return; // too new to have had a month that ended
          const months = premiumEnded.has(i) ? 1 : plan.months;
          const code = premiumEnded.has(i) ? 'premium_month' : plan.code;
          const priceVnd = premiumEnded.has(i) ? prices.premium_month.priceVnd : plan.priceVnd;
          const endsAt = new Date(startsAt);
          endsAt.setMonth(endsAt.getMonth() + months);
          const subscriptionId = randomUUID();
          await tx.subscription.create({ data: { id: subscriptionId, userId: id, planCode: code, priceVnd, startsAt, endsAt, createdAt: startsAt } });
          const createdPay = new Date(startsAt.getTime() - 2 * 60_000);
          await tx.payment.create({
            data: {
              id: randomUUID(), userId: id, gateway: 'vnpay', txnRef: `SEED${String(i + 1).padStart(3, '0')}${vnpDate(createdPay)}`,
              planCode: code, months, listPriceVnd: priceVnd, amountVnd: priceVnd, status: 'paid',
              gatewayCreateDate: vnpDate(createdPay), gatewayTxnNo: null, bankCode: 'SAMPLE', responseCode: '00',
              gatewayPayDate: vnpDate(startsAt), subscriptionId, createdAt: createdPay,
              expiresAt: new Date(createdPay.getTime() + 15 * 60_000), paidAt: startsAt,
            },
          });
        }
      });
      made++;
    }
    console.log(JSON.stringify({ made, seed, password, summary: await summary() }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
