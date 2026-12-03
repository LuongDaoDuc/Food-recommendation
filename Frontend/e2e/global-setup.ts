import { fixture } from './support';

/**
 * Chapter 47: rate-limit counters are shared through PostgreSQL, so they
 * survive a Backend restart. A previous run (or manual testing in the last
 * hour) would otherwise leave guest.create (30 per hour per IP) used up.
 * Delete the loopback buckets once before the run; UI_RATE_RESET=0 skips it.
 */
export default function globalSetup(): void {
  if (process.env.UI_RATE_RESET === '0') return;
  const { deleted } = fixture<{ deleted: number }>('reset-rate-limits');
  console.log(`[global-setup] deleted ${deleted} loopback rate-limit bucket(s)`);
}
