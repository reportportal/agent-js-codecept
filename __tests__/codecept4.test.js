/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   import/no-unresolved,
   no-underscore-dangle
*/

const fs = require('fs');
const { EVENTS } = require('@reportportal/client-javascript/constants');
const pkg = require('../package.json');

jest.mock('@reportportal/client-javascript', () => jest.fn());

function makeCodeceptStub({ helpers = {}, store } = {}) {
  const handlers = new Map();
  return {
    handlers,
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
      container: { helpers: () => helpers },
      store,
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
  // Short-circuit the sync-POST subprocess so loads that go through onWorkersBegin don't spawn.
  jest.doMock('../src/sync-launch', () => ({
    startLaunchSync: jest.fn(() => ({ launchId: 'launch-1' })),
  }));
  const impl = makeRpClientImpl();
  require('@reportportal/client-javascript').mockImplementation(impl);
  const mod = require('../src');
  const fire = (name, ...args) =>
    Promise.all((ctx.handlers.get(name) || []).map((listener) => listener(...args)));
  return { ...ctx, mod, rp: impl(), fire };
}

const validConfig = {
  apiKey: 'k',
  endpoint: 'https://rp/api/v1',
  project: 'proj',
};

function cleanupProcessListeners() {
  for (const event of Object.values(EVENTS)) {
    process.removeAllListeners(event);
  }
}

// fs.readFileSync is also hit by @reportportal/client-javascript's findPackageJson during import,
// so a blanket spy breaks module loading. Only intercept reads/unlinks whose path ends with the
// expected screenshot file; everything else falls through to the real implementation.
function mockFakePngFs() {
  const realRead = fs.readFileSync;
  const realUnlink = fs.unlinkSync;
  const readSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((p, ...rest) => {
    if (typeof p === 'string' && p.endsWith('.png')) return Buffer.from('png-bytes');
    return realRead(p, ...rest);
  });
  const unlinkSpy = jest.spyOn(fs, 'unlinkSync').mockImplementation((p, ...rest) => {
    if (typeof p === 'string' && p.endsWith('.png')) return undefined;
    return realUnlink(p, ...rest);
  });
  return () => {
    readSpy.mockRestore();
    unlinkSpy.mockRestore();
  };
}

afterEach(() => {
  delete global.codeceptjs;
  delete global.output_dir;
  jest.resetModules();
  cleanupProcessListeners();
});

describe('package.json peerDependencies', () => {
  test('codeceptjs peer range covers 3.7.5 up to (but excluding) 5.x', () => {
    expect(pkg.peerDependencies).toBeDefined();
    expect(pkg.peerDependencies.codeceptjs).toBe('>=3.7.5 <5');
  });

  test('engines.node floor is still 16 (v4 users are expected to be on >=22.12 themselves)', () => {
    expect(pkg.engines.node).toBe('>=16');
  });
});

describe('screenshotHelpers list (v4 removals)', () => {
  const triggerFailedStep = async (helpers) => {
    const env = loadFromSrc({ helpers });
    env.mod(validConfig);
    await env.fire('event.all.before');
    await env.fire('event.suite.before', { title: 'S', tests: [] });
    const test = { title: 'T' };
    await env.fire('event.test.before', test);
    const step = { toString: () => 'I.act()' };
    await env.fire('event.step.before', step);
    await env.fire('event.step.failed', step);
    await env.fire('event.test.failed', test, new Error('boom'));
    return env;
  };

  const savingHelper = () => ({ saveScreenshot: jest.fn(() => Promise.resolve()) });

  test.each(['Nightmare', 'Protractor', 'TestCafe'])(
    'does not pick %s even when it is the only helper installed',
    async (removed) => {
      const helper = savingHelper();
      await triggerFailedStep({ [removed]: helper });
      expect(helper.saveScreenshot).not.toHaveBeenCalled();
    },
  );

  test.each(['WebDriver', 'Appium', 'Puppeteer', 'Playwright'])(
    'still picks %s as the screenshot helper',
    async (kept) => {
      const helper = savingHelper();
      const restore = mockFakePngFs();
      try {
        global.output_dir = '/tmp/rp-tests';
        await triggerFailedStep({ [kept]: helper });
        expect(helper.saveScreenshot).toHaveBeenCalledTimes(1);
      } finally {
        restore();
      }
    },
  );

  test('a removed helper next to a supported one leaves the supported one picked', async () => {
    const supported = savingHelper();
    const removed = savingHelper();
    const restore = mockFakePngFs();
    try {
      global.output_dir = '/tmp/rp-tests';
      await triggerFailedStep({ Nightmare: removed, WebDriver: supported });
      expect(supported.saveScreenshot).toHaveBeenCalledTimes(1);
      expect(removed.saveScreenshot).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});

describe('output dir resolution for attachScreenshot', () => {
  const run = async ({ helpers, store }) => {
    const env = loadFromSrc({ helpers, store });
    env.mod(validConfig);
    await env.fire('event.all.before');
    await env.fire('event.suite.before', { title: 'S', tests: [] });
    const test = { title: 'T' };
    await env.fire('event.test.before', test);
    const step = { toString: () => 'I.act()' };
    await env.fire('event.step.before', step);
    await env.fire('event.step.failed', step);
    await env.fire('event.test.failed', test, new Error('boom'));
    return { ...env, step };
  };

  const savingHelper = () => ({ saveScreenshot: jest.fn(() => Promise.resolve()) });
  // path.join uses posix separators in CI; the screenshot file name is helpers.now() + .png.
  const EXPECTED_FILE = '1700000000000.png';

  let pngReads;
  let pngUnlinks;
  let restoreFs;

  beforeEach(() => {
    pngReads = [];
    pngUnlinks = [];
    const realRead = fs.readFileSync;
    const realUnlink = fs.unlinkSync;
    const readSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((p, ...rest) => {
      if (typeof p === 'string' && p.endsWith('.png')) {
        pngReads.push(p);
        return Buffer.from('png-bytes');
      }
      return realRead(p, ...rest);
    });
    const unlinkSpy = jest.spyOn(fs, 'unlinkSync').mockImplementation((p, ...rest) => {
      if (typeof p === 'string' && p.endsWith('.png')) {
        pngUnlinks.push(p);
        return undefined;
      }
      return realUnlink(p, ...rest);
    });
    restoreFs = () => {
      readSpy.mockRestore();
      unlinkSpy.mockRestore();
    };
  });

  afterEach(() => {
    restoreFs();
  });

  test('store.outputDir wins over global.output_dir (CodeceptJS 4 path)', async () => {
    global.output_dir = '/from-global';
    const { step, rp } = await run({
      helpers: { WebDriver: savingHelper() },
      store: { outputDir: '/from-store' },
    });
    expect(pngReads).toEqual([`/from-store/${EXPECTED_FILE}`]);
    expect(pngUnlinks).toEqual([`/from-store/${EXPECTED_FILE}`]);
    // The attachment reached rpClient.sendLog as the third argument on the failed step.
    const stepLog = rp.sendLog.mock.calls.find(([id]) => id === step.tempId);
    expect(stepLog).toBeDefined();
    expect(stepLog[2]).toEqual(expect.objectContaining({ name: 'failed.png', type: 'image/png' }));
  });

  test('falls back to global.output_dir when store.outputDir is undefined (CodeceptJS 3 path)', async () => {
    global.output_dir = '/from-global';
    await run({
      helpers: { WebDriver: savingHelper() },
      store: {},
    });
    expect(pngReads).toEqual([`/from-global/${EXPECTED_FILE}`]);
    expect(pngUnlinks).toEqual([`/from-global/${EXPECTED_FILE}`]);
  });

  test('falls back to global.output_dir when codeceptjs.store itself is undefined', async () => {
    global.output_dir = '/from-global';
    await run({
      helpers: { WebDriver: savingHelper() },
      store: undefined,
    });
    expect(pngReads).toEqual([`/from-global/${EXPECTED_FILE}`]);
  });

  test('neither set: no fs read, no screenshot attachment, no throw', async () => {
    delete global.output_dir;
    const { step, rp } = await run({
      helpers: { WebDriver: savingHelper() },
      store: {},
    });
    expect(pngReads).toEqual([]);
    expect(pngUnlinks).toEqual([]);
    // The error log for the failed step still goes out, just without an attachment.
    const stepLog = rp.sendLog.mock.calls.find(([id]) => id === step.tempId);
    expect(stepLog).toBeDefined();
    expect(stepLog[2]).toBeUndefined();
  });
});

describe('framework API source: require("codeceptjs"), not the global object', () => {
  test('plugin loads and registers its full event lifecycle without global.codeceptjs set', async () => {
    expect(global.codeceptjs).toBeUndefined();
    const env = loadFromSrc();
    env.mod(validConfig);

    const registered = [
      'event.all.before',
      'event.all.result',
      'event.workers.before',
      'event.workers.result',
      'event.suite.before',
      'event.suite.after',
      'event.test.before',
      'event.test.after',
      'event.test.failed',
      'event.test.passed',
      'event.test.skipped',
      'event.step.before',
      'event.step.after',
      'event.step.failed',
      'event.step.passed',
    ];
    for (const name of registered) {
      expect(env.handlers.get(name)).toBeDefined();
      expect(env.handlers.get(name).length).toBeGreaterThan(0);
    }
  });

  test('plugin uses the mocked module even when a different stub is set on global', async () => {
    const otherHandlers = new Map();
    global.codeceptjs = {
      event: {
        dispatcher: {
          on: (name, listener) => {
            if (!otherHandlers.has(name)) otherHandlers.set(name, []);
            otherHandlers.get(name).push(listener);
          },
        },
        all: { before: 'other.all.before', result: 'other.all.result' },
        workers: { before: 'other.workers.before', result: 'other.workers.result' },
        suite: { before: 'other.suite.before', after: 'other.suite.after' },
        test: {
          before: 'other.test.before',
          after: 'other.test.after',
          failed: 'other.test.failed',
          passed: 'other.test.passed',
          skipped: 'other.test.skipped',
        },
        step: {
          before: 'other.step.before',
          after: 'other.step.after',
          failed: 'other.step.failed',
          passed: 'other.step.passed',
        },
      },
      recorder: { add: (fn) => (typeof fn === 'function' ? fn() : undefined) },
      output: { log: () => {}, debug: () => {}, error: () => {}, print: () => {} },
      container: { helpers: () => ({}) },
    };

    const env = loadFromSrc();
    env.mod(validConfig);
    // Handlers landed on the `require('codeceptjs')` stub's dispatcher, not the global's.
    expect(env.handlers.get('event.all.before')).toBeDefined();
    expect(otherHandlers.size).toBe(0);
  });

  test('BaseReporter also binds via require("codeceptjs") (same source as the plugin)', async () => {
    const env = loadFromSrc();
    env.mod(validConfig);
    // BaseReporter wires every EVENT_MAP entry on module load; workers.before is the v4 hook.
    expect(env.handlers.get('event.workers.before')).toBeDefined();
    expect(env.handlers.get('event.workers.before').length).toBe(1);
    expect(env.handlers.get('event.workers.result')).toBeDefined();
    expect(env.handlers.get('event.workers.result').length).toBe(1);
  });
});
