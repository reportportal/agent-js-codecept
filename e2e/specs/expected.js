// Expected normalized item trees (see support/tree.js) for the scenarios in tests/.
// Sibling order is not part of the expectation: compare through `toComparable`.
const { CODECEPTJS_VERSION } = require('../codecept.conf');

const [major, minor] = CODECEPTJS_VERSION.split('.').map(Number);
// CodeceptJS 3.6 `section()` creates no meta-step.
const IS_CODECEPTJS_3_6 = major === 3 && minor === 6;

const step = (name, status = 'PASSED') => ({ name, type: 'STEP', status, hasStats: false });

const metaStep = (name, children) => ({ ...step(name), children });

const test = (name, children, extra = {}) => ({
  name,
  type: 'STEP',
  status: 'PASSED',
  ...extra,
  ...(children && { children }),
});

const skipped = (name, extra = {}) => test(name, undefined, { status: 'SKIPPED', ...extra });

const suite = (name, children, extra = {}) => ({
  name,
  type: 'TEST',
  status: 'PASSED',
  ...extra,
  children,
});

const inRoot = step('I am in path "."');
const seeConfig = step('I see file "codecept.conf.js"');
const checkConfigSteps = [inRoot, seeConfig, step('I see file "package.json"')];
const checkConfig = () => metaStep('On filesPage: check config', checkConfigSteps);
const fileSteps = (name) => [inRoot, step(`I see file "${name}"`)];
const checkFile = (name) => metaStep(`On filesPage: check file "${name}"`, fileSteps(name));
const seeProjectFile = (name) => metaStep(`I see project file "${name}"`, fileSteps(name));

const REPEATED_AS_TWO_META_STEPS = test('repeated', [checkConfig(), checkConfig()]);

const SECRET = 's3cr3t-e2e';

const LOGS = {
  plain: 'e2e plain log',
  attachment: 'e2e log with attachment',
  afterStep: 'e2e log after a step',
};

const ATTACHMENT = { fileName: 'note.txt', contentType: 'text/plain', body: 'e2e attachment body' };

// Failed step name -> start of its error log.
const FAILED_STEPS = {
  'I see file "missing-file.txt"':
    'AssertionError [ERR_ASSERTION]: File missing-file.txt not found in',
  'I see file "missing-meta.txt"':
    'AssertionError [ERR_ASSERTION]: File missing-meta.txt not found in',
  'I see file "missing-flaky.txt"':
    'AssertionError [ERR_ASSERTION]: File missing-flaky.txt not found in',
};

// Item failed by a hook -> start of its error log (the stack of the hook error).
const HOOK_ERRORS = {
  'bs first': 'Error: e2e BeforeSuite failure\n',
  'before second': 'Error: e2e Before failure on the 2nd scenario\n',
};

// Suite whose hook error went to no test -> start of the suite error log.
const SUITE_ERRORS = {
  'AfterSuite hook': 'Error: e2e AfterSuite failure\n',
};

const SKIP_REASONS = {
  todo: 'Test not implemented!',
  feature: 'Skipped due to "skip" on Feature.',
  hook: 'Skipped due to failure in hook',
};

const SUITES = {
  Basic: suite(
    'Basic',
    [
      test('passes', [inRoot, seeConfig]),
      test('fails', [inRoot, step('I see file "missing-file.txt"', 'FAILED')], {
        status: 'FAILED',
      }),
    ],
    { status: 'FAILED' },
  ),

  Logging: suite('Logging', [test('logs', [inRoot, seeConfig])]),

  Metadata: suite(
    'Metadata',
    [
      test('described pass', [inRoot, seeConfig], {
        description: 'Passing test description.',
        attributes: [{ key: 'outcome', value: 'pass' }],
      }),
      test('described fail', [inRoot, step('I see file "missing-meta.txt"', 'FAILED')], {
        status: 'FAILED',
        description: 'Failing test description.',
        attributes: [{ key: 'outcome', value: 'fail' }],
      }),
    ],
    {
      status: 'FAILED',
      description: 'Suite description from BeforeSuite.',
      attributes: [{ key: 'level', value: 'suite' }],
    },
  ),

  'Page objects': suite('Page objects', [
    test('one level', [checkConfig()]),
    // CodeceptJS itself drops the inner page object: the steps get only the outer meta-step.
    test('nested pages', [
      metaStep('On projectPage: verify', [
        ...checkConfigSteps,
        step('I see file "jest.config.js"'),
      ]),
    ]),
    test(
      'section',
      IS_CODECEPTJS_3_6
        ? [checkConfig(), step('I see file "jest.config.js"')]
        : [metaStep('Checks', [checkConfig(), step('I see file "jest.config.js"')])],
    ),
    // CodeceptJS 3.6 shares one MetaStep per page object method: identical consecutive calls
    // cannot be told apart and are merged.
    IS_CODECEPTJS_3_6
      ? test('repeated', [
          metaStep('On filesPage: check config', [...checkConfigSteps, ...checkConfigSteps]),
        ])
      : REPEATED_AS_TWO_META_STEPS,
    test('different args', [
      checkFile('codecept.conf.js'),
      checkFile('package.json'),
      checkFile('codecept.conf.js'),
    ]),
    test('custom steps', [seeProjectFile('codecept.conf.js'), seeProjectFile('package.json')]),
  ]),

  Retries: suite(
    'Retries',
    [
      test('flaky', [inRoot, step('I see file "missing-flaky.txt"', 'FAILED')], {
        status: 'FAILED',
      }),
      test('flaky [⟳1]', [inRoot, seeConfig]),
    ],
    { status: 'FAILED' },
  ),

  Secrets: suite('Secrets', [
    test('masks secret', [
      step('I am in path "output"'),
      step('I see file "secret.txt"'),
      step('I see in this file *****'),
    ]),
  ]),

  Skipped: suite(
    'Skipped',
    [
      test('runs before skips', [inRoot, seeConfig]),
      skipped('static skip'),
      skipped('x skip'),
      skipped('todo skip', { description: SKIP_REASONS.todo }),
      // this.skip() after a step: the step stays.
      test('runtime skip', [inRoot], { status: 'SKIPPED' }),
    ],
    { status: 'FAILED' },
  ),

  'Skipped feature': suite(
    'Skipped feature',
    [
      skipped('skipped feature one', { description: SKIP_REASONS.feature }),
      skipped('skipped feature two', { description: SKIP_REASONS.feature }),
    ],
    { status: 'FAILED' },
  ),

  'BeforeSuite hook': suite(
    'BeforeSuite hook',
    [
      test('bs first', undefined, { status: 'FAILED' }),
      skipped('bs second', { description: SKIP_REASONS.hook }),
      skipped('bs third', { description: SKIP_REASONS.hook }),
    ],
    { status: 'FAILED' },
  ),

  'Before hook': suite(
    'Before hook',
    [
      test('before first', [inRoot]),
      test('before second', undefined, { status: 'FAILED' }),
      skipped('before third', { description: SKIP_REASONS.hook }),
    ],
    { status: 'FAILED' },
  ),

  'AfterSuite hook': suite(
    'AfterSuite hook',
    [test('as first', [inRoot]), test('as second', [inRoot])],
    { status: 'FAILED' },
  ),
};

const STATISTICS = { total: 29, passed: 15, failed: 5, skipped: 9 };

const nodesOf = (node) => [node, ...(node.children || []).flatMap(nodesOf)];
const skippedTestsOf = (...suites) =>
  suites
    .flatMap(nodesOf)
    .filter((node) => node.status === 'SKIPPED')
    .map((node) => node.name);

module.exports = {
  IS_CODECEPTJS_3_6,
  REPEATED_AS_TWO_META_STEPS,
  step,
  metaStep,
  test,
  skipped,
  suite,
  SUITES,
  STATISTICS,
  skippedTestsOf,
  FAILED_STEPS,
  HOOK_ERRORS,
  SUITE_ERRORS,
  SKIP_REASONS,
  LOGS,
  ATTACHMENT,
  SECRET,
};
