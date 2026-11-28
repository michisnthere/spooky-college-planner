// backend/middleware/pgRateLimitStore.js
// express-rate-limit store that keeps hit counts in Postgres (table rate_limit_hits), so every
// Vercel function instance counts against the same limit. Fixed windows: every instance computes
// the same window_start from the clock, and each hit is one atomic upsert.
// Store errors never reach the request: the store logs a redacted message and lets the request
// through (fail open).

const crypto = require('crypto');
const { redactCredentials } = require('../db/connection');

const MAX_KEY_LENGTH = 255;        // rate_limit_hits.key is VARCHAR(255)
const MAX_LIMITER_NAME_LENGTH = 50; // rate_limit_hits.limiter_name is VARCHAR(50)
const DEFAULT_WINDOW_MS = 60 * 1000;
const CLEANUP_CHANCE = 0.01;        // about one increment in 100 deletes old rows
const CLEANUP_GRACE_MS = 60 * 60 * 1000;

const UPSERT_SQL = `INSERT INTO rate_limit_hits (limiter_name, key, window_start, hits)
VALUES ($1, $2, $3, 1)
ON CONFLICT (limiter_name, key, window_start)
DO UPDATE SET hits = rate_limit_hits.hits + 1
RETURNING hits`;
const DECREMENT_SQL = `UPDATE rate_limit_hits SET hits = GREATEST(hits - 1, 0)
WHERE limiter_name = $1 AND key = $2 AND window_start = $3`;
const RESET_SQL = 'DELETE FROM rate_limit_hits WHERE limiter_name = $1 AND key = $2';
const CLEANUP_SQL = 'DELETE FROM rate_limit_hits WHERE limiter_name = $1 AND window_start < $2';

// Keys that fit the column are stored as they are. Longer keys are replaced by a SHA-256 digest,
// so they stay distinct and never fail the insert.
const toStoredKey = (key) => {
  const text = String(key);
  if (text.length <= MAX_KEY_LENGTH) return text;
  return `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;
};

class PgRateLimitStore {
  constructor({ limiterName, pool, now = Date.now, random = Math.random, log = console.error } = {}) {
    if (typeof limiterName !== 'string' || limiterName.trim() === '') {
      throw new TypeError('createPgStore needs a non-empty limiterName');
    }
    if (limiterName.length > MAX_LIMITER_NAME_LENGTH) {
      throw new TypeError(`limiterName must be at most ${MAX_LIMITER_NAME_LENGTH} characters`);
    }
    this.limiterName = limiterName;
    // Counts are shared across instances through the database, so keys are not local.
    this.localKeys = false;
    // express-rate-limit's double-count check groups non-local stores by class name and prefix.
    // A distinct prefix per limiter keeps two limiters on one request from looking like a double count.
    this.prefix = `${limiterName}:`;
    this.windowMs = DEFAULT_WINDOW_MS;
    // Looked up on each call, so the shared pool from db/connection is only loaded when needed.
    this.pool = pool;
    this.now = now;
    this.random = random;
    this.log = log;
  }

  getPool() {
    return this.pool || require('../db/connection').pool;
  }

  init(options = {}) {
    const windowMs = Number(options.windowMs);
    if (Number.isFinite(windowMs) && windowMs > 0) this.windowMs = windowMs;
  }

  windowStartMs() {
    return Math.floor(this.now() / this.windowMs) * this.windowMs;
  }

  logFailure(action, error) {
    const text = redactCredentials(error?.message || error?.code || 'unknown error');
    this.log(`Rate limit store (${this.limiterName}) ${action} failed, allowing the request: ${text}`);
  }

  async increment(key) {
    const windowStart = this.windowStartMs();
    const resetTime = new Date(windowStart + this.windowMs);
    let totalHits;
    try {
      const result = await this.getPool().query(UPSERT_SQL, [
        this.limiterName, toStoredKey(key), new Date(windowStart),
      ]);
      totalHits = Number(result.rows[0].hits);
    } catch (error) {
      this.logFailure('increment', error);
      // 1 is below any limit of 1 or more, and express-rate-limit rejects totalHits below 1.
      return { totalHits: 1, resetTime };
    }
    if (this.random() < CLEANUP_CHANCE) await this.cleanup(windowStart);
    return { totalHits, resetTime };
  }

  // Deletes this limiter's rows from windows that ended. Keeps the last hour for clock skew.
  async cleanup(windowStart) {
    const cutoff = new Date(Math.min(windowStart, this.now() - CLEANUP_GRACE_MS));
    try {
      await this.getPool().query(CLEANUP_SQL, [this.limiterName, cutoff]);
    } catch (error) {
      this.logFailure('cleanup', error);
    }
  }

  async decrement(key) {
    try {
      await this.getPool().query(DECREMENT_SQL, [
        this.limiterName, toStoredKey(key), new Date(this.windowStartMs()),
      ]);
    } catch (error) {
      this.logFailure('decrement', error);
    }
  }

  async resetKey(key) {
    try {
      await this.getPool().query(RESET_SQL, [this.limiterName, toStoredKey(key)]);
    } catch (error) {
      this.logFailure('resetKey', error);
    }
  }
}

// One store per limiter: express-rate-limit refuses a store instance shared between limiters.
const createPgStore = (options) => new PgRateLimitStore(options);

module.exports = {
  CLEANUP_CHANCE,
  MAX_KEY_LENGTH,
  PgRateLimitStore,
  createPgStore,
  toStoredKey,
};
