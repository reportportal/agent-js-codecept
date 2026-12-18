const { runCodecept } = require('../support/runCodecept');
const { waitForLaunch } = require('../support/rpApi');
const { LAUNCH_NAME } = require('../codecept.conf');
const { STATISTICS } = require('./expected');
const { describeLaunchContent, logLaunch } = require('./assertions');

describe('codeceptjs run', () => {
  let run;
  let reported;

  beforeAll(async () => {
    run = await runCodecept({ mode: 'single' });
    logLaunch('single', run);
    if (!run.launchUuid) throw new Error(`The agent did not finish the launch:\n${run.output}`);
    reported = await waitForLaunch(run.launchUuid);
  });

  it('exits with code 1 because of the intentional failures', () => {
    expect(run.code).toBe(1);
  });

  it('finishes the launch with the configured name, description and attributes', () => {
    const { launch } = reported;
    expect(launch).toMatchObject({
      uuid: run.launchUuid,
      name: LAUNCH_NAME,
      description: 'End-to-end check of @reportportal/agent-js-codecept.',
      status: 'FAILED',
    });
    expect(launch.endTime).toBeDefined();
    expect(launch.attributes).toEqual(
      expect.arrayContaining([
        { key: 'e2e', value: 'agent-js-codecept' },
        { key: 'runId', value: run.runId },
        { key: 'mode', value: 'single' },
        expect.objectContaining({ key: 'codeceptjs' }),
      ]),
    );
  });

  it('counts every test once in the launch statistics', () => {
    expect(reported.launch.statistics.executions).toEqual(STATISTICS);
  });

  describeLaunchContent(() => reported);
});
