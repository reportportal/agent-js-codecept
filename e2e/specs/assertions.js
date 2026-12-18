// Checks shared by every spec that runs tests/: item trees, logs, metadata, secrets.
// `getRun()` returns `{ launch, items, logs }` once the spec's beforeAll is done.
const { getAttachment } = require('../support/rpApi');
const { buildTree, normalize, toComparable, flatten, findByName } = require('../support/tree');
const {
  IS_CODECEPTJS_3_6,
  REPEATED_AS_TWO_META_STEPS,
  SUITES,
  FAILED_STEPS,
  LOGS,
  ATTACHMENT,
  SECRET,
} = require('./expected');

const logsOf = (node, message) => node.logs.filter((log) => log.message === message);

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

  it.each(['Basic', 'Logging', 'Metadata', 'Retries', 'Secrets'])(
    'reports the %s suite tree',
    (name) => {
      expect(toComparable(normalize(byName.get(name)))).toEqual(toComparable(SUITES[name]));
    },
  );

  describe('Page objects', () => {
    it('reports page object methods, custom steps and sections as meta-steps', () => {
      const actual = normalize(byName.get('Page objects'));
      expect(toComparable(actual)).toEqual(toComparable(SUITES['Page objects']));
    });

    // Known CodeceptJS 3.6 limitation: one MetaStep object serves every call of a page object
    // method, so two identical consecutive calls cannot be told apart.
    (IS_CODECEPTJS_3_6 ? it.failing : it)(
      'reports two consecutive calls of the same method as two meta-steps',
      () => {
        expect(toComparable(normalize(one('repeated')))).toEqual(
          toComparable(REPEATED_AS_TWO_META_STEPS),
        );
      },
    );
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

    it.each(['fails', 'described fail', 'flaky'])(
      'sends no separate error log to the test %s',
      (name) => {
        expect(one(name).logs.filter((log) => log.level === 'error')).toEqual([]);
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
