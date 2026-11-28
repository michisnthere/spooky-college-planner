// backend/db/init.js
// Initialize database with schema. Connects through DATABASE_URL_UNPOOLED (falls back to
// DATABASE_URL outside Vercel), never through the runtime pool.

require('../config/env').loadEnv();
const fs = require('fs');
const path = require('path');
const { createMigrationPool, describeTarget, redactCredentials, requireUnpooledUrl } = require('./connection');

const initDatabase = async () => {
  const target = requireUnpooledUrl();
  if (!target.ok) {
    console.error(target.message);
    process.exit(1);
  }
  const pool = createMigrationPool(target.url);
  try {
    console.log('Initializing database...');
    console.log(`Database: ${describeTarget(target.url)} (via ${target.variable})`);
    
    // Read schema file
    const schemaPath = path.join(__dirname, 'schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf8');
    
    // Execute schema
    await pool.query(schema);
    
    console.log('? Database initialized successfully');
    console.log('? Tables created: students, colleges, applications');
    console.log('? Indexes created for performance');
    
  } catch (error) {
    console.error('? Error initializing database:');
    console.error(`  ${redactCredentials(error.message, target.url)}`);
    process.exit(1);
  } finally {
    await pool.end();
    process.exit(0);
  }
};

initDatabase();
