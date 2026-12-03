import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma 7 không còn query engine Rust: client phải đi qua driver adapter.
 * Dùng chung cho PrismaService và các script trong `scripts/`.
 * Đọc DATABASE_URL lúc tạo client (ConfigModule / dotenv đã nạp trước đó).
 */
export function prismaClientOptions(
  connectionString: string | undefined = process.env.DATABASE_URL,
): { adapter: PrismaPg } {
  return { adapter: new PrismaPg({ connectionString }) };
}

export function createPrismaClient(
  connectionString: string | undefined = process.env.DATABASE_URL,
): PrismaClient {
  return new PrismaClient(prismaClientOptions(connectionString));
}
