import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

const MAX_INT32 = 2147483647;

/**
 * Parse a route parameter as a positive 32-bit integer ID. Accepts the raw
 * string or a number (the global ValidationPipe may already have converted
 * the parameter because of `transform: true`).
 */
@Injectable()
export class PositiveIntPipe implements PipeTransform<unknown, number> {
  transform(value: unknown): number {
    const text = typeof value === 'number' ? String(value) : value;
    if (typeof text !== 'string' || !/^[1-9]\d{0,9}$/.test(text)) {
      throw new BadRequestException({ code: 'invalid_id', message: 'ID must be a positive integer.' });
    }
    const parsed = Number(text);
    if (parsed > MAX_INT32) {
      throw new BadRequestException({ code: 'invalid_id', message: 'ID must be a positive integer.' });
    }
    return parsed;
  }
}
