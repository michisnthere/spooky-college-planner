// backend/db/testConnection.js
// Simple test script to verify database connectivity
require('../config/env').loadEnv();
const { testConnection } = require('./connection');
console.log('Testing database connection...');
// testConnection() logs the database target and TLS mode before the query.
testConnection().then(success => {
  process.exit(success ? 0 : 1);
});
