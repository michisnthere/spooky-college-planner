// Local run: serves the pages outside production, checks the database, then listens.
// The app itself (middleware, routes, 404 and error handlers) is built in backend/app.js.

// Load <root>/.env, then backend/config/.env, by absolute path (values already set are not overridden).
require('./config/env').loadEnv();

const path = require('path');

const express = require('express');
const app = require('./app');
const { testConnection, checkSchema } = require('./db/connection');
const { decideStart } = require('./db/startupChecks');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const isProduction = process.env.NODE_ENV === 'production';

// Frontend: in production it is hosted on Vercel, so this server serves no pages or static files.
// Outside production it serves public/ (index.html at /), so the app can be opened at
// http://localhost:3000/ against the local API. The slot sits after the /api routes and before
// the final 404 handler in app.js.
if (!isProduction) {
  app.get('localPages').use(express.static(path.join(__dirname, '..', 'public')));
}

// Writes to stderr and exits once the write is flushed, so the message reaches the log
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
