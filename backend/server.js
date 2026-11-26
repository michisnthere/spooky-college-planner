// Load <root>/.env, then backend/config/.env, by absolute path (values already set are not overridden).
require('./config/env').loadEnv();

const path = require('path');

const express = require('express');
const morgan = require('morgan');
const corsMiddleware = require('./middleware/cors');
const { securityHeaders, createLimiters } = require('./middleware/security');
const { createOriginSecretCheck } = require('./middleware/originSecret');
const errorHandler = require('./middleware/errorHandler');
const { testConnection, pingDatabase, describeTarget, checkSchema } = require('./db/connection');
const { decideStart } = require('./db/startupChecks');

// Import routes
const collegeRoutes = require('./routes/colleges');
const checklistRoutes = require('./routes/checklist');
const lookupRoutes = require('./routes/lookup');
const applicationRoutes = require('./routes/applications');
const deadlineRoutes = require('./routes/deadlines');
const studentRoutes = require('./routes/students');

const app = express();
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const isProduction = process.env.NODE_ENV === 'production';

// Render puts one proxy in front of the app. Trusting it makes req.ip the address that connected to
// Render (Vercel, for proxied requests). The rate limiters read the visitor IP from X-Forwarded-For
// only on requests that passed the origin-secret check. Only enabled in production.
if (isProduction) {
  app.set('trust proxy', 1);
}

// Request logging: method, path, status, and response time
morgan.token('path', (req) => (req.originalUrl || req.url).split('?')[0]);
app.use(morgan(':method :path :status :response-time ms'));

// Middleware
app.use(securityHeaders());
app.use(corsMiddleware);
app.use(express.json());

// Health check route
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'Server is running', 
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV 
  });
});

// Readiness check (Render's health check path): 200 only when the database answers SELECT 1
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

// Only requests forwarded by Vercel (with the x-origin-secret header) reach the API routes.
// The health and readiness checks are registered above, so Render's probe needs no secret.
app.use('/api', createOriginSecretCheck());

// Rate limits. The health and readiness checks are registered above, so Render's probe is never limited.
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

// Unknown /api paths return the JSON 404 envelope, never index.html
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    error: 'Route not found',
    code: 'NOT_FOUND',
  });
});

// Frontend: in production it is hosted on Vercel, so this server serves no pages or static files.
// Outside production it serves frontend/ (index.html at /), so the app can be opened at
// http://localhost:3000/ against the local API. Registered after the /api routes.
if (!isProduction) {
  app.use(express.static(path.join(__dirname, '..', 'frontend')));
}

// 404 handler for everything else
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Route not found',
    code: 'NOT_FOUND',
  });
});

// Error handler middleware (must be registered last)
app.use(errorHandler);

// Writes to stderr and exits once the write is flushed, so the message reaches Render's log
// (stderr writes to a pipe can be asynchronous).
const exitWithError = (message) => {
  process.stderr.write(`${message}\n`, () => process.exit(1));
};

// Checks DATABASE_URL and the database before listening. In production a failed check exits
// without ever opening the port; outside production the server listens whatever the result (3.13).
async function startServer() {
  const decision = decideStart(process.env);
  if (decision.stop) {
    exitWithError(decision.message);
    return;
  }
  decision.warnings.forEach((warning) => console.warn(warning));

  const connected = await testConnection();
  if (!connected && isProduction) {
    exitWithError('Exiting: the database connection failed in production.');
    return;
  }

  // Schema check only warns: the server keeps running, and production exit stays tied to the
  // URL check and the connection test.
  if (connected) {
    const problems = await checkSchema();
    if (problems.length) {
      console.warn('Database schema is out of date. Run npm run db:migrate.');
      console.warn(`  ${problems.join('; ')}`);
    }
  }

  app.listen(PORT, HOST, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV}`);
  });
}

startServer();