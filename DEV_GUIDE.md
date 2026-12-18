# Dev Guide

Internal notes for contributors. This content is intentionally kept out of
README.md, which is published to package registries.

## Architecture

### Event flow

| CodeceptJS event     | Handler                         | Queued (`recorder`) | ReportPortal effect                                                                  |
| -------------------- | ------------------------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `workers.before`     | `onWorkersBegin`                | yes                 | `startLaunch`; `shareLaunchId` → `RP_LAUNCH_ID` (main process only)                  |
| `all.before`         | `onBegin`                       | no, awaited         | `connect()`: start or join the launch; wrap `output.log/debug/error`                 |
| `suite.before`       | `onSuiteBegin`                  | yes                 | `startTestItem(TEST)`; `suite.tempId`                                                |
| `test.before`        | `onTestBegin`                   | yes                 | reset step state; `startTestItem(STEP, hasStats)`; retries get ` [⟳n]`               |
| `step.before`        | `onStepBegin`                   | yes                 | `startMetaSteps` (open/close actor chain), then `startTestItem(STEP)`                |
| `step.passed/failed` | `onStepPassed` / `onStepFailed` | no, sync state      | meta-step statuses; `failedStep` set or cleared                                      |
| `step.after`         | `onStepEnd`                     | yes                 | `finishTestItem(step)`                                                               |
| `test.passed`        | `onTestPassed`                  | no                  | `finishTestItem(PASSED)`                                                             |
| `test.failed`        | `onTestFailed`                  | no, async           | error log (+ screenshot) on `failedStep`, else on the test; `finishTestItem(FAILED)` |
| `test.after`         | `onTestEnd`                     | yes                 | finish `failedStep` and open meta-steps (innermost first)                            |
| `suite.after`        | `onSuiteEnd`                    | yes                 | `finishTestItem(suite)` with no status (ReportPortal derives it)                     |
| `all.result`         | `onEnd`                         | no                  | `finishLaunch` unless `launchId` is set                                              |
| `workers.result`     | `onWorkersEnd`                  | no                  | `finishLaunch` with status from `result.hasFailed`, unless `launchId`                |

`finishLaunch` prints the report link and emits `reportportal.result`.

### Item tree

```text
Launch  "codeceptjs tests"                  startLaunch, or joined via launchId / RP_LAUNCH_ID
└─ Suite "Login"                            TEST, finished without status
   └─ Test "user logs in [⟳1]"              STEP, hasStats: true; retry suffix from _currentRetry
      ├─ Meta-step "I.login(user)"          STEP, hasStats: false; actor / page-object method
      │  ├─ Step "I.fillField(...)"         STEP; name = step.toString() (secrets masked), ≤ 300 chars
      │  └─ Step "I.click(...)"
      └─ Step "I.see(...)"                  failedStep: gets the error log + screenshot
```

Meta-steps come from the `step.metaStep` chain. `startMetaSteps` compares it with `currentMetaSteps` (`isEqualMetaStep`: actor, name, args): matching levels are reused, the rest are finished and new ones are started under the deepest kept parent.

### `run-workers`

```text
main process                                  worker 1..N (env inherited)
onWorkersBegin → startLaunch                  plugin constructed → config.launchId = RP_LAUNCH_ID
  shareLaunchId → RP_LAUNCH_ID  ───────────▶  onBegin → connect(): startLaunch({ id }) joins
                                              suites / tests / steps go into the shared launch
onWorkersEnd → finishLaunch(hasFailed)        onEnd → skipped (launchId is set)
```

### Patterns in the code

- **Bind by method name.** Declaring `onX` is the subscription; `BaseReporter` looks it up in `EVENT_MAP` and skips events the installed CodeceptJS lacks.
- **`recorder.add` queue.** Handlers push work onto CodeceptJS's promise chain so client calls run in event order.
- **`tempId` stamping.** RP temp IDs are written onto CodeceptJS objects (`suite.tempId`, `test.tempId`, `step.tempId`); later handlers read parents from them. `RpSuite` / `RpTest` / `RpStep` add these fields.
- **`ClientResponse` = `{ tempId, promise }`.** Client calls return a temp ID at once and send in the background; `.promise` is awaited only where a result matters (`connect`, failure logs, `finishLaunch`).
- **Validate before `super()`.** The constructor throws on missing `apiKey` / `endpoint` / `project` before any listener is bound.
- **Output wrapping.** `onBegin` replaces `output.log/debug/error` with versions that also call `addLog` (TRACE / DEBUG / ERROR).
- **`addLog` arrow property.** Stays bound when users take it off `codeceptjs.container.plugins('reportportal')`; logs to the current step, else the test.
- **Screenshot helper at import.** `helper` is picked once at module load: the last loaded helper from `screenshotHelpers`. It is the only module-level state.
- **State fields.** `rpClient`, `launchObj`, `suiteObj` / `testObj` / `stepObj`, `failedStep`, `launchStatus`, `currentMetaSteps` (deep clone), `itemMetadata` (pending attributes and description keyed by `tempId`, read in `finishTestItem` calls).

### Prior art

- `ReportingApi`, `codeRef`, `testCaseId` → `agent-js-playwright/src/reportingApi.ts`, `src/utils.ts`.

## E2E tests

`e2e/` is a self-contained npm package (own `package.json` and `node_modules`; root deps and scripts are untouched). It runs a real CodeceptJS project with the built plugin against a **real, shared ReportPortal** and checks what actually landed there: launch fields, the full item tree, logs, metadata, and that `secret()` values are absent. It is not part of `npm test`. Needs Node >= 20.12 (`util.parseEnv`, global `fetch`); the published agent still supports Node >= 16.

### Layout

| Path                                       | Purpose                                                                                                                                                                |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e/scripts/install-agent.js`             | `pretest`: `npm run build` + `npm pack` in the root, then `npm install --no-save` of the tarball (tests the published `files` / `exports`)                             |
| `e2e/codecept.conf.js`, `tests/`, `pages/` | Example project (FileSystem helper, no browser): pass/fail, page objects (meta-steps), `ReportingApi`, `addLog` + attachment, secrets                                  |
| `e2e/tests-isolated/`                      | The retry scenario, run on its own by `specs/retries.e2e.test.js`: a test passing on retry leaves its launch unfinished                                                |
| `e2e/plugins/rpResult.js`                  | Writes the `reportportal.result` payload to `e2e/output/rp-result-<E2E_RUN_ID>.json`, so specs know the launch UUID                                                    |
| `e2e/specs/*.e2e.test.js`                  | Jest specs: `single`, `workers` (`run-workers 2 --suites`: one finished launch, same tree), `launchId` (`RP_LAUNCH_ID` launch stays IN_PROGRESS; the spec finishes it) |
| `e2e/specs/expected.js`, `assertions.js`   | Expected trees, statistics and log texts; checks shared by the specs that run `tests/`                                                                                 |
| `e2e/support/env.js`                       | Loads `e2e/.env` (real env vars win); fails fast without `RP_ENDPOINT` / `RP_API_KEY` / `RP_PROJECT`                                                                   |
| `e2e/support/runCodecept.js`               | Spawns CodeceptJS with a fresh `E2E_RUN_ID`                                                                                                                            |
| `e2e/support/rpApi.js`                     | ReportPortal v1 reads; polls until the launch is finished and the item count is stable                                                                                 |
| `e2e/support/tree.js`                      | Rebuilds the item tree from `parent` ids and compares it ignoring sibling order                                                                                        |

### Run locally

```bash
cp e2e/.env.example e2e/.env             # fill in RP_ENDPOINT, RP_PROJECT, RP_API_KEY
cd e2e && npm install && npm test
npx jest specs/single.e2e.test.js        # one spec (after one npm test / node scripts/install-agent.js)
E2E_CODECEPTJS=3.6 npm test              # another CodeceptJS version
```

The agent is installed from a tarball, so rerun `node scripts/install-agent.js` after changing `src/`. `E2E_CODECEPTJS` installs `codeceptjs@<value>` in the same install command.

### Launches

Launches are **kept**, not cleaned up. Each is named `agent-js-codecept e2e` and tagged `e2e:agent-js-codecept`, `runId:<uuid>`, `mode:single|workers|launchId|retries`, `codeceptjs:<version>`. To find a run's launch, filter the launches by the `runId` attribute; every spec logs its run ID and launch link.

### Known agent bugs

Documented behavior the agent does not deliver yet is asserted with `it.failing` next to a `Known agent behavior:` comment, so the suite stays green and Jest flags the test once the agent is fixed. Turn it into a plain `it` in the fix.

### CI

`.github/workflows/e2e.yml` runs on `workflow_dispatch`, PRs to `develop` / `master`, and nightly, for CodeceptJS `3.6` and `3.7` (`E2E_CODECEPTJS`). It needs the repo secrets `RP_ENDPOINT`, `RP_API_KEY`, `RP_PROJECT`. A `check` job skips the run when `RP_API_KEY` is empty (fork PRs). On failure `e2e/output` is uploaded as an artifact.

### Gotchas

- Reporting through the v2 endpoint is async, so reads go through v1 (an `/api/v2` endpoint is rewritten) and poll until the launch is finished and the item count is stable.
- RP assigns ids in arrival order and steps share millisecond start times, so the tree comparison ignores sibling order.
- Out of scope: skipped scenarios (no `test.skipped` handler, so they are not reported) and screenshots on failure (need a browser helper).
- CodeceptJS `exports` hides `bin/`, so `runCodecept` resolves the CLI by path.
- CodeceptJS versions differ: 3.6 reports no meta-step for `section()`, and only the outermost page object becomes a meta-step when one page object calls another. `specs/expected.js` branches on the installed version.
- Jest gives each spec file its own `process.env`, so `support/env.js` assigns the `e2e/.env` values one by one instead of calling `process.loadEnvFile()`.

## Code knowledge graph

This repo carries a local **code knowledge graph** ([colbymchenry/codegraph](https://github.com/colbymchenry/codegraph))
that the ReportPortal AI agents (and your own tooling) use to resolve symbols and
references without scanning raw files.

```bash
npm run codegraph             # build it the first time, fast incremental sync after
npm run codegraph -- --force  # rebuild from scratch
```

The graph lives in `.codegraph/codegraph.db` — it is **gitignored and local to your
machine** (only `.codegraph/.gitignore` is committed). It is a pure derivative of the
source, so regenerate it any time. The engine is fetched on demand via `npx`, so there
is no added project dependency.
