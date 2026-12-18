// Checks shared by every spec that runs tests/: item trees, logs, metadata, secrets.
// `getRun()` returns `{ launch, items, logs }` once the spec's beforeAll is done.
const { getAttachment } = require('../support/rpApi');
const { buildTree, normalize, toComparable, flatten, findByName } = require('../support/tree');
const { SUITES, FAILED_STEPS, LOGS, ATTACHMENT, SECRET } = require('./expected');

const withoutChild = (node, name) => ({
  ...node,
  children: node.children.filter((child) => child.name !== name),
});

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

  it.each(['Basic', 'Logging', 'Metadata', 'Secrets'])('reports the %s suite tree', (name) => {
    expect(toComparable(normalize(byName.get(name)))).toEqual(toComparable(SUITES[name]));
  });

  describe('Page objects', () => {
    it('reports page object methods and sections as meta-steps', () => {
      const actual = withoutChild(normalize(byName.get('Page objects')), 'repeated');
      const expected = withoutChild(SUITES['Page objects'], 'repeated');
      expect(toComparable(actual)).toEqual(toComparable(expected));
    });

    it('reports every step of repeated calls under the page object meta-step', () => {
      const repeated = normalize(one('repeated'));
      expect(repeated.status).toBe('PASSED');
      for (const child of repeated.children) {
        expect(child).toMatchObject({
          name: 'On filesPage: check config',
          status: 'PASSED',
          hasStats: false,
        });
      }
      const steps = repeated.children.flatMap((child) => child.children.map((s) => s.name));
      const once = SUITES['Page objects'].children
        .find((test) => test.name === 'repeated')
        .children[0].children.map((s) => s.name);
      expect(steps.sort()).toEqual([...once, ...once].sort());
    });

    // Known agent behavior: startMetaSteps reuses a meta-step equal by actor, name and
    // args, so two consecutive identical calls are merged into one meta-step.
    it.failing('reports two consecutive calls of the same method as two meta-steps', () => {
      const expected = SUITES['Page objects'].children.find((test) => test.name === 'repeated');
      expect(toComparable(normalize(one('repeated')))).toEqual(toComparable(expected));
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
      expect(one(name).logs.filter((log) => log.level === 'error')).toEqual([]);
    });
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

    it('keeps a log sent between steps inside the test', () => {
      const holders = flatten([one('logs')]).filter((node) => logsOf(node, LOGS.afterStep).length);
      expect(holders).toHaveLength(1);
      expect(logsOf(holders[0], LOGS.afterStep)).toHaveLength(1);
    });

    // Known agent behavior: addLog targets `stepObj || testObj` and stepObj is not cleared
    // when a step finishes, so the log lands on the previous, already finished step.
    it.failing('sends a log sent between steps to the test, not to the finished step', () => {
      expect(logsOf(one('logs'), LOGS.afterStep)).toHaveLength(1);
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
