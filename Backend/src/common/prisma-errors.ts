import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

const DATABASE_UNAVAILABLE_CODES = new Set([
  'P1000',
  'P1001',
  'P1002',
  'P1003',
  'P1008',
  'P1010',
  'P1017',
  'P2021',
  'P2022',
  'P2024',
]);

/** Map connection/schema-missing Prisma errors to a sanitized 503. */
export function rethrowDatabaseError(error: unknown): never {
  if (error instanceof Prisma.PrismaClientInitializationError) {
    throw new ServiceUnavailableException();
  }
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    DATABASE_UNAVAILABLE_CODES.has(error.code)
  ) {
    throw new ServiceUnavailableException();
  }
  throw error;
}

/** Run a database operation and translate availability errors. */
export async function withDatabase<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    return rethrowDatabaseError(error);
  }
}
