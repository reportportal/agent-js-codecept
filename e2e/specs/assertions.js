// Checks shared by every spec that runs tests/: item trees, logs, metadata, secrets.
// `getRun()` returns `{ launch, items, logs }` once the spec's beforeAll is done.
const { getAttachment } = require('../support/rpApi');
const { buildTree, normalize, toComparable, flatten, findByName } = require('../support/tree');
const {
  SUITES,
  skippedTestsOf,
  FAILED_STEPS,
  HOOK_ERRORS,
  SUITE_ERRORS,
  LOGS,
  ATTACHMENT,
  SECRET,
} = require('./expected');

const logsOf = (node, message) => node.logs.filter((log) => log.message === message);
const errorsOf = (node) => node.logs.filter((log) => log.level === 'error');

/** Prints where to find the run in ReportPortal; Jest shows it with the spec output. */
function logLaunch(label, run, uuid = run.launchUuid) {
  const link = (run.result && run.result.link) || 'no reportportal.result';
  // eslint-disable-next-line no-console
  console.log(`e2e ${label}: runId ${run.runId}, launch ${uuid || 'n/a'} (${link})`);
}

function describeLaunchContent(getRun) {
  let roots;
  let byName;
  const one = (name) => {
    const nodes = findByName(roots, name);
    expect(nodes.map((node) => node.item.name)).toEqual([name]);
    return nodes[0];
  };

  beforeAll(() => {
    const { items, logs } = getRun();
    roots = buildTree(items, logs);
    byName = new Map(roots.map((root) => [root.item.name, root]));
  });

  it('reports every suite exactly once at the root', () => {
    expect(roots.map((root) => root.item.name).sort()).toEqual(Object.keys(SUITES).sort());
  });

  it.each([
    'Basic',
    'Logging',
    'Metadata',
    'Retries',
    'Secrets',
    'Skipped',
    'Skipped feature',
    'BeforeSuite hook',
    'Before hook',
    'AfterSuite hook',
  ])('reports the %s suite tree', (name) => {
    expect(toComparable(normalize(byName.get(name)))).toEqual(toComparable(SUITES[name]));
  });

  describe('Page objects', () => {
    it('reports page object methods, custom steps and sections as meta-steps', () => {
      const actual = normalize(byName.get('Page objects'));
      expect(toComparable(actual)).toEqual(toComparable(SUITES['Page objects']));
    });

    it('reports two consecutive calls of the same method as two meta-steps', () => {
      const [repeated] = SUITES['Page objects'].children.filter((t) => t.name === 'repeated');
      expect(toComparable(normalize(one('repeated')))).toEqual(toComparable(repeated));
    });
  });

  describe('failure logs', () => {
    it.each(Object.entries(FAILED_STEPS))(
      'attaches the error to the failed step %s',
      (name, start) => {
        const failedStep = one(name);
        const errors = failedStep.logs.filter((log) => log.level === 'error');
        expect(errors).toHaveLength(1);
        expect(errors[0].message.startsWith(start)).toBe(true);
      },
    );

    it.each(['fails', 'described fail'])('sends no separate error log to the test %s', (name) => {
      expect(errorsOf(one(name))).toEqual([]);
    });
  });

  describe('retries', () => {
    let flaky;

    beforeAll(() => {
      [flaky] = byName.get('Retries').children;
    });

    it('reports the flaky test once, as its passed last attempt', () => {
      expect(byName.get('Retries').children.map((node) => node.item.name)).toEqual(['flaky']);
      expect(flaky.item.status).toBe('PASSED');
    });

    it('keeps the failed first attempt as its retry, with the failed step and its error', () => {
      expect(flaky.retries).toHaveLength(1);
      const [first] = flaky.retries;
      expect(first.item.status).toBe('FAILED');
      const failedStep = first.children.find((node) => node.item.status === 'FAILED');
      expect(failedStep.item.name).toBe('I see file "missing-flaky.txt"');
      expect(errorsOf(failedStep)).toHaveLength(1);
    });

    it('sends no separate error log to either attempt', () => {
      expect(errorsOf(flaky)).toEqual([]);
      expect(errorsOf(flaky.retries[0])).toEqual([]);
    });
  });

  describe('skipped tests', () => {
    const skippedTests = skippedTestsOf(...Object.values(SUITES));

    it.each(skippedTests)('marks %s as To Investigate', (name) => {
      expect(one(name).item.issue).toEqual(
        expect.objectContaining({ issueType: expect.stringMatching(/^ti/) }),
      );
    });

    it.each(skippedTests)('sends no error log to %s', (name) => {
      expect(errorsOf(one(name))).toEqual([]);
    });
  });

  describe('hook failures', () => {
    it.each(Object.entries(HOOK_ERRORS))(
      'attaches the hook error to the test %s',
      (name, start) => {
        const errors = errorsOf(one(name));
        expect(errors).toHaveLength(1);
        expect(errors[0].message.startsWith(start)).toBe(true);
      },
    );

    it.each(Object.entries(SUITE_ERRORS))(
      'logs the hook error on the suite %s, which has no test to fail',
      (name, start) => {
        const errors = errorsOf(byName.get(name));
        expect(errors).toHaveLength(1);
        expect(errors[0].message.startsWith(start)).toBe(true);
      },
    );

    it.each(['BeforeSuite hook', 'Before hook'])(
      'logs no error on the suite %s, whose hook error went to a test',
      (name) => {
        expect(errorsOf(byName.get(name))).toEqual([]);
      },
    );

    it.each(['before first', 'as first', 'as second'])(
      'leaves the test %s, passed before the hook failed, without an error',
      (name) => {
        expect(errorsOf(one(name))).toEqual([]);
        expect(one(name).item.status).toBe('PASSED');
      },
    );
  });

  describe('addLog', () => {
    it('sends a log to the running test', () => {
      const logs = logsOf(one('logs'), LOGS.plain);
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('info');
      expect(logs[0].binaryContent).toBeUndefined();
    });

    it('sends a log with an attachment to the running test', async () => {
      const logs = logsOf(one('logs'), LOGS.attachment);
      expect(logs).toHaveLength(1);
      expect(logs[0].level).toBe('info');
      expect(logs[0].binaryContent).toMatchObject({
        fileName: ATTACHMENT.fileName,
        contentType: ATTACHMENT.contentType,
      });
      const content = await getAttachment(logs[0].binaryContent.id);
      expect(content.toString('utf8')).toBe(ATTACHMENT.body);
    });

    it('sends a log sent between steps to the test, not to the finished step', () => {
      const holders = flatten([one('logs')]).filter((node) => logsOf(node, LOGS.afterStep).length);
      expect(holders.map((node) => node.item.name)).toEqual(['logs']);
      expect(logsOf(holders[0], LOGS.afterStep)).toHaveLength(1);
    });
  });

  describe('secrets', () => {
    it('masks the secret in the step name', () => {
      one('I see in this file *****');
    });

    it('never reports the raw secret value', () => {
      const { launch, items, logs } = getRun();
      expect(JSON.stringify({ launch, items, logs })).not.toContain(SECRET);
    });
  });
}

module.exports = { describeLaunchContent, logLaunch };
