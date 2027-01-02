import { rateLimit } from 'express-rate-limit';

/**
 * Caps wrong passwords per client PC. Successful logins are not counted, so judges
 * can log in as often as they need; only fumbled or guessed passwords add up.
 * The store is in memory: one API process, one server PC, and a restart clears it.
 */
export const loginRateLimit = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Wait 5 minutes, then try again.' },
});
