const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const E2E_DIR = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(E2E_DIR, 'output');

/**
 * Runs CodeceptJS in the e2e project with a fresh E2E_RUN_ID.
 *
 * `args` are the CodeceptJS CLI arguments, e.g. `['run']` or
 * `['run-workers', '2', '--suites']`. `mode` is reported as the `mode` launch
 * attribute. Resolves with the exit code, the output, the run ID, and the launch
 * UUID from the `reportportal.result` event (undefined when the agent did not
 * finish the launch).
 */
function runCodecept({ args = ['run'], mode = 'single', env = {} } = {}) {
  const runId = crypto.randomUUID();
  // codeceptjs `exports` does not expose bin/, so resolve it by path.
  const bin = path.join(E2E_DIR, 'node_modules', 'codeceptjs', 'bin', 'codecept.js');
  const childEnv = { ...process.env, E2E_RUN_ID: runId, E2E_MODE: mode, ...env };
  // A stray RP_LAUNCH_ID would make the agent join some other launch.
  if (!('RP_LAUNCH_ID' in env)) delete childEnv.RP_LAUNCH_ID;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: E2E_DIR, env: childEnv });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const resultFile = path.join(OUTPUT_DIR, `rp-result-${runId}.json`);
      let result;
      if (fs.existsSync(resultFile)) {
        result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      }
      resolve({ code, output, runId, result, launchUuid: result && result.id });
    });
  });
}

module.exports = { runCodecept, E2E_DIR, OUTPUT_DIR };
