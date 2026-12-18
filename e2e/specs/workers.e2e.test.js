const { runCodecept } = require('../support/runCodecept');
const { findLaunches, waitForLaunch } = require('../support/rpApi');
const { LAUNCH_NAME } = require('../codecept.conf');
const { STATISTICS, IS_CODECEPTJS_3_6 } = require('./expected');
const { describeLaunchContent, logLaunch } = require('./assertions');

describe('codeceptjs run-workers 2 --suites', () => {
  let run;
  let launches;
  let reported;

  beforeAll(async () => {
    run = await runCodecept({ args: ['run-workers', '2', '--suites'], mode: 'workers' });
    logLaunch('workers', run);
    launches = await findLaunches({
      name: LAUNCH_NAME,
      attributes: [{ key: 'runId', value: run.runId }],
    });
    if (launches.length !== 1) {
      throw new Error(
        `Expected one launch for runId ${run.runId}, got ${launches.map((l) => l.uuid)}:\n${run.output}`,
      );
    }
    reported = await waitForLaunch(launches[0].uuid);
  });

  it('exits with code 1 because of the intentional failures', () => {
    expect(run.code).toBe(1);
  });

  it('reports all workers into the one launch finished by the main process', () => {
    expect(launches).toHaveLength(1);
    expect(run.launchUuid).toBe(launches[0].uuid);
    expect(reported.launch.name).toBe(LAUNCH_NAME);
    expect(reported.launch.endTime).toBeDefined();
    expect(reported.launch.attributes).toEqual(
      expect.arrayContaining([{ key: 'mode', value: 'workers' }]),
    );
  });

  // Known agent behavior: onWorkersEnd reads `result.hasFailed`, which the CodeceptJS 3.6
  // workers result lacks (it has `tests.failed`), so the launch is finished as PASSED.
  (IS_CODECEPTJS_3_6 ? it.failing : it)('finishes the launch as FAILED', () => {
    expect(reported.launch.status).toBe('FAILED');
  });

  it('counts every test once in the launch statistics', () => {
    expect(reported.launch.statistics.executions).toEqual(STATISTICS);
  });

  describeLaunchContent(() => reported);
});
