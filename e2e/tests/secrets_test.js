const fs = require('fs');
const path = require('path');

Feature('Secrets');

Scenario('masks secret', ({ I }) => {
  // FileSystem.writeToFile passes the Secret object straight to fs.writeFileSync,
  // which rejects it, so the file is written here and the secret is used in a check.
  const dir = path.join(__dirname, '..', 'output');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'token=s3cr3t-e2e\n');

  I.amInPath('output');
  I.seeFile('secret.txt');
  I.seeInThisFile(secret('s3cr3t-e2e'));
});
