import { config } from 'dotenv';
import { join } from 'node:path';
import { defineConfig } from 'prisma/config';

// Prisma 7 không tự nạp .env. Cùng file với ConfigModule và các script: <repo>/.env.
// Biến đã có trong môi trường (production, CI) được giữ nguyên.
config({ path: join(__dirname, '..', '.env'), quiet: true } as never);

export default defineConfig({
  schema: join('prisma', 'schema.prisma'),
  migrations: { path: join('prisma', 'migrations') },
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
