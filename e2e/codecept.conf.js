const fs = require('fs');
const path = require('path');

require('./support/env').loadEnv();

const LAUNCH_NAME = 'agent-js-codecept e2e';
const CODECEPTJS_VERSION = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'node_modules', 'codeceptjs', 'package.json'), 'utf8'),
).version;

exports.config = {
  tests: './tests/*_test.js',
  output: './output',
  helpers: {
    FileSystem: {},
  },
  include: {
    I: './steps_file.js',
    filesPage: './pages/files.js',
    projectPage: './pages/project.js',
  },
  name: 'agent-js-codecept-e2e',
  plugins: {
    reportportal: {
      enabled: true,
      require: '@reportportal/agent-js-codecept',
      launch: LAUNCH_NAME,
      description: 'End-to-end check of @reportportal/agent-js-codecept.',
      attributes: [
        { key: 'e2e', value: 'agent-js-codecept' },
        { key: 'runId', value: process.env.E2E_RUN_ID || 'manual' },
        { key: 'mode', value: process.env.E2E_MODE || 'manual' },
        { key: 'codeceptjs', value: CODECEPTJS_VERSION },
      ],
    },
    rpResult: {
      enabled: true,
      require: './plugins/rpResult.js',
    },
  },
};

exports.LAUNCH_NAME = LAUNCH_NAME;
exports.CODECEPTJS_VERSION = CODECEPTJS_VERSION;
