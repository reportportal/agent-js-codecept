// No scenario runs: CodeceptJS counts the first one as failed and skips the others.
Feature('BeforeSuite hook');

BeforeSuite(() => {
  throw new Error('e2e BeforeSuite failure');
});

Scenario('bs first', ({ I }) => {
  I.amInPath('.');
});

Scenario('bs second', ({ I }) => {
  I.amInPath('.');
});

Scenario('bs third', ({ I }) => {
  I.amInPath('.');
});
