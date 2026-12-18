// CodeceptJS emits no suite events for a skipped feature, only test.skipped per scenario.
Feature.skip('Skipped feature');

Scenario('skipped feature one', ({ I }) => {
  I.amInPath('.');
});

Scenario('skipped feature two', ({ I }) => {
  I.amInPath('.');
});
