Feature('Logging');

Scenario('logs', async ({ I }) => {
  const reportportal = codeceptjs.container.plugins('reportportal');
  reportportal.addLog({ level: 'info', message: 'e2e plain log' });
  reportportal.addLog(
    { level: 'info', message: 'e2e log with attachment' },
    { name: 'note.txt', type: 'text/plain', content: Buffer.from('e2e attachment body') },
  );
  await I.amInPath('.');
  reportportal.addLog({ level: 'info', message: 'e2e log after a step' });
  I.seeFile('codecept.conf.js');
});
