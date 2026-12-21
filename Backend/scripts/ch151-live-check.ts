/**
 * Chapter 151 (U9) on the real PostgreSQL: the last-day reminder is queued for the right demo accounts only.
 * Creates demo.user.<run>.* accounts, runs PlanReminderService.runOnce twice at 09:00 local time with an
 * EncryptedEmailOutbox under a throw-away key (nothing can be delivered: no worker has that key), opens
 * the queued e-mail with the same key, then deletes the demo accounts (their plans, preferences and outbox
 * rows go with them). Stops before running if any account that turned reminders on is not a demo account.
 *
 * Run from Backend/: npx ts-node scripts/ch151-live-check.ts <out.json>
 */
import { config } from 'dotenv';
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { EncryptedEmailOutbox } from '../src/auth/email/encrypted-email-outbox';
import { renderPlanReminder } from '../src/auth/email/email-templates';
import { OutboxCrypto } from '../src/auth/email/outbox-crypto';
import { DEFAULT_TIME_ZONE } from '../src/common/time-zone';
import { localDateAndHour } from '../src/notifications/plan-reminder';
import { PlanReminderService } from '../src/notifications/plan-reminder.service';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);
const DAY_MS = 86_400_000;

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error('usage: ch151-live-check.ts <out.json>');
  const prisma = createPrismaClient();
  const run = `r${Date.now().toString(36)}`;
  const timeZone = process.env.APP_TIME_ZONE ?? DEFAULT_TIME_ZONE;
  const checks: { name: string; ok: boolean; detail?: unknown }[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name, ok, detail });
  try {
    const optedIn = await prisma.emailPreference.findMany({ where: { planReminder: true }, select: { user: { select: { emailNormalized: true } } } });
    const real = optedIn.filter((row) => !/^demo\.user\./.test(row.user.emailNormalized));
    if (real.length > 0) throw new Error(`${real.length} non-demo account(s) turned reminders on; not running.`);

    // 09:00 local today (found from the zone itself, so the script works in any APP_TIME_ZONE).
    const today = localDateAndHour(timeZone, new Date()).date;
    let now = new Date(`${today}T09:00:00Z`);
    now = new Date(now.getTime() - (localDateAndHour(timeZone, now).hour - 9) * 3_600_000);
    check('clock is 09:00 local today', localDateAndHour(timeZone, now).date === today && localDateAndHour(timeZone, now).hour === 9,
      { timeZone, now: now.toISOString() });

    const hash = (p: string) => argon2.hash(p, { type: argon2.argon2id });
    const ids: Record<string, string> = {};
    for (const tag of ['due', 'newer', 'off', 'disabled']) {
      const email = `demo.user.${run}.${tag}@example.com`;
      ids[tag] = (await provisionAccount(prisma, hash, { email, password: `${randomBytes(12).toString('base64url')}-1`, role: 'user' })).id;
    }
    await prisma.user.update({ where: { id: ids.disabled }, data: { isActive: false } });
    const day = (offset: number) => new Date(new Date(`${today}T00:00:00Z`).getTime() + offset * DAY_MS);
    const plan = async (userId: string, startOffset: number, days: number, createdAt: Date) => {
      const id = randomUUID();
      await prisma.mealPlan.create({
        data: { id, userId, startDate: day(startOffset), days, mealsPerDay: 3, targetDailyCalories: 2000, goal: 'maintain', strategy: 'test', createdAt },
      });
      return id;
    };
    const earlier = new Date(now.getTime() - 2 * DAY_MS);
    const plans = {
      due: await plan(ids.due, -6, 7, earlier),            // ends today, newest
      newerOld: await plan(ids.newer, -6, 7, earlier),     // ends today, but not the newest
      newerNew: await plan(ids.newer, -1, 3, now),         // newest, ends in two days
      off: await plan(ids.off, -2, 3, earlier),            // ends today, reminders off
      disabled: await plan(ids.disabled, -2, 3, earlier),  // ends today, account disabled
    };
    for (const tag of ['due', 'newer', 'disabled']) {
      await prisma.emailPreference.create({ data: { userId: ids[tag], planReminder: true, language: tag === 'due' ? 'vi' : 'en' } });
    }

    const crypto = new OutboxCrypto(randomBytes(32), `ch151-${run}`);
    const configStub = { get: (key: string, fallback?: string) => (key === 'APP_TIME_ZONE' ? timeZone : fallback) };
    const service = new PlanReminderService(prisma as never, configStub as never, new EncryptedEmailOutbox(crypto));
    const first = await service.runOnce(now);
    const second = await service.runOnce(new Date(now.getTime() + 3_600_000));
    check('first run queues exactly one reminder', first === 1, first);
    check('second run an hour later queues none', second === 0, second);

    const sent = await prisma.mealPlan.findMany({ where: { id: { in: Object.values(plans) } }, select: { id: true, reminderSentAt: true } });
    const marked = sent.filter((p) => p.reminderSentAt !== null).map((p) => p.id);
    check('only the due plan is marked', marked.length === 1 && marked[0] === plans.due, marked);

    const rows = await prisma.emailOutbox.findMany({
      where: { userId: { in: Object.values(ids) } },
      select: { id: true, userId: true, messageType: true, status: true, payloadExpiresAt: true, payloadCiphertext: true, payloadNonce: true, wrappedDataKey: true, encryptionKeyId: true },
    });
    check('one pending plan_reminder row, for the due account', rows.length === 1 && rows[0].userId === ids.due
      && rows[0].messageType === 'plan_reminder' && rows[0].status === 'pending', rows.map((r) => ({ type: r.messageType, status: r.status })));
    const row = rows[0];
    const payload = crypto.decrypt(row.id, row.messageType, {
      payloadCiphertext: row.payloadCiphertext!, payloadNonce: row.payloadNonce!, wrappedDataKey: row.wrappedDataKey!, encryptionKeyId: row.encryptionKeyId,
    });
    check('payload holds only address, language and plan start', payload.recipient === `demo.user.${run}.due@example.com`
      && payload.language === 'vi' && payload.planStart === day(-6).toISOString().slice(0, 10) && payload.rawToken === ''
      && payload.subject === undefined && payload.reply === undefined, { language: payload.language, planStart: payload.planStart });
    check('ciphertext does not contain the address', !Buffer.from(row.payloadCiphertext!).toString('latin1').includes('demo.user.'));
    const hoursLeft = (row.payloadExpiresAt.getTime() - now.getTime()) / 3_600_000;
    check('unsent reminder expires at the end of the local day', hoursLeft === 15, hoursLeft);
    const email = renderPlanReminder({ publicUrl: 'http://localhost:5173', planStart: payload.planStart!, language: payload.language });
    check('the e-mail is the Vietnamese reminder with both links', email.subject.includes('ngày cuối')
      && email.text.includes('http://localhost:5173/meal-plans') && email.text.includes('http://localhost:5173/account'), email.subject);

    writeFileSync(out, JSON.stringify({ chapter: 151, run, generatedUtc: new Date().toISOString(), timeZone,
      passed: checks.filter((c) => c.ok).length, total: checks.length, checks }, null, 1));
    console.log(JSON.stringify({ passed: checks.filter((c) => c.ok).length, total: checks.length, failed: checks.filter((c) => !c.ok).map((c) => c.name) }));
  } finally {
    const removed = await prisma.user.deleteMany({ where: { emailNormalized: { startsWith: `demo.user.${run}.` } } });
    console.log(JSON.stringify({ cleanup: removed.count }));
    await prisma.$disconnect();
  }
}

void main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
