# @reportportal/agent-js-codecept

Agent to integrate CodeceptJS with ReportPortal.

- More about [CodeceptJS](https://codecept.io/)
- More about [ReportPortal](https://reportportal.io/)

## Example

Look through `example-codeceptjs` in the [examples-js](https://github.com/reportportal/examples-js) to check out the integration in action.

## Supported versions

| CodeceptJS | Node.js   | `@reportportal/client-javascript` |
| ---------- | --------- | --------------------------------- |
| 4.x        | `>=22.12` | 5.6.x                             |
| `>=3.7.5`  | `>=16`    | 5.6.x                             |

## Installation

Install the agent in your project:

```cmd
npm install --save-dev @reportportal/agent-js-codecept
```

## Configuration

**1.** Add the plugin to `codecept.conf.js`:

```javascript
const rpConfig = {
  enabled: true,
  require: '@reportportal/agent-js-codecept',
  apiKey: '<API_KEY>',
  endpoint: 'https://your.reportportal.server/api/v1',
  project: 'Your reportportal project name',
  launch: 'Your launch name',
  attributes: [
    {
      key: 'key',
      value: 'value',
    },
    {
      value: 'value',
    },
  ],
  description: 'Your launch description',
};

exports.config = {
  tests: './tests/*_test.js',
  plugins: {
    reportportal: rpConfig,
  },
};
```

The full list of available options presented below.

| Option                | Necessity | Default            | Description                                                                                                                  |
| --------------------- | --------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| apiKey                | Required  |                    | User's ReportPortal API key. It can be found on the profile page of this user.                                               |
| endpoint              | Required  |                    | URL of your server. For example 'https://server:8080/api/v1'.                                                                |
| project               | Required  |                    | The name of the project in which the launches will be created.                                                               |
| launch                | Optional  | 'codeceptjs tests' | Name of launch at creation.                                                                                                  |
| attributes            | Optional  | []                 | Launch attributes.                                                                                                           |
| description           | Optional  | ''                 | Launch description.                                                                                                          |
| rerun                 | Optional  | false              | Enable [rerun](https://reportportal.io/docs/dev-guides/RerunDevelopersGuide).                                                |
| rerunOf               | Optional  | Not set            | UUID of launch you want to rerun. If not specified, ReportPortal will update the latest launch with the same name.           |
| mode                  | Optional  | 'DEFAULT'          | _'DEFAULT'_ - results will be submitted to Launches page. <br/> _'DEBUG'_ - results will be submitted to Debug page.         |
| skippedIsNotIssue     | Optional  | false              | _true_ - skipped tests will not be marked as 'To Investigate'.                                                               |
| debug                 | Optional  | false              | This flag allows seeing the logs of the client-javascript. Useful for debugging.                                             |
| launchId              | Optional  | Not set            | The _ID_ of an already existing launch. It must be in progress and will not be finished by the agent.                        |
| restClientConfig      | Optional  | Not set            | HTTP client [config](https://github.com/reportportal/client-javascript#http-client-options), e.g. `proxy`, `agent`, `retry`. |
| headers               | Optional  | {}                 | The object with custom headers for internal http client.                                                                     |
| launchUuidPrint       | Optional  | false              | Whether to print the current launch UUID.                                                                                    |
| launchUuidPrintOutput | Optional  | 'STDOUT'           | Launch UUID printing output. Possible values: 'STDOUT', 'STDERR', 'FILE', 'ENVIRONMENT'.                                     |
| isLaunchMergeRequired | Optional  | false              | Saves the launch UUID to a file to merge the launches later with the client.                                                 |

The following options can be set using ENVIRONMENT variables. The value from the config takes precedence:

| Option   | ENV variable |
| -------- | ------------ |
| apiKey   | RP_API_KEY   |
| endpoint | RP_ENDPOINT  |
| project  | RP_PROJECT   |
| launch   | RP_LAUNCH    |
| launchId | RP_LAUNCH_ID |

**2.** Add script to `package.json` file:

```json
{
  "scripts": {
    "test": "codeceptjs run"
  }
}
```

### Migration from 0.x

| Removed option    | Use instead |
| ----------------- | ----------- |
| token             | apiKey      |
| projectName       | project     |
| launchName        | launch      |
| launchDescription | description |
| launchAttributes  | attributes  |

## Asynchronous API

The client supports an asynchronous reporting (via the ReportPortal asynchronous API).
If you want the client to report through the asynchronous API, change `v1` to `v2` in the `endpoint` address.

## Reporting

| CodeceptJS                                                      | ReportPortal                                         |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| `Scenario(...).retry(n)`                                        | One test with the retry history                      |
| `Scenario.skip`, `Scenario.todo`, `Feature.skip`, `this.skip()` | Skipped test                                         |
| Failed `BeforeSuite` or `Before`                                | Failed test, the next tests of the suite are skipped |
| Failed `After` or `AfterSuite`                                  | Failed suite with the error log                      |
| Page objects, custom steps, `Section`                           | Nested steps                                         |

Use one `Feature` per file, as CodeceptJS requires.

### Attachments

A screenshot is attached to the failed step automatically for the `Playwright`, `Puppeteer`, `WebDriver` and `Appium` helpers.

To attach other files, use the [`ReportingApi`](#log) methods.

### Secrets

Values wrapped in `secret()` are reported as `*****`:

```javascript
I.fillField('password', secret('123456'));
```

**Note:** the `maskSensitiveData` option of CodeceptJS is not applied to the logs sent to ReportPortal.

### Reporting API

This agent provides Reporting API to use it directly in tests to send some additional data to the report.

To start using the `ReportingApi` in tests, just import it from `'@reportportal/agent-js-codecept'`:

```javascript
const { ReportingApi } = require('@reportportal/agent-js-codecept');
```

**Note:** in the files loaded before CodeceptJS, import it from `'@reportportal/agent-js-codecept/reportingApi'`.

#### Reporting API methods

Test methods should be called inside of a `Scenario` or `Before`, suite methods - inside of any test or hook of the suite.

##### addAttributes, addSuiteAttributes

Add attributes to the current test or suite.<br/>
`ReportingApi.addAttributes(attributes: Array<Attribute>);`<br/>
`ReportingApi.addSuiteAttributes(attributes: Array<Attribute>);`<br/>
Example:

```javascript
Scenario('should have the correct attributes', () => {
  ReportingApi.addAttributes([{ key: 'testKey', value: 'testValue' }, { value: 'testValueTwo' }]);
});
```

##### setDescription, setSuiteDescription

Set description to the current test or suite. Markdown is supported, e.g. to link an issue.<br/>
`ReportingApi.setDescription(text: string);`<br/>
`ReportingApi.setSuiteDescription(text: string);`<br/>
Example:

```javascript
Scenario('should have the link to the issue', () => {
  ReportingApi.setDescription('Covers [PROJ-123](https://jira.example.com/browse/PROJ-123)');
});
```

##### setTestCaseId, setSuiteTestCaseId

Set test case id to the current test or suite.<br/>
`ReportingApi.setTestCaseId(id: string);`<br/>
`ReportingApi.setSuiteTestCaseId(id: string);`<br/>
Example:

```javascript
Scenario('should have the correct testCaseId', () => {
  ReportingApi.setTestCaseId('itemTestCaseId');
});
```

##### setStatus, setSuiteStatus, setLaunchStatus

Assign corresponding status to the current test, suite or launch.<br/>
`ReportingApi.setStatus(status: string);`<br/>
`ReportingApi.setSuiteStatus(status: string);`<br/>
`ReportingApi.setLaunchStatus(status: string);`<br/>
where `status` must be one of the following: _passed_, _failed_, _stopped_, _skipped_, _interrupted_, _cancelled_<br/>
Example:

```javascript
Scenario('should have status SKIPPED', () => {
  ReportingApi.setStatus('skipped');
});
```

##### log

Send logs to the current test (`log`), suite (`suiteLog`) or launch (`launchLog`).<br/>
`ReportingApi.log(message: string, level?: LOG_LEVELS, file?: Attachment);`<br/>
`ReportingApi.suiteLog(message: string, level?: LOG_LEVELS, file?: Attachment);`<br/>
`ReportingApi.launchLog(message: string, level?: LOG_LEVELS, file?: Attachment);`<br/>
where `level` can be one of the following: _TRACE_, _DEBUG_, _WARN_, _INFO_ (default), _ERROR_, _FATAL_, or a custom log level string<br/>
Example:

```javascript
Scenario('should contain logs with attachments', () => {
  ReportingApi.log('info log');
  ReportingApi.log('debug log with attachment', 'DEBUG', {
    name: 'data.json',
    type: 'application/json',
    content: JSON.stringify({ hello: 'world' }),
  });
});
```

### Plugin API

`addLog` of the plugin instance sends a log to the current test. Prefer `ReportingApi.log` in new code:

```javascript
const reportPortal = codeceptjs.container.plugins('reportportal');
reportPortal.addLog({ level: 'info', message: 'your message' });
```

The `reportportal.result` event contains the link to the launch:

```javascript
event.dispatcher.on('reportportal.result', (result) => {
  console.log(result.link);
});
```

## Usage with workers

All workers report into one launch. Use `--suites` to keep each suite in one worker:

```cmd
npx codeceptjs run-workers 2 --suites
```

If you start workers from your own script, call `bootstrapAll()` before `run()`:

```javascript
await workers.bootstrapAll();
await workers.run();
```

## Issues troubleshooting

Run the tests with the logs of the agent:

```cmd
DEBUG=codeceptjs:reportportal npx codeceptjs run
```

## Copyright Notice

Based on [CodeceptJS RPHelper by PeterNgTr](https://github.com/PeterNgTr/codeceptjs-rphelper).

Licensed under the [Apache License v2.0](LICENSE)
