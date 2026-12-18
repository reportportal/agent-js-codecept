const { section, endSection } = require('codeceptjs/steps');

// Taken from inject(), not from the scenario arguments: CodeceptJS 3.7 passes the raw
// object (without meta-steps) to every scenario after the first one that uses it.
const { filesPage, projectPage } = inject();

Feature('Page objects');

Scenario('one level', () => {
  filesPage.checkConfig();
});

// CodeceptJS (3.6 and 3.7) keeps only the outermost page object as the step's meta-step.
Scenario('nested pages', () => {
  projectPage.verify();
});

// A section is a meta-step above the page object one: two meta-step levels.
// CodeceptJS 3.6 has section() but reports no meta-step for it.
Scenario('section', ({ I }) => {
  section('Checks');
  filesPage.checkConfig();
  I.seeFile('jest.config.js');
  endSection();
});

Scenario('repeated', () => {
  filesPage.checkConfig();
  filesPage.checkConfig();
});

// CodeceptJS 3.6 reuses one MetaStep for every call of a page object method and
// overwrites its args on each call.
Scenario('different args', () => {
  filesPage.checkFile('codecept.conf.js');
  filesPage.checkFile('package.json');
  filesPage.checkFile('codecept.conf.js');
});

Scenario('custom steps', ({ I }) => {
  I.seeProjectFile('codecept.conf.js');
  I.seeProjectFile('package.json');
});
