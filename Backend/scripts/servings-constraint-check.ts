// Read-only (ch.94): prints the servings CHECK constraint and the last migrations.
// Run by the user (loads Backend/.env): npx ts-node --transpile-only scripts/servings-constraint-check.ts
import { config } from 'dotenv';
config();
import { createPrismaClient } from '../src/prisma/prisma-client-options';

async function main() {
  const prisma = createPrismaClient();
  try {
    const check = await prisma.$queryRaw<{ table: string; def: string }[]>`
      SELECT conrelid::regclass::text AS table, pg_get_constraintdef(oid) AS def
      FROM pg_constraint WHERE conname = 'meal_plan_items_servings_check'`;
    console.log('constraint:', JSON.stringify(check, null, 1));

    // The migrations table is in the schema of the connection URL, which may not be on the search path.
    const where = await prisma.$queryRaw<{ table_schema: string }[]>`
      SELECT table_schema FROM information_schema.tables WHERE table_name = '_prisma_migrations'`;
    for (const { table_schema: schema } of where) {
      const quoted = `"${schema.replace(/"/g, '""')}"`;
      const rows = await prisma.$queryRawUnsafe<{ migration_name: string; finished_at: Date | null }[]>(
        `SELECT migration_name, finished_at FROM ${quoted}._prisma_migrations ORDER BY started_at DESC LIMIT 2`,
      );
      console.log(`migrations (${schema}):`, JSON.stringify(rows, null, 1));
    }
    if (where.length === 0) console.log('migrations: no _prisma_migrations table visible to this connection');
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
