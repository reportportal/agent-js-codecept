// The 2nd scenario fails in its Before hook; Mocha then skips the rest of the feature.
Feature('Before hook');

// A feature runs in one process, also under run-workers --suites.
let started = 0;

Before(() => {
  started += 1;
  if (started === 2) throw new Error('e2e Before failure on the 2nd scenario');
});

Scenario('before first', ({ I }) => {
  I.amInPath('.');
});

Scenario('before second', ({ I }) => {
  I.amInPath('.');
});

Scenario('before third', ({ I }) => {
  I.amInPath('.');
});
