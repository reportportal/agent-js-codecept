// Both scenarios pass; the error has no test to go to and is logged on the suite.
Feature('AfterSuite hook');

AfterSuite(() => {
  throw new Error('e2e AfterSuite failure');
});

Scenario('as first', ({ I }) => {
  I.amInPath('.');
});

Scenario('as second', ({ I }) => {
  I.amInPath('.');
});
