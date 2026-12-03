import { Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaModule } from './prisma.module';
import { PrismaService } from './prisma.service';

@Injectable()
class PrismaConsumer {
  constructor(readonly prismaService: PrismaService) {}
}

describe('PrismaModule', () => {
  it('exports PrismaService for injection by importing modules', async () => {
    const originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
    const disconnect = jest
      .spyOn(PrismaService.prototype, '$disconnect')
      .mockResolvedValue(undefined);
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule],
      providers: [PrismaConsumer],
    }).compile();

    try {
      expect(moduleRef.get(PrismaConsumer).prismaService).toBe(
        moduleRef.get(PrismaService),
      );
    } finally {
      await moduleRef.close();
      disconnect.mockRestore();
      if (originalDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = originalDatabaseUrl;
      }
    }
  });
});
