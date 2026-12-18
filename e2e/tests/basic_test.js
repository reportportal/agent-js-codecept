Feature('Basic');

Scenario('passes', ({ I }) => {
  I.amInPath('.');
  I.seeFile('codecept.conf.js');
});

Scenario('fails', ({ I }) => {
  I.amInPath('.');
  I.seeFile('missing-file.txt');
});
