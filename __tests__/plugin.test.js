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

const finishesOf = (rp, tempId) => rp.finishTestItem.mock.calls.filter(([id]) => id === tempId);

afterEach(() => {
  delete global.codeceptjs;
  jest.resetModules();
  process.removeAllListeners(EVENTS.ADD_ATTRIBUTES);
  process.removeAllListeners(EVENTS.SET_DESCRIPTION);
});

describe('retried test', () => {
  // Mocha shares the suite ctx between attempts: ctx.test is the running attempt, and
  // test.passed / test.failed carry the first attempt.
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
    return { ...env, original, retry };
  }

  test('passing on retry finishes the retry item, and the first attempt only once', async () => {
    const { mod, rp, fire, original, retry } = await failFirstAttempt();
    expect(rp.startTestItem.mock.calls.at(-1)[0].name).toBe('flaky [⟳1]');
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
});
