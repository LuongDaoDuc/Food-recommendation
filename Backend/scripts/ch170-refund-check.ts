/**
 * Ch.170: read-only check on the real database after the migration partial_refunds and the Playwright premium run.
 * Prints JSON: the constraint exists, refunded/refunding rows all have refund_amount_vnd within 1..amount_vnd, and the
 * row of the given order (txnRef or payment id) with its amount.
 *
 * Run from Backend/: npx ts-node --transpile-only scripts/ch170-refund-check.ts <payment id>
 */
import { config } from 'dotenv';
import { join } from 'node:path';
if (process.env.UI_NO_DOTENV !== '1') config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);
import { createPrismaClient } from '../src/prisma/prisma-client-options';

async function main() {
  const prisma = createPrismaClient();
  try {
    const id = process.argv[2];
    const constraint = await prisma.$queryRaw<Array<{ conname: string }>>`
      SELECT conname FROM pg_constraint WHERE conname = 'payments_refund_amount_check'`;
    const rows = await prisma.payment.findMany({
      where: { status: { in: ['refunding', 'refunded'] } },
      select: { id: true, status: true, amountVnd: true, refundAmountVnd: true },
    });
    const bad = rows.filter((r) => r.refundAmountVnd === null || r.refundAmountVnd < 1 || r.refundAmountVnd > r.amountVnd);
    const target = id ? await prisma.payment.findUnique({
      where: { id }, select: { status: true, amountVnd: true, refundAmountVnd: true, userId: true },
    }) : null;
    const paidWithAmount = await prisma.payment.count({ where: { status: { in: ['paid', 'pending', 'failed'] }, refundAmountVnd: { not: null } } });
    console.log(JSON.stringify({
      constraint: constraint.length === 1, refundRows: rows.length, refundRowsBad: bad.length,
      fullRefundRows: rows.filter((r) => r.refundAmountVnd === r.amountVnd).length,
      notRefundedWithAmount: paidWithAmount, target,
    }));
  } finally {
    await prisma.$disconnect();
  }
}

void main();
