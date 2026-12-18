const crypto = require('crypto');
const { runCodecept } = require('../support/runCodecept');
const { startLaunch, finishLaunch, waitForLaunch } = require('../support/rpApi');
const { LAUNCH_NAME } = require('../codecept.conf');
const { describeLaunchContent, logLaunch } = require('./assertions');

describe('codeceptjs run with RP_LAUNCH_ID', () => {
  const runId = crypto.randomUUID();
  let uuid;
  let run;
  let reported;

  beforeAll(async () => {
    uuid = await startLaunch({
      name: LAUNCH_NAME,
      attributes: [
        { key: 'e2e', value: 'agent-js-codecept' },
        { key: 'mode', value: 'launchId' },
        { key: 'runId', value: runId },
      ],
    });
    run = await runCodecept({ mode: 'launchId', env: { RP_LAUNCH_ID: uuid } });
    logLaunch('launchId', run, uuid);
    // The launch stays open, but every item the agent started must be finished.
    reported = await waitForLaunch(uuid, { finished: false, settled: true });
  });

  afterAll(async () => {
    if (uuid) await finishLaunch(uuid);
  });

  it('exits with code 1 because of the intentional failures', () => {
    expect(run.code).toBe(1);
  });

  it('does not finish a launch it did not start', () => {
    expect(run.launchUuid).toBeUndefined();
    expect(reported.launch.status).toBe('IN_PROGRESS');
    expect(reported.launch.endTime).toBeUndefined();
  });

  it('keeps the launch as created, without the agent config', () => {
    expect(reported.launch.name).toBe(LAUNCH_NAME);
    expect(reported.launch.attributes).toEqual(
      expect.arrayContaining([{ key: 'runId', value: runId }]),
    );
    expect(reported.launch.attributes).not.toEqual(
      expect.arrayContaining([{ key: 'runId', value: run.runId }]),
    );
  });

  describeLaunchContent(() => reported);
});
