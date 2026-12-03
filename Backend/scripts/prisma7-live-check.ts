/**
 * Ch.48: kiểm tra Prisma 7 + @prisma/adapter-pg trên PostgreSQL thật.
 *  - kết nối, phiên bản client, danh sách migration (chỉ tên/đã áp);
 *  - lỗi trùng khóa vẫn là PrismaClientKnownRequestError P2002;
 *  - hai transaction Serializable cùng sửa một dòng → một bên P2034
 *    (AdminService/AccountService/AdminEmailService dựa vào mã này để trả 409).
 * Chỉ tạo/xóa tài khoản `demo.user.<run>.*@example.com`.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/prisma7-live-check.ts
 * Output: Report/report_assets/prisma7_live_check_<CHECK_TAG>.json (mặc định ch48)
 */
import { Prisma } from '@prisma/client';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const TAG = process.env.CHECK_TAG ?? 'ch48';
const RUN = Date.now().toString(36);
const PREFIX = `demo.user.${RUN}.`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function codeOf(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  return error instanceof Error ? `non-known:${error.name}` : 'unknown';
}

async function main() {
  const prisma = createPrismaClient();
  const out: Record<string, unknown> = {
    generatedUtc: new Date().toISOString(),
    prismaClientVersion: Prisma.prismaVersion.client,
    adapter: '@prisma/adapter-pg',
  };
  try {
    const t0 = performance.now();
    await prisma.$queryRaw`SELECT 1`;
    out.firstQueryMs = Number((performance.now() - t0).toFixed(1));

    const migrations = await prisma.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null }>>(
      'SELECT migration_name, finished_at FROM "_prisma_migrations" ORDER BY started_at',
    ).catch(() =>
      prisma.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null }>>(
        'SELECT migration_name, finished_at FROM "auth"."_prisma_migrations" ORDER BY started_at',
      ),
    );
    out.migrations = { total: migrations.length, applied: migrations.filter((m) => m.finished_at).length,
      last: migrations.at(-1)?.migration_name ?? null };

    // P2002: trùng email_normalized.
    const email = `${PREFIX}dup@example.com`;
    const base = { emailNormalized: email, passwordHash: 'not-a-real-hash' };
    await prisma.user.create({ data: { id: randomUUID(), ...base } });
    let dupCode = 'no-error';
    try {
      await prisma.user.create({ data: { id: randomUUID(), ...base } });
    } catch (error) {
      dupCode = codeOf(error);
    }
    out.uniqueViolation = { expected: 'P2002', got: dupCode, ok: dupCode === 'P2002' };

    // P2034: hai transaction Serializable đọc rồi ghi cùng một dòng.
    const target = await prisma.user.create({
      data: { id: randomUUID(), emailNormalized: `${PREFIX}ser@example.com`, passwordHash: 'not-a-real-hash' },
    });
    const attempts = Number(process.env.SER_ATTEMPTS ?? 5);
    const rounds: Array<{ results: string[] }> = [];
    for (let i = 0; i < attempts; i += 1) {
      const tx = () =>
        prisma.$transaction(async (db) => {
          const row = await db.user.findUniqueOrThrow({ where: { id: target.id } });
          await sleep(150);
          await db.user.update({ where: { id: target.id }, data: { failedLoginCount: row.failedLoginCount + 1 } });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 10_000 });
      const settled = await Promise.allSettled([tx(), tx()]);
      rounds.push({ results: settled.map((s) => (s.status === 'fulfilled' ? 'ok' : codeOf(s.reason))) });
    }
    const all = rounds.flatMap((r) => r.results);
    out.serializableConflict = {
      expected: 'mỗi vòng: 1 ok + 1 P2034',
      rounds,
      p2034: all.filter((c) => c === 'P2034').length,
      other: all.filter((c) => c !== 'ok' && c !== 'P2034'),
      ok: rounds.every((r) => r.results.filter((c) => c === 'ok').length === 1 && r.results.includes('P2034')),
    };
  } finally {
    const removed = await prisma.user.deleteMany({ where: { emailNormalized: { startsWith: PREFIX } } });
    out.cleanup = { deletedDemoUsers: removed.count };
    await prisma.$disconnect();
  }
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', `prisma7_live_check_${TAG}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify(out, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message.split('\n')[0] : error);
  process.exit(1);
});
