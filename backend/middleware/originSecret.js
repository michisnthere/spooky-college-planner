// backend/middleware/originSecret.js
// The frontend is hosted on Vercel, which forwards /api/* to this server and adds the header
// x-origin-secret (set from the ORIGIN_SECRET environment variable in the Vercel project).
// When ORIGIN_SECRET is set here, /api requests without the matching header get 403, so the API
// only answers requests that came through Vercel. Requests that pass are marked req.viaVercel,
// which lets the rate limiters trust the visitor IP Vercel put in X-Forwarded-For.
// server.js registers this after /api/health and /api/ready, so Render's health check needs no secret.
// Production refuses to start without ORIGIN_SECRET (db/startupChecks.js). With it unset (local
// development only) every request passes and req.viaVercel stays false.
const crypto = require('crypto');

const HEADER = 'x-origin-secret';

// Hashing both sides gives two 32-byte buffers, so timingSafeEqual never throws on a length
// mismatch and the comparison time does not depend on how much of the value matched.
const digest = (value) => crypto.createHash('sha256').update(value, 'utf8').digest();

const forbidden = (res) => {
  res.status(403).json({
    success: false,
    error: 'Forbidden',
    code: 'FORBIDDEN_ORIGIN',
  });
};

// The secret is read once, when the app starts.
const createOriginSecretCheck = (secret = process.env.ORIGIN_SECRET) => {
  const expected = typeof secret === 'string' ? secret.trim() : '';
  if (expected === '') {
    return (req, res, next) => {
      req.viaVercel = false;
      next();
    };
  }
  const expectedDigest = digest(expected);
  return (req, res, next) => {
    const supplied = req.get(HEADER);
    // A repeated header arrives joined with ", " and never matches, which is the safe outcome.
    if (typeof supplied === 'string' && crypto.timingSafeEqual(digest(supplied), expectedDigest)) {
      req.viaVercel = true;
      next();
      return;
    }
    // The header value is never logged.
    console.warn(`Rejected ${req.method} ${req.originalUrl.split('?')[0]}: missing or wrong ${HEADER}`);
    forbidden(res);
  };
};

module.exports = { createOriginSecretCheck, ORIGIN_SECRET_HEADER: HEADER };
