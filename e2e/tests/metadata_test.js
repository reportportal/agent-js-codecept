const { ReportingApi } = require('@reportportal/agent-js-codecept');

Feature('Metadata');

BeforeSuite(() => {
  ReportingApi.addSuiteAttributes([{ key: 'level', value: 'suite' }]);
  ReportingApi.setSuiteDescription('Suite description from BeforeSuite.');
});

Scenario('described pass', ({ I }) => {
  ReportingApi.addAttributes([{ key: 'outcome', value: 'pass' }]);
  ReportingApi.setDescription('Passing test description.');
  I.amInPath('.');
  I.seeFile('codecept.conf.js');
});

Scenario('described fail', ({ I }) => {
  ReportingApi.addAttributes([{ key: 'outcome', value: 'fail' }]);
  ReportingApi.setDescription('Failing test description.');
  I.amInPath('.');
  I.seeFile('missing-meta.txt');
});
