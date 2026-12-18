// Builds and packs the agent from the repo root, then installs the tarball here,
// so the e2e run uses the package exactly as it is published.
// E2E_CODECEPTJS (e.g. "3.7.0") installs that CodeceptJS version in the same step.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const e2e = path.resolve(__dirname, '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const run = (args, cwd) =>
  execFileSync(npm, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString();

run(['run', 'build'], root);
const [{ filename }] = JSON.parse(run(['pack', '--json', '--pack-destination', e2e], root));
const tarball = path.join(e2e, filename);

const packages = [tarball];
if (process.env.E2E_CODECEPTJS) packages.push(`codeceptjs@${process.env.E2E_CODECEPTJS}`);

try {
  // A single install: a second `--no-save` install would prune the first one.
  run(['install', '--no-save', ...packages], e2e);
} finally {
  fs.rmSync(tarball, { force: true });
}

const installed = (name) =>
  JSON.parse(fs.readFileSync(path.join(e2e, 'node_modules', name, 'package.json'), 'utf8')).version;
console.log(
  `e2e: @reportportal/agent-js-codecept ${installed('@reportportal/agent-js-codecept')}, codeceptjs ${installed('codeceptjs')}`,
);
