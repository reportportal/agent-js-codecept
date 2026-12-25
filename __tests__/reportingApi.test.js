/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   import/no-unresolved,
   no-underscore-dangle
*/

const { EVENTS } = require('@reportportal/client-javascript/constants');

jest.mock('@reportportal/client-javascript', () => jest.fn());

function makeCodeceptStub() {
  const codeceptConfig = {};
  const handlers = new Map();
  return {
    handlers,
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
      container: { helpers: () => ({}) },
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

function loadFromSrc(ClientImpl = makeRpClientImpl()) {
  jest.resetModules();
  const ctx = makeCodeceptStub();
  jest.doMock('codeceptjs', () => ctx.codeceptjs);
  global.codeceptjs = ctx.codeceptjs;
  const RPClient = require('@reportportal/client-javascript');
  RPClient.mockImplementation(ClientImpl);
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

function cleanupProcessListeners() {
  for (const event of Object.values(EVENTS)) {
    process.removeAllListeners(event);
  }
}

describe('ReportingApi exported surface', () => {
  afterEach(() => {
    delete global.codeceptjs;
    jest.resetModules();
    cleanupProcessListeners();
  });

  test('is present on the plugin factory and exposes all four methods', () => {
    const { mod } = loadFromSrc();
    expect(mod.ReportingApi).toBeDefined();
    expect(typeof mod.ReportingApi.addAttributes).toBe('function');
    expect(typeof mod.ReportingApi.setDescription).toBe('function');
    expect(typeof mod.ReportingApi.addSuiteAttributes).toBe('function');
    expect(typeof mod.ReportingApi.setSuiteDescription).toBe('function');
  });

  test('forwards calls to PublicReportingAPI with a suite argument only for suite methods', () => {
    const { mod } = loadFromSrc();
    const PublicReportingAPI = require('@reportportal/client-javascript/publicReportingAPI');
    const addSpy = jest.spyOn(PublicReportingAPI, 'addAttributes');
    const descSpy = jest.spyOn(PublicReportingAPI, 'setDescription');
    const attrs = [{ key: 'env', value: 'ci' }];
    mod.ReportingApi.addAttributes(attrs);
    mod.ReportingApi.setDescription('d');
    expect(addSpy).toHaveBeenCalledWith(attrs);
    expect(descSpy).toHaveBeenCalledWith('d');
    mod.ReportingApi.addSuiteAttributes(attrs);
    mod.ReportingApi.setSuiteDescription('d');
    expect(addSpy).toHaveBeenCalledWith(attrs, expect.any(String));
    expect(descSpy).toHaveBeenCalledWith('d', expect.any(String));
    addSpy.mockRestore();
    descSpy.mockRestore();
  });
});

describe('plugin listener registration on process', () => {
  afterEach(() => {
    delete global.codeceptjs;
    jest.resetModules();
    cleanupProcessListeners();
  });

  test('constructor does not attach process listeners; onBegin attaches one per rp:* event', async () => {
    cleanupProcessListeners();
    const before = {
      add: process.listenerCount(EVENTS.ADD_ATTRIBUTES),
      set: process.listenerCount(EVENTS.SET_DESCRIPTION),
    };
    const { mod, handlers } = loadFromSrc();
    mod(validConfig);
    expect(process.listenerCount(EVENTS.ADD_ATTRIBUTES)).toBe(before.add);
    expect(process.listenerCount(EVENTS.SET_DESCRIPTION)).toBe(before.set);

    await fire({ handlers }, 'event.all.before');
    expect(process.listenerCount(EVENTS.ADD_ATTRIBUTES)).toBe(before.add + 1);
    expect(process.listenerCount(EVENTS.SET_DESCRIPTION)).toBe(before.set + 1);
  });

  test('onBegin re-attach is idempotent (does not double-register)', async () => {
    cleanupProcessListeners();
    const { mod, handlers } = loadFromSrc();
    mod(validConfig);
    await fire({ handlers }, 'event.all.before');
    const addAfterBegin = process.listenerCount(EVENTS.ADD_ATTRIBUTES);
    const setAfterBegin = process.listenerCount(EVENTS.SET_DESCRIPTION);
    await fire({ handlers }, 'event.all.before');
    expect(process.listenerCount(EVENTS.ADD_ATTRIBUTES)).toBe(addAfterBegin);
    expect(process.listenerCount(EVENTS.SET_DESCRIPTION)).toBe(setAfterBegin);
  });

  test('onEnd removes the rp:* listeners', async () => {
    cleanupProcessListeners();
    const baseline = {
      add: process.listenerCount(EVENTS.ADD_ATTRIBUTES),
      set: process.listenerCount(EVENTS.SET_DESCRIPTION),
    };
    const { mod, handlers } = loadFromSrc();
    mod(validConfig);
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.all.result');
    expect(process.listenerCount(EVENTS.ADD_ATTRIBUTES)).toBe(baseline.add);
    expect(process.listenerCount(EVENTS.SET_DESCRIPTION)).toBe(baseline.set);
  });

  test('suite call with no open suite is ignored', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    const plugin = mod(validConfig);
    const rp = impl();

    await fire({ handlers }, 'event.all.before');
    mod.ReportingApi.addSuiteAttributes([{ key: 'stale', value: '1' }]);
    mod.ReportingApi.setSuiteDescription('stale desc');
    expect(plugin.itemMetadata.size).toBe(0);

    const suite = { title: 'Checkout', tempId: undefined };
    await fire({ handlers }, 'event.suite.before', suite);
    await fire({ handlers }, 'event.suite.after', suite);
    await fire({ handlers }, 'event.all.result');
    const [, suitePayload] = rp.finishTestItem.mock.calls[0];
    expect(suitePayload.attributes).toBeUndefined();
    expect(suitePayload.description).toBeUndefined();
  });
});

describe('plugin buffers metadata keyed by tempId and merges into finishTestItem', () => {
  afterEach(() => {
    delete global.codeceptjs;
    jest.resetModules();
    cleanupProcessListeners();
  });

  test('multiple addAttributes calls for the current test append', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });
    const test = { title: 'T1', tempId: undefined };
    await fire({ handlers }, 'event.test.before', test);
    mod.ReportingApi.addAttributes([{ key: 'a', value: '1' }]);
    mod.ReportingApi.addAttributes([{ key: 'b', value: '2' }]);
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    expect(rp.finishTestItem).toHaveBeenCalledTimes(1);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.attributes).toEqual([
      { key: 'a', value: '1' },
      { key: 'b', value: '2' },
    ]);
    expect(payload.status).toBe('passed');
  });

  test('setDescription last-write-wins on the current test', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });
    const test = { title: 'T1', tempId: undefined };
    await fire({ handlers }, 'event.test.before', test);
    mod.ReportingApi.setDescription('first');
    mod.ReportingApi.setDescription('second');
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.description).toBe('second');
  });

  test('suite-targeted calls land in finishTestItem for the suite, not the test', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'Checkout', tempId: undefined };
    await fire({ handlers }, 'event.suite.before', suite);
    const test = { title: 'T1', tempId: undefined };
    await fire({ handlers }, 'event.test.before', test);
    mod.ReportingApi.addSuiteAttributes([{ key: 's', value: 'x' }]);
    mod.ReportingApi.setSuiteDescription('suite desc');
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const testCall = rp.finishTestItem.mock.calls.find((c) => c[1].status === 'passed');
    expect(testCall[1].attributes).toBeUndefined();
    expect(testCall[1].description).toBeUndefined();

    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.suite.after', suite);
    await fire({ handlers }, 'event.all.result');
    expect(rp.finishTestItem).toHaveBeenCalledTimes(1);
    const [, suitePayload] = rp.finishTestItem.mock.calls[0];
    expect(suitePayload.attributes).toEqual([{ key: 's', value: 'x' }]);
    expect(suitePayload.description).toBe('suite desc');
  });

  test('suite methods target the open suite before any test starts', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'S', tempId: undefined };
    await fire({ handlers }, 'event.suite.before', suite);
    mod.ReportingApi.setSuiteDescription('s');
    await fire({ handlers }, 'event.suite.after', suite);
    await fire({ handlers }, 'event.all.result');
    const [, suitePayload] = rp.finishTestItem.mock.calls[0];
    expect(suitePayload.description).toBe('s');
  });

  test('raw PublicReportingAPI call with any suite name targets the open suite', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite = { title: 'S', tempId: undefined };
    await fire({ handlers }, 'event.suite.before', suite);
    process.emit(EVENTS.SET_DESCRIPTION, { text: 'x', suite: 'Some Other Name' });
    await fire({ handlers }, 'event.suite.after', suite);
    await fire({ handlers }, 'event.all.result');
    const [, suitePayload] = rp.finishTestItem.mock.calls[0];
    expect(suitePayload.description).toBe('x');
  });

  test('suite metadata does not leak into the next suite', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    const plugin = mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    const suite1 = { title: 'S1', tempId: undefined };
    await fire({ handlers }, 'event.suite.before', suite1);
    await fire({ handlers }, 'event.suite.after', suite1);
    mod.ReportingApi.addSuiteAttributes([{ key: 'late' }]);
    expect(plugin.itemMetadata.has(suite1.tempId)).toBe(false);

    const suite2 = { title: 'S2', tempId: undefined };
    await fire({ handlers }, 'event.suite.before', suite2);
    await fire({ handlers }, 'event.suite.after', suite2);
    await fire({ handlers }, 'event.all.result');
    const [, suitePayload] = rp.finishTestItem.mock.calls[1];
    expect(suitePayload.attributes).toBeUndefined();
  });

  test('test calls after test.passed are ignored (After hook)', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    const plugin = mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });
    const testA = { title: 'A', tempId: undefined };
    await fire({ handlers }, 'event.test.before', testA);
    await fire({ handlers }, 'event.test.passed', testA);
    mod.ReportingApi.addAttributes([{ key: 'late' }]);
    await fire({ handlers }, 'event.test.after', testA);
    expect(plugin.itemMetadata.has(testA.tempId)).toBe(false);

    const testB = { title: 'B', tempId: undefined };
    await fire({ handlers }, 'event.test.before', testB);
    await fire({ handlers }, 'event.test.passed', testB);
    const [[, payloadA], [, payloadB]] = rp.finishTestItem.mock.calls;
    expect(payloadA.attributes).toBeUndefined();
    expect(payloadB.attributes).toBeUndefined();
  });

  test('test calls after test.failed are ignored even while the error log upload is pending', async () => {
    let resolveUpload;
    const uploadPromise = new Promise((resolve) => {
      resolveUpload = resolve;
    });
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    const plugin = mod(validConfig);
    const rp = impl();
    rp.sendLog.mockReturnValueOnce({ promise: uploadPromise });
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });
    const testA = { title: 'A', tempId: undefined };
    await fire({ handlers }, 'event.test.before', testA);
    mod.ReportingApi.addAttributes([{ key: 'test', value: 'A' }]);

    const failPromise = fire({ handlers }, 'event.test.failed', testA, new Error('boom'));
    mod.ReportingApi.addAttributes([{ key: 'late' }]);
    resolveUpload({});
    await failPromise;
    await fire({ handlers }, 'event.test.after', testA);

    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.attributes).toEqual([{ key: 'test', value: 'A' }]);
    expect(plugin.itemMetadata.has(testA.tempId)).toBe(false);
  });

  test('event without a suite arg routes to the current test (step / nested meta-step)', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });
    const test = { title: 'T1', tempId: undefined };
    await fire({ handlers }, 'event.test.before', test);
    // A call inside a meta-step
    process.emit(EVENTS.ADD_ATTRIBUTES, { attributes: [{ key: 'ms', value: 'v' }] });
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.attributes).toEqual([{ key: 'ms', value: 'v' }]);
  });

  test('per-test isolation: test A keeps its metadata when test B starts before A finishes', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });

    const testA = { title: 'A', tempId: undefined };
    await fire({ handlers }, 'event.test.before', testA);
    process.emit(EVENTS.ADD_ATTRIBUTES, { attributes: [{ key: 'A', value: '1' }] });

    // B starts before A finishes
    const testB = { title: 'B', tempId: undefined };
    await fire({ handlers }, 'event.test.before', testB);
    // A must keep its own attributes
    rp.finishTestItem.mockClear();
    // A fails after B started
    await fire({ handlers }, 'event.test.failed', testA, new Error('boom'));
    const { calls } = rp.finishTestItem.mock;
    const aCall = calls.find((c) => c[0] === testA.tempId);
    expect(aCall).toBeDefined();
    expect(aCall[1].status).toBe('failed');
    expect(aCall[1].attributes).toEqual([{ key: 'A', value: '1' }]);
  });

  test('failed test waiting on screenshot upload keeps its metadata when next test and onEnd run concurrently', async () => {
    let resolveUpload;
    const uploadPromise = new Promise((resolve) => {
      resolveUpload = resolve;
    });
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod({ ...validConfig, launchId: 'worker-launch' });
    const rp = impl();
    rp.sendLog.mockReturnValueOnce({ promise: uploadPromise });

    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });

    const testA = { title: 'A', tempId: undefined };
    await fire({ handlers }, 'event.test.before', testA);
    const stepA = { toString: () => 'I.click("Submit")', tempId: undefined };
    await fire({ handlers }, 'event.step.before', stepA);
    mod.ReportingApi.addAttributes([{ key: 'test', value: 'A' }]);
    mod.ReportingApi.setDescription('desc A');
    await fire({ handlers }, 'event.step.failed', stepA);

    const failPromise = fire({ handlers }, 'event.test.failed', testA, new Error('boom'));
    await fire({ handlers }, 'event.test.after', testA);

    const testB = { title: 'B', tempId: undefined };
    await fire({ handlers }, 'event.test.before', testB);
    mod.ReportingApi.addAttributes([{ key: 'test', value: 'B' }]);
    mod.ReportingApi.setDescription('desc B');
    await fire({ handlers }, 'event.test.passed', testB);
    await fire({ handlers }, 'event.test.after', testB);

    await fire({ handlers }, 'event.all.result');

    resolveUpload({});
    await failPromise;

    const callA = rp.finishTestItem.mock.calls.find((c) => c[0] === testA.tempId);
    const callB = rp.finishTestItem.mock.calls.find((c) => c[0] === testB.tempId);
    expect(callA[1]).toEqual(
      expect.objectContaining({
        status: 'failed',
        attributes: [{ key: 'test', value: 'A' }],
        description: 'desc A',
      }),
    );
    expect(callB[1]).toEqual(
      expect.objectContaining({
        status: 'passed',
        attributes: [{ key: 'test', value: 'B' }],
        description: 'desc B',
      }),
    );
  });

  test('per-instance isolation: each plugin instance keeps its own metadata map', async () => {
    cleanupProcessListeners();
    const impl1 = makeRpClientImpl();
    const ctx1 = loadFromSrc(impl1);
    ctx1.mod(validConfig);
    const rp1 = impl1();
    await fire(ctx1, 'event.all.before');
    await fire(ctx1, 'event.suite.before', { title: 'S', tempId: undefined });
    const testOnWorker1 = { title: 'onWorker1', tempId: undefined };
    await fire(ctx1, 'event.test.before', testOnWorker1);
    process.emit(EVENTS.ADD_ATTRIBUTES, { attributes: [{ key: 'w1', value: 'x' }] });
    rp1.finishTestItem.mockClear();
    await fire(ctx1, 'event.test.passed', testOnWorker1);
    const [, payload] = rp1.finishTestItem.mock.calls[0];
    expect(payload.attributes).toEqual([{ key: 'w1', value: 'x' }]);
    await fire(ctx1, 'event.all.result');

    // A second worker process
    const impl2 = makeRpClientImpl();
    const ctx2 = loadFromSrc(impl2);
    ctx2.mod(validConfig);
    const rp2 = impl2();
    await fire(ctx2, 'event.all.before');
    await fire(ctx2, 'event.suite.before', { title: 'S2', tempId: undefined });
    const testOnWorker2 = { title: 'onWorker2', tempId: undefined };
    await fire(ctx2, 'event.test.before', testOnWorker2);
    process.emit(EVENTS.ADD_ATTRIBUTES, { attributes: [{ key: 'w2', value: 'y' }] });
    rp2.finishTestItem.mockClear();
    await fire(ctx2, 'event.test.passed', testOnWorker2);
    const [, payload2] = rp2.finishTestItem.mock.calls[0];
    expect(payload2.attributes).toEqual([{ key: 'w2', value: 'y' }]);
  });

  test('handler try/catch swallows throws during property access on the payload', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });
    const test = { title: 'T', tempId: undefined };
    await fire({ handlers }, 'event.test.before', test);

    // The getter throws on purpose
    const addAttrsPayload = {
      attributes: [{ key: 'ok', value: 'v' }],
      get suite() {
        throw new Error('boom-attrs');
      },
    };
    const setDescPayload = {
      text: 'ok',
      get suite() {
        throw new Error('boom-desc');
      },
    };
    expect(() => process.emit(EVENTS.ADD_ATTRIBUTES, addAttrsPayload)).not.toThrow();
    expect(() => process.emit(EVENTS.SET_DESCRIPTION, setDescPayload)).not.toThrow();
  });

  test('bad payload is swallowed (not an array / wrong type)', async () => {
    const impl = makeRpClientImpl();
    const { mod, handlers } = loadFromSrc(impl);
    mod(validConfig);
    const rp = impl();
    await fire({ handlers }, 'event.all.before');
    await fire({ handlers }, 'event.suite.before', { title: 'S', tempId: undefined });
    const test = { title: 'T', tempId: undefined };
    await fire({ handlers }, 'event.test.before', test);
    expect(() => {
      process.emit(EVENTS.ADD_ATTRIBUTES, { attributes: 'not-an-array' });
    }).not.toThrow();
    expect(() => {
      process.emit(EVENTS.SET_DESCRIPTION, { text: 123 });
    }).not.toThrow();
    rp.finishTestItem.mockClear();
    await fire({ handlers }, 'event.test.passed', test);
    const [, payload] = rp.finishTestItem.mock.calls[0];
    expect(payload.attributes).toBeUndefined();
    expect(payload.description).toBeUndefined();
  });
});

describe('secondary entry point ./reportingApi does not load the plugin', () => {
  afterEach(() => {
    delete global.codeceptjs;
    jest.resetModules();
    cleanupProcessListeners();
  });

  test('requiring ../src/reportingApi without global.codeceptjs works and exposes all four methods', () => {
    jest.resetModules();
    expect(global.codeceptjs).toBeUndefined();
    const reportingApi = require('../src/reportingApi');
    expect(reportingApi.ReportingApi).toBeDefined();
    expect(typeof reportingApi.ReportingApi.addAttributes).toBe('function');
    expect(typeof reportingApi.ReportingApi.setDescription).toBe('function');
    expect(typeof reportingApi.ReportingApi.addSuiteAttributes).toBe('function');
    expect(typeof reportingApi.ReportingApi.setSuiteDescription).toBe('function');
  });

  test('requiring ../src throws when codeceptjs cannot be loaded (proves the two entry points are independent)', () => {
    jest.resetModules();
    expect(global.codeceptjs).toBeUndefined();
    // codeceptjs is not installed
    jest.doMock('codeceptjs', () => {
      throw new Error('cannot resolve codeceptjs');
    });
    expect(() => require('../src')).toThrow();
    jest.dontMock('codeceptjs');
  });
});
