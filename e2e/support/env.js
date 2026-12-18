const fs = require('fs');
const path = require('path');
const util = require('util');

const ENV_FILE = path.resolve(__dirname, '../.env');
const REQUIRED = ['RP_ENDPOINT', 'RP_API_KEY', 'RP_PROJECT'];

// Variables already set in the environment win over e2e/.env. Assigned one by one
// rather than with process.loadEnvFile(), which bypasses Jest's per-file process.env.
function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) return;
  const parsed = util.parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
  for (const [name, value] of Object.entries(parsed)) {
    if (process.env[name] === undefined) process.env[name] = value;
  }
}

function requireRpEnv() {
  loadEnv();
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(
      `e2e: missing ${missing.join(', ')}. Set them in the environment or in e2e/.env (see e2e/.env.example).`,
    );
  }
  return {
    endpoint: process.env.RP_ENDPOINT,
    apiKey: process.env.RP_API_KEY,
    project: process.env.RP_PROJECT,
  };
}

module.exports = { loadEnv, requireRpEnv };
