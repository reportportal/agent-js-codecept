/* eslint-env node, jest */
/* eslint-disable global-require, import/no-unresolved, import/extensions */

jest.mock('child_process', () => ({
  spawnSync: jest.fn(),
}));

const { spawnSync } = require('child_process');
const { startLaunchSync, SyncLaunchError } = require('../src/sync-launch');

const INPUT = {
  clientConfig: { apiKey: 'k', endpoint: 'https://rp/api/v1', project: 'proj' },
  launchOptions: { name: 'my-launch' },
};

beforeEach(() => {
  spawnSync.mockReset();
});

test('spawns a Node subprocess with the compiled module as entry and pipes options via stdin', () => {
  spawnSync.mockReturnValue({ status: 0, stdout: 'launch-uuid\n', stderr: '' });

  const result = startLaunchSync(INPUT);

  expect(result).toEqual({ launchId: 'launch-uuid' });
  expect(spawnSync).toHaveBeenCalledTimes(1);
  const [cmd, args, options] = spawnSync.mock.calls[0];
  expect(cmd).toBe(process.execPath);
  expect(args).toHaveLength(1);
  expect(args[0]).toMatch(/sync-launch\.(ts|js)$/);
  expect(options.input).toBe(JSON.stringify(INPUT));
  expect(options.encoding).toBe('utf8');
  expect(options.stdio).toEqual(['pipe', 'pipe', 'pipe']);
});

test('throws SyncLaunchError when the subprocess exits non-zero, carrying stderr', () => {
  spawnSync.mockReturnValue({ status: 1, stdout: '', stderr: 'bad creds' });

  expect(() => startLaunchSync(INPUT)).toThrow(SyncLaunchError);
  try {
    startLaunchSync(INPUT);
  } catch (err) {
    expect(err.stderr).toBe('bad creds');
    expect(err.message).toContain('code 1');
  }
});

test('throws SyncLaunchError when the subprocess fails to start', () => {
  spawnSync.mockReturnValue({ error: new Error('ENOENT'), status: null, stdout: '', stderr: '' });

  expect(() => startLaunchSync(INPUT)).toThrow(/sync launch subprocess did not start/);
});

test('throws SyncLaunchError when the subprocess prints nothing', () => {
  spawnSync.mockReturnValue({ status: 0, stdout: '   ', stderr: '' });

  expect(() => startLaunchSync(INPUT)).toThrow(/returned no launch id/);
});

test('accepts a custom subprocess entry for tests', () => {
  spawnSync.mockReturnValue({ status: 0, stdout: 'xyz', stderr: '' });

  startLaunchSync(INPUT, '/tmp/custom.js');

  expect(spawnSync.mock.calls[0][1]).toEqual(['/tmp/custom.js']);
});
