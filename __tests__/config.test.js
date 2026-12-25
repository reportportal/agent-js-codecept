/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   no-restricted-syntax,
   no-await-in-loop,
   no-underscore-dangle
*/

const { EVENTS } = require('@reportportal/client-javascript/constants');
const pjson = require('@reportportal/agent-js-codecept/package.json');

const AGENT_ATTRIBUTE = {
  key: 'agent',
  value: `${pjson.name}|${pjson.version}`,
  system: true,
};

jest.mock('@reportportal/client-javascript', () => jest.fn());

const ENV_KEYS = ['RP_API_KEY', 'RP_ENDPOINT', 'RP_PROJECT', 'RP_LAUNCH', 'RP_LAUNCH_ID'];

function clearRpEnv() {
  ENV_KEYS.forEach((key) => {
    delete process.env[key];
  });
}

function makeCodeceptStub() {
  const codeceptConfig = {};
  const handlers = new Map();
  const event = {
    dispatcher: {
      on: (name, listener) => {
        if (!handlers.has(name)) handlers.set(name, []);
        handlers.get(name).push(listener);
      },
    },
    all: { before: 'event.all.before', after: 'event.all.after', result: 'event.all.result' },
    hook: { failed: 'event.hook.failed' },
    workers: { before: 'event.workers.before', result: 'event.workers.result' },
    emit: () => {},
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
  };

  const recorder = {
    add: (fn) => (typeof fn === 'function' ? fn() : undefined),
    isRunning: () => true,
    start: () => {},
  };

  const output = {
    log: () => {},
    debug: () => {},
    error: () => {},
    print: () => {},
  };

  const container = { helpers: () => ({}) };

  return {
    handlers,
    codeceptjs: {
      config: { get: () => codeceptConfig },
      codecept: { version: () => '4.2.6' },
      event,
      recorder,
      output,
      container,
    },
  };
}

function makeRpClientImpl() {
  const launchResponse = { id: 'launch-1', link: 'http://rp.local/launch/1', number: 1 };
  return (options) => ({
    options,
    startLaunch: jest.fn(() => ({
      tempId: 'launch-tmp',
      promise: Promise.resolve(launchResponse),
    })),
    finishLaunch: jest.fn(() => ({
      promise: Promise.resolve(launchResponse),
    })),
    startTestItem: jest.fn(() => ({
      tempId: 'item-tmp',
      promise: Promise.resolve({ id: 'item-1' }),
    })),
    finishTestItem: jest.fn(() => ({
      promise: Promise.resolve({}),
    })),
    sendLog: jest.fn(() => ({
      promise: Promise.resolve({}),
    })),
    helpers: { now: () => 1700000000000 },
  });
}

function loadPlugin() {
  jest.resetModules();
  const ctx = makeCodeceptStub();
  jest.doMock('codeceptjs', () => ctx.codeceptjs);
  global.codeceptjs = ctx.codeceptjs;
  // Get the mock after resetModules
  const RPClient = require('@reportportal/client-javascript');
  RPClient.mockImplementation(makeRpClientImpl());

  const factory = require('../src');
  return { ...ctx, RPClient, factory };
}

async function registerAndStart(config, { fireBefore = true } = {}) {
  const ctx = loadPlugin();
  const api = ctx.factory(config);
  if (fireBefore) {
    const handlers = ctx.handlers.get(ctx.codeceptjs.event.all.before) || [];
    for (const h of handlers) {
      await h();
    }
  }
  return { ...ctx, api };
}

describe('config resolution', () => {
  beforeEach(() => {
    clearRpEnv();
  });

  afterEach(() => {
    process.removeAllListeners(EVENTS.ADD_ATTRIBUTES);
    process.removeAllListeners(EVENTS.SET_DESCRIPTION);
  });

  afterAll(() => {
    clearRpEnv();
    delete global.codeceptjs;
  });

  describe('required-field validation', () => {
    test('throws when apiKey is missing', () => {
      const { factory } = loadPlugin();
      expect(() => factory({ endpoint: 'https://rp/api/v1', project: 'proj' })).toThrow(/apiKey/);
    });

    test('throws when endpoint is missing', () => {
      const { factory } = loadPlugin();
      expect(() => factory({ apiKey: 'k', project: 'proj' })).toThrow(/endpoint/);
    });

    test('throws when project is missing', () => {
      const { factory } = loadPlugin();
      expect(() => factory({ apiKey: 'k', endpoint: 'https://rp/api/v1' })).toThrow(/project/);
    });

    test('error message lists exactly the three modern required names', () => {
      const { factory } = loadPlugin();
      let caught;
      try {
        factory({});
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught.message).toMatch(/apiKey/);
      expect(caught.message).toMatch(/endpoint/);
      expect(caught.message).toMatch(/project/);
    });

    test('does not throw when all three required fields are present', () => {
      const { factory } = loadPlugin();
      expect(() =>
        factory({ apiKey: 'k', endpoint: 'https://rp/api/v1', project: 'proj' }),
      ).not.toThrow();
    });
  });

  describe('environment-variable fallbacks', () => {
    test('RP_API_KEY alone satisfies the apiKey required-field check', () => {
      process.env.RP_API_KEY = 'env-key';
      const { factory } = loadPlugin();
      expect(() => factory({ endpoint: 'https://rp/api/v1', project: 'proj' })).not.toThrow();
    });

    test('RP_ENDPOINT alone satisfies the endpoint required-field check', () => {
      process.env.RP_ENDPOINT = 'https://env.rp/api/v1';
      const { factory } = loadPlugin();
      expect(() => factory({ apiKey: 'k', project: 'proj' })).not.toThrow();
    });

    test('RP_PROJECT alone satisfies the project required-field check', () => {
      process.env.RP_PROJECT = 'env-project';
      const { factory } = loadPlugin();
      expect(() => factory({ apiKey: 'k', endpoint: 'https://rp/api/v1' })).not.toThrow();
    });

    test('explicit apiKey takes precedence over RP_API_KEY', async () => {
      process.env.RP_API_KEY = 'env-key';
      const { RPClient } = await registerAndStart({
        apiKey: 'explicit-key',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      expect(RPClient).toHaveBeenCalledTimes(1);
      expect(RPClient.mock.calls[0][0].apiKey).toBe('explicit-key');
    });

    test('explicit endpoint takes precedence over RP_ENDPOINT', async () => {
      process.env.RP_ENDPOINT = 'https://env.rp/api/v1';
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://explicit.rp/api/v1',
        project: 'proj',
      });
      expect(RPClient.mock.calls[0][0].endpoint).toBe('https://explicit.rp/api/v1');
    });

    test('explicit project takes precedence over RP_PROJECT', async () => {
      process.env.RP_PROJECT = 'env-project';
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'explicit-project',
      });
      expect(RPClient.mock.calls[0][0].project).toBe('explicit-project');
    });

    test('explicit launch takes precedence over RP_LAUNCH', async () => {
      process.env.RP_LAUNCH = 'env-launch';
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        launch: 'explicit-launch',
      });
      expect(RPClient.mock.calls[0][0].launch).toBe('explicit-launch');
    });

    test('RP_LAUNCH is used when no launch is configured', async () => {
      process.env.RP_LAUNCH = 'env-launch';
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      expect(RPClient.mock.calls[0][0].launch).toBe('env-launch');
    });

    test('empty-string env var is treated as unset — explicit config wins', async () => {
      process.env.RP_LAUNCH = '';
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        launch: 'explicit-launch',
      });
      expect(RPClient.mock.calls[0][0].launch).toBe('explicit-launch');
    });

    test('empty-string env var does not satisfy a missing required field', () => {
      process.env.RP_API_KEY = '';
      const { factory } = loadPlugin();
      expect(() => factory({ endpoint: 'https://rp/api/v1', project: 'proj' })).toThrow(/apiKey/);
    });

    test('with no env and no explicit launch, default "codeceptjs tests" is used', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      expect(RPClient.mock.calls[0][0].launch).toBe('codeceptjs tests');
    });
  });

  describe('restClientConfig passthrough', () => {
    test('is forwarded to RPClient as the same object (proxy/timeout/retry)', async () => {
      const restClientConfig = {
        proxy: 'http://corp-proxy:8080',
        timeout: 5000,
        retry: { retries: 3, retryDelay: 200 },
        noProxy: 'localhost',
      };
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        restClientConfig,
      });
      const args = RPClient.mock.calls[0][0];
      expect(args.restClientConfig).toBe(restClientConfig);
      expect(args.restClientConfig).toEqual({
        proxy: 'http://corp-proxy:8080',
        timeout: 5000,
        retry: { retries: 3, retryDelay: 200 },
        noProxy: 'localhost',
      });
    });

    test('restClientConfig defaults to undefined when the option is absent', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      expect(RPClient.mock.calls[0][0].restClientConfig).toBeUndefined();
    });
  });

  describe('RPClient construction', () => {
    test('RPClient receives apiKey, endpoint, project, launch, debug and restClientConfig', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        launch: 'my-launch',
        debug: true,
        restClientConfig: { timeout: 1000 },
      });
      const args = RPClient.mock.calls[0][0];
      expect(args.apiKey).toBe('k');
      expect(args.endpoint).toBe('https://rp/api/v1');
      expect(args.project).toBe('proj');
      expect(args.launch).toBe('my-launch');
      expect(args.debug).toBe(true);
      expect(args.restClientConfig).toEqual({ timeout: 1000 });
    });

    test('debug defaults to false when not provided', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      expect(RPClient.mock.calls[0][0].debug).toBe(false);
    });

    test('skippedIsNotIssue defaults to false', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      expect(RPClient.mock.calls[0][0].skippedIsNotIssue).toBe(false);
    });

    test('skippedIsNotIssue: true is passed to RPClient', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        skippedIsNotIssue: true,
      });
      expect(RPClient.mock.calls[0][0].skippedIsNotIssue).toBe(true);
    });

    test('RPClient receives agent info with framework_version as the second argument', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      expect(RPClient.mock.calls[0][1]).toEqual({
        name: pjson.name,
        version: pjson.version,
        framework_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      });
    });
  });

  describe('client options passthrough', () => {
    const required = { apiKey: 'k', endpoint: 'https://rp/api/v1', project: 'proj' };

    test('client options are passed to RPClient', async () => {
      const options = {
        headers: { 'x-custom': '1' },
        launchUuidPrint: true,
        launchUuidPrintOutput: 'STDERR',
        isLaunchMergeRequired: true,
      };
      const { RPClient } = await registerAndStart({ ...required, ...options });

      expect(RPClient.mock.calls[0][0]).toMatchObject(options);
    });
  });

  describe('resolveConfig', () => {
    const { resolveConfig } = require('../src/config');

    test('skippedIsNotIssue defaults to false', () => {
      expect(resolveConfig({}).skippedIsNotIssue).toBe(false);
    });

    test('skippedIsNotIssue keeps an explicit value', () => {
      expect(resolveConfig({ skippedIsNotIssue: true }).skippedIsNotIssue).toBe(true);
      expect(resolveConfig({ skippedIsNotIssue: false }).skippedIsNotIssue).toBe(false);
    });
  });

  describe('startLaunch options and defaults', () => {
    test('attributes defaults to the agent system attribute', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      const rp = RPClient.mock.results[0].value;
      expect(rp.startLaunch).toHaveBeenCalledTimes(1);
      expect(rp.startLaunch.mock.calls[0][0].attributes).toEqual([AGENT_ATTRIBUTE]);
    });

    test('attributes passed explicitly are forwarded alongside the agent system attribute', async () => {
      const attributes = [{ key: 'env', value: 'prod' }, { value: 'smoke' }];
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        attributes,
      });
      const launchOpts = RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(launchOpts.attributes).toEqual([
        { key: 'env', value: 'prod' },
        { value: 'smoke' },
        AGENT_ATTRIBUTE,
      ]);
    });

    test('description, mode, rerun, rerunOf come from the resolved config', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        description: 'my-desc',
        mode: 'DEBUG',
        rerun: true,
        rerunOf: 'uuid-abc',
      });
      const launchOpts = RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(launchOpts.description).toBe('my-desc');
      expect(launchOpts.mode).toBe('DEBUG');
      expect(launchOpts.rerun).toBe(true);
      expect(launchOpts.rerunOf).toBe('uuid-abc');
    });

    test('mode defaults to "DEFAULT"', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      const launchOpts = RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(launchOpts.mode).toBe('DEFAULT');
    });

    test('RP_LAUNCH_ID env attaches id to the launch options (merge-launch wiring)', async () => {
      process.env.RP_LAUNCH_ID = 'external-launch-123';
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      const launchOpts = RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(launchOpts.id).toBe('external-launch-123');
    });

    test('launchId option wins over RP_LAUNCH_ID', async () => {
      process.env.RP_LAUNCH_ID = 'from-env';
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        launchId: 'from-config',
      });
      const launchOpts = RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(launchOpts.id).toBe('from-config');
    });

    test('without RP_LAUNCH_ID the launch options do not carry an id key', async () => {
      const { RPClient } = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      const launchOpts = RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(launchOpts.id).toBeUndefined();
    });
  });

  describe('config resolution is pure (no module-level mutation)', () => {
    test('attributes from one factory call do not leak into the next', async () => {
      const first = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
        attributes: [{ key: 'first', value: '1' }],
      });
      const firstOpts = first.RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(firstOpts.attributes).toEqual([{ key: 'first', value: '1' }, AGENT_ATTRIBUTE]);

      const second = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      const secondOpts = second.RPClient.mock.results[0].value.startLaunch.mock.calls[0][0];
      expect(secondOpts.attributes).toEqual([AGENT_ATTRIBUTE]);
    });

    test('user-supplied config object is not mutated by the factory', () => {
      const userConfig = {
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      };
      const snapshot = JSON.parse(JSON.stringify(userConfig));
      const { factory } = loadPlugin();
      factory(userConfig);
      expect(userConfig).toEqual(snapshot);
    });
  });

  describe('failed test', () => {
    test('error is sent once even if the next test starts during upload', async () => {
      const ctx = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      const { event } = ctx.codeceptjs;
      const on = (name, ...args) => ctx.handlers.get(name)[0](...args);
      const client = ctx.RPClient.mock.results[0].value;

      on(event.step.failed, { tempId: 'step-tmp' });
      const failing = on(event.test.failed, { title: 't', tempId: 'test-tmp' }, new Error('boom'));
      on(event.test.before, { title: 'next' });
      await failing;

      expect(client.sendLog).toHaveBeenCalledTimes(1);
      expect(client.sendLog.mock.calls[0][0]).toBe('step-tmp');
    });
  });

  describe('run-workers launch', () => {
    const config = { apiKey: 'k', endpoint: 'https://rp/api/v1', project: 'proj' };

    async function fire(ctx, name, ...args) {
      for (const h of ctx.handlers.get(name) || []) await h(...args);
    }

    async function startWorkers(ctx) {
      await ctx.codeceptjs.config.get().bootstrapAll();
      await fire(ctx, ctx.codeceptjs.event.workers.before);
    }

    function clientCalls(ctx) {
      return ctx.RPClient.mock.results.map((r) => r.value);
    }

    test('main starts one launch, shares its id, finishes it with aggregated status', async () => {
      const ctx = await registerAndStart(config, { fireBefore: false });
      const { workers } = ctx.codeceptjs.event;

      await startWorkers(ctx);
      expect(process.env.RP_LAUNCH_ID).toBe('launch-1');

      await fire(ctx, workers.result, { hasFailed: true });
      const [client] = clientCalls(ctx);
      expect(client.startLaunch).toHaveBeenCalledTimes(1);
      expect(client.startLaunch.mock.calls[0][0].id).toBeUndefined();
      expect(client.finishLaunch).toHaveBeenCalledTimes(1);
      expect(client.finishLaunch.mock.calls[0][1].status).toBe('failed');
    });

    test('passed run finishes the launch as passed', async () => {
      const ctx = await registerAndStart(config, { fireBefore: false });
      const { workers } = ctx.codeceptjs.event;
      await startWorkers(ctx);
      await fire(ctx, workers.result, { hasFailed: false });
      expect(clientCalls(ctx)[0].finishLaunch.mock.calls[0][1].status).toBe('passed');
    });

    test('worker joins the shared launch and never finishes it', async () => {
      process.env.RP_LAUNCH_ID = 'launch-1';
      const ctx = await registerAndStart(config);
      await fire(ctx, ctx.codeceptjs.event.all.result);
      const [client] = clientCalls(ctx);
      expect(client.startLaunch.mock.calls[0][0].id).toBe('launch-1');
      expect(client.finishLaunch).not.toHaveBeenCalled();
    });

    test('external RP_LAUNCH_ID is reused and not finished by main', async () => {
      process.env.RP_LAUNCH_ID = 'external-launch-123';
      const ctx = await registerAndStart(config, { fireBefore: false });
      const { workers } = ctx.codeceptjs.event;
      await startWorkers(ctx);
      await fire(ctx, workers.result, { hasFailed: false });
      expect(clientCalls(ctx)[0].finishLaunch).not.toHaveBeenCalled();
    });

    test('plain run is unchanged: launch started and finished, RP_LAUNCH_ID untouched', async () => {
      const ctx = await registerAndStart(config);
      await fire(ctx, ctx.codeceptjs.event.all.result);
      expect(process.env.RP_LAUNCH_ID).toBeUndefined();
      expect(clientCalls(ctx)[0].finishLaunch).toHaveBeenCalledTimes(1);
    });

    test('main exits and shares no launch id when it cannot connect', async () => {
      const exit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process exited');
      });
      try {
        const ctx = await registerAndStart(config, { fireBefore: false });
        const errors = [];
        ctx.codeceptjs.output.error = (message) => errors.push(message);
        ctx.RPClient.mockImplementation(() => ({
          startLaunch: () => ({ promise: Promise.reject(new Error('ECONNREFUSED')) }),
        }));

        await expect(ctx.codeceptjs.config.get().bootstrapAll()).rejects.toThrow('process exited');

        expect(exit).toHaveBeenCalledWith(1);
        expect(errors).toEqual([
          "Can't connect to ReportPortal, exiting...",
          expect.stringContaining('ECONNREFUSED'),
        ]);
        expect(process.env.RP_LAUNCH_ID).toBeUndefined();
      } finally {
        exit.mockRestore();
      }
    });

    test('the launch id is shared when bootstrapAll resolves', async () => {
      const ctx = await registerAndStart(config, { fireBefore: false });
      ctx.codeceptjs.recorder.add = jest.fn();

      await ctx.codeceptjs.config.get().bootstrapAll();

      expect(process.env.RP_LAUNCH_ID).toBe('launch-1');
      expect(ctx.codeceptjs.recorder.add).not.toHaveBeenCalled();
    });

    test('bootstrapAll is a native async function', async () => {
      const ctx = await registerAndStart(config, { fireBefore: false });
      const { bootstrapAll } = ctx.codeceptjs.config.get();

      // Older CodeceptJS awaits only these
      expect(bootstrapAll[Symbol.toStringTag]).toBe('AsyncFunction');
    });

    test('the bootstrapAll of the user runs before the launch starts', async () => {
      const ctx = loadPlugin();
      const userHook = jest.fn(async () => {
        expect(ctx.RPClient).not.toHaveBeenCalled();
      });
      ctx.codeceptjs.config.get().bootstrapAll = userHook;
      ctx.factory(config);

      await startWorkers(ctx);

      expect(userHook).toHaveBeenCalledTimes(1);
      expect(clientCalls(ctx)[0].startLaunch).toHaveBeenCalledTimes(1);
    });

    test('no launch is started when the bootstrapAll of the user fails', async () => {
      const ctx = loadPlugin();
      ctx.codeceptjs.config.get().bootstrapAll = async () => {
        throw new Error('user hook failed');
      };
      ctx.factory(config);

      await expect(ctx.codeceptjs.config.get().bootstrapAll()).rejects.toThrow('user hook failed');

      expect(ctx.RPClient).not.toHaveBeenCalled();
    });

    test.each([
      ['a worker waits', 'launch-1', false],
      ['a plain run does not wait', undefined, true],
    ])('%s for the test results at the suite end', async (_, launchId, expected) => {
      const ctx = await registerAndStart({ ...config, launchId });
      const { suite: suiteEvent, test: testEvent } = ctx.codeceptjs.event;
      const [client] = clientCalls(ctx);
      let answer;
      client.finishTestItem.mockReturnValue({
        promise: new Promise((resolve) => {
          answer = resolve;
        }),
      });
      const suite = { title: 'S', tests: [] };
      const testItem = { title: 't', parent: suite };
      suite.tests.push(testItem);
      await fire(ctx, suiteEvent.before, suite);
      await fire(ctx, testEvent.before, testItem);
      await fire(ctx, testEvent.passed, testItem);

      let suiteEnded = false;
      const tasks = [];
      ctx.codeceptjs.recorder.add = (fn) => tasks.push(fn);
      await fire(ctx, suiteEvent.after, suite);
      const ending = tasks[0]().then(() => {
        suiteEnded = true;
      });
      await new Promise(setImmediate);
      expect(suiteEnded).toBe(expected);

      answer({});
      await ending;
      expect(suiteEnded).toBe(true);
    });

    test('without bootstrapAll the launch is started on the recorder', async () => {
      const ctx = await registerAndStart(config, { fireBefore: false });
      const { workers } = ctx.codeceptjs.event;
      const tasks = [];
      ctx.codeceptjs.recorder.add = (fn) => tasks.push(fn);

      await fire(ctx, workers.before);
      expect(ctx.RPClient).not.toHaveBeenCalled();

      for (const task of tasks) await task();
      expect(process.env.RP_LAUNCH_ID).toBe('launch-1');

      await fire(ctx, workers.result, { hasFailed: true });
      expect(clientCalls(ctx)[0].finishLaunch).toHaveBeenCalledTimes(1);
    });

    test('user-supplied launchId is joined and never finished', async () => {
      const ctx = await registerAndStart(
        { ...config, launchId: 'user-launch' },
        {
          fireBefore: false,
        },
      );
      await startWorkers(ctx);
      await fire(ctx, ctx.codeceptjs.event.workers.result, { hasFailed: false });

      const [client] = clientCalls(ctx);
      expect(client.startLaunch.mock.calls[0][0].id).toBe('user-launch');
      expect(client.finishLaunch).not.toHaveBeenCalled();
    });

    test('mainWorkersMode gates re-emitted worker events on main', async () => {
      const ctx = await registerAndStart(config, { fireBefore: false });
      await startWorkers(ctx);
      const [client] = clientCalls(ctx);
      const startsAfterWorkersBegin = client.startTestItem.mock.calls.length;

      const suite = { title: 'FromWorker', tests: [] };
      const test = { title: 'wt', parent: suite };
      await fire(ctx, ctx.codeceptjs.event.suite.before, suite);
      await fire(ctx, ctx.codeceptjs.event.test.before, test);
      await fire(ctx, ctx.codeceptjs.event.test.passed, test);
      await fire(ctx, ctx.codeceptjs.event.suite.after, suite);

      expect(client.startTestItem.mock.calls.length).toBe(startsAfterWorkersBegin);
      expect(client.finishTestItem).not.toHaveBeenCalled();

      await fire(ctx, ctx.codeceptjs.event.workers.result, { hasFailed: false });
      expect(client.finishLaunch).toHaveBeenCalledTimes(1);
    });
  });

  describe('suite finish', () => {
    test('suites are finished once, without a status', async () => {
      const ctx = await registerAndStart({
        apiKey: 'k',
        endpoint: 'https://rp/api/v1',
        project: 'proj',
      });
      const { event } = ctx.codeceptjs;
      const on = (name, ...args) => ctx.handlers.get(name)[0](...args);
      const client = ctx.RPClient.mock.results[0].value;
      const suite = { title: 'Suite' };

      on(event.suite.before, suite);
      on(event.suite.after, suite);
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      await on(event.all.result);

      const suiteFinishes = client.finishTestItem.mock.calls.filter(([id]) => id === suite.tempId);
      expect(suiteFinishes).toHaveLength(1);
      expect(suiteFinishes[0][1]).not.toHaveProperty('status');
    });
  });
});
