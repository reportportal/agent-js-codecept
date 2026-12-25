/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   import/no-unresolved,
   no-underscore-dangle
*/

const path = require('path');
const {
  EVENTS,
  PREDEFINED_LOG_LEVELS,
  STATUSES,
} = require('@reportportal/client-javascript/constants');

jest.mock('@reportportal/client-javascript', () => jest.fn());

const RP_EVENTS = [
  EVENTS.ADD_ATTRIBUTES,
  EVENTS.SET_DESCRIPTION,
  EVENTS.SET_TEST_CASE_ID,
  EVENTS.SET_STATUS,
  EVENTS.SET_LAUNCH_STATUS,
  EVENTS.ADD_LOG,
  EVENTS.ADD_LAUNCH_LOG,
];

const validConfig = {
  apiKey: 'k',
  endpoint: 'https://rp/api/v1',
  project: 'proj',
};

function makeCodeceptStub({ shareStore = new Map() } = {}) {
  const codeceptConfig = {};
  const handlers = new Map();
  return {
    handlers,
    store: shareStore,
    codeceptjs: {
      config: { get: () => codeceptConfig },
      event: {
        dispatcher: {
          on: (name, listener) => {
            if (!handlers.has(name)) handlers.set(name, []);
            handlers.get(name).push(listener);
          },
        },
        emit: () => {},
        all: { before: 'event.all.before', after: 'event.all.after', result: 'event.all.result' },
        hook: { failed: 'event.hook.failed' },
        workers: { before: 'event.workers.before', result: 'event.workers.result' },
        suite: { before: 'event.suite.before', after: 'event.suite.after' },
        test: {
          before: 'event.test.before',
          after: 'event.test.after',
          failed: 'event.test.failed',
          passed: 'event.test.passed',
          skipped: 'event.test.skipped',
        },
        step: {
          before: 'event.step.before',
          after: 'event.step.after',
          failed: 'event.step.failed',
          passed: 'event.step.passed',
        },
      },
      recorder: {
        add: (fn) => (typeof fn === 'function' ? fn() : undefined),
        isRunning: () => true,
        start: () => {},
      },
      output: {
        log: () => {},
        debug: () => {},
        error: () => {},
        print: () => {},
      },
      container: {
        helpers: () => ({}),
        share: (data) => {
          for (const [key, value] of Object.entries(data)) {
            shareStore.set(key, value);
          }
        },
        support: (name) => shareStore.get(name),
      },
    },
  };
}

function makeRpClientImpl() {
  let seq = 0;
  const fns = {
    startLaunch: jest.fn(() => ({ tempId: 'launch-tmp', promise: Promise.resolve({}) })),
    finishLaunch: jest.fn(() => ({ promise: Promise.resolve({}) })),
    startTestItem: jest.fn(() => {
      seq += 1;
      return { tempId: `item-${seq}`, promise: Promise.resolve({}) };
    }),
    finishTestItem: jest.fn(() => ({ promise: Promise.resolve({}) })),
    sendLog: jest.fn(() => ({ promise: Promise.resolve({}) })),
    helpers: { now: () => 1700000000000 },
  };
  return () => fns;
}

function loadFromSrc(stubOptions) {
  jest.resetModules();
  const ctx = makeCodeceptStub(stubOptions);
  jest.doMock('codeceptjs', () => ctx.codeceptjs);
  global.codeceptjs = ctx.codeceptjs;
  const impl = makeRpClientImpl();
  require('@reportportal/client-javascript').mockImplementation(impl);
  const mod = require('../src');
  const fire = (name, ...args) =>
    Promise.all((ctx.handlers.get(name) || []).map((listener) => listener(...args)));
  return { ...ctx, mod, rp: impl(), fire };
}

async function start(stubOptions) {
  const env = loadFromSrc(stubOptions);
  const plugin = env.mod(validConfig);
  await env.fire('event.all.before');
  return { ...env, plugin };
}

async function openTest(stubOptions) {
  const env = await start(stubOptions);
  const suite = { title: 'S', tests: [] };
  await env.fire('event.suite.before', suite);
  const test = { title: 'T', parent: suite };
  await env.fire('event.test.before', test);
  return { ...env, suite, test };
}

function cleanupProcessListeners() {
  for (const event of RP_EVENTS) {
    process.removeAllListeners(event);
  }
}

const flush = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

afterEach(() => {
  delete global.codeceptjs;
  delete global.codecept_dir;
  jest.resetModules();
  cleanupProcessListeners();
});

describe('ReportingApi surface and forwarding', () => {
  test('exposes testCaseId, status and log methods on both entry points', () => {
    const methods = [
      'setTestCaseId',
      'setSuiteTestCaseId',
      'setStatus',
      'setSuiteStatus',
      'setLaunchStatus',
      'log',
      'suiteLog',
      'launchLog',
    ];

    jest.resetModules();
    const standalone = require('../src/reportingApi').ReportingApi;
    for (const name of methods) {
      expect(typeof standalone[name]).toBe('function');
    }

    const { mod } = loadFromSrc();
    for (const name of methods) {
      expect(typeof mod.ReportingApi[name]).toBe('function');
    }
  });

  test('forwards test, suite and launch calls through PublicReportingAPI', () => {
    const { mod } = loadFromSrc();
    const PublicReportingAPI = require('@reportportal/client-javascript/publicReportingAPI');
    const spies = {
      setTestCaseId: jest.spyOn(PublicReportingAPI, 'setTestCaseId'),
      setStatus: jest.spyOn(PublicReportingAPI, 'setStatus'),
      setLaunchStatus: jest.spyOn(PublicReportingAPI, 'setLaunchStatus'),
      addLog: jest.spyOn(PublicReportingAPI, 'addLog'),
      addLaunchLog: jest.spyOn(PublicReportingAPI, 'addLaunchLog'),
    };
    const file = { name: 'a.txt', type: 'text/plain', content: 'x' };

    try {
      mod.ReportingApi.setTestCaseId('TC-1');
      mod.ReportingApi.setSuiteTestCaseId('TC-S');
      mod.ReportingApi.setStatus(STATUSES.PASSED);
      mod.ReportingApi.setSuiteStatus(STATUSES.FAILED);
      mod.ReportingApi.setLaunchStatus(STATUSES.CANCELLED);
      mod.ReportingApi.log('default-info');
      mod.ReportingApi.log('with-file', PREDEFINED_LOG_LEVELS.ERROR, file);
      mod.ReportingApi.suiteLog('suite-msg', 'CUSTOM_LEVEL');
      mod.ReportingApi.launchLog('launch-msg', undefined, file);

      expect(spies.setTestCaseId).toHaveBeenNthCalledWith(1, 'TC-1');
      expect(spies.setTestCaseId).toHaveBeenNthCalledWith(2, 'TC-S', expect.any(String));
      expect(spies.setStatus).toHaveBeenNthCalledWith(1, STATUSES.PASSED);
      expect(spies.setStatus).toHaveBeenNthCalledWith(2, STATUSES.FAILED, expect.any(String));
      expect(spies.setLaunchStatus).toHaveBeenCalledWith(STATUSES.CANCELLED);
      expect(spies.addLog).toHaveBeenNthCalledWith(1, {
        level: PREDEFINED_LOG_LEVELS.INFO,
        message: 'default-info',
        file: undefined,
      });
      expect(spies.addLog).toHaveBeenNthCalledWith(2, {
        level: PREDEFINED_LOG_LEVELS.ERROR,
        message: 'with-file',
        file,
      });
      expect(spies.addLog).toHaveBeenNthCalledWith(
        3,
        { level: 'CUSTOM_LEVEL', message: 'suite-msg', file: undefined },
        expect.any(String),
      );
      expect(spies.addLaunchLog).toHaveBeenCalledWith({
        level: PREDEFINED_LOG_LEVELS.INFO,
        message: 'launch-msg',
        file,
      });
    } finally {
      for (const spy of Object.values(spies)) {
        spy.mockRestore();
      }
    }
  });
});

describe('plugin rp:* listener lifecycle', () => {
  test('attaches all rp:* listeners on onBegin, stays idempotent, and removes them on onEnd', async () => {
    cleanupProcessListeners();
    const baseline = Object.fromEntries(RP_EVENTS.map((e) => [e, process.listenerCount(e)]));
    const { mod, fire } = loadFromSrc();
    mod(validConfig);
    for (const event of RP_EVENTS) {
      expect(process.listenerCount(event)).toBe(baseline[event]);
    }

    await fire('event.all.before');
    await fire('event.all.before');
    for (const event of RP_EVENTS) {
      expect(process.listenerCount(event)).toBe(baseline[event] + 1);
    }

    await fire('event.all.result');
    for (const event of RP_EVENTS) {
      expect(process.listenerCount(event)).toBe(baseline[event]);
    }
  });

  test('swallows malformed payloads and throwing property getters across all handlers', async () => {
    await openTest();
    const throwingSuite = (base) =>
      Object.defineProperty(base, 'suite', {
        get() {
          throw new Error('boom');
        },
        enumerable: true,
      });

    expect(() => process.emit(EVENTS.SET_TEST_CASE_ID, { testCaseId: 123 })).not.toThrow();
    expect(() => process.emit(EVENTS.SET_STATUS, { status: 7 })).not.toThrow();
    expect(() => process.emit(EVENTS.SET_STATUS, null)).not.toThrow();
    expect(() => process.emit(EVENTS.SET_LAUNCH_STATUS, { status: STATUSES.PASSED })).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LOG, { log: 'bad' })).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LAUNCH_LOG, null)).not.toThrow();
    expect(() =>
      process.emit(EVENTS.SET_TEST_CASE_ID, throwingSuite({ testCaseId: 'x' })),
    ).not.toThrow();
    expect(() =>
      process.emit(EVENTS.SET_STATUS, throwingSuite({ status: STATUSES.PASSED })),
    ).not.toThrow();
    expect(() =>
      process.emit(EVENTS.ADD_LOG, throwingSuite({ log: { message: 'hi' } })),
    ).not.toThrow();
  });
});

describe('testCaseId reporting', () => {
  test('merges setTestCaseId into the running test and cleans up before the next test', async () => {
    const { mod, plugin, rp, fire, suite, test: testA } = await openTest();
    mod.ReportingApi.setTestCaseId('TC-42');
    rp.finishTestItem.mockClear();
    await fire('event.test.passed', testA);
    await fire('event.test.after', testA);

    expect(rp.finishTestItem).toHaveBeenCalledWith(
      testA.tempId,
      expect.objectContaining({ testCaseId: 'TC-42', status: STATUSES.PASSED }),
    );
    expect(plugin.itemMetadata.has(testA.tempId)).toBe(false);

    const testB = { title: 'B', parent: suite };
    await fire('event.test.before', testB);
    rp.finishTestItem.mockClear();
    await fire('event.test.passed', testB);
    expect(rp.finishTestItem.mock.calls[0][1].testCaseId).toBeUndefined();
  });

  test('merges setSuiteTestCaseId into finishSuite without leaking onto child tests', async () => {
    const { mod, rp, fire, suite, test: child } = await openTest();
    mod.ReportingApi.setSuiteTestCaseId('TC-SUITE');
    rp.finishTestItem.mockClear();
    await fire('event.test.passed', child);
    expect(rp.finishTestItem.mock.calls[0][1].testCaseId).toBeUndefined();

    rp.finishTestItem.mockClear();
    await fire('event.suite.after', suite);
    await fire('event.all.result');
    expect(rp.finishTestItem).toHaveBeenCalledWith(
      suite.tempId,
      expect.objectContaining({ testCaseId: 'TC-SUITE' }),
    );
  });
});

describe('status overrides', () => {
  test('setStatus overrides framework PASSED on a passing test', async () => {
    const { mod, rp, fire, test: item } = await openTest();
    mod.ReportingApi.setStatus(STATUSES.WARN);
    rp.finishTestItem.mockClear();
    await fire('event.test.passed', item);
    expect(rp.finishTestItem.mock.calls[0][1].status).toBe(STATUSES.WARN);
  });

  test('setStatus(PASSED) on a failing test overrides item status while keeping error log and FAILED launch', async () => {
    const { mod, rp, fire, suite, test: item } = await openTest();
    mod.ReportingApi.setStatus(STATUSES.PASSED);
    rp.sendLog.mockClear();
    rp.finishTestItem.mockClear();

    await fire('event.test.failed', item, new Error('boom'));
    expect(rp.finishTestItem.mock.calls[0][1].status).toBe(STATUSES.PASSED);
    expect(
      rp.sendLog.mock.calls.some(
        ([, log]) => log?.level === PREDEFINED_LOG_LEVELS.ERROR && /boom/.test(log.message),
      ),
    ).toBe(true);

    await fire('event.suite.after', suite);
    await fire('event.all.result');
    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: STATUSES.FAILED }),
    );
  });

  test('setSuiteStatus overrides the suite finish status', async () => {
    const { mod, rp, fire } = await start();
    const suite = { title: 'S', tests: [] };
    await fire('event.suite.before', suite);
    mod.ReportingApi.setSuiteStatus(STATUSES.CANCELLED);
    rp.finishTestItem.mockClear();
    await fire('event.suite.after', suite);
    await fire('event.all.result');
    expect(rp.finishTestItem).toHaveBeenCalledWith(
      suite.tempId,
      expect.objectContaining({ status: STATUSES.CANCELLED }),
    );
  });

  test('setLaunchStatus overrides launch status and shares across workers via container', async () => {
    const store = new Map();
    const { mod, rp, fire, suite, test: item } = await openTest({ shareStore: store });
    await fire('event.test.failed', item, new Error('boom'));
    mod.ReportingApi.setLaunchStatus(STATUSES.INFO);

    expect(store.get('RP_LAUNCH_STATUS')).toBe(STATUSES.INFO);
    await fire('event.suite.after', suite);
    await fire('event.all.result');
    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: STATUSES.INFO }),
    );
  });

  test('finishLaunch picks up RP_LAUNCH_STATUS shared from a worker process', async () => {
    const store = new Map([['RP_LAUNCH_STATUS', STATUSES.CANCELLED]]);
    const { rp, fire } = await start({ shareStore: store });
    await fire('event.all.result');
    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: STATUSES.CANCELLED }),
    );
  });
});

describe('log routing', () => {
  test('routes log() to the current test when no step is open', async () => {
    const { mod, rp, test: item } = await openTest();
    rp.sendLog.mockClear();
    mod.ReportingApi.log('msg');
    expect(rp.sendLog).toHaveBeenCalledWith(
      item.tempId,
      { level: PREDEFINED_LOG_LEVELS.INFO, message: 'msg', file: undefined },
      undefined,
    );
  });

  test('routes log() to the active step when one is open', async () => {
    const { mod, rp, fire } = await openTest();
    const step = { toString: () => 'I.do()' };
    await fire('event.step.before', step);
    rp.sendLog.mockClear();
    mod.ReportingApi.log('during');
    expect(rp.sendLog.mock.calls[0][0]).toBe(step.tempId);
  });

  test('routes suiteLog() to the open suite even while a test is running', async () => {
    const { mod, rp, suite } = await openTest();
    rp.sendLog.mockClear();
    mod.ReportingApi.suiteLog('for-suite');
    expect(rp.sendLog).toHaveBeenCalledWith(
      suite.tempId,
      { level: PREDEFINED_LOG_LEVELS.INFO, message: 'for-suite', file: undefined },
      undefined,
    );
  });

  test('forwards file attachment as the third argument of rpClient.sendLog', async () => {
    const { mod, rp, test: item } = await openTest();
    const file = { name: 'a.png', type: 'image/png', content: 'x' };
    rp.sendLog.mockClear();
    mod.ReportingApi.log('with-file', PREDEFINED_LOG_LEVELS.WARN, file);
    expect(rp.sendLog).toHaveBeenCalledWith(
      item.tempId,
      { level: PREDEFINED_LOG_LEVELS.WARN, message: 'with-file', file },
      file,
    );
  });

  test('routes launchLog() with attachment to the launch tempId', async () => {
    const { mod, rp } = await start();
    const file = { name: 'boot.log', type: 'text/plain', content: 'boot' };
    rp.sendLog.mockClear();
    mod.ReportingApi.launchLog('launch-msg', PREDEFINED_LOG_LEVELS.INFO, file);
    expect(rp.sendLog).toHaveBeenCalledWith(
      'launch-tmp',
      { level: PREDEFINED_LOG_LEVELS.INFO, message: 'launch-msg', file },
      file,
    );
  });

  test('ignores log() and launchLog() when no target item or launch is open', async () => {
    const unloaded = loadFromSrc();
    unloaded.mod(validConfig);
    unloaded.mod.ReportingApi.launchLog('before-launch');
    expect(unloaded.rp.sendLog).not.toHaveBeenCalled();

    const { mod, rp } = await start();
    rp.sendLog.mockClear();
    mod.ReportingApi.log('no-open-test');
    expect(rp.sendLog).not.toHaveBeenCalled();
  });
});

describe('codeRef attachment on startTestItem', () => {
  test('attaches codeRef to suites and tests, and omits it on steps', async () => {
    global.codecept_dir = '/project';
    const { rp, fire } = await start();
    const suite = {
      title: 'Login',
      file: path.join('/project', 'tests', 'login_test.js'),
      tests: [],
    };
    await fire('event.suite.before', suite);
    const item = { title: 'login with valid user', parent: suite };
    await fire('event.test.before', item);
    await fire('event.step.before', { toString: () => 'I.click()' });

    const findStart = (name) => rp.startTestItem.mock.calls.find(([data]) => data.name === name)[0];
    expect(findStart('Login').codeRef).toBe('tests/login_test.js/Login');
    expect(findStart('login with valid user').codeRef).toBe(
      'tests/login_test.js/Login/login with valid user',
    );
    expect(findStart('I.click()')).not.toHaveProperty('codeRef');
  });

  test('attaches codeRef on lazy Feature.skip suites and skipped tests', async () => {
    global.codecept_dir = '/project';
    const { rp, fire } = await start();
    const suite = {
      title: 'Lazy',
      file: path.join('/project', 'spec', 'lazy_test.js'),
      tests: [],
      pending: true,
    };
    const skipped = {
      title: 'orphan',
      parent: suite,
      pending: true,
      opts: { skipInfo: { message: 'nope' } },
    };
    suite.tests.push(skipped);
    await fire('event.test.skipped', skipped);

    const findStart = (name) => rp.startTestItem.mock.calls.find(([data]) => data.name === name)[0];
    expect(findStart('Lazy').codeRef).toBe('spec/lazy_test.js/Lazy');
    expect(findStart('orphan').codeRef).toBe('spec/lazy_test.js/Lazy/orphan');
  });

  test('attaches codeRef on unfinished tests reported after a BeforeSuite failure', async () => {
    global.codecept_dir = '/project';
    const { rp, fire } = await start();
    const suite = {
      title: 'Boom',
      file: path.join('/project', 'tests', 'boom_test.js'),
      tests: [],
      ctx: {},
    };
    const first = { title: 'first', parent: suite, ctx: suite.ctx, file: suite.file };
    suite.tests.push(first);
    await fire('event.suite.before', suite);
    await fire('event.test.failed', first, new Error('bs boom'), 'BeforeSuite');
    await fire('event.suite.after', suite);
    await flush();

    const firstStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'first')[0];
    expect(firstStart.codeRef).toBe('tests/boom_test.js/Boom/first');
  });

  test('falls back to absolute file path when codecept_dir is unset, or title when file is unset', async () => {
    const { rp, fire } = await start();
    await fire('event.suite.before', { title: 'NoDir', file: '/abs/tests/x_test.js', tests: [] });
    await fire('event.suite.before', { title: 'NoFile', tests: [] });

    const findStart = (name) => rp.startTestItem.mock.calls.find(([data]) => data.name === name)[0];
    expect(findStart('NoDir').codeRef).toBe('/abs/tests/x_test.js/NoDir');
    expect(findStart('NoFile').codeRef).toBe('NoFile');
  });
});
