// Fails on the first attempt and passes on the retry: one `flaky` test in ReportPortal,
// with the first attempt as its retry.
Feature('Retries');

// Mocha re-runs the scenario function on retry; the counter lives for the whole run.
let attempt = 0;

Scenario('flaky', ({ I }) => {
  attempt += 1;
  I.amInPath('.');
  I.seeFile(attempt === 1 ? 'missing-flaky.txt' : 'codecept.conf.js');
}).retry(1);
