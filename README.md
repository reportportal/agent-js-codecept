# ReportPortal Agent for CodeceptJS

Beautiful enterprise-grade test reports integrated with [CodeceptJS](https://codecept.io) testing framework.
This helpes you integrate the test results of CodeceptJS with ReportPortal

> Based on [CodeceptJS RPHelper by PeterNgTr](https://github.com/PeterNgTr/codeceptjs-rphelper).

![ReportPortal Test](https://i.ibb.co/Qm52G0n/Screenshot-2019-04-11-at-15-57-40.png)

`@reportportal/agent-js-codecept` is a [CodeceptJS](https://codecept.io/) plugin which can publish tests results on [ReportPortal](https://reportportal.io/) after execution.

When enabled this plugin sends information on test runs to ReportPortal server:

- status for failed and passed tests
- step by step log
- screenshots on failure are attached

## Installation

```sh
npm i @reportportal/agent-js-codecept --save
```

**Requires Node.js `>=16` and CodeceptJS `>=3.7.5 <5`.**

CodeceptJS 4 users must run on Node.js `>=22.12` (v4 is ESM-only; `require()` of ESM
needs Node 22.12 or later). On v4 the plugin works both with and without
`noGlobals: true`. For helpers or hooks that load **before** CodeceptJS boots, prefer
the `./reportingApi` subpath entry (see [Importing from a helper file](#workers)).

## Configuration

> **Renamed options (1.0.0).** The options were renamed to match the rest of the
> ReportPortal JavaScript agents (e.g. `agent-js-playwright`). The old names are
> no longer supported, so update your `codecept.conf.js` when upgrading from 0.x.
>
> | Removed             | Use instead   |
> | ------------------- | ------------- |
> | `token`             | `apiKey`      |
> | `projectName`       | `project`     |
> | `launchName`        | `launch`      |
> | `launchDescription` | `description` |
> | `launchAttributes`  | `attributes`  |

This plugin should be added in `codecept.conf.js`

Example:

```js
{
  //...
   plugins: {
    reportportal: {
      enabled: true,
      require: '@reportportal/agent-js-codecept',
      apiKey: 'YOUR_API_KEY',
      endpoint: 'http://localhost:8080/api/v1',
      launch: 'local launch',
      project: 'Awesome_project'
    }
  //...
}
```

To use this plugin you need to provide the following info:

- `apiKey` - required: user's token for ReportPortal. The API key can be found on the user profile page in the ReportPortal UI. It is used for authentication instead of a password so that data can be posted without a UI login.
- `endpoint` - required: your reportportal host + `api/v1` for instance: `http://localhost:8080/api/v1`
- `project` - required: the project that you created in the reportportal UI
- `launch`: (optional) the launch name you want. Defaults to `codeceptjs tests`. If not provided and the suite title is available, the suite title is used.
- `description`: (optional) the description of your launch, if not provided, the description will be empty
- `attributes`: (optional) the attributes of your launch, if not provided, the attributes will be empty (`[]`)
- `mode`: (optional) to specify visibility of launch, if set to `'DEBUG'`, then launch results will be only visible in the 'Debug' section of a project. Defaults to `'DEFAULT'`.
- `debug`: (optional) to turn on the debug for reportportal
- `rerun`: (optional) to enable [rerun](https://github.com/reportportal/documentation/blob/master/src/md/src/DevGuides/rerun.md)
- `rerunOf`: (optional) UUID of launch you want to rerun. If not specified, report portal will update the latest launch with the same name
- `launchId`: (optional) ID of an already existing launch to report into. It must be in `IN_PROGRESS` status, and the agent does not finish it. With `run-workers`, the agent starts one launch and shares it across workers by itself.
- `skippedIsNotIssue`: (optional) if `true`, skipped tests are not marked as _To Investigate_ and do not count as defects. Defaults to `false`. When enabled, the launch gets the `skippedIssue: false` system attribute.
- `restClientConfig`: (optional) opaque object forwarded verbatim to the ReportPortal HTTP client. Use it to configure HTTP transport such as proxy, timeout, retry, and custom headers. See [`@reportportal/client-javascript` README](https://github.com/reportportal/client-javascript#http-client-options) for the accepted shape.
- `headers`: (optional) custom headers for the ReportPortal HTTP client
- `launchUuidPrint`: (optional) if `true`, prints the UUID of the started launch. Defaults to `false`.
- `launchUuidPrintOutput`: (optional) where to print it: `'STDOUT'` (default), `'STDERR'`, `'FILE'` or `'ENVIRONMENT'`
- `isLaunchMergeRequired`: (optional) if `true`, saves the launch UUID to a file, so that the launches can be merged later with the client's `mergeLaunches` method. Defaults to `false`.

### Environment variables

Five options accept an environment-variable fallback. The following environment
variables are recognised:

| Env var        | Option     |
| -------------- | ---------- |
| `RP_API_KEY`   | `apiKey`   |
| `RP_ENDPOINT`  | `endpoint` |
| `RP_PROJECT`   | `project`  |
| `RP_LAUNCH`    | `launch`   |
| `RP_LAUNCH_ID` | `launchId` |

**Precedence (highest to lowest):**

1. Explicit value from `codecept.conf.js`
2. Environment variable (where applicable)
3. Default (if any)

A value is considered "set" only when it is defined **and** non-empty, so a
blank shell variable (`RP_LAUNCH=""`) or an empty option falls through to the
next level.

This lets CI/CD supply values the committed `codecept.conf.js` leaves out (for
example a per-pipeline API key) without editing the file.

### Parallel runs

With `run-workers`, the agent starts one launch in the main process, reports all
workers into it and finishes it once every worker is done.

Split the tests by suite, so that each `Feature` runs in a single worker and is
reported as a single suite:

```sh
npx codeceptjs run-workers 2 --suites
```

`--suites` (or the equivalent `--by suite`) keeps each `Feature` in a single worker.
With the default split by test (and with `--by pool`), the tests of one `Feature` can
run in different workers, and each worker reports its own copy of that suite.

If you start workers from your own script, call `bootstrapAll()` before `run()`. The agent starts the
shared launch there; without it, on CodeceptJS 4 each worker reports its own launch.

```js
await workers.bootstrapAll();
await workers.run();
```

## Retries, skipped tests and hook failures

**Retries.** The attempts of a retried test (`Scenario(...).retry(n)`) are reported as ReportPortal retries of one test: each attempt keeps the test name, and the earlier attempts are shown in the retry history of the last one, with their steps and logs. Only the last attempt counts in the launch statistics and decides the launch status: a test that passes on a retry does not fail the launch.

**Skipped tests** are reported with the `SKIPPED` status:

- `Scenario.skip`, `xScenario` and `Scenario.todo`. The skip message, if any, becomes the test description.
- `this.skip()` called inside a test. No error is logged and the launch is not failed.
- `Feature.skip`. The suite and all its tests are reported as skipped. CodeceptJS emits no events for it with reporters other than the default CLI one, so it is not reported there.

**Hook failures** fail the launch:

- `BeforeSuite`: the first test is `FAILED` with the hook error; the other tests of the suite are `SKIPPED` ("Skipped due to failure in hook").
- `Before`: the test it ran for is `FAILED` with the hook error; the remaining tests of the suite are `SKIPPED`.
- `After`: the error is logged on the suite, which is finished as `FAILED`; the remaining tests of the suite are `SKIPPED`.
- `AfterSuite`: the error is logged on the suite, which is finished as `FAILED`.

## Public API

### `addLog`

`addLog` sends a log (and optional attachment) to the current step or test. Prefer `ReportingApi.log`, `ReportingApi.suiteLog`, and `ReportingApi.launchLog` in new code.

You can send logs to ReportPortal to current step / test by accessing this plugin from your code:

```js
const reportPortal = codeceptjs.container.plugins('reportportal');
reportPortal.addLog({
  level: 'debug',
  message: 'your message',
});
```

To send attachment, use second parameter:

```js
const reportPortal = codeceptjs.container.plugins('reportportal');
reportPortal.addLog(
  {
    level: 'debug',
    message: 'your message',
  },
  {
    name: 'screenshot.png',
    type: 'image/png',
    content: fs.readFileSync('output/screenshot.png'),
  },
);
```

See [`sendLog` method of ReportPortal JavaScript Client](https://github.com/reportportal/client-javascript#sendlog) for more oprtions.

### ReportingApi

```js
const { ReportingApi } = require('@reportportal/agent-js-codecept');
```

TypeScript users get types from the same import.

#### Attributes and description

`addAttributes` and `setDescription` apply to the running test. Call them in the `Scenario` body or a `Before` hook. The plugin ignores calls in `After` hooks because it has already reported the test as finished.

```js
Scenario('user logs in', async ({ I }) => {
  ReportingApi.addAttributes([{ key: 'smoke', value: 'true' }]);
  ReportingApi.setDescription('Covers the happy-path login flow.');
  // ... test steps
});
```

`addSuiteAttributes` and `setSuiteDescription` apply to the running suite. Call them from any test or hook in that suite, including `BeforeSuite` and `AfterSuite`.

```js
BeforeSuite(() => {
  ReportingApi.addSuiteAttributes([{ key: 'team', value: 'checkout' }]);
  ReportingApi.setSuiteDescription('All checkout flows.');
});
```

For both tests and suites, repeated calls append attributes. The last description wins.

#### `testCaseId`

`setTestCaseId(testCaseId)` tags the running test; `setSuiteTestCaseId(testCaseId)` tags the running suite. ReportPortal uses the id to join the item's runs across launches into one history.

```js
Scenario('user logs in', async ({ I }) => {
  ReportingApi.setTestCaseId('CHECKOUT-001');
});
```

#### Status override

`setStatus(status)` / `setSuiteStatus(status)` override the finish status of the current test or suite. `setLaunchStatus(status)` overrides the launch status. The override wins over the status the framework would send.

```js
const { STATUSES } = require('@reportportal/client-javascript/constants');

Scenario('known broken', async ({ I }) => {
  ReportingApi.setStatus(STATUSES.SKIPPED);
});
```

**Override on a failing test.** If a test sets `PASSED` and then throws, the agent still attaches the failure log and the screenshot to the test, but finishes the test with `PASSED` (the user override wins on the item). The launch status is derived from the framework result, so it still becomes `FAILED` on the last attempt — call `setLaunchStatus(STATUSES.PASSED)` as well to override that too.

#### Leveled logs with attachments

`log(message, level?, file?)`, `suiteLog(message, level?, file?)` and `launchLog(message, level?, file?)` send a log to the current step / test, the current suite, or the launch. `level` defaults to `INFO` and accepts a `PREDEFINED_LOG_LEVELS` value or any custom string. `file` is a `{ name, type, content }` attachment sent as a multipart file, visible in the ReportPortal log view.

```js
const fs = require('fs');
const { PREDEFINED_LOG_LEVELS } = require('@reportportal/client-javascript/constants');

Scenario('checkout', async ({ I }) => {
  ReportingApi.log('starting checkout');
  ReportingApi.log('cart snapshot', PREDEFINED_LOG_LEVELS.DEBUG, {
    name: 'cart.json',
    type: 'application/json',
    content: fs.readFileSync('output/cart.json'),
  });
});

AfterSuite(() => {
  ReportingApi.suiteLog('suite summary', PREDEFINED_LOG_LEVELS.INFO);
});
```

`log` routes to the current open step if there is one, else to the current test. A `log` call that arrives between the last step and the test's finish is dropped — use `suiteLog` / `launchLog` to target the suite or launch instead.

#### Workers

`run-workers` splits work by test by default. Each worker reports its own copy of a suite, so suite metadata applies only to the copy in the worker that made the call. Use `--suites` to keep each suite in one worker. A `setLaunchStatus` call in any worker applies to the shared launch finished by the main process.

> **Importing from a helper file.** Requiring `@reportportal/agent-js-codecept` from the package root loads the CodeceptJS plugin module, which pulls in `codeceptjs` via `require('codeceptjs')` at load time. If you need `ReportingApi` from a file that runs **before** `codeceptjs` can be resolved, use the subpath entry that does not pull in the plugin:
>
> ```js
> const { ReportingApi } = require('@reportportal/agent-js-codecept/reportingApi');
> ```
>
> Inside a test body (where `codeceptjs` is already installed and resolvable) either import works.

Supported methods in this release: `addAttributes`, `setDescription`, `addSuiteAttributes`, `setSuiteDescription`, `setTestCaseId`, `setSuiteTestCaseId`, `setStatus`, `setSuiteStatus`, `setLaunchStatus`, `log`, `suiteLog`, `launchLog`.

### Get Report URL

Once report is posted a special `reportportal.result` event is created.

You can use it to pass URL of a report into other plugins. For instance, you can use it to send Slack or Email notifications including a link to a report.

```js
// inside your custom plugin:
event.dispatcher.on('reportportal.result', (result) => {
  // use result.link as URL to report
  console.log('Report was published at', result.link);
});
```

## Debugging Plugin

To debug this plugin run script enabing DEBUG env variable:

```
DEBUG="codeceptjs:reportportal"  npx codeceptjs run
```
