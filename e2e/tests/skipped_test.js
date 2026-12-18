Feature('Skipped');

Scenario('runs before skips', ({ I }) => {
  I.amInPath('.');
  I.seeFile('codecept.conf.js');
});

Scenario.skip('static skip', ({ I }) => {
  I.amInPath('.');
});

xScenario('x skip', ({ I }) => {
  I.amInPath('.');
});

Scenario.todo('todo skip');

// Mocha's this.skip() needs a regular function.
Scenario('runtime skip', async function runtimeSkip({ I }) {
  await I.amInPath('.');
  this.skip();
});
