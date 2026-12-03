import { validateEnvironment } from '../config/environment.validation';
import { todayInTimeZone } from './meal-plans.service';

describe('start date in the user time zone', () => {
  // 20:00 UTC on 25 Nov is already 03:00 on 26 Nov in Vietnam (UTC+7).
  const lateUtc = new Date('2026-11-25T20:00:00.000Z');

  it('uses the local calendar date, not the UTC date', () => {
    expect(todayInTimeZone('Asia/Ho_Chi_Minh', lateUtc)).toBe('2026-11-26');
    expect(todayInTimeZone('UTC', lateUtc)).toBe('2026-11-25');
    expect(todayInTimeZone('America/New_York', lateUtc)).toBe('2026-11-25');
  });

  it('validates APP_TIME_ZONE', () => {
    expect(validateEnvironment({}).APP_TIME_ZONE).toBe('Asia/Ho_Chi_Minh');
    expect(validateEnvironment({ APP_TIME_ZONE: 'Europe/Paris' }).APP_TIME_ZONE).toBe('Europe/Paris');
    expect(() => validateEnvironment({ APP_TIME_ZONE: 'Mars/Base' })).toThrow('APP_TIME_ZONE');
  });
});
