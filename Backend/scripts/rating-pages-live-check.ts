/**
 * Live check of the rating pages (report chapter 68) on the real PostgreSQL
 * database and ML service, against a freshly built Backend on PORT=3100.
 * Only rows of the demo account created by this run are read, changed and
 * deleted (by exact id).
 *
 *   OUTPUT_NAME=rating_pages_live_ch68.json npx ts-node scripts/rating-pages-live-check.ts
 *
 * OUTPUT_NAME is required and an existing file is never overwritten.
 */
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { provisionAccount } from '../src/auth/account-provisioning';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3100/api/v1';
const OUTPUT_NAME = process.env.OUTPUT_NAME;
if (!OUTPUT_NAME || basename(OUTPUT_NAME) !== OUTPUT_NAME) throw new Error('Set OUTPUT_NAME to a plain file name.');
const FILE = join(__dirname, '..', '..', 'Report', 'report_assets', OUTPUT_NAME);
if (existsSync(FILE)) throw new Error(`${OUTPUT_NAME} exists; choose another OUTPUT_NAME.`);

const EMAIL = `demo.user.${Date.now().toString(36)}@example.com`;
const PASSWORD = `${randomBytes(18).toString('base64url')}-1`;
const REAL_ID = 137739;
const SAME_TIME = 204;

async function call(method: string, path: string, bearer?: string, body?: unknown) {
  const headers: Record<string, string> = { Accept: 'application/json', Connection: 'close' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json: any = await res.json();
  return { status: res.status, ms: Math.round((performance.now() - t0) * 10) / 10, json };
}

async function main() {
  const prisma = createPrismaClient();
  let userId: string | null = null;
  let result: Record<string, unknown> = {};
  let deletedUsers = 0;
  try {
    const user = await provisionAccount(prisma, (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email: EMAIL, password: PASSWORD, role: 'user' });
    userId = user.id;
    const uid = user.id;
    const login = await call('POST', '/auth/login', undefined, { email: EMAIL, password: PASSWORD });
    if (login.status !== 200) throw new Error(`login: ${login.status}`);
    const token: string = login.json.accessToken;

    const now = Date.now();
    await prisma.recipeRating.createMany({
      data: [
        // A real recipe, rated a day earlier: the last row, past the old limit of 200.
        { id: randomUUID(), userId: uid, recipeId: REAL_ID, rating: 4, updatedAt: new Date(now - 86_400_000) },
        // Synthetic ids, all with one updated_at: only the id tie-break keeps the pages apart.
        ...Array.from({ length: SAME_TIME }, (_, i) => ({
          id: randomUUID(), userId: uid, recipeId: 2_000_000_000 + i, rating: 3, updatedAt: new Date(now),
        })),
      ],
    });

    const pages: Array<{ page: number; status: number; count: number; total: number; ms: number }> = [];
    const ids: number[] = [];
    let lastItem: any = null;
    for (let page = 1; page <= 12; page += 1) {
      const reply = await call('GET', `/me/ratings?page=${page}`, token);
      const items: any[] = reply.json.items ?? [];
      pages.push({ page, status: reply.status, count: items.length, total: reply.json.total, ms: reply.ms });
      ids.push(...items.map((r) => r.recipeId));
      lastItem = items.at(-1) ?? lastItem;
    }
    const invalid = await call('GET', '/me/ratings?limit=101', token);
    const explain = await prisma.$queryRaw<Array<Record<string, string>>>`
      EXPLAIN (ANALYZE, BUFFERS)
      SELECT * FROM "app"."recipe_ratings" WHERE "user_id" = ${uid}::uuid
      ORDER BY "updated_at" DESC, "id" DESC LIMIT 20 OFFSET 200`;
    result = {
      storedRatings: await prisma.recipeRating.count({ where: { userId: uid } }),
      sameUpdatedAt: SAME_TIME,
      pages,
      idsSeen: ids.length,
      idsDistinct: new Set(ids).size,
      lastItem: lastItem && { recipeId: lastItem.recipeId, rating: lastItem.rating, recipeName: lastItem.recipeName },
      limit101: { status: invalid.status, code: invalid.json.error?.code ?? null },
      tableRows: await prisma.recipeRating.count(),
      explain: explain.map((row) => Object.values(row)[0].split(uid).join('<user>')),
    };
  } finally {
    if (userId) {
      const id: string = userId;
      const [, users] = await prisma.$transaction([
        prisma.auditEvent.deleteMany({ where: { OR: [{ targetUserId: id }, { actorUserId: id }] } }),
        prisma.user.deleteMany({ where: { id, emailNormalized: EMAIL } }),
      ]);
      deletedUsers = users.count;
    }
    await prisma.$disconnect();
    console.log('Deleted demo users:', deletedUsers);
  }
  writeFileSync(FILE, JSON.stringify({ generatedUtc: new Date().toISOString(), ...result, deletedUsers }, null, 2), 'utf8');
  console.log(JSON.stringify(result, null, 1));
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
