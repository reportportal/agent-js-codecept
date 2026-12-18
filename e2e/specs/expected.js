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
  children,
});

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
    // CodeceptJS 3.7 itself drops the inner page object: the steps get only the outer meta-step.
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
    test('repeated', [checkConfig(), checkConfig()]),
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
};

const STATISTICS = { total: 12, passed: 9, failed: 3 };

module.exports = {
  IS_CODECEPTJS_3_6,
  step,
  metaStep,
  test,
  suite,
  SUITES,
  STATISTICS,
  FAILED_STEPS,
  LOGS,
  ATTACHMENT,
  SECRET,
};
