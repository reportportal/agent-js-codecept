/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   import/no-unresolved,
   no-restricted-syntax
*/

// Jest can't load CodeceptJS 4
jest.mock('codeceptjs', () => ({ codecept: { version: () => '4.2.6' } }));

const codeceptjs = require('codeceptjs');

const { codecept } = codeceptjs;
const { STATUSES } = require('@reportportal/client-javascript/constants');
const pjson = require('@reportportal/agent-js-codecept/package.json');

const {
  iterateMetaSteps,
  metaStepsToArray,
  snapshotMetaSteps,
  rpStatus,
  errorMessage,
  runningAttempt,
  skipReason,
  getAgentInfo,
  getSystemAttribute,
  isRecorderLog,
} = require('../src/utils');

describe('runningAttempt', () => {
  const suite = { title: 'S' };
  const retryOf = (test, extra = {}) => ({
    title: test.title,
    parent: test.parent,
    tempId: 'retry',
    _currentRetry: 1,
    ...extra,
  });

  test('is the test itself without a ctx', () => {
    const test = { title: 't', parent: suite, tempId: 'first' };
    expect(runningAttempt(test)).toBe(test);
  });

  test('is the test itself when ctx.test is the same test', () => {
    const test = { title: 't', parent: suite, tempId: 'first' };
    test.ctx = { test };
    expect(runningAttempt(test)).toBe(test);
  });

  test('is the running retry of the same test from ctx.test', () => {
    const test = { title: 't', parent: suite, tempId: 'first' };
    const retry = retryOf(test);
    test.ctx = { test: retry };
    expect(runningAttempt(test)).toBe(retry);
  });

  test('ignores a ctx.test that is not a started retry', () => {
    const hook = { title: '"before each" hook' };
    const test = { title: 't', parent: suite, tempId: 'first', ctx: { test: hook } };
    expect(runningAttempt(test)).toBe(test);
  });

  test('ignores a first attempt with the same title and parent', () => {
    const test = { title: 't', parent: suite, tempId: 'first' };
    test.ctx = { test: retryOf(test, { _currentRetry: 0 }) };
    expect(runningAttempt(test)).toBe(test);
  });

  test('ignores the retry of another test sharing the suite ctx (hook failures)', () => {
    const other = { title: 'other', parent: suite };
    const test = { title: 't', parent: suite, tempId: 'first', ctx: { test: retryOf(other) } };
    expect(runningAttempt(test)).toBe(test);
  });

  test('ignores a retry with the same title in another suite', () => {
    const test = { title: 't', parent: suite, tempId: 'first' };
    test.ctx = { test: retryOf(test, { parent: { title: 'Other' } }) };
    expect(runningAttempt(test)).toBe(test);
  });
});

describe('skipReason', () => {
  test('is the skipInfo message', () => {
    expect(skipReason({ opts: { skipInfo: { message: 'Test not implemented!' } } })).toBe(
      'Test not implemented!',
    );
  });

  test('is undefined without a message', () => {
    expect(skipReason({ opts: { skipInfo: { message: null, isFastSkipped: true } } })).toBe(
      undefined,
    );
    expect(skipReason({ opts: { skipInfo: { message: '' } } })).toBeUndefined();
    expect(skipReason({ opts: {} })).toBeUndefined();
    expect(skipReason({})).toBeUndefined();
  });
});

describe('errorMessage', () => {
  test('uses the stack of a regular error', () => {
    const err = new Error('boom');
    expect(errorMessage(err)).toBe(err.stack);
  });

  test('falls back to cliMessage() for CodeceptJS assertion errors', () => {
    // Assertion errors may have no stack
    const err = Object.assign(new Error(), {
      stack: undefined,
      cliMessage: () => 'expected web page to include missing',
    });
    expect(err.stack).toBeUndefined();
    expect(errorMessage(err)).toBe('expected web page to include missing');
  });

  test('stringifies anything else', () => {
    expect(errorMessage({ toString: () => 'custom' })).toBe('custom');
  });
});

function makeMetaStep(overrides) {
  return {
    actor: 'I',
    name: 'noop',
    args: [],
    metaStep: undefined,
    ...overrides,
  };
}

describe('rpStatus', () => {
  test("maps the CodeceptJS 'success' status to STATUSES.PASSED from the client's /constants export", () => {
    expect(rpStatus('success')).toBe(STATUSES.PASSED);
  });

  test("maps the CodeceptJS 'failed' status to STATUSES.FAILED from the client's /constants export", () => {
    expect(rpStatus('failed')).toBe(STATUSES.FAILED);
  });

  test('returns an unmapped status unchanged', () => {
    expect(rpStatus('skipped')).toBe('skipped');
  });

  test('returns undefined when the input is undefined', () => {
    expect(rpStatus(undefined)).toBeUndefined();
  });

  test('does not match on a different casing (the helper is case-sensitive)', () => {
    expect(rpStatus('Success')).toBe('Success');
    expect(rpStatus('FAILED')).toBe('FAILED');
  });
});

describe('iterateMetaSteps', () => {
  test('does nothing when the step is null', () => {
    const visited = [];
    iterateMetaSteps(null, (s) => visited.push(s));
    expect(visited).toEqual([]);
  });

  test('does nothing when the step is undefined', () => {
    const visited = [];
    iterateMetaSteps(undefined, (s) => visited.push(s));
    expect(visited).toEqual([]);
  });

  test('visits a single step with no metaStep exactly once', () => {
    const step = makeMetaStep({ name: 'leaf' });
    const visited = [];
    iterateMetaSteps(step, (s) => visited.push(s.name));
    expect(visited).toEqual(['leaf']);
  });

  test('visits nested meta-steps depth-first, deepest first', () => {
    const inner = makeMetaStep({ name: 'inner' });
    const outer = makeMetaStep({ name: 'outer', metaStep: inner });
    const step = makeMetaStep({ name: 'step', metaStep: outer });

    const visited = [];
    iterateMetaSteps(step, (s) => visited.push(s.name));
    // Meta-steps first, then the step
    expect(visited).toEqual(['inner', 'outer', 'step']);
  });
});

describe('metaStepsToArray', () => {
  test('returns an empty array when the step is null', () => {
    expect(metaStepsToArray(null)).toEqual([]);
  });

  test('returns an empty array when the step is undefined', () => {
    expect(metaStepsToArray(undefined)).toEqual([]);
  });

  test('returns a single-item array for a step with no metaStep', () => {
    const step = makeMetaStep({ name: 'only' });
    const result = metaStepsToArray(step);
    expect(result).toHaveLength(1);
    expect(result[0]).toBe(step);
  });

  test('returns nested meta-steps in deepest-first order with the step last', () => {
    const inner = makeMetaStep({ name: 'inner' });
    const outer = makeMetaStep({ name: 'outer', metaStep: inner });
    const step = makeMetaStep({ name: 'step', metaStep: outer });

    const result = metaStepsToArray(step);
    expect(result.map((s) => s.name)).toEqual(['inner', 'outer', 'step']);
    // The same object is kept
    expect(result[0]).toBe(inner);
    expect(result[1]).toBe(outer);
    expect(result[2]).toBe(step);
  });

  test('returns a new array on every call — does not share module-level state', () => {
    const step = makeMetaStep({ name: 'first' });
    const a = metaStepsToArray(step);
    const b = metaStepsToArray(step);
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe('snapshotMetaSteps', () => {
  const metaStep = (overrides) =>
    makeMetaStep({
      toString() {
        return `${this.actor} ${this.name} ${this.args.join(' ')}`.trim();
      },
      ...overrides,
    });

  test('returns an empty array without a meta-step', () => {
    expect(snapshotMetaSteps(undefined)).toEqual([]);
  });

  test('snapshots every level outermost first, keeping object identity', () => {
    const outer = metaStep({ actor: 'Section', name: 'A' });
    const inner = metaStep({ actor: 'loginPage', name: 'open', args: ['a'], metaStep: outer });

    const snapshot = snapshotMetaSteps(inner);

    expect(snapshot.map((level) => level.ref)).toEqual([outer, inner]);
    expect(snapshot.map((level) => level.title)).toEqual(['Section A', 'loginPage open a']);
  });

  test('is not affected by later mutation of the meta-step', () => {
    const shared = metaStep({ actor: 'I', name: 'login', args: ['u'] });

    const [first] = snapshotMetaSteps(shared);
    shared.args = ['v'];
    const [second] = snapshotMetaSteps(shared);

    expect(first).toMatchObject({ key: 'I|login|u', title: 'I login u' });
    expect(second).toMatchObject({ key: 'I|login|v', title: 'I login v' });
  });

  test('keys differ by actor, name and args, and treat missing args as empty', () => {
    const key = (overrides) => snapshotMetaSteps(metaStep(overrides))[0].key;

    expect(key({ actor: 'I', name: 'click', args: ['a'] })).toBe(
      key({ actor: 'I', name: 'click', args: ['a'] }),
    );
    expect(key({ actor: 'I', name: 'click', args: ['a'] })).not.toBe(
      key({ actor: 'Guest', name: 'click', args: ['a'] }),
    );
    expect(key({ actor: 'I', name: 'click', args: ['a'] })).not.toBe(
      key({ actor: 'I', name: 'tap', args: ['a'] }),
    );
    expect(key({ actor: 'I', name: 'click', args: ['a'] })).not.toBe(
      key({ actor: 'I', name: 'click', args: ['b'] }),
    );
    expect(key({ actor: 'I', name: 'click', args: [] })).toBe(
      key({ actor: 'I', name: 'click', args: undefined, toString: () => 'I click' }),
    );
  });
});

describe('getAgentInfo', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('returns agent name, version, and installed codeceptjs framework_version', () => {
    expect(getAgentInfo()).toEqual({
      name: pjson.name,
      version: pjson.version,
      framework_version: '4.2.6',
    });
  });

  test('falls back to "not_set" when codeceptjs exports no codecept (unexpected module shape)', () => {
    const saved = codeceptjs.codecept;
    delete codeceptjs.codecept;
    try {
      expect(getAgentInfo().framework_version).toBe('not_set');
    } finally {
      codeceptjs.codecept = saved;
    }
  });

  test('falls back to "not_set" when codecept.version is not a function', () => {
    jest.replaceProperty(codeceptjs, 'codecept', { version: '4.2.6' });

    expect(getAgentInfo().framework_version).toBe('not_set');
  });

  test('falls back to "not_set" when resolving framework version throws', () => {
    jest.spyOn(codecept, 'version').mockImplementation(() => {
      throw new Error('cannot read version');
    });

    expect(getAgentInfo().framework_version).toBe('not_set');
  });

  test('falls back to "not_set" when framework version is empty', () => {
    jest.spyOn(codecept, 'version').mockReturnValue('');

    expect(getAgentInfo().framework_version).toBe('not_set');
  });
});

describe('getSystemAttribute', () => {
  test('returns the system agent attribute with name and version', () => {
    expect(getSystemAttribute()).toEqual({
      key: 'agent',
      value: `${pjson.name}|${pjson.version}`,
      system: true,
    });
  });
});

describe('isRecorderLog', () => {
  test.each([
    '[1]  Starting recording promises',
    '[1] <teardown>  Stopping recording promises',
    '[3] <session:admin>  Starting recording promises',
    '[1] Retrying... Attempt #2',
    '[1] Error | AssertionError: File x not found undefined...',
    '[2]  Terminal Error | Error: boom | undefined...',
    '[2]  Error (Non-Terminated) | Error: boom | step...',
  ])('matches the CodeceptJS recorder message %s', (message) => {
    expect(isRecorderLog(message)).toBe(true);
  });

  test.each([
    'user message',
    '[1] my own bracketed message',
    'Error | not from the recorder',
    '[Dir] /tmp/project',
    undefined,
    { message: '[1]  Starting recording promises' },
  ])('leaves %p to the report', (message) => {
    expect(isRecorderLog(message)).toBe(false);
  });
});
