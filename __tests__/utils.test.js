/* eslint-env node, jest */
/* eslint-disable
   global-require,
   import/no-dynamic-require,
   import/extensions,
   import/no-unresolved,
   no-restricted-syntax
*/

const { STATUSES } = require('@reportportal/client-javascript/constants');

const {
  iterateMetaSteps,
  metaStepsToArray,
  snapshotMetaSteps,
  rpStatus,
  errorMessage,
  workersFailed,
  runningAttemptTempId,
} = require('../src/utils');

describe('runningAttemptTempId', () => {
  test('is undefined for a test that was never started', () => {
    expect(runningAttemptTempId({ title: 't' })).toBeUndefined();
  });

  test("is the test's own tempId without a retry", () => {
    const test = { title: 't', tempId: 'first' };
    expect(runningAttemptTempId(test)).toBe('first');
    test.ctx = { test };
    expect(runningAttemptTempId(test)).toBe('first');
  });

  test('is the tempId of the running retry from ctx.test', () => {
    const retry = { title: 't', tempId: 'retry', retriedTitle: 't [⟳1]', _currentRetry: 1 };
    expect(runningAttemptTempId({ title: 't', tempId: 'first', ctx: { test: retry } })).toBe(
      'retry',
    );
  });

  test('ignores a ctx.test that is not a started retry', () => {
    const hook = { title: '"before each" hook' };
    expect(runningAttemptTempId({ title: 't', tempId: 'first', ctx: { test: hook } })).toBe(
      'first',
    );
  });
});

describe('workersFailed', () => {
  test('uses hasFailed of the CodeceptJS 3.7 Result', () => {
    expect(workersFailed({ hasFailed: true, tests: [] })).toBe(true);
    expect(workersFailed({ hasFailed: false, tests: [{ title: 't' }] })).toBe(false);
  });

  test('a boolean hasFailed wins over tests.failed', () => {
    expect(workersFailed({ hasFailed: false, tests: { failed: [{ title: 't' }] } })).toBe(false);
  });

  test('falls back to tests.failed of the CodeceptJS 3.6 payload', () => {
    const payload = (failed) => ({
      suites: [],
      tests: { passed: [{ title: 'ok' }], failed, skipped: [] },
    });
    expect(workersFailed(payload([{ title: 'ko' }]))).toBe(true);
    expect(workersFailed(payload([]))).toBe(false);
  });

  test('is false for an empty result', () => {
    expect(workersFailed({})).toBe(false);
    expect(workersFailed({ tests: {} })).toBe(false);
  });
});

describe('errorMessage', () => {
  test('uses the stack of a regular error', () => {
    const err = new Error('boom');
    expect(errorMessage(err)).toBe(err.stack);
  });

  test('falls back to cliMessage() for CodeceptJS assertion errors', () => {
    const AssertionFailedError = require('codeceptjs/lib/assert/error');
    const err = new AssertionFailedError(
      { jar: 'web page', needle: 'missing', actual: 'text' },
      'expected {{jar}} to include {{needle}}',
    );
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
    // Deepest meta-step first, then the step itself (preserves the
    // ordering the plugin relies on when diffing against its open meta-steps).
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
    // Preserves object identity — the plugin compares open meta-steps by reference.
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
