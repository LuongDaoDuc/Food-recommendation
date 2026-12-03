/**
 * Ch.80: hình dạng thật của lỗi trùng email (P2002) với Prisma 7 + adapter-pg.
 * Ch.48 chỉ kiểm tra mã P2002, không kiểm tra `meta` mà AuthService.register dùng.
 *
 * Hai lệnh create trùng email nằm trong cùng một transaction: lệnh thứ hai lỗi
 * nên PostgreSQL hủy cả transaction, không có dòng nào được lưu. Script đếm lại
 * để xác nhận. Chỉ dùng email `demo.user.<run>.*@example.com`.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/unique-violation-check.ts
 * Output: Report/report_assets/unique_violation_<CHECK_TAG>.json (bắt buộc CHECK_TAG)
 */
import { Prisma } from '@prisma/client';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

async function main() {
  const tag = process.env.CHECK_TAG;
  if (!tag) throw new Error('CHECK_TAG is required');
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', `unique_violation_${tag}.json`);
  if (existsSync(file)) throw new Error(`${file} already exists; use another CHECK_TAG`);

  const email = `demo.user.${Date.now().toString(36)}.dup@example.com`;
  const base = { emailNormalized: email, passwordHash: 'not-a-real-hash' };
  const prisma = createPrismaClient();
  try {
    let caught: unknown = null;
    try {
      await prisma.$transaction(async (db) => {
        await db.user.create({ data: { id: randomUUID(), ...base } });
        await db.user.create({ data: { id: randomUUID(), ...base } });
      });
    } catch (error) {
      caught = error;
    }
    const known = caught instanceof Prisma.PrismaClientKnownRequestError ? caught : null;
    const out = {
      generatedUtc: new Date().toISOString(),
      prismaClientVersion: Prisma.prismaVersion.client,
      code: known?.code ?? null,
      hasMetaTarget: known ? known.meta?.target !== undefined : null,
      // Only names of the constraint/columns are expected here, never values.
      meta: known ? JSON.parse(JSON.stringify(known.meta ?? null).split(email).join('<email>')) : null,
      rowsLeft: await prisma.user.count({ where: { emailNormalized: email } }),
    };
    writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
    console.log(JSON.stringify(out, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message.split('\n')[0] : 'unknown error');
  process.exit(1);
});
