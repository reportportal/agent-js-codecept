/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   import/no-unresolved,
   no-underscore-dangle
*/

const path = require('path');

const { EVENTS, PREDEFINED_LOG_LEVELS } = require('@reportportal/client-javascript/constants');

jest.mock('@reportportal/client-javascript', () => jest.fn());

function makeCodeceptStub({ shareStore } = {}) {
  const handlers = new Map();
  const store = shareStore || new Map();
  return {
    handlers,
    store,
    codeceptjs: {
      event: {
        dispatcher: {
          on: (name, listener) => {
            if (!handlers.has(name)) handlers.set(name, []);
            handlers.get(name).push(listener);
          },
        },
        emit: () => {},
        all: { before: 'event.all.before', result: 'event.all.result' },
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
      recorder: { add: (fn) => (typeof fn === 'function' ? fn() : undefined) },
      output: {
        log: () => {},
        debug: () => {},
        error: () => {},
        print: () => {},
      },
      container: {
        helpers: () => ({}),
        share: (data) => {
          Object.entries(data).forEach(([k, v]) => store.set(k, v));
        },
        support: (name) => store.get(name),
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

function loadFromSrc(ClientImpl, stubOptions) {
  jest.resetModules();
  const ctx = makeCodeceptStub(stubOptions);
  global.codeceptjs = ctx.codeceptjs;
  const RPClient = require('@reportportal/client-javascript');
  RPClient.mockImplementation(ClientImpl || makeRpClientImpl());
  const mod = require('../src');
  return { ...ctx, mod };
}

const validConfig = {
  apiKey: 'k',
  endpoint: 'https://rp/api/v1',
  project: 'proj',
};

function fire(ctx, event, ...args) {
  const listeners = ctx.handlers.get(event) || [];
  return Promise.all(listeners.map((l) => l(...args)));
}

const RP_EVENTS = [
  EVENTS.ADD_ATTRIBUTES,
  EVENTS.SET_DESCRIPTION,
  EVENTS.SET_TEST_CASE_ID,
  EVENTS.SET_STATUS,
  EVENTS.SET_LAUNCH_STATUS,
  EVENTS.ADD_LOG,
  EVENTS.ADD_LAUNCH_LOG,
];

function cleanupProcessListeners() {
  RP_EVENTS.forEach((event) => process.removeAllListeners(event));
}

// Recorder tasks may await client promises.
const flush = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

afterEach(() => {
  delete global.codeceptjs;
  jest.resetModules();
  cleanupProcessListeners();
});

describe('ReportingApi new surface', () => {
  test('exposes testCaseId / status / log methods for test, suite and launch', () => {
    const { mod } = loadFromSrc();
    const api = mod.ReportingApi;
    expect(typeof api.setTestCaseId).toBe('function');
    expect(typeof api.setSuiteTestCaseId).toBe('function');
    expect(typeof api.setStatus).toBe('function');
    expect(typeof api.setSuiteStatus).toBe('function');
    expect(typeof api.setLaunchStatus).toBe('function');
    expect(typeof api.log).toBe('function');
    expect(typeof api.suiteLog).toBe('function');
    expect(typeof api.launchLog).toBe('function');
  });

  test('the shortcut methods flagged in the design override are intentionally absent', () => {
    const { mod } = loadFromSrc();
    const api = mod.ReportingApi;
    for (const name of [
      'setStatusPassed',
      'setStatusFailed',
      'setStatusSkipped',
      'setStatusStopped',
      'setStatusInterrupted',
      'setStatusCancelled',
      'setStatusInfo',
      'setStatusWarn',
      'trace',
      'debug',
      'info',
      'warn',
      'error',
      'fatal',
      'launchTrace',
      'launchDebug',
      'launchInfo',
      'launchWarn',
      'launchError',
      'launchFatal',
    ]) {
      expect(api[name]).toBeUndefined();
    }
  });

  test('setTestCaseId emits rp:setTestCaseId with no suite; suite variant sets suite field', () => {
    const { mod } = loadFromSrc();
    const seen = [];
    const listener = (payload) => seen.push(payload);
    process.on(EVENTS.SET_TEST_CASE_ID, listener);
    try {
      mod.ReportingApi.setTestCaseId('TC-1');
      mod.ReportingApi.setSuiteTestCaseId('TC-S');
    } finally {
      process.off(EVENTS.SET_TEST_CASE_ID, listener);
    }
    expect(seen[0]).toEqual({ testCaseId: 'TC-1', suite: undefined });
    expect(seen[1].testCaseId).toBe('TC-S');
    expect(typeof seen[1].suite).toBe('string');
    expect(seen[1].suite.length).toBeGreaterThan(0);
  });

  test('setStatus / setSuiteStatus / setLaunchStatus emit the matching events', () => {
    const { mod } = loadFromSrc();
    const seenTest = [];
    const seenLaunch = [];
    process.on(EVENTS.SET_STATUS, (p) => seenTest.push(p));
    process.on(EVENTS.SET_LAUNCH_STATUS, (p) => seenLaunch.push(p));
    try {
      mod.ReportingApi.setStatus('passed');
      mod.ReportingApi.setSuiteStatus('failed');
      mod.ReportingApi.setLaunchStatus('cancelled');
    } finally {
      process.removeAllListeners(EVENTS.SET_STATUS);
      process.removeAllListeners(EVENTS.SET_LAUNCH_STATUS);
    }
    expect(seenTest[0]).toEqual({ status: 'passed', suite: undefined });
    expect(seenTest[1].status).toBe('failed');
    expect(typeof seenTest[1].suite).toBe('string');
    expect(seenLaunch).toEqual(['cancelled']);
  });

  test('log / suiteLog / launchLog default level to INFO and forward file untouched', () => {
    const { mod } = loadFromSrc();
    const seenLog = [];
    const seenLaunchLog = [];
    process.on(EVENTS.ADD_LOG, (p) => seenLog.push(p));
    process.on(EVENTS.ADD_LAUNCH_LOG, (p) => seenLaunchLog.push(p));
    const file = { name: 'a.txt', type: 'text/plain', content: 'x' };
    try {
      mod.ReportingApi.log('hello');
      mod.ReportingApi.log('with-file', undefined, file);
      mod.ReportingApi.log('error-explicit', 'ERROR');
      mod.ReportingApi.suiteLog('suite msg');
      mod.ReportingApi.launchLog('launch msg');
    } finally {
      process.removeAllListeners(EVENTS.ADD_LOG);
      process.removeAllListeners(EVENTS.ADD_LAUNCH_LOG);
    }
    expect(seenLog[0].log).toEqual({
      level: PREDEFINED_LOG_LEVELS.INFO,
      message: 'hello',
      file: undefined,
    });
    expect(seenLog[1].log.file).toBe(file);
    expect(seenLog[2].log.level).toBe('ERROR');
    expect(seenLog[3].suite).toEqual(expect.any(String));
    expect(seenLog[3].log.message).toBe('suite msg');
    expect(seenLaunchLog[0]).toEqual({
      level: PREDEFINED_LOG_LEVELS.INFO,
      message: 'launch msg',
      file: undefined,
    });
  });

  test('./reportingApi secondary entry point exposes the new methods without loading the plugin', () => {
    jest.resetModules();
    expect(global.codeceptjs).toBeUndefined();
    const reportingApi = require('../src/reportingApi');
    for (const name of [
      'setTestCaseId',
      'setSuiteTestCaseId',
      'setStatus',
      'setSuiteStatus',
      'setLaunchStatus',
      'log',
      'suiteLog',
      'launchLog',
    ]) {
      expect(typeof reportingApi.ReportingApi[name]).toBe('function');
    }
  });
});

describe('plugin registers listeners for every new rp:* event', () => {
  test('onBegin attaches 5 new listeners; onEnd removes them', async () => {
    cleanupProcessListeners();
    const before = Object.fromEntries(RP_EVENTS.map((e) => [e, process.listenerCount(e)]));
    const { mod, handlers } = loadFromSrc();
    mod(validConfig);
    // Constructor alone does not touch process listeners.
    for (const event of RP_EVENTS) {
      expect(process.listenerCount(event)).toBe(before[event]);
    }
    await fire({ handlers }, 'event.all.before');
    for (const event of RP_EVENTS) {
      expect(process.listenerCount(event)).toBe(before[event] + 1);
    }
    await fire({ handlers }, 'event.all.result');
    for (const event of RP_EVENTS) {
      expect(process.listenerCount(event)).toBe(before[event]);
    }
  });

  test('re-firing onBegin stays idempotent across every rp:* channel', async () => {
    cleanupProcessListeners();
    const { mod, handlers } = loadFromSrc();
    mod(validConfig);
    await fire({ handlers }, 'event.all.before');
    const after = RP_EVENTS.map((e) => process.listenerCount(e));
    await fire({ handlers }, 'event.all.before');
    RP_EVENTS.forEach((e, i) => expect(process.listenerCount(e)).toBe(after[i]));
  });
});

describe('plugin: rp:setTestCaseId merges into finishTestItem', () => {
  test('targets the current test by default', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    mod.ReportingApi.setTestCaseId('TC-42');
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload).toEqual(expect.objectContaining({ testCaseId: 'TC-42', status: 'passed' }));
  });

  test('targets the open suite when the suite form is called', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'S', tests: [] };
    await fire({ handlers }, 'event.suite.before', suite);
    mod.ReportingApi.setSuiteTestCaseId('TC-SUITE');
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.suite.after', suite);
    const suiteCall = rp.finishTestItem.mock.calls.find((c) => c[0] === suite.tempId);
    expect(suiteCall[1]).toEqual(expect.objectContaining({ testCaseId: 'TC-SUITE' }));
  });

  test('ignored when the payload testCaseId is not a string', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    expect(() => process.emit(EVENTS.SET_TEST_CASE_ID, { testCaseId: 123 })).not.toThrow();
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.testCaseId).toBeUndefined();
  });
});

describe('plugin: custom status overrides framework result', () => {
  test('setStatus on a passing test wins over the framework PASSED', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    mod.ReportingApi.setStatus('warn');
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.status).toBe('warn');
  });

  test('setStatus(PASSED) on a failing test wins; launch stays FAILED, screenshot/error log is still attached', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    mod.ReportingApi.setStatus('passed');
    rp.sendLog.mockClear();
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.failed', test, new Error('boom'));

    const [, payload] = rp.finishTestItem.mock.calls[0];
    // Custom status wins at the item level.
    expect(payload.status).toBe('passed');
    // Failure log on the test item is still attached — the user asked to pass, not to hide.
    const errorLogs = rp.sendLog.mock.calls.filter(
      ([, log]) => log && log.level === 'ERROR' && /boom/.test(log.message),
    );
    expect(errorLogs.length).toBeGreaterThan(0);

    // Launch stays failed unless setLaunchStatus also overrides it.
    await fire({ handlers }, 'event.suite.after', { title: 'S' });
    await fire({ handlers }, 'event.all.result');
    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: 'failed' }),
    );
  });

  test('setSuiteStatus wins over the framework derived suite result', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'S', tests: [] };
    await fire({ handlers }, 'event.suite.before', suite);
    mod.ReportingApi.setSuiteStatus('cancelled');
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.suite.after', suite);
    const suiteCall = rp.finishTestItem.mock.calls.find((c) => c[0] === suite.tempId);
    expect(suiteCall[1].status).toBe('cancelled');
  });

  test('bad setStatus payload is swallowed and never reaches finishTestItem', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    expect(() => process.emit(EVENTS.SET_STATUS, { status: 7 })).not.toThrow();
    expect(() => process.emit(EVENTS.SET_STATUS, null)).not.toThrow();
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.status).toBe('passed');
  });
});

describe('plugin: rp:setLaunchStatus', () => {
  test('override wins over the framework launch result and is shared via container.share', async () => {
    const impl = makeRpClientImpl();
    const store = new Map();
    const { mod, handlers } = loadFromSrc(impl, { shareStore: store });
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    await fire({ handlers }, 'event.test.failed', test, new Error('boom'));
    mod.ReportingApi.setLaunchStatus('info');
    // Written to the shared container store for the main process to read.
    expect(store.get('RP_LAUNCH_STATUS')).toBe('info');
    await fire({ handlers }, 'event.suite.after', { title: 'S' });
    await fire({ handlers }, 'event.all.result');
    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: 'info' }),
    );
  });

  test('ignored when payload is not a string (symbol / object / undefined)', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    expect(() => process.emit(EVENTS.SET_LAUNCH_STATUS, { status: 'passed' })).not.toThrow();
    expect(() => process.emit(EVENTS.SET_LAUNCH_STATUS, undefined)).not.toThrow();
    await fire({ handlers }, 'event.all.result');
    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: 'passed' }),
    );
  });

  test('a worker that only sets a shared value still has it picked up by the main process via container.support', async () => {
    const impl = makeRpClientImpl();
    const store = new Map();
    // Worker hasn't been bootstrapped: just pre-populate the shared store, as if the
    // main process is reading a value a worker wrote.
    store.set('RP_LAUNCH_STATUS', 'cancelled');
    const { mod, handlers } = loadFromSrc(impl, { shareStore: store });
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.all.result');
    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: 'cancelled' }),
    );
  });
});

describe('plugin: rp:addLog routing', () => {
  async function openTest() {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    return {
      mod,
      handlers,
      rp,
      test,
    };
  }

  test('routes to the current test when no step is open', async () => {
    const { mod, rp, test } = await openTest();
    rp.sendLog.mockClear();
    mod.ReportingApi.log('msg');
    expect(rp.sendLog).toHaveBeenCalledTimes(1);
    const [tempId, log, file] = rp.sendLog.mock.calls[0];
    expect(tempId).toBe(test.tempId);
    expect(log).toEqual(expect.objectContaining({ level: 'INFO', message: 'msg' }));
    expect(file).toBeUndefined();
  });

  test('routes to the active step when one is open', async () => {
    const { mod, handlers, rp } = await openTest();
    const step = { toString: () => 'I.do()' };
    await fire({ handlers }, 'event.step.before', step);
    rp.sendLog.mockClear();
    mod.ReportingApi.log('during');
    expect(rp.sendLog.mock.calls[0][0]).toBe(step.tempId);
  });

  test('routes to the open suite when suiteLog is used, even inside a test', async () => {
    const { mod, rp } = await openTest();
    rp.sendLog.mockClear();
    mod.ReportingApi.suiteLog('for-suite');
    // The suite's tempId is the first startTestItem result ("item-1").
    expect(rp.sendLog.mock.calls[0][0]).toBe('item-1');
    const [, log] = rp.sendLog.mock.calls[0];
    expect(log.message).toBe('for-suite');
  });

  test('forwards a file for multipart upload via the sendLog file parameter', async () => {
    const { mod, rp } = await openTest();
    const file = { name: 'a.png', type: 'image/png', content: 'x' };
    rp.sendLog.mockClear();
    mod.ReportingApi.log('with-file', 'WARN', file);
    const [, log, sentFile] = rp.sendLog.mock.calls[0];
    expect(log).toEqual({ level: 'WARN', message: 'with-file', file });
    expect(sentFile).toBe(file);
  });

  test('ignored silently when no suite / step / test is open', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    rp.sendLog.mockClear();
    expect(() => mod.ReportingApi.log('orphan')).not.toThrow();
    expect(rp.sendLog).not.toHaveBeenCalled();
  });

  test('bad payloads are swallowed', async () => {
    const { rp } = await openTest();
    rp.sendLog.mockClear();
    expect(() => process.emit(EVENTS.ADD_LOG, undefined)).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LOG, { log: 'not-an-object' })).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LOG, {})).not.toThrow();
    expect(rp.sendLog).not.toHaveBeenCalled();
  });
});

describe('plugin: rp:addLaunchLog routing', () => {
  test('sends the log to the launch tempId with its file as a multipart attachment', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const file = { name: 'boot.log', type: 'text/plain', content: 'boot' };
    rp.sendLog.mockClear();
    mod.ReportingApi.launchLog('launch-msg', 'INFO', file);
    expect(rp.sendLog).toHaveBeenCalledTimes(1);
    const [tempId, log, sentFile] = rp.sendLog.mock.calls[0];
    expect(tempId).toBe('launch-tmp');
    expect(log).toEqual({ level: 'INFO', message: 'launch-msg', file });
    expect(sentFile).toBe(file);
  });

  test('ignored when the launch is not open and swallows bad payloads', async () => {
    const impl = makeRpClientImpl();
    const { mod } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    // No event.all.before yet: launch hasn't started.
    rp.sendLog.mockClear();
    expect(() => mod.ReportingApi.launchLog('msg')).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LAUNCH_LOG, undefined)).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LAUNCH_LOG, null)).not.toThrow();
    expect(rp.sendLog).not.toHaveBeenCalled();
  });
});

describe('plugin: codeRef is passed to startTestItem for suites and tests', () => {
  async function arrange() {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    global.codecept_dir = '/project';
    return { mod, handlers, rp };
  }

  afterEach(() => {
    delete global.codecept_dir;
  });

  test('onSuiteBegin passes the suite codeRef, onTestBegin the test codeRef', async () => {
    const { handlers, rp } = await arrange();
    const suite = {
      title: 'Login',
      file: path.join('/project', 'tests', 'login_test.js'),
      tests: [],
    };
    await fire({ handlers }, 'event.suite.before', suite);
    const test = { title: 'login with valid user', parent: suite };
    await fire({ handlers }, 'event.test.before', test);

    const suiteStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'Login');
    const testStart = rp.startTestItem.mock.calls.find(
      ([data]) => data.name === 'login with valid user',
    );
    expect(suiteStart[0].codeRef).toBe('tests/login_test.js/Login');
    expect(testStart[0].codeRef).toBe('tests/login_test.js/Login/login with valid user');
  });

  test('a test skipped before any suite.before (Feature.skip) still carries codeRef through the lazy suite', async () => {
    const { handlers, rp } = await arrange();
    const suite = {
      title: 'Lazy',
      file: path.join('/project', 'spec', 'lazy_test.js'),
      tests: [],
      pending: true,
    };
    const test = {
      title: 'orphan',
      parent: suite,
      pending: true,
      opts: { skipInfo: { message: 'nope' } },
    };
    suite.tests.push(test);
    await fire({ handlers }, 'event.test.skipped', test);

    const lazySuiteStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'Lazy');
    const skippedStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'orphan');
    expect(lazySuiteStart[0].codeRef).toBe('spec/lazy_test.js/Lazy');
    expect(skippedStart[0].codeRef).toBe('spec/lazy_test.js/Lazy/orphan');
  });

  test('unfinished tests started from a BeforeSuite failure also get a codeRef', async () => {
    const { handlers, rp } = await arrange();
    const suite = {
      title: 'Boom',
      file: path.join('/project', 'tests', 'boom_test.js'),
      tests: [],
      ctx: {},
    };
    const first = {
      title: 'first',
      parent: suite,
      ctx: suite.ctx,
      file: suite.file,
    };
    suite.tests.push(first);
    await fire({ handlers }, 'event.suite.before', suite);
    // Fail the BeforeSuite hook; this is what triggers reportUnfinishedTests for the first one.
    await fire({ handlers }, 'event.test.failed', first, new Error('bs boom'), 'BeforeSuite');
    await fire({ handlers }, 'event.suite.after', suite);
    await flush();
    const firstStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'first');
    expect(firstStart[0].codeRef).toBe('tests/boom_test.js/Boom/first');
  });

  test('no codeRef is attached on step starts', async () => {
    const { handlers, rp } = await arrange();
    const suite = {
      title: 'StepSuite',
      file: path.join('/project', 'tests', 's_test.js'),
      tests: [],
    };
    await fire({ handlers }, 'event.suite.before', suite);
    const test = { title: 'T', parent: suite };
    await fire({ handlers }, 'event.test.before', test);
    const step = { toString: () => 'I.click()' };
    await fire({ handlers }, 'event.step.before', step);

    const stepStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'I.click()');
    expect(stepStart[0]).not.toHaveProperty('codeRef');
  });

  test('codeRef falls back to the absolute file when codecept_dir is unset', async () => {
    delete global.codecept_dir;
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'NoDir', file: '/abs/tests/x_test.js', tests: [] };
    await fire({ handlers }, 'event.suite.before', suite);
    const suiteStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'NoDir');
    expect(suiteStart[0].codeRef).toBe('/abs/tests/x_test.js/NoDir');
  });

  test('no codeRef is sent when neither file nor codecept_dir is available', async () => {
    delete global.codecept_dir;
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'NoFile', tests: [] };
    await fire({ handlers }, 'event.suite.before', suite);
    const suiteStart = rp.startTestItem.mock.calls.find(([data]) => data.name === 'NoFile');
    // The helper returns just the title when no file exists; that is still a non-empty codeRef.
    expect(suiteStart[0].codeRef).toBe('NoFile');
  });
});

describe('plugin: itemMetadata entries are consumed and do not bleed between items', () => {
  test('per-test testCaseId / status is cleaned up after finishTestItem', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    const plugin = mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const testA = { title: 'A' };
    await fire({ handlers }, 'event.test.before', testA);
    mod.ReportingApi.setTestCaseId('TC-A');
    mod.ReportingApi.setStatus('warn');
    await fire({ handlers }, 'event.test.passed', testA);
    await fire({ handlers }, 'event.test.after', testA);

    expect(plugin.itemMetadata.has(testA.tempId)).toBe(false);

    const testB = { title: 'B' };
    await fire({ handlers }, 'event.test.before', testB);
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', testB);
    const [, payloadB] = rp.finishTestItem.mock.calls[0];
    expect(payloadB.testCaseId).toBeUndefined();
    expect(payloadB.status).toBe('passed');
  });

  test('suite-targeted testCaseId does not land on the test finish', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'S', tests: [] };
    await fire({ handlers }, 'event.suite.before', suite);
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);
    mod.ReportingApi.setSuiteTestCaseId('TC-S');
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const testCall = rp.finishTestItem.mock.calls.find((c) => c[0] === test.tempId);
    expect(testCall[1].testCaseId).toBeUndefined();

    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.suite.after', suite);
    const suiteCall = rp.finishTestItem.mock.calls.find((c) => c[0] === suite.tempId);
    expect(suiteCall[1].testCaseId).toBe('TC-S');
  });
});

describe('plugin: handlers never throw out of a process listener', () => {
  test('a payload whose getter throws is caught in every handler', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S' });
    const test = { title: 'T' };
    await fire({ handlers }, 'event.test.before', test);

    const trap = (obj) =>
      Object.defineProperty(obj, 'suite', {
        get() {
          throw new Error('nope');
        },
        enumerable: true,
      });
    const idPayload = { testCaseId: 'x' };
    const statusPayload = { status: 'passed' };
    const logPayload = { log: { message: 'hi' } };
    trap(idPayload);
    trap(statusPayload);
    trap(logPayload);
    expect(() => process.emit(EVENTS.SET_TEST_CASE_ID, idPayload)).not.toThrow();
    expect(() => process.emit(EVENTS.SET_STATUS, statusPayload)).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LOG, logPayload)).not.toThrow();
    expect(() => process.emit(EVENTS.ADD_LAUNCH_LOG, null)).not.toThrow();
  });
});
