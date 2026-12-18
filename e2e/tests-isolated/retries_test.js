// Kept out of tests/: the agent never finishes a test that passes on retry, so the
// launch it belongs to never finishes either (see specs/retries.e2e.test.js).
Feature('Retries');

// Mocha re-runs the scenario function on retry; the counter lives for the whole run.
let attempt = 0;

Scenario('flaky', ({ I }) => {
  attempt += 1;
  I.amInPath('.');
  I.seeFile(attempt === 1 ? 'missing-flaky.txt' : 'codecept.conf.js');
}).retry(1);
