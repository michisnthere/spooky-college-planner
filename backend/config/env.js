// backend/config/env.js
// Loads env files by absolute path, so the settings do not depend on the working directory.
// Order: <root>/.env, then backend/config/.env. Values already in process.env always win
// (dotenv never overrides), so Render dashboard and Blueprint values take precedence.
// On Render neither file exists (both are git-ignored).
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const ENV_FILES = [
  path.join(__dirname, '..', '..', '.env'),
  path.join(__dirname, '.env'),
];

let loaded = null;

// Runs once per process. Returns the absolute paths of the files that existed, never their values.
const loadEnv = () => {
  if (loaded) return [...loaded];
  loaded = [];
  for (const file of ENV_FILES) {
    if (!fs.existsSync(file)) continue;
    dotenv.config({ path: file });
    loaded.push(file);
  }
  return [...loaded];
};

module.exports = { loadEnv, ENV_FILES };
