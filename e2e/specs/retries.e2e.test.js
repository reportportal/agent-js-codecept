// Runs tests-isolated/ on its own: the agent leaves a test that passes on retry
// IN_PROGRESS, so the launch never finishes and would break the other specs.
const { runCodecept } = require('../support/runCodecept');
const { findLaunches, finishLaunch, waitForLaunch } = require('../support/rpApi');
const { buildTree, normalize, toComparable, findByName } = require('../support/tree');
const { LAUNCH_NAME } = require('../codecept.conf');
const { step } = require('./expected');
const { logLaunch } = require('./assertions');

const RETRIED = 'flaky [⟳1]';

describe('codeceptjs run with a scenario passing on retry', () => {
  let run;
  let launches;
  let reported;
  let roots;
  const one = (name) => {
    const nodes = findByName(roots, name);
    expect(nodes).toHaveLength(1);
    return nodes[0];
  };

  beforeAll(async () => {
    run = await runCodecept({
      args: ['run', '--override', JSON.stringify({ tests: './tests-isolated/*_test.js' })],
      mode: 'retries',
    });
    launches = await findLaunches({
      name: LAUNCH_NAME,
      attributes: [{ key: 'runId', value: run.runId }],
    });
    logLaunch('retries', run, launches.map((launch) => launch.uuid).join(', '));
    if (launches.length !== 1) {
      throw new Error(`Expected one launch for runId ${run.runId}:\n${run.output}`);
    }
    reported = await waitForLaunch(launches[0].uuid, { finished: false });
    roots = buildTree(reported.items, reported.logs);
  });

  afterAll(async () => {
    const launch = reported && reported.launch;
    if (launch && !launch.endTime) await finishLaunch(launch.uuid);
  });

  it('passes the run', () => {
    expect(run.code).toBe(0);
  });

  // Known agent behavior: the attempt's own status is not checked. onTestPassed of the
  // retry also finishes this item (as PASSED), racing onTestFailed, so it ends up
  // FAILED or PASSED depending on which request ReportPortal gets first.
  it('reports the failed attempt with its error on the failed step', () => {
    const { status, ...attempt } = normalize(one('flaky'));
    expect(['FAILED', 'PASSED']).toContain(status);
    expect(toComparable(attempt)).toEqual(
      toComparable({
        name: 'flaky',
        type: 'STEP',
        children: [step('I am in path "."'), step('I see file "missing-flaky.txt"', 'FAILED')],
      }),
    );
    const errors = one('I see file "missing-flaky.txt"').logs.filter(
      (log) => log.level === 'error',
    );
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(
      /^AssertionError \[ERR_ASSERTION\]: File missing-flaky.txt not found in/,
    );
  });

  it('reports the retry as a separate test with the retry suffix and passed steps', () => {
    const retried = normalize(one(RETRIED));
    expect(retried.type).toBe('STEP');
    expect(toComparable({ children: retried.children })).toEqual(
      toComparable({ children: [step('I am in path "."'), step('I see file "codecept.conf.js"')] }),
    );
  });

  // Known agent behavior: onTestPassed finishes `test.tempId`, but CodeceptJS emits
  // test.passed with the first attempt, so the retry is never finished.
  it.failing('finishes the passed retry as PASSED', () => {
    expect(one(RETRIED).item.status).toBe('PASSED');
  });

  // Known agent behavior: the unfinished retry blocks finishLaunch, so no
  // reportportal.result is emitted and the launch stays IN_PROGRESS.
  it.failing('finishes the launch', () => {
    expect(run.launchUuid).toBe(launches[0].uuid);
    expect(reported.launch.endTime).toBeDefined();
  });
});
