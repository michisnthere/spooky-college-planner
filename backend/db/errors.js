// backend/db/errors.js
// Turns database connection failures into one safe error: 503 DATABASE_UNAVAILABLE with a fixed
// message. The raw driver error stays on `cause` for the server log and never reaches the client.
// This file must not require connection.js, because connection.js requires it.

// Network codes from Node and PostgreSQL codes that mean the database cannot be used right now:
// 57P01 admin shutdown, 57P03 cannot connect now, 3D000 unknown database,
// 28P01 wrong password, 28000 invalid authorization.
const CONNECTION_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH',
  '57P01', '57P03', '3D000', '28P01', '28000',
]);

// pg-pool: "timeout exceeded when trying to connect". pg client: "Connection terminated ..."
// (unexpectedly, or due to connection timeout).
const CONNECTION_MESSAGE = /timeout exceeded when trying to connect|connection terminated/i;

// App errors with these codes already carry a message meant for the user, so wrapError keeps them.
const APP_ERROR_CODES = new Set(['DATABASE_UNAVAILABLE', 'DUPLICATE_COLLEGE', 'DUPLICATE_APPLICATION']);

const DATABASE_UNAVAILABLE_MESSAGE = 'The database is unavailable right now';

class DatabaseUnavailableError extends Error {
  constructor(cause) {
    super(DATABASE_UNAVAILABLE_MESSAGE, cause === undefined ? undefined : { cause });
    this.name = 'DatabaseUnavailableError';
    this.status = 503;
    this.code = 'DATABASE_UNAVAILABLE';
  }
}

const isDatabaseUnavailable = (error) => error instanceof DatabaseUnavailableError;

// True when the error means the database could not be reached or refused the connection.
// An AggregateError counts only when it has inner errors and every one of them matches
// (for example "localhost" refused on both ::1 and 127.0.0.1).
const isConnectionError = (error) => {
  if (!error || typeof error !== 'object') return false;
  if (isDatabaseUnavailable(error)) return true;
  if (typeof error.code === 'string' && CONNECTION_CODES.has(error.code)) return true;
  if (Array.isArray(error.errors)) {
    return error.errors.length > 0 && error.errors.every(isConnectionError);
  }
  return typeof error.message === 'string' && CONNECTION_MESSAGE.test(error.message);
};

// For controller catch blocks. A connection failure becomes DatabaseUnavailableError, an app error
// with a known code is kept as it is, anything else gets the prefix ("Failed to add college: ").
const wrapError = (error, prefix = '') => {
  if (isDatabaseUnavailable(error)) return error;
  if (isConnectionError(error)) return new DatabaseUnavailableError(error);
  if (error && typeof error.code === 'string' && APP_ERROR_CODES.has(error.code)) return error;
  const reason = (error && error.message) || 'database error';
  return new Error(`${prefix}${reason}`);
};

// Short, credential-free description of the driver error for the server log.
const describeCause = (error) => {
  if (!error) return 'unknown error';
  if (Array.isArray(error.errors) && error.errors.length > 0) {
    return error.errors.map((inner) => inner.code || inner.message).filter(Boolean).join('; ') || 'unknown error';
  }
  return error.code || error.message || 'unknown error';
};

// For route catch blocks. A database outage is sent as 503 DATABASE_UNAVAILABLE; every other error
// keeps the route's own status and code.
const sendError = (res, error, fallbackStatus = 500, fallbackCode = 'INTERNAL_ERROR') => {
  if (isDatabaseUnavailable(error)) {
    console.error(`[${new Date().toISOString()}] Database unavailable: ${describeCause(error.cause)}`);
    return res.status(503).json({
      success: false,
      error: error.message,
      code: 'DATABASE_UNAVAILABLE',
    });
  }
  return res.status(fallbackStatus).json({
    success: false,
    error: (error && error.message) || 'Request failed',
    code: fallbackCode,
  });
};

module.exports = {
  APP_ERROR_CODES,
  CONNECTION_CODES,
  DATABASE_UNAVAILABLE_MESSAGE,
  DatabaseUnavailableError,
  isConnectionError,
  isDatabaseUnavailable,
  sendError,
  wrapError,
};
