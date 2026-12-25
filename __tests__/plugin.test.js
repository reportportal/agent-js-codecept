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

const validConfig = {
  apiKey: 'k',
  endpoint: 'https://rp/api/v1',
  project: 'proj',
};

async function start() {
  jest.resetModules();
  const ctx = makeCodeceptStub();
  jest.doMock('codeceptjs', () => ctx.codeceptjs);
  // Some tests change the global stub
  global.codeceptjs = ctx.codeceptjs;
  const impl = makeRpClientImpl();
  require('@reportportal/client-javascript').mockImplementation(impl);
  const mod = require('../src');
  const plugin = mod(validConfig);
  const fire = (name, ...args) =>
    Promise.all((ctx.handlers.get(name) || []).map((listener) => listener(...args)));
  await fire('event.all.before');
  return { mod, plugin, rp: impl(), fire };
}

describe('end of run', () => {
  // CodeceptJS 4 exits after the recorder
  test('finishes the launch on the recorder, restarting it when the run left it stopped', async () => {
    const { rp, fire } = await start();
    const { recorder } = global.codeceptjs;
    const tasks = [];
    recorder.isRunning = () => false;
    recorder.start = jest.fn();
    recorder.add = jest.fn((fn) => {
      tasks.push(fn);
      return undefined;
    });

    await fire('event.all.result');

    expect(recorder.start).toHaveBeenCalledTimes(1);
    expect(rp.finishLaunch).not.toHaveBeenCalled();
    await tasks[0]();
    expect(rp.finishLaunch).toHaveBeenCalledTimes(1);
  });
});

const finishesOf = (rp, tempId) => rp.finishTestItem.mock.calls.filter(([id]) => id === tempId);

// Recorder tasks may await client promises.
const flush = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

afterEach(() => {
  delete global.codeceptjs;
  jest.resetModules();
  for (const event of Object.values(EVENTS)) {
    process.removeAllListeners(event);
  }
});

describe('retried test', () => {
  // ctx.test is the running attempt
  async function failFirstAttempt() {
    const env = await start();
    await env.fire('event.suite.before', { title: 'Retries' });
    const suiteCtx = {};
    const original = { title: 'flaky', _retries: 1, _currentRetry: 0, ctx: suiteCtx };
    suiteCtx.test = original;
    await env.fire('event.test.before', original);
    await env.fire('event.test.failed', original, new Error('first attempt'));
    await env.fire('event.test.after', original);

    const retry = { title: 'flaky', _retries: 1, _currentRetry: 1, ctx: suiteCtx };
    suiteCtx.test = retry;
    await env.fire('event.test.before', retry);
    await flush();
    return { ...env, original, retry };
  }

  const startOf = (rp, tempId) =>
    rp.startTestItem.mock.calls[
      rp.startTestItem.mock.results.findIndex(({ value }) => value.tempId === tempId)
    ];

  test('the retry is started as a ReportPortal retry with the same name', async () => {
    const { rp, original, retry } = await failFirstAttempt();

    const [firstData, , firstParent] = startOf(rp, original.tempId);
    const [retryData, , retryParent] = startOf(rp, retry.tempId);
    expect(firstData).toEqual(
      expect.objectContaining({ name: 'flaky', type: 'STEP', hasStats: true }),
    );
    expect(retryData).toEqual(
      expect.objectContaining({ name: 'flaky', type: 'STEP', hasStats: true, retry: true }),
    );
    expect(firstData).not.toHaveProperty('retry');
    expect(retryParent).toBe(firstParent);
  });

  test('the retry starts once ReportPortal has finished the failed first attempt', async () => {
    const { rp, fire } = await start();
    await fire('event.suite.before', { title: 'Retries' });
    const suiteCtx = {};
    const original = { title: 'flaky', _retries: 1, _currentRetry: 0, ctx: suiteCtx };
    suiteCtx.test = original;
    await fire('event.test.before', original);
    let finishFirst;
    rp.finishTestItem.mockImplementationOnce(() => ({
      promise: new Promise((resolve) => {
        finishFirst = resolve;
      }),
    }));
    await fire('event.test.failed', original, new Error('first attempt'));
    await fire('event.test.after', original);
    const retry = { title: 'flaky', _retries: 1, _currentRetry: 1, ctx: suiteCtx };
    suiteCtx.test = retry;

    await fire('event.test.before', retry);
    await flush();
    expect(finishesOf(rp, original.tempId)).toEqual([
      [original.tempId, expect.objectContaining({ status: 'failed' })],
    ]);
    expect(rp.startTestItem).toHaveBeenCalledTimes(2);
    expect(retry.tempId).toBeUndefined();

    finishFirst({});
    await flush();
    expect(rp.startTestItem).toHaveBeenCalledTimes(3);
    expect(startOf(rp, retry.tempId)[0]).toMatchObject({ name: 'flaky', retry: true });
  });

  test('the retry starts even if finishing the first attempt fails', async () => {
    const { rp, fire } = await start();
    await fire('event.suite.before', { title: 'Retries' });
    const suiteCtx = {};
    const original = { title: 'flaky', _retries: 1, _currentRetry: 0, ctx: suiteCtx };
    suiteCtx.test = original;
    await fire('event.test.before', original);
    rp.finishTestItem.mockImplementationOnce(() => ({
      promise: Promise.reject(new Error('finish rejected')),
    }));
    await fire('event.test.failed', original, new Error('first attempt'));
    await fire('event.test.after', original);
    const retry = { title: 'flaky', _retries: 1, _currentRetry: 1, ctx: suiteCtx };
    suiteCtx.test = retry;

    await fire('event.test.before', retry);
    await flush();
    expect(retry.tempId).toBeDefined();
  });

  test('passing on retry finishes the retry item, and the first attempt only once', async () => {
    const { mod, rp, fire, original, retry } = await failFirstAttempt();
    mod.ReportingApi.addAttributes([{ key: 'attempt', value: '2' }]);

    await fire('event.test.passed', original);
    await fire('event.test.after', retry);

    expect(retry.tempId).not.toBe(original.tempId);
    const retryFinishes = finishesOf(rp, retry.tempId);
    expect(retryFinishes).toHaveLength(1);
    expect(retryFinishes[0][1]).toEqual(
      expect.objectContaining({ status: 'passed', attributes: [{ key: 'attempt', value: '2' }] }),
    );
    const originalFinishes = finishesOf(rp, original.tempId);
    expect(originalFinishes).toHaveLength(1);
    expect(originalFinishes[0][1].status).toBe('failed');
  });

  test('failing on retry finishes the retry item as failed, and the first attempt only once', async () => {
    const { rp, fire, original, retry } = await failFirstAttempt();

    await fire('event.test.failed', original, new Error('second attempt'));
    await fire('event.test.after', retry);

    const retryFinishes = finishesOf(rp, retry.tempId);
    expect(retryFinishes).toHaveLength(1);
    expect(retryFinishes[0][1].status).toBe('failed');
    expect(retryFinishes[0][1].message).toContain('second attempt');
    const retryErrors = rp.sendLog.mock.calls.filter(([id]) => id === retry.tempId);
    expect(retryErrors).toHaveLength(1);
    expect(retryErrors[0][1].message).toContain('second attempt');
    expect(finishesOf(rp, original.tempId)).toHaveLength(1);
  });

  test('a test passing on retry leaves the launch passed', async () => {
    const { rp, fire, original, retry } = await failFirstAttempt();
    await fire('event.test.passed', original);
    await fire('event.test.after', retry);
    await fire('event.all.result');

    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: 'passed' }),
    );
  });

  test('a test failing its last retry fails the launch', async () => {
    const { rp, fire, original, retry } = await failFirstAttempt();
    await fire('event.test.failed', original, new Error('second attempt'));
    await fire('event.test.after', retry);
    await fire('event.all.result');

    expect(rp.finishLaunch).toHaveBeenCalledWith(
      'launch-tmp',
      expect.objectContaining({ status: 'failed' }),
    );
  });

  test('a test without retries is finished through its own tempId', async () => {
    const { rp, fire } = await start();
    await fire('event.suite.before', { title: 'S' });
    const suiteCtx = {};
    const test = { title: 'plain', ctx: suiteCtx };
    suiteCtx.test = test;
    await fire('event.test.before', test);
    await fire('event.test.passed', test);

    expect(finishesOf(rp, test.tempId)).toEqual([
      [test.tempId, expect.objectContaining({ status: 'passed' })],
    ]);
  });
});

describe('meta-steps', () => {
  // toString() reads the current args
  const metaStep = (actor, name, args = [], parent = undefined) => ({
    actor,
    name,
    args,
    metaStep: parent,
    toString() {
      return `On ${this.actor}: ${this.name} ${this.args.map((arg) => `"${arg}"`).join(', ')}`.trim();
    },
  });
  const step = (name, parent) => ({ toString: () => name, metaStep: parent });

  async function startTest() {
    const env = await start();
    await env.fire('event.suite.before', { title: 'S' });
    const test = { title: 'meta' };
    await env.fire('event.test.before', test);

    const { calls, results } = env.rp.startTestItem.mock;
    const items = () =>
      calls.map(([{ name }, , parent], i) => ({ id: results[i].value.tempId, name, parent }));
    // Meta-steps become { name, children }
    const tree = (parentId) =>
      items()
        .filter((item) => item.parent === parentId)
        .map(({ id, name }) => {
          const children = tree(id);
          return children.length ? { name, children } : name;
        });
    const nameOf = (id) => items().find((item) => item.id === id).name;
    const runStep = async (running, outcome = 'passed') => {
      await env.fire('event.step.before', running);
      await env.fire(`event.step.${outcome}`, running);
      await env.fire('event.step.after', running);
    };
    return { ...env, test, tree: () => tree(test.tempId), nameOf, runStep };
  }

  test('two MetaStep objects with equal content are two meta-steps', async () => {
    const { tree, runStep } = await startTest();
    const first = metaStep('filesPage', 'check');
    const second = metaStep('filesPage', 'check');

    await runStep(step('I a', first));
    await runStep(step('I b', first));
    await runStep(step('I a', second));
    await runStep(step('I b', second));

    expect(tree()).toEqual([
      { name: 'On filesPage: check', children: ['I a', 'I b'] },
      { name: 'On filesPage: check', children: ['I a', 'I b'] },
    ]);
  });

  test('the same MetaStep object across consecutive steps is one meta-step', async () => {
    const { tree, runStep } = await startTest();
    const shared = metaStep('filesPage', 'check');

    await runStep(step('I a', shared));
    await runStep(step('I b', shared));
    await runStep(step('I c', shared));
    await runStep(step('I d'));
    await runStep(step('I a', shared));

    expect(tree()).toEqual([
      { name: 'On filesPage: check', children: ['I a', 'I b', 'I c'] },
      'I d',
      { name: 'On filesPage: check', children: ['I a'] },
    ]);
  });

  test('a shared MetaStep is named by its args at the time each step was scheduled', async () => {
    const { tree, fire } = await startTest();
    // All steps are scheduled first
    const queue = [];
    global.codeceptjs.recorder.add = (task) => queue.push(task);
    const shared = metaStep('loginPage', 'open');
    const call = async (arg) => {
      shared.args = [arg];
      for (const name of ['I a', 'I b']) {
        const scheduled = step(name, shared);
        await fire('event.step.before', scheduled);
        await fire('event.step.after', scheduled);
      }
    };

    await call('a');
    await call('b');
    await call('a');
    for (const task of queue) await task();

    expect(tree()).toEqual([
      { name: 'On loginPage: open "a"', children: ['I a', 'I b'] },
      { name: 'On loginPage: open "b"', children: ['I a', 'I b'] },
      { name: 'On loginPage: open "a"', children: ['I a', 'I b'] },
    ]);
  });

  test('nested levels are reused while shared and closed deepest first', async () => {
    const { rp, fire, test, tree, nameOf, runStep } = await startTest();
    const sectionA = metaStep('Section', 'A');
    const sectionB = metaStep('Section', 'B');

    await runStep(step('I a', metaStep('filesPage', 'check', [], sectionA)));
    await runStep(step('I b', metaStep('projectPage', 'verify', [], sectionA)));
    await runStep(step('I c'));
    await runStep(step('I d', metaStep('filesPage', 'check', [], sectionB)));
    await fire('event.test.passed', test);
    await fire('event.test.after', test);

    expect(tree()).toEqual([
      {
        name: 'On Section: A',
        children: [
          { name: 'On filesPage: check', children: ['I a'] },
          { name: 'On projectPage: verify', children: ['I b'] },
        ],
      },
      'I c',
      { name: 'On Section: B', children: [{ name: 'On filesPage: check', children: ['I d'] }] },
    ]);
    const finishedMetaSteps = rp.finishTestItem.mock.calls
      .map(([id]) => id)
      .filter((id) => id !== test.tempId && nameOf(id).startsWith('On '));
    expect(finishedMetaSteps.map(nameOf)).toEqual([
      'On filesPage: check',
      'On projectPage: verify',
      'On Section: A',
      'On filesPage: check',
      'On Section: B',
    ]);
    expect(sectionA).not.toHaveProperty('tempId');
  });

  test('a failed step marks every open meta-step as failed', async () => {
    const { rp, fire, test, tree, nameOf, runStep } = await startTest();
    const section = metaStep('Section', 'A');
    const page = metaStep('filesPage', 'check', [], section);

    await runStep(step('I a', metaStep('projectPage', 'verify')));
    await runStep(step('I b', page));
    await runStep(step('I c', page), 'failed');
    await fire('event.test.failed', test, new Error('boom'));
    await fire('event.test.after', test);

    expect(tree()).toHaveLength(2);
    const statusOf = (name) =>
      rp.finishTestItem.mock.calls
        .filter(([id]) => nameOf(id) === name)
        .map(([, opts]) => opts.status);
    expect(statusOf('On projectPage: verify')).toEqual(['passed']);
    expect(statusOf('On filesPage: check')).toEqual(['failed']);
    expect(statusOf('On Section: A')).toEqual(['failed']);
  });
});

describe('addLog target', () => {
  const step = (name) => ({ toString: () => name });

  async function startTest() {
    const env = await start();
    await env.fire('event.suite.before', { title: 'S' });
    const test = { title: 'logs' };
    await env.fire('event.test.before', test);
    return { ...env, test };
  }

  test('a log sent during a step goes to the step', async () => {
    const { plugin, rp, fire } = await startTest();
    const running = step('I.amInPath(".")');
    await fire('event.step.before', running);

    plugin.addLog({ level: 'info', message: 'during' });

    expect(rp.sendLog).toHaveBeenCalledWith(
      running.tempId,
      { level: 'info', message: 'during' },
      undefined,
    );
  });

  test('a log sent after a step finished goes to the test', async () => {
    const { plugin, rp, fire, test } = await startTest();
    const finished = step('I.amInPath(".")');
    await fire('event.step.before', finished);
    await fire('event.step.passed', finished);
    await fire('event.step.after', finished);

    plugin.addLog({ level: 'info', message: 'between' });

    expect(rp.sendLog).toHaveBeenCalledTimes(1);
    expect(rp.sendLog.mock.calls[0][0]).toBe(test.tempId);
  });

  test('finishing an earlier step keeps the running step as the target', async () => {
    const { plugin, rp, fire } = await startTest();
    const outer = step('I.outer()');
    const inner = step('I.inner()');
    await fire('event.step.before', outer);
    await fire('event.step.before', inner);
    await fire('event.step.after', outer);

    plugin.addLog({ level: 'info', message: 'inner' });

    expect(rp.sendLog.mock.calls[0][0]).toBe(inner.tempId);
  });

  test('output.log is sent to the test, CodeceptJS recorder messages are not', async () => {
    const { rp, test } = await startTest();

    global.codeceptjs.output.log('[2]  Starting recording promises');
    global.codeceptjs.output.log('[1] Error | AssertionError: File x not found undefined...');
    global.codeceptjs.output.log('[1] <teardown>  Stopping recording promises');
    global.codeceptjs.output.log('user message');

    expect(rp.sendLog.mock.calls).toEqual([
      [test.tempId, { level: 'TRACE', message: 'user message' }, undefined],
    ]);
  });
});

describe('skipped tests and hook failures', () => {
  // Tests share ctx, like in Mocha
  function makeSuite(title, tests) {
    const suite = { title, tests: [], suites: [], ctx: {} };
    for (const [testTitle, extra] of Object.entries(tests)) {
      suite.tests.push({ title: testTitle, parent: suite, ctx: suite.ctx, ...extra });
    }
    return suite;
  }
  const testOf = (suite, title) => suite.tests.find((t) => t.title === title);
  const pending = (message = null) => ({
    pending: true,
    opts: { skipInfo: { message, isFastSkipped: true } },
  });
  // Hook failures repeat for every test
  const failByHook = async (run, suite, err, hookName) => {
    for (const test of suite.tests) await run.fire('event.test.failed', test, err, hookName);
  };

  async function startRun() {
    const env = await start();
    const { rp, fire } = env;
    const items = () =>
      rp.startTestItem.mock.calls.map(([data, , parent], i) => ({
        id: rp.startTestItem.mock.results[i].value.tempId,
        name: data.name,
        type: data.type,
        parent,
      }));
    const item = (name) => {
      const found = items().filter((i) => i.name === name);
      expect(found).toHaveLength(1);
      return found[0];
    };
    const finishes = (name) =>
      rp.finishTestItem.mock.calls.filter(([id]) => id === item(name).id).map(([, opts]) => opts);
    const errorLogs = (name) =>
      rp.sendLog.mock.calls.filter(([id, log]) => id === item(name).id && log.level === 'ERROR');
    const begin = async (test) => {
      test.ctx.test = test;
      await fire('event.test.before', test);
    };
    const pass = async (test) => {
      await begin(test);
      await fire('event.test.passed', test);
      await fire('event.test.after', test);
    };
    const endRun = async () => {
      await flush();
      await fire('event.all.result');
    };
    const launchStatus = () => rp.finishLaunch.mock.calls[0][1].status;
    const expectEveryItemFinishedOnce = () => {
      for (const { id, name } of items()) {
        const count = rp.finishTestItem.mock.calls.filter(([finished]) => finished === id).length;
        expect({ name, count }).toEqual({ name, count: 1 });
      }
    };
    return {
      ...env,
      items,
      item,
      finishes,
      errorLogs,
      begin,
      pass,
      endRun,
      launchStatus,
      expectEveryItemFinishedOnce,
    };
  }

  test('static skips are started and finished SKIPPED under their suite', async () => {
    const run = await startRun();
    const suite = makeSuite('Static', {
      'static pass': {},
      'static skip': pending(),
      'static todo': pending('Test not implemented!'),
    });
    await run.fire('event.suite.before', suite);
    await run.pass(testOf(suite, 'static pass'));
    await run.fire('event.test.skipped', testOf(suite, 'static skip'));
    await run.fire('event.test.skipped', testOf(suite, 'static todo'));
    await run.fire('event.suite.after', suite);
    await run.endRun();

    expect(run.item('static skip')).toMatchObject({ type: 'STEP', parent: suite.tempId });
    expect(run.finishes('static skip')).toEqual([expect.objectContaining({ status: 'skipped' })]);
    expect(run.finishes('static skip')[0]).not.toHaveProperty('description');
    expect(run.finishes('static todo')).toEqual([
      expect.objectContaining({ status: 'skipped', description: 'Test not implemented!' }),
    ]);
    expect(run.finishes('Static')[0]).not.toHaveProperty('status');
    expect(run.launchStatus()).toBe('passed');
    run.expectEveryItemFinishedOnce();
  });

  test('a suite with only skipped tests is started before them, whatever the recorder does', async () => {
    const run = await startRun();
    const queue = [];
    global.codeceptjs.recorder.add = (task) => queue.push(task);
    const suite = makeSuite('OnlySkipped', {
      'os skip': pending(),
      'os todo': pending('Test not implemented!'),
    });

    await run.fire('event.suite.before', suite);
    await run.fire('event.test.skipped', testOf(suite, 'os skip'));
    await run.fire('event.test.skipped', testOf(suite, 'os todo'));
    await run.fire('event.suite.after', suite);
    for (const task of queue.splice(0)) await task();
    await run.endRun();
    for (const task of queue.splice(0)) await task();

    expect(run.items().map(({ name }) => name)).toEqual(['OnlySkipped', 'os skip', 'os todo']);
    expect(run.item('os skip').parent).toBe(suite.tempId);
    expect(run.item('os todo').parent).toBe(suite.tempId);
    const suiteFinish = run.rp.finishTestItem.mock.calls.findIndex(([id]) => id === suite.tempId);
    expect(suiteFinish).toBe(run.rp.finishTestItem.mock.calls.length - 1);
    run.expectEveryItemFinishedOnce();
  });

  test('static skips are reported at suite.after when no test.skipped comes (non-CLI reporter)', async () => {
    const run = await startRun();
    const suite = makeSuite('Static', { 'static pass': {}, 'static todo': pending('later') });
    await run.fire('event.suite.before', suite);
    await run.pass(testOf(suite, 'static pass'));
    await run.fire('event.suite.after', suite);
    await run.endRun();

    expect(run.finishes('static todo')).toEqual([
      expect.objectContaining({ status: 'skipped', description: 'later' }),
    ]);
    run.expectEveryItemFinishedOnce();
  });

  describe('runtime this.skip()', () => {
    const skipError = new Error('[Wrapped Error] {message: "async skip; aborting execution"; }');

    test.each([
      ['test.skipped first (CLI reporter)', true],
      ['test.failed only (other reporters)', false],
    ])('%s: the started item is finished SKIPPED, without an error', async (_, withSkipped) => {
      const run = await startRun();
      const suite = makeSuite('Runtime', { 'runtime skip': {} });
      const test = testOf(suite, 'runtime skip');
      const step = { toString: () => 'I am in path "."' };

      await run.fire('event.suite.before', suite);
      await run.begin(test);
      await run.fire('event.step.before', step);
      await run.fire('event.step.passed', step);
      await run.fire('event.step.after', step);
      test.pending = true;
      if (withSkipped) await run.fire('event.test.skipped', test);
      await run.fire('event.test.failed', test, skipError);
      await run.fire('event.test.after', test);
      await run.fire('event.suite.after', suite);
      await run.endRun();

      expect(run.finishes('runtime skip')).toEqual([
        expect.objectContaining({ status: 'skipped' }),
      ]);
      expect(run.rp.sendLog).not.toHaveBeenCalled();
      expect(run.launchStatus()).toBe('passed');
      run.expectEveryItemFinishedOnce();
    });

    test('a sync skip after a scheduled step finishes the test after the step started', async () => {
      const run = await startRun();
      const suite = makeSuite('Runtime', { 'runtime skip': {} });
      const test = testOf(suite, 'runtime skip');
      const step = { toString: () => 'I am in path "."' };
      await run.fire('event.suite.before', suite);
      await run.begin(test);

      // Step events come before recorder tasks
      const queue = [];
      const { recorder } = global.codeceptjs;
      const runNow = recorder.add;
      recorder.add = (task) => queue.push(task);
      await run.fire('event.step.before', step);
      await run.fire('event.step.after', step);
      test.pending = true;
      await run.fire('event.test.skipped', test);
      expect(run.finishes('runtime skip')).toEqual([]);
      for (const task of queue) await task();
      recorder.add = runNow;
      await run.fire('event.test.failed', test, skipError);
      await run.fire('event.test.after', test);
      await run.fire('event.suite.after', suite);
      await run.endRun();

      const { invocationCallOrder: startOrder } = run.rp.startTestItem.mock;
      const stepStart =
        startOrder[run.items().findIndex(({ name }) => name === 'I am in path "."')];
      const testFinish = run.rp.finishTestItem.mock.invocationCallOrder.find(
        (_, i) => run.rp.finishTestItem.mock.calls[i][0] === test.tempId,
      );
      expect(stepStart).toBeLessThan(testFinish);
      expect(run.finishes('runtime skip')).toEqual([
        expect.objectContaining({ status: 'skipped' }),
      ]);
      run.expectEveryItemFinishedOnce();
    });
  });

  describe('Feature.skip', () => {
    const reason = 'Skipped due to "skip" on Feature.';
    const skippedFeature = () => {
      const suite = makeSuite('FeatureSkipped', {
        'fs one': pending(reason),
        'fs two': pending(reason),
      });
      suite.pending = true;
      return suite;
    };

    test('starts the suite lazily with the recorder stopped and finishes it after its last test', async () => {
      const run = await startRun();
      const { recorder } = global.codeceptjs;
      const { add } = recorder;
      recorder.isRunning = () => false;
      recorder.add = () => Promise.resolve();
      recorder.start = () => {
        recorder.add = add;
      };
      const suite = skippedFeature();

      await run.fire('event.test.skipped', testOf(suite, 'fs one'));
      expect(run.finishes('FeatureSkipped')).toEqual([]);
      await run.fire('event.test.skipped', testOf(suite, 'fs two'));
      await run.endRun();

      expect(run.item('FeatureSkipped')).toMatchObject({ type: 'TEST', parent: null });
      for (const name of ['fs one', 'fs two']) {
        expect(run.item(name).parent).toBe(suite.tempId);
        expect(run.finishes(name)).toEqual([
          expect.objectContaining({ status: 'skipped', description: reason }),
        ]);
      }
      expect(run.finishes('FeatureSkipped')[0]).not.toHaveProperty('status');
      expect(run.launchStatus()).toBe('passed');
      run.expectEveryItemFinishedOnce();
    });

    test('a lazy suite still open at all.result is finished before the launch', async () => {
      const run = await startRun();
      const suite = skippedFeature();

      await run.fire('event.test.skipped', testOf(suite, 'fs one'));
      await run.endRun();

      const [suiteFinish] = run.rp.finishTestItem.mock.invocationCallOrder.filter(
        (_, i) => run.rp.finishTestItem.mock.calls[i][0] === suite.tempId,
      );
      expect(suiteFinish).toBeLessThan(run.rp.finishLaunch.mock.invocationCallOrder[0]);
      run.expectEveryItemFinishedOnce();
    });

    test('a worker finishes its lazy suite although it never finishes the launch', async () => {
      process.env.RP_LAUNCH_ID = 'launch-1';
      try {
        const run = await startRun();
        const suite = skippedFeature();
        await run.fire('event.test.skipped', testOf(suite, 'fs one'));
        await run.endRun();

        expect(run.finishes('FeatureSkipped')).toHaveLength(1);
        expect(run.rp.finishLaunch).not.toHaveBeenCalled();
      } finally {
        delete process.env.RP_LAUNCH_ID;
      }
    });
  });

  describe('BeforeSuite failure', () => {
    const boom = new Error('BeforeSuite boom');
    const hookLeftover = {
      opts: { skipInfo: { message: "Skipped due to failure in 'before' hook" } },
    };

    async function runBeforeSuite({ emitSkipped }) {
      const run = await startRun();
      const suite = makeSuite('BeforeSuiteFails', { 'bs one': {}, 'bs two': {}, 'bs three': {} });
      await run.fire('event.suite.before', suite);
      await failByHook(run, suite, boom, 'BeforeSuite');
      await run.fire('event.suite.after', suite);
      if (emitSkipped) {
        for (const title of ['bs two', 'bs three']) {
          Object.assign(testOf(suite, title), hookLeftover);
          await run.fire('event.test.skipped', testOf(suite, title));
        }
      }
      await run.endRun();
      return { run, suite };
    }

    test.each([
      ['run (test.skipped for the leftovers)', true],
      ['run-workers (no test.skipped)', false],
    ])('%s: first test FAILED with the hook error, the others SKIPPED', async (_, emitSkipped) => {
      const { run, suite } = await runBeforeSuite({ emitSkipped });

      expect(run.finishes('bs one')).toEqual([expect.objectContaining({ status: 'failed' })]);
      expect(run.errorLogs('bs one')).toHaveLength(1);
      expect(run.errorLogs('bs one')[0][1].message).toContain('BeforeSuite boom');
      for (const name of ['bs two', 'bs three']) {
        expect(run.item(name).parent).toBe(suite.tempId);
        expect(run.finishes(name)).toEqual([
          expect.objectContaining({
            status: 'skipped',
            description: 'Skipped due to failure in hook',
          }),
        ]);
      }
      expect(run.finishes('BeforeSuiteFails')).toHaveLength(1);
      expect(run.finishes('BeforeSuiteFails')[0]).not.toHaveProperty('status');
      expect(run.errorLogs('BeforeSuiteFails')).toEqual([]);
      expect(run.launchStatus()).toBe('failed');
      run.expectEveryItemFinishedOnce();
    });
  });

  describe('Before failure', () => {
    test('on every test: the open test FAILED, the others SKIPPED', async () => {
      const run = await startRun();
      const suite = makeSuite('BeforeFails', { 'b one': {}, 'b two': {}, 'b three': {} });
      const hookStep = { toString: () => 'I am in path "."' };

      await run.fire('event.suite.before', suite);
      await run.begin(testOf(suite, 'b one'));
      await run.fire('event.step.before', hookStep);
      await run.fire('event.step.passed', hookStep);
      await run.fire('event.step.after', hookStep);
      await failByHook(run, suite, new Error('Before boom'), 'Before');
      await run.fire('event.test.after', testOf(suite, 'b one'));
      await run.fire('event.suite.after', suite);
      await run.endRun();

      expect(run.finishes('b one')).toEqual([expect.objectContaining({ status: 'failed' })]);
      expect(run.errorLogs('b one')[0][1].message).toContain('Before boom');
      expect(run.finishes('b two')).toEqual([expect.objectContaining({ status: 'skipped' })]);
      expect(run.finishes('b three')).toEqual([expect.objectContaining({ status: 'skipped' })]);
      expect(run.finishes('BeforeFails')[0]).not.toHaveProperty('status');
      expect(run.launchStatus()).toBe('failed');
      run.expectEveryItemFinishedOnce();
    });

    test('on the 2nd test: the passed 1st test is left alone', async () => {
      const run = await startRun();
      const suite = makeSuite('BeforeFailsOnSecond', {
        'b2 one': {},
        'b2 two': {},
        'b2 three': {},
      });

      await run.fire('event.suite.before', suite);
      await run.pass(testOf(suite, 'b2 one'));
      await run.begin(testOf(suite, 'b2 two'));
      await failByHook(run, suite, new Error('Before boom on 2nd'), 'Before');
      await run.fire('event.test.after', testOf(suite, 'b2 two'));
      await run.fire('event.suite.after', suite);
      await run.endRun();

      expect(run.finishes('b2 one')).toEqual([expect.objectContaining({ status: 'passed' })]);
      expect(run.errorLogs('b2 one')).toEqual([]);
      expect(run.finishes('b2 two')).toEqual([expect.objectContaining({ status: 'failed' })]);
      expect(run.errorLogs('b2 two')[0][1].message).toContain('Before boom on 2nd');
      expect(run.finishes('b2 three')).toEqual([expect.objectContaining({ status: 'skipped' })]);
      expect(run.finishes('BeforeFailsOnSecond')[0]).not.toHaveProperty('status');
      run.expectEveryItemFinishedOnce();
    });
  });

  describe('After failure on the 1st test', () => {
    const metaStep = {
      actor: 'filesPage',
      name: 'check',
      args: [],
      toString: () => 'On filesPage: check',
    };

    test('1st PASSED, 2nd SKIPPED, the error on the FAILED suite', async () => {
      const run = await startRun();
      const suite = makeSuite('AfterFailsOnFirst', { 'a one': {}, 'a two': {} });
      const first = testOf(suite, 'a one');
      const step = { toString: () => 'I am in path "."', metaStep };

      await run.fire('event.suite.before', suite);
      await run.begin(first);
      await run.fire('event.step.before', step);
      await run.fire('event.step.passed', step);
      await run.fire('event.step.after', step);
      await run.fire('event.test.passed', first);
      await failByHook(run, suite, new Error('After boom on 1st'), 'After');
      // test.after comes without a start
      for (const test of suite.tests) await run.fire('event.test.after', test);
      await run.fire('event.suite.after', suite);
      await run.endRun();

      expect(run.finishes('a one')).toEqual([expect.objectContaining({ status: 'passed' })]);
      expect(run.errorLogs('a one')).toEqual([]);
      expect(run.finishes('On filesPage: check')).toHaveLength(1);
      expect(run.finishes('a two')).toEqual([expect.objectContaining({ status: 'skipped' })]);
      expect(run.finishes('AfterFailsOnFirst')).toEqual([
        expect.objectContaining({ status: 'failed' }),
      ]);
      expect(run.errorLogs('AfterFailsOnFirst')[0][1].message).toContain('After boom on 1st');
      expect(run.launchStatus()).toBe('failed');
      run.expectEveryItemFinishedOnce();
    });
  });

  describe('AfterSuite failure', () => {
    test('passed tests untouched, the error on the FAILED suite', async () => {
      const run = await startRun();
      const suite = makeSuite('AfterSuiteFails', { 'as one': {}, 'as two': {} });

      await run.fire('event.suite.before', suite);
      await run.pass(testOf(suite, 'as one'));
      await run.pass(testOf(suite, 'as two'));
      await failByHook(run, suite, new Error('AfterSuite boom'), 'AfterSuite');
      await run.fire('event.suite.after', suite);
      await run.endRun();

      for (const name of ['as one', 'as two']) {
        expect(run.finishes(name)).toEqual([expect.objectContaining({ status: 'passed' })]);
        expect(run.errorLogs(name)).toEqual([]);
      }
      expect(run.finishes('AfterSuiteFails')).toEqual([
        expect.objectContaining({ status: 'failed' }),
      ]);
      expect(run.errorLogs('AfterSuiteFails')).toHaveLength(1);
      expect(run.errorLogs('AfterSuiteFails')[0][1].message).toContain('AfterSuite boom');
      expect(run.launchStatus()).toBe('failed');
      run.expectEveryItemFinishedOnce();
    });
  });

  describe('AfterSuite failure reported by hook.failed', () => {
    const afterSuiteHook = (suite, err) => ({
      hookName: 'AfterSuite',
      err,
      ctx: { test: suite.tests[suite.tests.length - 1] },
    });

    test('CodeceptJS >= 4.2.9: no test.failed, hook.failed after suite.after', async () => {
      const run = await startRun();
      const suite = makeSuite('AfterSuiteLate', { 'as one': {}, 'as two': {} });
      const err = new Error('AfterSuite boom');

      await run.fire('event.suite.before', suite);
      await run.pass(testOf(suite, 'as one'));
      await run.pass(testOf(suite, 'as two'));
      await run.fire('event.suite.after', suite);
      await run.fire('event.hook.failed', afterSuiteHook(suite, err));
      await run.endRun();

      expect(run.finishes('AfterSuiteLate')).toEqual([
        expect.objectContaining({ status: 'failed' }),
      ]);
      expect(run.errorLogs('AfterSuiteLate')).toHaveLength(1);
      expect(run.errorLogs('AfterSuiteLate')[0][1].message).toContain('AfterSuite boom');
      expect(run.finishes('as one')).toEqual([expect.objectContaining({ status: 'passed' })]);
      expect(run.launchStatus()).toBe('failed');
      run.expectEveryItemFinishedOnce();
    });

    test('CodeceptJS 4 pool worker: all.after finishes the last suite, with a late failure', async () => {
      const run = await startRun();
      const suite = makeSuite('PoolSuite', { 'p one': {} });

      await run.fire('event.suite.before', suite);
      await run.pass(testOf(suite, 'p one'));
      await run.fire('event.suite.after', suite);
      await run.fire('event.hook.failed', afterSuiteHook(suite, new Error('AfterSuite boom')));
      // No all.result in a pool worker.
      await run.fire('event.all.after');

      expect(run.finishes('PoolSuite')).toEqual([expect.objectContaining({ status: 'failed' })]);
      expect(run.errorLogs('PoolSuite')).toHaveLength(1);
    });

    test('CodeceptJS 3: test.failed fan-out and hook.failed log the error once', async () => {
      const run = await startRun();
      const suite = makeSuite('AfterSuiteBoth', { 'as one': {} });
      const err = new Error('AfterSuite boom');

      await run.fire('event.suite.before', suite);
      await run.pass(testOf(suite, 'as one'));
      await failByHook(run, suite, err, 'AfterSuite');
      await run.fire('event.suite.after', suite);
      await run.fire('event.hook.failed', afterSuiteHook(suite, err));
      await run.endRun();

      expect(run.finishes('AfterSuiteBoth')).toEqual([
        expect.objectContaining({ status: 'failed' }),
      ]);
      expect(run.errorLogs('AfterSuiteBoth')).toHaveLength(1);
      run.expectEveryItemFinishedOnce();
    });

    test('logs the error as it was when the hook failed', async () => {
      const run = await startRun();
      const suite = makeSuite('AfterSuiteStack', { 'as one': {} });
      const err = new Error('AfterSuite boom');
      const { stack } = err;

      await run.fire('event.suite.before', suite);
      await run.pass(testOf(suite, 'as one'));
      await run.fire('event.suite.after', suite);
      await run.fire('event.hook.failed', afterSuiteHook(suite, err));
      // CodeceptJS changes err.stack later
      err.stack = '    at Context.<anonymous>';
      await run.endRun();

      expect(run.errorLogs('AfterSuiteStack')[0][1].message).toBe(stack);
    });

    test('other hooks are left to test.failed', async () => {
      const run = await startRun();
      const suite = makeSuite('BeforeEachHook', { 'b one': {} });

      await run.fire('event.suite.before', suite);
      await run.pass(testOf(suite, 'b one'));
      await run.fire('event.hook.failed', {
        hookName: 'Before',
        err: new Error('Before boom'),
        ctx: { test: testOf(suite, 'b one') },
      });
      await run.fire('event.suite.after', suite);
      await run.endRun();

      expect(run.finishes('BeforeEachHook')[0]).not.toHaveProperty('status');
      expect(run.errorLogs('BeforeEachHook')).toEqual([]);
    });
  });

  describe('two Features in one file: no test.after and suite.after for the first', () => {
    test('the first suite is finished when the second starts', async () => {
      const run = await startRun();
      const first = makeSuite('First', { 'f one': {} });
      const second = makeSuite('Second', { 's one': {} });

      await run.fire('event.suite.before', first);
      await run.begin(testOf(first, 'f one'));
      await run.fire('event.test.passed', testOf(first, 'f one'));
      await run.fire('event.suite.before', second);
      await run.pass(testOf(second, 's one'));
      await run.fire('event.suite.after', second);
      await run.endRun();

      expect(run.item('f one').parent).toBe(first.tempId);
      expect(run.item('s one').parent).toBe(second.tempId);
      run.expectEveryItemFinishedOnce();
    });

    test('the last open suite is finished at the end of the run', async () => {
      const run = await startRun();
      const suite = makeSuite('Alone', { only: {} });
      let queue = Promise.resolve();
      global.codeceptjs.recorder.add = (fn) => {
        queue = queue.then(fn);
        return queue;
      };

      await run.fire('event.suite.before', suite);
      await run.begin(testOf(suite, 'only'));
      await run.fire('event.test.passed', testOf(suite, 'only'));
      await run.endRun();

      run.expectEveryItemFinishedOnce();
    });

    test('the failed step of the first suite is finished too', async () => {
      const run = await startRun();
      const first = makeSuite('First', { 'f one': {} });
      const second = makeSuite('Second', { 's one': {} });
      const step = { toString: () => 'I fail', status: 'failed' };

      await run.fire('event.suite.before', first);
      await run.begin(testOf(first, 'f one'));
      await run.fire('event.step.before', step);
      await run.fire('event.step.failed', step);
      await run.fire('event.test.failed', testOf(first, 'f one'), new Error('boom'));
      await run.fire('event.suite.before', second);
      await run.pass(testOf(second, 's one'));
      await run.fire('event.suite.after', second);
      await run.endRun();

      expect(run.finishes('I fail')).toEqual([expect.objectContaining({ status: 'failed' })]);
      run.expectEveryItemFinishedOnce();
    });
  });

  test('a suite.after repeated by CodeceptJS finishes the suite once', async () => {
    const run = await startRun();
    const suite = makeSuite('Twice', { only: {} });
    await run.fire('event.suite.before', suite);
    await run.pass(testOf(suite, 'only'));
    await run.fire('event.suite.after', suite);
    await run.fire('event.suite.after', suite);
    await run.fire('event.test.skipped', testOf(suite, 'only'));
    await run.endRun();

    run.expectEveryItemFinishedOnce();
  });

  test('the next suite is not affected by the hook failure of the previous one', async () => {
    const run = await startRun();
    const failing = makeSuite('BeforeSuiteFails', { 'bs one': {} });
    const next = makeSuite('Tail', { 'tail pass': {} });

    await run.fire('event.suite.before', failing);
    await failByHook(run, failing, new Error('BeforeSuite boom'), 'BeforeSuite');
    await run.fire('event.suite.after', failing);
    await run.fire('event.suite.before', next);
    await run.pass(testOf(next, 'tail pass'));
    await run.fire('event.suite.after', next);
    await run.endRun();

    expect(run.item('tail pass').parent).toBe(next.tempId);
    expect(run.finishes('tail pass')).toEqual([expect.objectContaining({ status: 'passed' })]);
    expect(run.finishes('Tail')[0]).not.toHaveProperty('status');
    run.expectEveryItemFinishedOnce();
  });
});
