/**
 * Read-only snapshot of the configured PostgreSQL database: applied
 * migrations and row counts per table (no row contents).
 * Writes Report/report_assets/backend_db_state.json.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/db-state.ts
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import { config } from 'dotenv';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

config({ path: join(__dirname, '..', '..', '.env') });

const TABLES = [
  'auth.users', 'auth.sessions', 'auth.email_verification_tokens', 'auth.password_reset_tokens',
  'auth.email_outbox', 'auth.audit_events', 'app.user_profiles', 'app.health_profiles',
  'app.recipe_ratings', 'app.meal_plans', 'app.meal_plan_items',
];

async function main() {
  const prisma = createPrismaClient();
  const migrations = await prisma.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null }>>(
    'SELECT migration_name, finished_at FROM "auth"."_prisma_migrations" ORDER BY started_at',
  ).catch(async () =>
    prisma.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null }>>(
      'SELECT migration_name, finished_at FROM "_prisma_migrations" ORDER BY started_at',
    ),
  );
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    const [schema, name] = table.split('.');
    const rows = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${schema}"."${name}"`);
    counts[table] = Number(rows[0].n);
  }
  const roles = await prisma.$queryRawUnsafe<Array<{ role: string; verified: boolean; n: bigint }>>(
    'SELECT role, (email_verified_at IS NOT NULL) AS verified, count(*) AS n FROM "auth"."users" GROUP BY 1, 2 ORDER BY 1, 2',
  );
  await prisma.$disconnect();
  const output = {
    generatedUtc: new Date().toISOString(),
    migrations: migrations.map((m) => ({ name: m.migration_name, applied: m.finished_at !== null })),
    rowCounts: counts,
    usersByRole: roles.map((r) => ({ role: r.role, verified: r.verified, count: Number(r.n) })),
  };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'backend_db_state.json');
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  console.log(JSON.stringify(output, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message.split('\n')[0] : error);
  process.exit(1);
});
