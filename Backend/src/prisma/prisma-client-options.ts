import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma 7 không còn query engine Rust: client phải đi qua driver adapter.
 * Dùng chung cho PrismaService và các script trong `scripts/`.
 * Đọc DATABASE_URL lúc tạo client (ConfigModule / dotenv đã nạp trước đó).
 *
 * Phiên kết nối luôn dùng TimeZone=UTC: adapter-pg gửi DateTime dạng giờ UTC
 * không kèm múi giờ, nên khi máy chủ PostgreSQL đặt múi giờ khác (ví dụ
 * Asia/Bangkok) mọi giá trị Prisma ghi bị lệch đúng bằng độ lệch múi giờ.
 * Đọc lại qua Prisma thì lệch ngược nên trông vẫn đúng, nhưng SQL so với now()
 * (hạn thư trong email_outbox, dọn phiên, rate limit...) bị sai: thư reset mật
 * khẩu thành 'expired' ngay khi tạo (đo được 2026-12-11).
 */
export const PRISMA_SESSION_OPTIONS = '-c TimeZone=UTC';

export function prismaClientOptions(
  connectionString: string | undefined = process.env.DATABASE_URL,
): { adapter: PrismaPg } {
  return { adapter: new PrismaPg({ connectionString, options: PRISMA_SESSION_OPTIONS }) };
}

export function createPrismaClient(
  connectionString: string | undefined = process.env.DATABASE_URL,
): PrismaClient {
  return new PrismaClient(prismaClientOptions(connectionString));
}
