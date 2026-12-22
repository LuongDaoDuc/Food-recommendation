/**
 * Set the plan tier of the real (non-demo) user accounts so a person can try Free / Premium month / Premium year
 * (user request 2026-12-21). Never deletes an account; only touches app.subscriptions of the given accounts.
 *
 *   list                                   print every non-demo account with its role and active Premium
 *   set <email>=free|month|year ...         free: end active Premium now; month/year: new premium_month/premium_year
 *                                          period from now (current price), no payment row (not revenue)
 *
 * Run from Backend/: npx ts-node --transpile-only scripts/real-user-tiers.ts <command> ...
 */
import { config } from 'dotenv';
import { join } from 'node:path';
if (process.env.UI_NO_DOTENV !== '1') config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);
import { randomUUID } from 'node:crypto';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const DEMO = /^(demo\.(user|admin)\.|smoke)/i;

async function main() {
  const prisma = createPrismaClient();
  try {
    const [cmd, ...args] = process.argv.slice(2);
    const list = async () => {
      const now = new Date();
      const users = await prisma.user.findMany({ orderBy: { createdAt: 'asc' }, select: { id: true, emailNormalized: true, role: true, isActive: true, createdAt: true } });
      const real = users.filter((u) => !DEMO.test(u.emailNormalized));
      const subs = await prisma.subscription.findMany({ where: { userId: { in: real.map((u) => u.id) }, endsAt: { gt: now }, refundedAt: null }, orderBy: { startsAt: 'asc' } });
      return real.map((u) => ({
        email: u.emailNormalized, role: u.role, active: u.isActive, created: u.createdAt.toISOString().slice(0, 10),
        premium: subs.filter((s) => s.userId === u.id).map((s) => `${s.planCode} ${s.startsAt.toISOString().slice(0, 10)}→${s.endsAt.toISOString().slice(0, 10)}`),
      }));
    };
    if (cmd === 'list') { console.log(JSON.stringify(await list(), null, 2)); return; }
    if (cmd !== 'set' || args.length === 0) throw new Error('usage: list | set <email>=free|month|year ...');
    const plans = Object.fromEntries((await prisma.servicePlan.findMany()).map((p) => [p.code, p]));
    for (const arg of args) {
      const [email, tier] = arg.split('=');
      const user = await prisma.user.findUnique({ where: { emailNormalized: email.toLowerCase() } });
      if (!user || DEMO.test(user.emailNormalized) || user.role !== 'user') throw new Error(`not a real user account: ${email}`);
      const now = new Date();
      await prisma.$transaction(async (tx) => {
        // End any running or future period so the account starts clean at the chosen tier.
        await tx.subscription.updateMany({ where: { userId: user.id, endsAt: { gt: now }, startsAt: { gt: now } }, data: { startsAt: now, endsAt: now } });
        await tx.subscription.updateMany({ where: { userId: user.id, endsAt: { gt: now } }, data: { endsAt: now } });
        if (tier === 'free') return;
        const code = tier === 'month' ? 'premium_month' : tier === 'year' ? 'premium_year' : null;
        if (!code) throw new Error(`unknown tier ${tier}`);
        const plan = plans[code];
        const endsAt = new Date(now);
        endsAt.setMonth(endsAt.getMonth() + plan.months);
        await tx.subscription.create({ data: { id: randomUUID(), userId: user.id, planCode: code, priceVnd: plan.priceVnd, startsAt: now, endsAt } });
      }, { isolationLevel: 'Serializable' });
    }
    console.log(JSON.stringify(await list(), null, 2));
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
