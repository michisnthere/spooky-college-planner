// Builds the Express app: logging, security headers, CORS, body parsing, rate limits, routes,
// the 404 handlers and the error handler. Exports the app. This module never calls app.listen,
// process.exit or express.static: backend/server.js does the local run, and on Vercel the app is
// exported as the function.
require('./config/env').loadEnv();

const express = require('express');
const morgan = require('morgan');
const corsMiddleware = require('./middleware/cors');
const { securityHeaders, createLimiters } = require('./middleware/security');
const { createConfigCheck } = require('./middleware/configCheck');
const errorHandler = require('./middleware/errorHandler');
const { pingDatabase, describeTarget } = require('./db/connection');

const collegeRoutes = require('./routes/colleges');
const checklistRoutes = require('./routes/checklist');
const lookupRoutes = require('./routes/lookup');
const applicationRoutes = require('./routes/applications');
const deadlineRoutes = require('./routes/deadlines');
const studentRoutes = require('./routes/students');

const app = express();
const isProduction = process.env.NODE_ENV === 'production';

// Vercel puts one proxy in front of the function and sets X-Forwarded-For to the visitor's IP.
// Trusting that one hop makes req.ip the visitor IP, which the rate limiters count against.
// Not enabled in local development, where there is no proxy.
if (isProduction || process.env.VERCEL === '1') {
  app.set('trust proxy', 1);
}

// Request logging: method, path, status, and response time
morgan.token('path', (req) => (req.originalUrl || req.url).split('?')[0]);
app.use(morgan(':method :path :status :response-time ms'));

// Middleware
app.use(securityHeaders());
app.use(corsMiddleware);

// On Vercel, a misconfigured deployment answers 503 CONFIG_ERROR (GET /api/health excepted) before
// body parsing, the health/readiness routes, the rate limiters or any route touches the database.
if (process.env.VERCEL === '1') {
  app.use('/api', createConfigCheck(process.env));
}

app.use(express.json());

// Health check route
app.get('/api/health', (req, res) => {
  res.json({
    status: 'Server is running',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV,
  });
});

// Readiness check: 200 only when the database answers SELECT 1
// within 2 seconds. The response never includes the error, host, user or URL.
app.get('/api/ready', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ok = await pingDatabase(2000);
  const timestamp = new Date().toISOString();
  if (ok) {
    res.status(200).json({ success: true, status: 'ready', database: 'ok', timestamp });
    return;
  }
  console.error(`Readiness check failed for ${describeTarget()}`);
  res.status(503).json({
    success: false,
    status: 'Database unavailable',
    code: 'DATABASE_UNAVAILABLE',
    database: 'unavailable',
    timestamp,
  });
});

// Rate limits, counted in rate_limit_hits on Vercel and in production (see resolveStoreKind in
// middleware/security.js). The health and readiness checks are registered above, so they are never limited.
const limiters = createLimiters();
app.use('/api', limiters.general);

// Register routes. The checklist router comes before /api/colleges so its nested paths are matched first.
app.use('/api/colleges/:collegeId/checklist', checklistRoutes);
app.use('/api/colleges', collegeRoutes);
app.use('/api/lookup', limiters.lookup, lookupRoutes);
app.use('/api/applications', applicationRoutes);
app.use('/api/deadlines', deadlineRoutes);
app.post('/api/students', limiters.students);
app.use('/api/students', studentRoutes);

const notFound = (req, res) => {
  res.status(404).json({
    success: false,
    error: 'Route not found',
    code: 'NOT_FOUND',
  });
};

// Unknown /api paths return the JSON 404 envelope, never index.html
app.use('/api', notFound);

// Empty slot for page serving, after the /api routes and before the final 404. The app itself
// never adds anything here; backend/server.js adds express.static outside production through
// app.get('localPages').
const localPages = express.Router();
app.set('localPages', localPages);
app.use(localPages);

// 404 handler for everything else
app.use(notFound);

// Error handler middleware (must be registered last)
app.use(errorHandler);

module.exports = app;
