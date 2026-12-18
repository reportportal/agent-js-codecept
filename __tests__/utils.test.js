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
  runningAttempt,
  isSuite,
  skipReason,
} = require('../src/utils');

describe('runningAttempt', () => {
  const suite = { title: 'S' };
  const retryOf = (test, extra = {}) => ({
    title: test.title,
    parent: test.parent,
    tempId: 'retry',
    retriedTitle: `${test.title} [⟳1]`,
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

  test('ignores the retry of another test sharing the suite ctx (3.7 hook failures)', () => {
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

describe('isSuite', () => {
  test('is true for a Mocha suite (3.6 hook failures pass it to test.failed)', () => {
    expect(isSuite({ title: 'S', tests: [], suites: [] })).toBe(true);
  });

  test('is false for a test and for empty values', () => {
    expect(isSuite({ title: 't', parent: { tests: [], suites: [] } })).toBe(false);
    expect(isSuite(undefined)).toBe(false);
    expect(isSuite(null)).toBe(false);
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

  describe('CodeceptJS 3.6 payload', () => {
    const payload = ({ passed = [], failed = [], skipped = [] }) => ({
      suites: [],
      tests: { passed, failed, skipped },
    });

    test('ignores the failed attempt of a test that passed on retry (same uid)', () => {
      expect(
        workersFailed(
          payload({ passed: [{ uid: 'u1' }], failed: [{ uid: 'u1', title: 'flaky' }] }),
        ),
      ).toBe(false);
    });

    test('ignores a runtime-skipped test (listed in failed and skipped)', () => {
      expect(
        workersFailed(payload({ failed: [{ uid: 'u2' }], skipped: [{ uid: 'u2', title: 'rt' }] })),
      ).toBe(false);
    });

    test('counts a hook failure: a suite entry without uid', () => {
      expect(
        workersFailed(
          payload({ passed: [{ uid: 'u1' }], failed: [{ uid: 'u1' }, { title: 'Hooks' }] }),
        ),
      ).toBe(true);
    });

    test('counts a failed test that never passed', () => {
      expect(
        workersFailed(payload({ passed: [{ uid: 'u1' }], failed: [{ uid: 'u3' }], skipped: [] })),
      ).toBe(true);
    });

    test('a static skip alone is not a failure', () => {
      expect(workersFailed(payload({ skipped: [{ uid: 'u4' }] }))).toBe(false);
    });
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
