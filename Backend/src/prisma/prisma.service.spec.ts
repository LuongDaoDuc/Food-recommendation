import { Logger } from '@nestjs/common';
import { PrismaService } from './prisma.service';

describe('PrismaService', () => {
  let service: PrismaService;
  let originalDatabaseUrl: string | undefined;

  beforeEach(() => {
    originalDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
    service = new PrismaService();
    jest.spyOn(service, '$disconnect').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  it('connects and disconnects with the NestJS module lifecycle', async () => {
    const connect = jest.spyOn(service, '$connect').mockResolvedValue(undefined);
    const disconnect = jest.spyOn(service, '$disconnect');

    await service.onModuleInit();
    await service.onModuleDestroy();

    expect(connect).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps startup alive when PostgreSQL is unavailable', async () => {
    const connectError = new Error('connection string must not be logged');
    const connect = jest
      .spyOn(service, '$connect')
      .mockRejectedValue(connectError);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    await expect(service.onModuleInit()).resolves.toBeUndefined();

    expect(connect).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'Initial PostgreSQL connection failed (Error); readiness will report unavailable.',
    );
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining(connectError.message));
  });

  it('uses a read-only query to report database readiness', async () => {
    const queryRaw = jest
      .spyOn(service, '$queryRaw')
      .mockResolvedValue([{ '?column?': 1 }]);

    await expect(service.isDatabaseReady()).resolves.toBe(true);

    expect(queryRaw).toHaveBeenCalledWith(expect.arrayContaining(['SELECT 1']));
  });

  it('reports the database unavailable without exposing query errors', async () => {
    const queryError = new Error('postgresql://private-credential');
    const queryRaw = jest
      .spyOn(service, '$queryRaw')
      .mockRejectedValue(queryError);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    await expect(service.isDatabaseReady()).resolves.toBe(false);

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'PostgreSQL readiness query failed (Error).',
    );
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining(queryError.message));
  });
});
