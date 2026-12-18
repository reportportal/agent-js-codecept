const { runCodecept } = require('../support/runCodecept');
const { waitForLaunch } = require('../support/rpApi');
const { buildTree, findByName } = require('../support/tree');
const { SUITES, skippedTestsOf } = require('./expected');
const { logLaunch } = require('./assertions');

// --override is deep-merged into codecept.conf.js: the rest of the plugin config stays.
const OVERRIDE = {
  tests: './tests/skipped_test.js',
  plugins: { reportportal: { skippedIsNotIssue: true } },
};

describe('skippedIsNotIssue: true', () => {
  let run;
  let reported;
  let roots;

  beforeAll(async () => {
    run = await runCodecept({
      args: ['run', '--override', JSON.stringify(OVERRIDE)],
      mode: 'skippedIsNotIssue',
    });
    logLaunch('skippedIsNotIssue', run);
    if (!run.launchUuid) throw new Error(`The agent did not finish the launch:\n${run.output}`);
    reported = await waitForLaunch(run.launchUuid);
    roots = buildTree(reported.items, reported.logs);
  });

  // The exit code is not checked: `codeceptjs run` exits 1 after a runtime this.skip(),
  // although its summary says OK.
  it('runs only the Skipped suite and finishes the launch as PASSED', () => {
    expect(roots.map((root) => root.item.name)).toEqual(['Skipped']);
    expect(reported.launch.status).toBe('PASSED');
  });

  // The client also adds the skippedIssue: false system attribute, which the API does not return.
  it('counts no defects in the launch statistics', () => {
    expect(reported.launch.statistics.executions).toEqual({ total: 5, passed: 1, skipped: 4 });
    expect(reported.launch.statistics.defects).toEqual({});
  });

  it.each(skippedTestsOf(SUITES.Skipped))('reports %s SKIPPED without an issue', (name) => {
    const [node] = findByName(roots, name);
    expect(node.item.status).toBe('SKIPPED');
    expect(node.item.issue).toBeUndefined();
  });
});
